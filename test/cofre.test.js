// ETAPA 0 — Cofre de tokens: criptografia, 3 modos, falha fechada, pendência em memória (nunca token na tabela no
// modo cofre), trava de renovação (no processo e entre instâncias), rotação de chave, migração, limpeza e volta.
// Banco em memória (helpers) — nada acessa a internet nem o Supabase real.
const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { registro } = require('./helpers')
const { createClient } = require('@supabase/supabase-js') // simulado pelos helpers
const { criarCofreTokens, cifrar, decifrar, lerChave, impressao, MARCADOR } = require('../src/seguranca/cofreTokens')

const CHAVE = 'a'.repeat(64)
const CHAVE_NOVA = 'c'.repeat(64)
const K = lerChave(CHAVE)
const sb = createClient()
const logs = []
const log = (m) => logs.push(m)
const novoCofre = (modo, extra = {}) => criarCofreTokens({ sb, chave: CHAVE, modo, log, esperaMs: 5, ...extra })
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

beforeEach(() => {
  logs.length = 0
  registro.falhas = {}
  registro.db.ml_accounts = [
    { id: 'c1', nickname: 'ADAO', platform: 'mercadolivre', ml_user_id: '111', active: true, empresa_id: 'e1', access_token: 'AT-1', refresh_token: 'RT-1', expires_at: '2026-12-12T10:00:00.000Z' },
    { id: 'c2', nickname: 'SHOPEE', platform: 'shopee', ml_user_id: '222', active: true, empresa_id: 'e1', access_token: 'AT-2', refresh_token: 'RT-2', expires_at: '2026-12-12T10:00:00.000Z' },
    { id: 'c3', nickname: 'SEM TOKEN', platform: 'shopee', ml_user_id: '333', active: true, empresa_id: 'e1', access_token: null, refresh_token: null, expires_at: null }
  ]
  registro.db.ml_account_tokens = []
  registro.db.alertas = []
})

const textoDoBanco = () => JSON.stringify(registro.db.ml_accounts)

test('AES-256-GCM: cifra e decifra; outra conta ou pacote alterado não decifra', () => {
  const p = cifrar(K, 'segredo-123', 'c1')
  assert.ok(p.startsWith('v1.'))
  assert.ok(!p.includes('segredo-123'))
  assert.equal(decifrar(K, p, 'c1'), 'segredo-123')
  assert.throws(() => decifrar(K, p, 'c2'), 'token de uma conta não serve em outra (AAD)')
  const partes = p.split('.'); partes[3] = partes[3].slice(0, -2) + (partes[3].endsWith('AA') ? 'BB' : 'AA')
  assert.throws(() => decifrar(K, partes.join('.'), 'c1'), 'pacote adulterado é recusado')
  assert.notEqual(cifrar(K, 'x', 'c1'), cifrar(K, 'x', 'c1'), 'IV aleatório')
})

test('FALHA FECHADA: modo cofre/duplo sem chave válida (ou modo escrito errado) BLOQUEIA — não volta para o legado', async () => {
  for (const [modo, chave] of [['cofre', 'curta'], ['duplo', ''], ['cofr', CHAVE]]) {
    const c = criarCofreTokens({ sb, chave, modo, log })
    assert.equal(c.bloqueado(), true, `${modo}/${chave}`)
    const t = await c.obter(registro.db.ml_accounts[0])
    assert.equal(t.access_token, null, 'nenhum token é entregue, nem o da tabela')
    assert.equal(t.fonte, 'bloqueado')
    await assert.rejects(() => c.gravar(registro.db.ml_accounts[0], { access_token: 'X', refresh_token: 'Y' }))
    await assert.rejects(() => c.renovar(registro.db.ml_accounts[0], async () => ({})))
  }
  assert.ok(logs.some((l) => /CRÍTICO/.test(l) && /TOKENS_CHAVE ausente ou inválida/.test(l)))
  assert.equal(criarCofreTokens({ sb, modo: undefined, log }).modo(), 'legado', 'sem TOKENS_MODO = legado (padrão)')
  assert.equal(criarCofreTokens({ sb, modo: '', log }).bloqueado(), false)
})

test('modo legado: lê da conta e grava na conta, exatamente como antes (cofre intocado)', async () => {
  const c = novoCofre('legado')
  const t = await c.obter(registro.db.ml_accounts[0])
  assert.equal(t.access_token, 'AT-1'); assert.equal(t.fonte, 'legado')
  await c.gravar(registro.db.ml_accounts[0], { access_token: 'AT-1b', refresh_token: 'RT-1b', expires_at: '2026-12-13T00:00:00.000Z' })
  assert.equal(registro.db.ml_accounts[0].access_token, 'AT-1b')
  assert.equal(registro.db.ml_account_tokens.length, 0)
})

test('modo duplo: migra UMA conta de teste, depois as demais; lê do cofre e grava nos DOIS lugares', async () => {
  const c = novoCofre('duplo')
  assert.deepEqual(await c.migrar({ contaId: 'c1' }), { copiadas: 1, conferidas: 1, ja_no_cofre: 0, sem_token: 0, divergentes: [], falhas: [] })
  assert.equal(registro.db.ml_account_tokens.length, 1, 'só a conta de teste')
  assert.equal((await c.obter(registro.db.ml_accounts[0])).fonte, 'cofre')
  assert.equal((await c.obter(registro.db.ml_accounts[1])).fonte, 'legado', 'conta ainda não migrada segue pela tabela')
  assert.deepEqual(await c.migrar(), { copiadas: 1, conferidas: 1, ja_no_cofre: 1, sem_token: 1, divergentes: [], falhas: [] }, 'c1 já estava: não é regravada')
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1')
  assert.ok(!JSON.stringify(linha).includes('AT-1'), 'no cofre o token fica cifrado')
  assert.equal(linha.chave_versao, impressao(K))
  await c.gravar(registro.db.ml_accounts[0], { access_token: 'AT-1b', refresh_token: 'RT-1b', expires_at: '2026-12-13T00:00:00.000Z' })
  assert.equal(registro.db.ml_accounts[0].access_token, 'AT-1b', 'duplo mantém o token real na conta (voltar ao legado é seguro)')
  assert.equal((await c.obter(registro.db.ml_accounts[0])).access_token, 'AT-1b')
  const st = await c.status()
  assert.equal(st.resumo.no_cofre_ok, 2); assert.equal(st.resumo.faltam_no_cofre, 0); assert.equal(st.resumo.divergentes, 0)
})

test('status, migrar, limpar, restaurar e recifrar NUNCA devolvem token', async () => {
  const d = novoCofre('duplo')
  const saidas = [await d.migrar(), await d.status(), await d.restaurarLegado()]
  const c = novoCofre('cofre')
  saidas.push(await c.limparLegado(), await c.recifrar(), await c.status())
  const txt = JSON.stringify(saidas)
  for (const s of ['AT-1', 'RT-1', 'AT-2', 'RT-2', 'v1.']) assert.ok(!txt.includes(s), `saída não pode conter ${s}`)
})

test('modo cofre: gravação vai para o cofre e só MARCADOR para a conta; marcador nunca é usado como token', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  await c.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-NOVO', refresh_token: 'RT-NOVO', expires_at: '2026-12-13T00:00:00.000Z' })
  const conta = registro.db.ml_accounts[0]
  assert.equal(conta.access_token, MARCADOR); assert.equal(conta.refresh_token, MARCADOR)
  assert.equal(conta.expires_at, '2026-12-13T00:00:00.000Z', 'validade continua visível (não é segredo)')
  const t = await c.obter(conta)
  assert.equal(t.access_token, 'AT-NOVO'); assert.equal(t.fonte, 'cofre')
  assert.equal(await c.temToken(conta), true)
  assert.equal(await c.temToken(registro.db.ml_accounts[2]), false, 'conta sem autorização continua sem token')
  assert.equal((await c.obter({ ...registro.db.ml_accounts[2], access_token: MARCADOR, refresh_token: MARCADOR })).access_token, null, 'marcador ≠ token')
})

test('modo cofre: conta sem id (objeto montado no OAuth) é localizada por ml_user_id + plataforma', async () => {
  await novoCofre('duplo').migrar()
  const t = await novoCofre('cofre').obter({ ml_user_id: '222', platform: 'shopee', access_token: MARCADOR })
  assert.equal(t.access_token, 'AT-2')
})

test('PENDÊNCIA: cofre falha depois da renovação → token NÃO vai para a tabela, conta bloqueada, alerta crítico; grava depois', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  await c.limparLegado()
  registro.falhas['ml_account_tokens.upsert'] = { message: 'falha simulada' }
  const r = await c.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-PEND', refresh_token: 'RT-PEND', expires_at: '2026-12-14T00:00:00.000Z' })
  assert.equal(r.pendente, true)
  assert.ok(!textoDoBanco().includes('AT-PEND') && !textoDoBanco().includes('RT-PEND'), 'NUNCA token real em ml_accounts no modo cofre')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
  assert.ok(logs.some((l) => /CRÍTICO/.test(l) && /BLOQUEADAS/.test(l)))
  assert.equal(registro.db.alertas.length, 1); assert.equal(registro.db.alertas[0].nivel, 'critico'); assert.equal(registro.db.alertas[0].empresa_id, 'e1')
  assert.ok(!JSON.stringify(registro.db.alertas).includes('AT-PEND'), 'alerta sem token')
  const bloqueada = await c.obter(registro.db.ml_accounts[0])
  assert.equal(bloqueada.access_token, null); assert.equal(bloqueada.fonte, 'pendente')
  assert.equal((await c.status()).resumo.pendentes_em_memoria, 1)
  delete registro.falhas['ml_account_tokens.upsert']
  const rp = await c.reprocessarPendentes()
  assert.equal(rp.gravados, 1); assert.equal(rp.ainda_pendentes, 0); assert.equal(rp.linhas_ainda_expostas, 0)
  const t = await c.obter(registro.db.ml_accounts[0])
  assert.equal(t.access_token, 'AT-PEND'); assert.equal(t.fonte, 'cofre')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
  assert.equal(registro.db.ml_accounts[0].expires_at, '2026-12-14T00:00:00.000Z')
})

test('modo cofre: conta ainda não migrada é migrada no primeiro uso (nenhuma conexão cai) e a tabela é protegida', async () => {
  const c = novoCofre('cofre')
  const t = await c.obter({ ...registro.db.ml_accounts[1] })
  assert.equal(t.access_token, 'AT-2')
  assert.equal(registro.db.ml_accounts[1].access_token, MARCADOR); assert.equal(registro.db.ml_accounts[1].refresh_token, MARCADOR)
  assert.equal(decifrar(K, registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c2').access_token_cifrado, 'c2'), 'AT-2')
})

test('TRAVA (mesmo processo): 5 renovações simultâneas da mesma conta = 1 chamada ao marketplace', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  let chamadas = 0
  const fn = async (atual) => { chamadas++; assert.equal(atual.refresh_token, 'RT-1'); await espera(30); return { access_token: 'AT-R', refresh_token: 'RT-R', expires_at: '2026-12-15T00:00:00.000Z' } }
  const r = await Promise.all([1, 2, 3, 4, 5].map(() => c.renovar({ ...registro.db.ml_accounts[0] }, fn)))
  assert.equal(chamadas, 1)
  assert.deepEqual(r, ['AT-R', 'AT-R', 'AT-R', 'AT-R', 'AT-R'])
  assert.equal(registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').renovacao_ate, null, 'trava liberada')
})

test('TRAVA (duas instâncias do Railway): só uma renova; a outra espera e usa o token novo (sem refresh_token velho)', async () => {
  await novoCofre('duplo').migrar()
  const a = novoCofre('cofre', { instancia: 'replica-A' })
  const b = novoCofre('cofre', { instancia: 'replica-B' })
  let chamadas = 0
  const fn = async () => { chamadas++; await espera(60); return { access_token: 'AT-AB', refresh_token: 'RT-AB', expires_at: '2026-12-15T00:00:00.000Z' } }
  const [ra, rb] = await Promise.all([a.renovar({ ...registro.db.ml_accounts[0] }, fn), espera(10).then(() => b.renovar({ ...registro.db.ml_accounts[0] }, fn))])
  assert.equal(chamadas, 1, 'o marketplace recebeu UMA renovação')
  assert.equal(ra, 'AT-AB'); assert.equal(rb, 'AT-AB')
})

test('TRAVA: renovação "perto de vencer" que chega depois de outra instância já ter renovado só usa o token novo', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  await c.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-JA', refresh_token: 'RT-JA', expires_at: new Date(Date.now() + 3600e3).toISOString() })
  let chamadas = 0
  const r = await c.renovar({ ...registro.db.ml_accounts[0] }, async () => { chamadas++; return {} }, { forcado: false })
  assert.equal(chamadas, 0); assert.equal(r, 'AT-JA')
})

test('ROTAÇÃO DE CHAVE: chave nova + anterior → lê as duas → recifra → funciona só com a nova', async () => {
  await novoCofre('duplo').migrar()
  const transicao = criarCofreTokens({ sb, chave: CHAVE_NOVA, chaveAnterior: CHAVE, modo: 'cofre', log })
  assert.equal((await transicao.obter(registro.db.ml_accounts[0])).access_token, 'AT-1', 'lê com a chave anterior')
  assert.equal((await transicao.status()).resumo.com_chave_anterior, 2)
  assert.deepEqual(await transicao.recifrar(), { recifradas: 2, ja_na_chave_atual: 0, mudou_no_meio: 0, falhas: [] })
  const soNova = criarCofreTokens({ sb, chave: CHAVE_NOVA, modo: 'cofre', log })
  assert.equal((await soNova.obter(registro.db.ml_accounts[0])).access_token, 'AT-1')
  assert.equal((await soNova.status()).resumo.com_chave_anterior, 0)
  const velha = criarCofreTokens({ sb, chave: CHAVE, modo: 'cofre', log })
  assert.equal((await velha.status()).resumo.no_cofre_ok, 0, 'a chave antiga já não abre o cofre')
  assert.equal(criarCofreTokens({ sb, chave: CHAVE_NOVA, chaveAnterior: 'invalida', modo: 'cofre', log }).bloqueado(), true)
})

test('limpar-legado: só no modo cofre e só contas conferidas; restaurar-legado só no modo duplo', async () => {
  const d = novoCofre('duplo')
  await assert.rejects(() => d.limparLegado(), /TOKENS_MODO=cofre/)
  await d.migrar()
  registro.db.ml_accounts[1].access_token = 'AT-2-RENOVADO-FORA' // divergente: não pode ser limpo
  const c = novoCofre('cofre')
  const r = await c.limparLegado()
  assert.equal(r.limpas, 1); assert.equal(r.puladas.length, 1); assert.equal(r.puladas[0].conta, 'SHOPEE')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
  await assert.rejects(() => c.restaurarLegado(), /duplo/, 'no modo cofre o token real nunca volta para a tabela')
  const v = await novoCofre('duplo').restaurarLegado()
  assert.equal(v.restauradas, 2)
  assert.equal(registro.db.ml_accounts[0].access_token, 'AT-1')
})

test('limpar-legado não põe token em filtro de consulta (logs do PostgREST)', async () => {
  await novoCofre('duplo').migrar()
  const antes = registro.ops.length
  await novoCofre('cofre').limparLegado()
  const filtros = JSON.stringify(registro.ops.slice(antes).filter((o) => o.tabela === 'ml_accounts').map((o) => o.filtros))
  assert.ok(!/AT-1|RT-1|AT-2|RT-2/.test(filtros), 'token nunca vai em filtro de consulta')
})

// ── Verificações finais pedidas na revisão (ChatGPT, 11/12/2026) ─────────────────────────────────────────────────
test('VERIF. 1a — instância que caiu com a trava: depois de 30 s outra instância assume e renova', async () => {
  await novoCofre('duplo').migrar()
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1')
  linha.renovacao_ate = new Date(Date.now() - 1000).toISOString(); linha.renovacao_dono = 'replica-MORTA'
  let chamadas = 0
  const r = await novoCofre('cofre', { instancia: 'replica-VIVA' }).renovar({ ...registro.db.ml_accounts[0] },
    async () => { chamadas++; return { access_token: 'AT-V', refresh_token: 'RT-V', expires_at: '2026-12-15T00:00:00.000Z' } })
  assert.equal(chamadas, 1); assert.equal(r, 'AT-V')
  assert.equal(linha.renovacao_ate, null, 'trava liberada pela instância que assumiu')
})

test('VERIF. 1b — trava viva de outra instância: espera com limite, NÃO renova junto e devolve erro claro', async () => {
  await novoCofre('duplo').migrar()
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1')
  linha.renovacao_ate = new Date(Date.now() + 25000).toISOString(); linha.renovacao_dono = 'replica-OCUPADA'
  let chamadas = 0
  await assert.rejects(() => novoCofre('cofre', { instancia: 'replica-B' }).renovar({ ...registro.db.ml_accounts[0] }, async () => { chamadas++; return {} }), /outra instância/)
  assert.equal(chamadas, 0)
  assert.equal(linha.renovacao_dono, 'replica-OCUPADA', 'não roubou a trava válida')
})

test('VERIF. 1c — trava expirada e DUAS instâncias ao mesmo tempo: só uma renova', async () => {
  await novoCofre('duplo').migrar()
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1')
  linha.renovacao_ate = new Date(Date.now() - 1000).toISOString(); linha.renovacao_dono = 'replica-MORTA'
  let chamadas = 0
  const fn = async () => { chamadas++; await espera(40); return { access_token: 'AT-X', refresh_token: 'RT-X', expires_at: '2026-12-15T00:00:00.000Z' } }
  const r = await Promise.all([novoCofre('cofre', { instancia: 'A' }).renovar({ ...registro.db.ml_accounts[0] }, fn),
    novoCofre('cofre', { instancia: 'B' }).renovar({ ...registro.db.ml_accounts[0] }, fn)])
  assert.equal(chamadas, 1); assert.deepEqual(r, ['AT-X', 'AT-X'])
})

test('VERIF. 2 — backend reinicia com token pendente: conta BLOQUEADA, pede reconexão, refresh velho nunca é usado', async () => {
  await novoCofre('duplo').migrar()
  let relogio = Date.now()
  const antes = novoCofre('cofre', { agora: () => relogio })
  await antes.limparLegado()
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora do ar' }
  const r = await antes.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-PERDIDO', refresh_token: 'RT-PERDIDO', expires_at: '2026-12-15T00:00:00.000Z' })
  assert.equal(r.pendente, true)
  assert.equal(registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado, 'pendente', 'marca (sem token) gravada no cofre')
  delete registro.falhas['ml_account_tokens.upsert']
  // "reinício": nova instância, sem a memória; logo depois (outra instância pode estar gravando) → só bloqueia
  const depois = novoCofre('cofre', { agora: () => relogio })
  assert.equal((await depois.obter(registro.db.ml_accounts[0])).fonte, 'pendente')
  // passados 6 minutos: token perdido de vez → reconectar
  relogio += 6 * 60 * 1000
  const t = await depois.obter(registro.db.ml_accounts[0])
  assert.equal(t.access_token, null); assert.equal(t.fonte, 'reconectar')
  assert.equal(registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado, 'reconectar')
  assert.ok(registro.db.alertas.some((a) => a.chave === 'cofre_reconectar:c1' && a.nivel === 'critico'))
  let chamadas = 0
  await assert.rejects(() => depois.renovar({ ...registro.db.ml_accounts[0] }, async () => { chamadas++; return {} }), /reconectada/)
  assert.equal(chamadas, 0, 'o refresh_token velho do cofre NÃO é enviado ao marketplace')
  assert.equal((await depois.status()).resumo.precisam_reconectar, 1)
  // reconexão (OAuth grava de novo) libera a conta
  await depois.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-RECON', refresh_token: 'RT-RECON', expires_at: '2026-12-16T00:00:00.000Z' })
  const ok = await depois.obter(registro.db.ml_accounts[0])
  assert.equal(ok.access_token, 'AT-RECON'); assert.equal(ok.fonte, 'cofre')
})

test('VERIF. 2b — marketplace recusa o refresh: ML invalid_grant bloqueia na hora; Shopee após 2 recusas seguidas', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  const recusaML = async () => { throw Object.assign(new Error('invalid_grant'), { recusado: true, definitivo: true }) }
  await assert.rejects(() => c.renovar({ ...registro.db.ml_accounts[0] }, recusaML))
  assert.equal((await c.obter(registro.db.ml_accounts[0])).fonte, 'reconectar')
  const recusaShopee = async () => { throw Object.assign(new Error('error_auth'), { recusado: true }) }
  await assert.rejects(() => c.renovar({ ...registro.db.ml_accounts[1] }, recusaShopee))
  assert.equal((await c.obter({ ...registro.db.ml_accounts[1] })).fonte, 'cofre', '1 recusa: ainda não bloqueia')
  await assert.rejects(() => c.renovar({ ...registro.db.ml_accounts[1] }, recusaShopee))
  assert.equal((await c.obter({ ...registro.db.ml_accounts[1] })).fonte, 'reconectar', '2 recusas seguidas: bloqueia')
  const falhaRede = async () => { throw new Error('ECONNRESET') }
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado = 'ok'
  await assert.rejects(() => c.renovar({ ...registro.db.ml_accounts[0] }, falhaRede))
  assert.equal(registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado, 'ok', 'erro de rede não bloqueia a conta')
})

test('VERIF. 5 — piloto numa conta só: as demais contas (e o cofre delas) ficam intocadas', async () => {
  registro.db.ml_accounts.push({ id: 'cT', nickname: 'TARCISIOMORAISPEREIRA', platform: 'mercadolivre', ml_user_id: '999', active: true, empresa_id: 'e2', access_token: 'AT-T', refresh_token: 'RT-T', expires_at: '2026-12-12T10:00:00.000Z' })
  const semVersao = (l) => JSON.stringify(l.map(({ tokens_versao, ...x }) => x))
  const antes = semVersao(registro.db.ml_accounts.filter((c) => c.id !== 'cT'))
  const r = await novoCofre('duplo').migrar({ contaId: 'cT' })
  assert.equal(r.copiadas, 1)
  assert.deepEqual(registro.db.ml_account_tokens.map((l) => l.ml_account_id), ['cT'], 'só a conta piloto entrou no cofre')
  assert.equal(semVersao(registro.db.ml_accounts.filter((c) => c.id !== 'cT')), antes, 'contas da empresa principal sem nenhuma mudança')
  assert.ok(registro.db.ml_accounts.filter((c) => c.id !== 'cT').every((c) => c.tokens_versao === 0), 'nem a versão das outras mudou')
  await assert.rejects(() => novoCofre('duplo').migrar({ contaId: 'nao-existe' }), /não encontrada/)
})

// ── Bloqueios apontados na revisão dos ZIPs (ChatGPT) ─────────────────────────────────────────────────────────────
test('REVISÃO 1 — modo cofre + cofre indisponível + token na tabela: NENHUMA operação recebe o token da tabela', async () => {
  const c = novoCofre('cofre')
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora do ar (gravação)' }
  registro.falhas['ml_account_tokens.insert'] = { message: 'cofre fora do ar (gravação)' }
  const t1 = await c.obter(registro.db.ml_accounts[0])
  assert.equal(t1.access_token, null); assert.equal(t1.fonte, 'erro')
  assert.equal(await c.temToken(registro.db.ml_accounts[0]), false)
  delete registro.falhas['ml_account_tokens.upsert']; delete registro.falhas['ml_account_tokens.insert']
  registro.falhas['ml_account_tokens.select'] = { message: 'cofre fora do ar (leitura)' }
  const t2 = await novoCofre('cofre').obter(registro.db.ml_accounts[1])
  assert.equal(t2.access_token, null, 'leitura do cofre falhou: também não usa a tabela')
  delete registro.falhas['ml_account_tokens.select']
  // cofre volta: a conta migra no primeiro uso e opera normalmente
  const t3 = await novoCofre('cofre').obter({ ...registro.db.ml_accounts[0] })
  assert.equal(t3.access_token, 'AT-1'); assert.equal(t3.fonte, 'cofre')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR, 'a tabela ficou só com o marcador ANTES de liberar o token')
  assert.equal(decifrar(K, registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').access_token_cifrado, 'c1'), 'AT-1')
})

test('REVISÃO 2 — renovação com gravação pendente: NENHUM chamador recebe o token novo; depois da gravação, volta ao normal', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  await c.limparLegado()
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora do ar' }
  const fn = async () => { await espera(20); return { access_token: 'AT-NAO-ENTREGAR', refresh_token: 'RT-NAO-ENTREGAR', expires_at: '2026-12-20T00:00:00.000Z' } }
  const r = await Promise.allSettled([1, 2, 3].map(() => c.renovar({ ...registro.db.ml_accounts[0] }, fn)))
  assert.ok(r.every((x) => x.status === 'rejected' && x.reason.pendente), 'os 3 chamadores simultâneos recebem erro, nenhum recebe o token')
  assert.ok(!JSON.stringify(r.map((x) => x.reason && x.reason.message)).includes('AT-NAO-ENTREGAR'))
  const t = await c.obter(registro.db.ml_accounts[0])
  assert.equal(t.access_token, null); assert.equal(t.fonte, 'pendente')
  assert.ok(!textoDoBanco().includes('AT-NAO-ENTREGAR'), 'nem na tabela')
  delete registro.falhas['ml_account_tokens.upsert']
  await c.reprocessarPendentes()
  const ok = await c.obter(registro.db.ml_accounts[0])
  assert.equal(ok.access_token, 'AT-NAO-ENTREGAR'); assert.equal(ok.fonte, 'cofre')
})

test('REVISÃO 2b — modo duplo: se nada for persistido (cofre e tabela), o token também não é entregue e fica pendente', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('duplo')
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora' }
  registro.falhas['ml_accounts.update'] = { message: 'tabela fora' }
  await assert.rejects(() => c.renovar({ ...registro.db.ml_accounts[0] }, async () => ({ access_token: 'AT-D', refresh_token: 'RT-D', expires_at: '2026-12-20T00:00:00.000Z' })), (e) => e.pendente === true)
  delete registro.falhas['ml_account_tokens.upsert']; delete registro.falhas['ml_accounts.update']
  await c.reprocessarPendentes()
  assert.equal((await c.obter(registro.db.ml_accounts[0])).access_token, 'AT-D')
  assert.equal(registro.db.ml_accounts[0].access_token, 'AT-D', 'no duplo a tabela também recebe')
})

test('REVISÃO 2c — modo legado continua IDÊNTICO ao TMP10 original (falha de gravação não muda nada)', async () => {
  const c = novoCofre('legado')
  registro.falhas['ml_accounts.update'] = { message: 'tabela fora' }
  const r = await c.renovar({ ...registro.db.ml_accounts[0] }, async () => ({ access_token: 'AT-L', refresh_token: 'RT-L', expires_at: '2026-12-20T00:00:00.000Z' }))
  assert.equal(r, 'AT-L')
  delete registro.falhas['ml_accounts.update']
})

test('VERIF. 2c — SINAL DE VIDA: enquanto a instância que guarda o token tenta gravar, as outras NUNCA pedem reconexão; se ela cair, após 5 min pedem', async () => {
  await novoCofre('duplo').migrar()
  let relogio = Date.now()
  const a = novoCofre('cofre', { agora: () => relogio, instancia: 'A' })
  const b = novoCofre('cofre', { agora: () => relogio, instancia: 'B' })
  await a.limparLegado()
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre lento/fora (gravação)' }
  await a.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-A', refresh_token: 'RT-A', expires_at: '2026-12-20T00:00:00.000Z' })
  // 12 minutos de cofre fora do ar: A tenta a cada minuto (rotina) e B consulta a conta a cada minuto
  for (let min = 1; min <= 12; min++) {
    relogio += 60 * 1000
    await a.reprocessarPendentes()
    const t = await b.obter(registro.db.ml_accounts[0])
    assert.equal(t.fonte, 'pendente', `minuto ${min}: B só bloqueia (A está viva)`)
  }
  assert.ok(!registro.db.alertas.some((x) => x.chave === 'cofre_reconectar:c1'), 'nenhum alerta falso de reconexão')
  // A cai (para de tentar). Depois de 5 min sem sinal de vida, B pede reconexão.
  relogio += 4 * 60 * 1000
  assert.equal((await b.obter(registro.db.ml_accounts[0])).fonte, 'pendente', '4 min sem sinal: ainda espera')
  relogio += 2 * 60 * 1000
  assert.equal((await b.obter(registro.db.ml_accounts[0])).fonte, 'reconectar', '6 min sem sinal: reconectar')
  delete registro.falhas['ml_account_tokens.upsert']
})

test('VERIF. 2d — A volta depois que B marcou "reconectar": a gravação de A vale e a conta volta a operar sozinha', async () => {
  await novoCofre('duplo').migrar()
  let relogio = Date.now()
  const a = novoCofre('cofre', { agora: () => relogio, instancia: 'A' })
  const b = novoCofre('cofre', { agora: () => relogio, instancia: 'B' })
  registro.falhas['ml_account_tokens.upsert'] = { message: 'fora' }
  registro.falhas['ml_account_tokens.update'] = { message: 'fora' } // nem o sinal de vida grava
  await a.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-VOLTA', refresh_token: 'RT-VOLTA', expires_at: '2026-12-20T00:00:00.000Z' })
  delete registro.falhas['ml_account_tokens.update']
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado = 'pendente'
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado_em = new Date(relogio - 10 * 60 * 1000).toISOString()
  assert.equal((await b.obter(registro.db.ml_accounts[0])).fonte, 'reconectar')
  delete registro.falhas['ml_account_tokens.upsert']
  await a.reprocessarPendentes()
  const t = await novoCofre('cofre', { agora: () => relogio }).obter(registro.db.ml_accounts[0])
  assert.equal(t.access_token, 'AT-VOLTA'); assert.equal(t.fonte, 'cofre')
})

test('VERIF. 4 — RESTAURAÇÃO: cópia do cofre + MESMA chave recupera as conexões; outra chave não abre; impressão identifica a chave', async () => {
  await novoCofre('duplo').migrar()
  const backup = JSON.parse(JSON.stringify(registro.db.ml_account_tokens)) // "backup do banco"
  const impressaoNoBackup = backup[0].chave_versao
  registro.db.ml_account_tokens = [] // "desastre"
  registro.db.ml_account_tokens = JSON.parse(JSON.stringify(backup)) // "restauração"
  assert.equal(impressaoNoBackup, impressao(K), 'a impressão gravada diz qual chave abre o backup')
  const certo = novoCofre('cofre')
  assert.equal((await certo.obter(registro.db.ml_accounts[0])).access_token, 'AT-1')
  assert.equal((await certo.obter({ ...registro.db.ml_accounts[1] })).access_token, 'AT-2')
  const errado = criarCofreTokens({ sb, chave: CHAVE_NOVA, modo: 'cofre', log })
  const st = await errado.status()
  assert.equal(st.resumo.no_cofre_ok, 0, 'com outra chave nada abre (e nada é usado)')
  assert.notEqual(st.impressao_chave, impressaoNoBackup, 'a página mostra que a impressão não bate')
})

// ── 2ª revisão dos ZIPs (ChatGPT) ─────────────────────────────────────────────────────────────────────────────────
test('REVISÃO 4 — primeiro uso no modo cofre: se a tabela não puder ser protegida, a operação NÃO recebe o token', async () => {
  const c = novoCofre('cofre')
  registro.falhas['ml_accounts.update'] = { message: 'tabela fora' }
  const t = await c.obter({ ...registro.db.ml_accounts[0] })
  assert.equal(t.access_token, null); assert.equal(t.fonte, 'protegendo')
  delete registro.falhas['ml_accounts.update']
  const ok = await novoCofre('cofre').obter({ ...registro.db.ml_accounts[0] })
  assert.equal(ok.access_token, 'AT-1'); assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
})

test('REVISÃO 4b — primeiro uso concorrente com renovação mais nova: o token antigo da tabela NÃO sobrescreve o do cofre', async () => {
  // A leu a linha (token antigo) e, antes de A migrar, B já gravou no cofre um token renovado
  const linhaAntiga = { ...registro.db.ml_accounts[0] }
  const b = novoCofre('cofre', { instancia: 'B' })
  await b.salvarNoCofre('c1', { access_token: 'AT-NOVO-B', refresh_token: 'RT-NOVO-B', expires_at: '2026-12-20T00:00:00.000Z' })
  const a = novoCofre('cofre', { instancia: 'A' })
  const t = await a.obter(linhaAntiga)
  assert.equal(t.access_token, 'AT-NOVO-B', 'vale o do cofre (mais novo)')
  const linhaCofre = registro.db.ml_account_tokens.filter((l) => l.ml_account_id === 'c1')
  assert.equal(linhaCofre.length, 1)
  assert.equal(decifrar(K, linhaCofre[0].refresh_token_cifrado, 'c1'), 'RT-NOVO-B', 'refresh novo preservado')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
})

test('REVISÃO 5 — A renova, não consegue persistir e solta a trava; B tenta renovar: B NÃO chama o marketplace nem recebe token antigo', async () => {
  await novoCofre('duplo').migrar()
  const a = novoCofre('cofre', { instancia: 'A' })
  const b = novoCofre('cofre', { instancia: 'B' })
  await a.limparLegado()
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre não grava' }
  await assert.rejects(() => a.renovar({ ...registro.db.ml_accounts[0] }, async () => ({ access_token: 'AT-A-NOVO', refresh_token: 'RT-A-NOVO', expires_at: '2026-12-20T00:00:00.000Z' })), (e) => e.pendente)
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1')
  assert.equal(linha.renovacao_ate, null, 'A soltou a trava'); assert.equal(linha.estado, 'pendente')
  let chamadasB = 0
  const recebido = await b.renovar({ ...registro.db.ml_accounts[0] }, async (atual) => { chamadasB++; return { access_token: 'X', refresh_token: atual.refresh_token } }).catch((e) => e)
  assert.equal(chamadasB, 0, 'B não chamou o marketplace (o refresh_token antigo nunca é usado)')
  assert.ok(recebido instanceof Error && recebido.pendente)
  const tb = await b.obter(registro.db.ml_accounts[0])
  assert.equal(tb.access_token, null, 'B também não recebe o token antigo')
  assert.notEqual(tb.access_token, 'AT-1')
  // A (dona do token) tenta de novo pela renovação: só persiste, sem chamar o marketplace
  delete registro.falhas['ml_account_tokens.upsert']
  let chamadasA = 0
  const ra = await a.renovar({ ...registro.db.ml_accounts[0] }, async () => { chamadasA++; return {} })
  assert.equal(chamadasA, 0); assert.equal(ra, 'AT-A-NOVO')
  assert.equal((await b.obter({ ...registro.db.ml_accounts[0] })).access_token, 'AT-A-NOVO')
})

// ── 3ª revisão (ChatGPT) — evidências por cenário ────────────────────────────────────────────────────────────────
test('REV3-1a — renovar(): conta PENDENTE (outra instância) com token válido e forcado:false NÃO devolve token', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  await c.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-VALIDO', refresh_token: 'RT-VALIDO', expires_at: new Date(Date.now() + 3600e3).toISOString() })
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado = 'pendente'
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado_em = new Date().toISOString()
  let chamadas = 0
  const r = await novoCofre('cofre', { instancia: 'B' }).renovar({ ...registro.db.ml_accounts[0] }, async () => { chamadas++; return {} }, { forcado: false }).catch((e) => e)
  assert.ok(r instanceof Error && r.pendente, 'recusou'); assert.equal(chamadas, 0)
})

test('REV3-1b — renovar(): conta RECONECTAR com token válido (forcado:false e forcado:true) NÃO devolve token', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  await c.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-VALIDO', refresh_token: 'RT-VALIDO', expires_at: new Date(Date.now() + 3600e3).toISOString() })
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado = 'reconectar'
  for (const forcado of [false, true]) {
    const r = await novoCofre('cofre').renovar({ ...registro.db.ml_accounts[0] }, async () => ({}), { forcado }).catch((e) => e)
    assert.ok(r instanceof Error && r.reconectar, `forcado=${forcado}`)
  }
})

test('REV3-1c — ESPERA por outra instância: se a outra deixar a conta PENDENTE, quem espera NÃO recebe token', async () => {
  await novoCofre('duplo').migrar()
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1')
  linha.renovacao_ate = new Date(Date.now() + 25000).toISOString(); linha.renovacao_dono = 'A'
  let leituras = 0
  registro.ganchos = { 'ml_account_tokens.select': () => { if (++leituras === 3) { linha.estado = 'pendente'; linha.estado_em = new Date().toISOString(); linha.atualizado_em = new Date().toISOString() } } }
  const r = await novoCofre('cofre', { instancia: 'B' }).renovar({ ...registro.db.ml_accounts[0] }, async () => ({ access_token: 'NUNCA' })).catch((e) => e)
  registro.ganchos = null
  assert.ok(r instanceof Error && r.pendente, 'recusou durante a espera')
})

test('REV3-2a — gravar(): cofre grava, mas a tabela continua com credencial real → conta BLOQUEADA; depois protege e libera', async () => {
  await novoCofre('duplo').migrar() // tabela ainda com token real (antes da limpeza)
  const c = novoCofre('cofre')
  registro.falhas['ml_accounts.update'] = { message: 'tabela fora' }
  const r = await c.renovar({ ...registro.db.ml_accounts[0] }, async () => ({ access_token: 'AT-R2', refresh_token: 'RT-R2', expires_at: '2026-12-20T00:00:00.000Z' })).catch((e) => e)
  assert.ok(r instanceof Error && r.pendente, 'renovação NÃO entrega o token')
  assert.equal(registro.db.ml_accounts[0].access_token, 'AT-1', '(a tabela ficou com a credencial antiga)')
  const t = await c.obter({ ...registro.db.ml_accounts[0] })
  assert.equal(t.access_token, null); assert.equal(t.fonte, 'protegendo')
  assert.equal((await c.status()).resumo.linhas_aguardando_protecao, 1)
  delete registro.falhas['ml_accounts.update']
  const rp = await c.reprocessarPendentes()
  assert.equal(rp.linhas_protegidas, 1)
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR); assert.equal(registro.db.ml_accounts[0].refresh_token, MARCADOR)
  assert.equal((await c.obter({ ...registro.db.ml_accounts[0] })).access_token, 'AT-R2', 'liberada só depois de protegida')
})

test('REV3-2b — descarregarPendente(): cofre volta mas a tabela não → continua BLOQUEADA até proteger', async () => {
  await novoCofre('duplo').migrar()
  const c = novoCofre('cofre')
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora' }
  await c.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-P2', refresh_token: 'RT-P2', expires_at: '2026-12-20T00:00:00.000Z' })
  delete registro.falhas['ml_account_tokens.upsert']
  registro.falhas['ml_accounts.update'] = { message: 'tabela fora' }
  await c.reprocessarPendentes()
  const t = await c.obter({ ...registro.db.ml_accounts[0] })
  assert.equal(t.access_token, null, 'token no cofre, mas tabela exposta → bloqueada')
  delete registro.falhas['ml_accounts.update']
  await c.reprocessarPendentes()
  assert.equal((await c.obter({ ...registro.db.ml_accounts[0] })).access_token, 'AT-P2')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
})

test('REV3-3a — REFRESH real isolado na tabela (access vazio) também é protegido antes de liberar', async () => {
  registro.db.ml_accounts[0].access_token = null // só o refresh_token real ficou na linha
  await novoCofre('cofre').salvarNoCofre('c1', { access_token: 'AT-COFRE', refresh_token: 'RT-COFRE', expires_at: '2026-12-20T00:00:00.000Z' })
  const t = await novoCofre('cofre').obter({ ...registro.db.ml_accounts[0] })
  assert.equal(t.access_token, 'AT-COFRE')
  assert.equal(registro.db.ml_accounts[0].refresh_token, MARCADOR, 'refresh real isolado virou marcador')
})

test('REV3-3b — proteção por VERSÃO atômica: se a linha muda entre a leitura e a gravação, não sobrescreve às cegas; relê e confere', async () => {
  await novoCofre('duplo').migrar()
  let primeira = true
  registro.ganchos = { 'ml_accounts.update': (q) => {
    // outra instância grava o marcador "no meio" (versão sobe) — a 1ª tentativa NÃO pode casar com a versão antiga
    if (primeira && q.payload && q.payload.access_token === MARCADOR) { primeira = false; const l = registro.db.ml_accounts[0]; l.access_token = MARCADOR; l.refresh_token = MARCADOR; l.tokens_versao++ }
  } }
  const antes = registro.ops.length
  const t = await novoCofre('cofre').obter({ ...registro.db.ml_accounts[0] })
  registro.ganchos = null
  assert.equal(t.access_token, 'AT-1')
  const filtros = registro.ops.slice(antes).filter((o) => o.tabela === 'ml_accounts' && o.acao === 'update').map((o) => o.filtros)
  assert.ok(filtros.length >= 1 && filtros.every((f) => f.some(([m, col]) => m === 'eq' && col === 'tokens_versao')), 'toda proteção usa a versão')
  assert.ok(!/AT-1|RT-1/.test(JSON.stringify(filtros)), 'nenhum token em filtro')
})

test('REV3-4 — PRIMEIRA renovação, cofre sem linha, DUAS instâncias ao mesmo tempo: só UMA chama o marketplace', async () => {
  // modo duplo e modo cofre, contas ainda sem linha no cofre
  for (const modo of ['duplo', 'cofre']) {
    registro.db.ml_account_tokens = []
    registro.db.ml_accounts[0].access_token = 'AT-1'; registro.db.ml_accounts[0].refresh_token = 'RT-1'
    let chamadas = 0
    const fn = async (atual) => { chamadas++; assert.equal(atual.refresh_token, 'RT-1'); await espera(40); return { access_token: 'AT-1a', refresh_token: 'RT-1a', expires_at: '2026-12-20T00:00:00.000Z' } }
    const a = novoCofre(modo, { instancia: 'A' }), b = novoCofre(modo, { instancia: 'B' })
    const r = await Promise.all([a.renovar({ ...registro.db.ml_accounts[0] }, fn), b.renovar({ ...registro.db.ml_accounts[0] }, fn)])
    assert.equal(chamadas, 1, `${modo}: uma chamada só`)
    assert.deepEqual(r, ['AT-1a', 'AT-1a'])
    assert.equal(registro.db.ml_account_tokens.filter((l) => l.ml_account_id === 'c1').length, 1, 'uma linha no cofre')
  }
})

// ── Revisão consolidada (auditoria geral) ─────────────────────────────────────────────────────────────────────────
test('CONS-1 — troca de chave PRESERVA o estado: conta reconectar/pendente continua bloqueada depois de recifrar', async () => {
  await novoCofre('duplo').migrar()
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado = 'reconectar'
  const pend = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c2'); pend.estado = 'pendente'; pend.estado_em = new Date(Date.now() - 60e3).toISOString()
  const transicao = criarCofreTokens({ sb, chave: CHAVE_NOVA, chaveAnterior: CHAVE, modo: 'cofre', log })
  const r = await transicao.recifrar()
  assert.equal(r.recifradas, 2)
  assert.equal(registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1').estado, 'reconectar')
  assert.equal(registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c2').estado, 'pendente')
  const soNova = criarCofreTokens({ sb, chave: CHAVE_NOVA, modo: 'cofre', log })
  assert.equal((await soNova.obter({ ...registro.db.ml_accounts[0] })).access_token, null, 'reconectar continua sem token')
  let chamadas = 0
  await assert.rejects(() => soNova.renovar({ ...registro.db.ml_accounts[1] }, async () => { chamadas++; return {} }))
  assert.equal(chamadas, 0, 'pendente continua sem chamar o marketplace com refresh velho')
})

test('CONS-2 — troca de chave NÃO sobrescreve renovação feita no meio (comparação de atualizado_em)', async () => {
  await novoCofre('duplo').migrar()
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1')
  const novaRenovacao = cifrar(K, 'AT-RENOVADO-NO-MEIO', 'c1')
  let primeira = true
  registro.ganchos = { 'ml_account_tokens.update': (q) => {
    if (primeira && q.payload && q.payload.chave_versao) { primeira = false; linha.access_token_cifrado = novaRenovacao; linha.atualizado_em = new Date(Date.now() + 1000).toISOString() }
  } }
  const transicao = criarCofreTokens({ sb, chave: CHAVE_NOVA, chaveAnterior: CHAVE, modo: 'cofre', log })
  const r = await transicao.recifrar()
  registro.ganchos = null
  assert.ok(r.mudou_no_meio >= 1)
  assert.equal(linha.access_token_cifrado, novaRenovacao, 'a renovação do meio ficou intacta')
  const r2 = await transicao.recifrar()
  assert.equal((await criarCofreTokens({ sb, chave: CHAVE_NOVA, modo: 'cofre', log }).obter({ ...registro.db.ml_accounts[0] })).access_token, 'AT-RENOVADO-NO-MEIO', 'na 2ª rodada recifrou o token NOVO')
  assert.equal(r2.falhas.length, 0)
})

test('CONS-3 — migrar NUNCA sobrescreve o cofre (renovação mais nova ou conta pendente): só relata divergência', async () => {
  await novoCofre('duplo').salvarNoCofre('c1', { access_token: 'AT-MAIS-NOVO', refresh_token: 'RT-MAIS-NOVO', expires_at: '2026-12-20T00:00:00.000Z' })
  const linha = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c1'); linha.estado = 'pendente'; linha.estado_em = new Date().toISOString()
  const r = await novoCofre('duplo').migrar()
  assert.equal(r.ja_no_cofre, 1); assert.equal(r.divergentes.length, 1); assert.equal(r.divergentes[0].estado_no_cofre, 'pendente')
  assert.equal(decifrar(K, linha.refresh_token_cifrado, 'c1'), 'RT-MAIS-NOVO', 'cofre intacto')
  assert.equal(linha.estado, 'pendente', 'pendência não foi "ressuscitada" para ok')
})

test('CONS-4 — restaurar-legado: não leva token VELHO (pendente/reconectar) para a tabela e não sobrescreve mudança no meio', async () => {
  await novoCofre('duplo').migrar()
  registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c2').estado = 'reconectar'
  registro.db.ml_accounts[0].access_token = 'AT-TABELA-MUDOU'; registro.db.ml_accounts[0].tokens_versao = 5
  let primeira = true
  registro.ganchos = { 'ml_accounts.update': (q) => { if (primeira && q.payload && q.payload.access_token === 'AT-1') { primeira = false; registro.db.ml_accounts[0].tokens_versao = 6 } } }
  const r = await novoCofre('duplo').restaurarLegado()
  registro.ganchos = null
  assert.deepEqual(r.bloqueadas, [{ conta: 'SHOPEE', estado: 'reconectar' }])
  assert.equal(r.restauradas, 0); assert.equal(r.falhas.length, 1)
  assert.equal(registro.db.ml_accounts[0].access_token, 'AT-TABELA-MUDOU', 'mudança concorrente preservada')
})

test('CONS-5 — RECONCILIAÇÃO depois de REINICIAR (sem memória): protege a tabela e transforma pendência perdida em reconectar', async () => {
  await novoCofre('duplo').migrar() // tabela ainda com tokens reais, cofre com os mesmos
  let relogio = Date.now()
  // a instância antiga deixou a conta c2 pendente e "morreu" há 10 min
  const p = registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c2'); p.estado = 'pendente'; p.estado_em = new Date(relogio - 10 * 60e3).toISOString()
  const novaInstancia = novoCofre('cofre', { agora: () => relogio, instancia: 'reiniciada' })
  const r = await novaInstancia.reconciliar()
  assert.equal(r.linhas_protegidas, 2, 'as 2 linhas com credencial real viraram marcador sem ninguém usar a conta')
  assert.ok(registro.db.ml_accounts.every((c) => !/^(AT|RT)-/.test(String(c.access_token)) && !/^(AT|RT)-/.test(String(c.refresh_token))))
  assert.equal(r.pendencias_perdidas, 1); assert.equal(p.estado, 'reconectar')
  assert.ok(registro.db.alertas.some((a) => a.chave === 'cofre_reconectar:c2'))
  const r2 = await novaInstancia.reconciliar()
  assert.equal(r2.linhas_protegidas, 0); assert.equal(r2.pendencias_perdidas, 0, 'idempotente: 2ª rodada não faz nada de novo')
})

test('CONS-6 — reconciliação NÃO marca reconectar a pendência DESTA instância (ela ainda guarda o token)', async () => {
  await novoCofre('duplo').migrar()
  let relogio = Date.now()
  const a = novoCofre('cofre', { agora: () => relogio })
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora' }
  await a.gravar({ ...registro.db.ml_accounts[0] }, { access_token: 'AT-GUARDADO', refresh_token: 'RT-GUARDADO', expires_at: '2026-12-20T00:00:00.000Z' })
  relogio += 10 * 60e3
  registro.falhas['ml_account_tokens.update'] = { message: 'sinal de vida também falha' }
  const r = await a.reconciliar()
  delete registro.falhas['ml_account_tokens.update']; delete registro.falhas['ml_account_tokens.upsert']
  assert.equal(r.pendencias_perdidas, 0)
  await a.reconciliar()
  assert.equal((await a.obter({ ...registro.db.ml_accounts[0] })).access_token, 'AT-GUARDADO', 'o token guardado foi gravado e liberado')
})

test('CONS-7 — modo legado: reconciliação não faz NADA (nenhuma leitura/escrita extra)', async () => {
  const antes = registro.ops.length
  const r = await novoCofre('legado').reconciliar()
  assert.equal(r.linhas_protegidas, 0); assert.equal(registro.ops.length, antes)
})
