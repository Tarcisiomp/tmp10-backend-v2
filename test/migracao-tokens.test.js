// ETAPA 0.10 — Migração dos tokens para o cofre, conta por conta. Banco em memória (helpers): nada acessa a internet,
// o Supabase real nem os marketplaces. Contas iguais à situação de 12/12/2026 (tokens FALSOS):
//   empresa e1 (TMP10): ADAO, RIBEIRAO, TMPVENDAS (ML) + SHOPEE TMP10 com credencial; 3 Shopee sem credencial.
//   empresa e2 (Tarcisio): TARCISIOMORAISPEREIRA (ML) — a conta piloto.
const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { registro } = require('./helpers')
const { createClient } = require('@supabase/supabase-js') // simulado pelos helpers
const { criarCofreTokens, cifrar, decifrar, lerChave, impressao } = require('../src/seguranca/cofreTokens')
const { criarMigracaoTokens, limpar } = require('../src/seguranca/migracaoTokens')

const CHAVE = 'd'.repeat(64)
const K = lerChave(CHAVE)
const sb = createClient()
const logs = []
const log = (m) => logs.push(m)
const PILOTO = { contaId: 'cT', empresaId: 'e2', apelido: 'TARCISIOMORAISPEREIRA' }
const TOKENS = ['AT-T', 'RT-T', 'AT-1', 'RT-1', 'AT-3', 'RT-3', 'AT-4', 'RT-4', 'AT-5', 'RT-5']

function montar({ modo = 'duplo', escopo = 'cT', exigir = true, cifrarFn } = {}) {
  const cofre = criarCofreTokens({ sb, chave: CHAVE, modo, log, esperaMs: 2, escopo, exigirMigracaoConfirmada: exigir })
  const migracao = criarMigracaoTokens({ sb, cofre, log, esperaMs: 1, cifrarFn, instancia: 'teste-A' })
  return { cofre, migracao }
}
const conta = (id) => registro.db.ml_accounts.find((c) => c.id === id)
const linhaCofre = (id) => registro.db.ml_account_tokens.find((l) => l.ml_account_id === id)
const estado = (id) => (registro.db.ml_token_migracoes || []).find((l) => l.ml_account_id === id)
const eventos = (id) => registro.db.ml_token_migracao_eventos.filter((e) => e.ml_account_id === id).map((e) => `${e.evento}:${e.resultado}`)
const fotoOutras = () => JSON.stringify(registro.db.ml_accounts.filter((c) => c.id !== 'cT').map(({ tokens_versao, ...c }) => ({ ...c, v: tokens_versao || 0 })))
const escritasNoCofre = () => registro.ops.filter((o) => o.tabela === 'ml_account_tokens' && ['insert', 'update', 'upsert', 'delete'].includes(o.acao)).length
function semToken(obj, rotulo) {
  const txt = JSON.stringify(obj)
  for (const t of TOKENS) assert.ok(!txt.includes(`"${t}"`) && !txt.includes(`${t} `) && !new RegExp(`${t}(?![0-9A-Za-z-])`).test(txt), `${rotulo}: não pode conter ${t}`)
}

beforeEach(() => {
  logs.length = 0
  registro.falhas = {}
  registro.ganchos = {}
  registro.ops = []
  registro.unicos = { ml_token_migracoes: [['ml_account_id']] }
  const exp = new Date(Date.now() + 5 * 3600 * 1000).toISOString()
  registro.db.empresas = [{ id: 'e1', nome_empresa: 'TMP10' }, { id: 'e2', nome_empresa: 'Tarcisio' }]
  registro.db.ml_accounts = [
    { id: 'c1', nickname: 'ADAO MATERIAIS', platform: 'mercadolivre', ml_user_id: '111', active: true, empresa_id: 'e1', access_token: 'AT-1', refresh_token: 'RT-1', expires_at: exp },
    { id: 'c3', nickname: 'RIBEIRAO SHOP', platform: 'mercadolivre', ml_user_id: '333', active: true, empresa_id: 'e1', access_token: 'AT-3', refresh_token: 'RT-3', expires_at: exp },
    { id: 'c4', nickname: 'TMPVENDAS', platform: 'mercadolivre', ml_user_id: '444', active: true, empresa_id: 'e1', access_token: 'AT-4', refresh_token: 'RT-4', expires_at: exp },
    { id: 'c5', nickname: 'SHOPEE TMP10', platform: 'shopee', ml_user_id: '555', active: true, empresa_id: 'e1', access_token: 'AT-5', refresh_token: 'RT-5', expires_at: exp },
    { id: 's1', nickname: 'SHOPEE TESTE 1', platform: 'shopee', ml_user_id: '901', active: true, empresa_id: 'e1', access_token: null, refresh_token: null, expires_at: null },
    { id: 's2', nickname: 'SHOPEE TESTE 2', platform: 'shopee', ml_user_id: '902', active: true, empresa_id: 'e1', access_token: null, refresh_token: null, expires_at: null },
    { id: 's3', nickname: 'SHOPEE TESTE 3', platform: 'shopee', ml_user_id: '903', active: false, empresa_id: 'e1', access_token: null, refresh_token: null, expires_at: null },
    { id: 'cT', nickname: 'TARCISIOMORAISPEREIRA', platform: 'mercadolivre', ml_user_id: '999', active: true, empresa_id: 'e2', access_token: 'AT-T', refresh_token: 'RT-T', expires_at: exp }
  ]
  registro.db.ml_account_tokens = []
  registro.db.ml_token_migracoes = []
  registro.db.ml_token_migracao_eventos = []
  registro.db.alertas = []
})

// ── Achado que motivou o escopo ───────────────────────────────────────────────────────────────────────────────────
test('ACHADO: sem escopo (Etapa 0), ligar o modo duplo faz a 1ª renovação de QUALQUER conta entrar no cofre sozinha', async () => {
  const antigo = criarCofreTokens({ sb, chave: CHAVE, modo: 'duplo', log, esperaMs: 2 }) // como a Etapa 0 era
  await antigo.renovar(conta('c1'), async () => ({ access_token: 'AT-1b', refresh_token: 'RT-1b', expires_at: new Date(Date.now() + 6 * 3600e3).toISOString() }))
  assert.ok(linhaCofre('c1'), 'Etapa 0: conta operacional da TMP10 entrou no cofre sem autorização')
})

test('ESCOPO VAZIO no modo duplo: nenhuma conta toca o cofre (lê, grava e RENOVA só na tabela, como no legado)', async () => {
  const { cofre } = montar({ escopo: '' })
  for (const id of ['c1', 'c5', 'cT']) assert.equal((await cofre.obter(conta(id))).fonte, 'legado')
  let recebido = null
  const tk = await cofre.renovar(conta('c1'), async (atual) => { recebido = atual.refresh_token; return { access_token: 'AT-1b', refresh_token: 'RT-1b', expires_at: new Date(Date.now() + 6 * 3600e3).toISOString() } })
  assert.equal(recebido, 'RT-1'); assert.equal(tk, 'AT-1b')
  assert.equal(conta('c1').access_token, 'AT-1b', 'token novo na tabela')
  await cofre.gravar(conta('c5'), { access_token: 'AT-5b', refresh_token: 'RT-5b', expires_at: null })
  assert.equal(conta('c5').access_token, 'AT-5b')
  assert.equal(registro.db.ml_account_tokens.length, 0, 'cofre continua vazio')
  assert.deepEqual(await cofre.migrar(), { copiadas: 0, conferidas: 0, ja_no_cofre: 0, sem_token: 0, divergentes: [], falhas: [], fora_do_escopo: 8 }, 'a rota antiga também respeita o escopo')
})

test('MODO LEGADO: nada muda (escopo ignorado) e a migração é recusada sem gravar no cofre nem nas contas', async () => {
  const { cofre, migracao } = montar({ modo: 'legado', escopo: 'cT' })
  const foto = () => JSON.stringify(registro.db.ml_accounts.map(({ tokens_versao, ...c }) => c))
  const antes = foto()
  assert.equal((await cofre.obter(conta('cT'))).fonte, 'legado')
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'recusada')
  assert.ok(r.pre_verificacao.reprovadas.includes('V01'))
  assert.equal(registro.db.ml_account_tokens.length, 0)
  assert.equal(foto(), antes)
  assert.ok(registro.db.ml_accounts.every((c) => (c.tokens_versao || 0) === 0), 'nenhuma versão de token mudou')
  assert.equal(registro.db.ml_token_migracoes.length, 0)
})

test('CONFIGURAÇÃO: modo cofre com lista parcial e escopo inválido = falha fechada; vazio no cofre = todas; legado só avisa', () => {
  assert.equal(montar({ modo: 'cofre', escopo: 'cT' }).cofre.bloqueado(), true)
  assert.equal(montar({ modo: 'cofre', escopo: '' }).cofre.bloqueado(), false)
  assert.equal(montar({ modo: 'cofre', escopo: 'todas' }).cofre.bloqueado(), false)
  assert.equal(montar({ modo: 'duplo', escopo: 'cT, TARCISIO MORAIS' }).cofre.bloqueado(), false, 'espaço separa itens')
  assert.equal(montar({ modo: 'duplo', escopo: "cT;'; drop table" }).cofre.bloqueado(), true)
  assert.equal(montar({ modo: 'legado', escopo: "cT;'; drop table" }).cofre.bloqueado(), false)
  assert.ok(logs.some((l) => /TOKENS_CONTAS_COFRE inválida/.test(l)))
})

// ── Plano ────────────────────────────────────────────────────────────────────────────────────────────────────────
test('PLANO: conta piloto primeiro, depois a TMP10 (ML antes de Shopee); Shopee sem credencial fica de fora; sem token', async () => {
  const { migracao } = montar()
  const p = await migracao.plano()
  assert.deepEqual(p.ordem_sugerida.map((x) => x.apelido), ['TARCISIOMORAISPEREIRA', 'ADAO MATERIAIS', 'RIBEIRAO SHOP', 'TMPVENDAS', 'SHOPEE TMP10'])
  assert.deepEqual(p.nao_migrar.map((x) => x.apelido).sort(), ['SHOPEE TESTE 1', 'SHOPEE TESTE 2', 'SHOPEE TESTE 3'])
  assert.equal(p.piloto.outras_contas_com_credencial_na_mesma_empresa, 0, 'piloto isolado')
  assert.deepEqual(p.totais, { contas: 8, com_credencial_completa: 5, credencial_incompleta: 0, sem_credencial: 3, migradas: 0 })
  const tmp10 = p.por_empresa.find((g) => g.empresa_id === 'e1')
  assert.equal(tmp10.mercadolivre.length, 3); assert.equal(tmp10.shopee.length, 4)
  semToken(p, 'plano')
})

// ── D1. Migração bem-sucedida ────────────────────────────────────────────────────────────────────────────────────
test('D1 MIGRAÇÃO BEM-SUCEDIDA da conta piloto: cifra, confere, lê pelo obter() oficial; as outras contas ficam intocadas', async () => {
  const { cofre, migracao } = montar()
  const antesOutras = fotoOutras()
  const pre = await migracao.preVerificar(PILOTO)
  assert.equal(pre.apta, true, JSON.stringify(pre.reprovadas))
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'migrada', JSON.stringify(r))
  assert.equal(r.acao_no_cofre, 'inserida')
  assert.equal(r.leitura_oficial.fonte, 'cofre')
  for (const ch of ['existe', 'decifra', 'access_igual', 'refresh_igual', 'expires_igual', 'chave_atual', 'aad_vinculado']) assert.equal(r.conferencia[ch], true, ch)
  const l = linhaCofre('cT')
  assert.ok(!JSON.stringify(l).includes('AT-T') && !JSON.stringify(l).includes('RT-T'), 'no cofre o token fica cifrado')
  assert.equal(decifrar(K, l.refresh_token_cifrado, 'cT'), 'RT-T')
  assert.equal(l.chave_versao, impressao(K))
  assert.equal(estado('cT').situacao, 'migrada'); assert.equal(estado('cT').empresa_id, 'e2')
  assert.deepEqual(eventos('cT'), ['inicio:info', 'concluida:ok'])
  const t = await cofre.obter(conta('cT'))
  assert.equal(t.fonte, 'cofre'); assert.equal(t.access_token, 'AT-T')
  assert.equal(conta('cT').access_token, 'AT-T', 'modo duplo: a tabela continua com o token (voltar é seguro)')
  // isolamento: nada das outras contas mudou e nenhuma delas tem linha no cofre
  assert.equal(fotoOutras(), antesOutras)
  assert.deepEqual(registro.db.ml_account_tokens.map((x) => x.ml_account_id), ['cT'])
  for (const id of ['c1', 'c3', 'c4', 'c5']) assert.equal((await cofre.obter(conta(id))).fonte, 'legado', id)
  const pos = await migracao.posVerificar(PILOTO)
  assert.equal(pos.ok, true, JSON.stringify(pos.verificacoes.filter((x) => !x.ok)))
  assert.equal(pos.informativo.contas_de_outras_empresas_ja_migradas, 0)
  semToken([r, pre, pos, registro.db.ml_token_migracoes, registro.db.ml_token_migracao_eventos, await migracao.historico('cT'), await cofre.status()], 'saídas e auditoria')
})

// ── D2. Falha durante a gravação ─────────────────────────────────────────────────────────────────────────────────
test('D2 FALHA NA GRAVAÇÃO do cofre: situação "falhou", conta continua lendo da tabela; nova tentativa depois conclui', async () => {
  const { cofre, migracao } = montar()
  registro.falhas['ml_account_tokens.insert'] = { message: 'falha simulada de rede' }
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'falhou'); assert.equal(r.etapa, 'gravacao'); assert.equal(r.conta_continua_lendo_da_tabela, true)
  assert.equal(estado('cT').situacao, 'falhou'); assert.equal(estado('cT').trava_dono, null, 'trava liberada')
  assert.equal(registro.db.ml_account_tokens.length, 0)
  const t = await cofre.obter(conta('cT'))
  assert.equal(t.fonte, 'legado'); assert.equal(t.access_token, 'AT-T', 'a conexão não caiu')
  assert.deepEqual(eventos('cT'), ['inicio:info', 'falha:falha'])
  delete registro.falhas['ml_account_tokens.insert']
  const r2 = await migracao.migrarConta(PILOTO)
  assert.equal(r2.resultado, 'migrada'); assert.equal(estado('cT').tentativas, 2)
})

// ── D3. Falha de criptografia ────────────────────────────────────────────────────────────────────────────────────
test('D3 FALHA DE CRIPTOGRAFIA: nada é gravado no cofre (cifra ANTES de gravar); pacote inválido também é recusado', async () => {
  for (const cifrarFn of [() => { throw new Error('erro simulado no AES') }, () => 'texto-sem-cifra']) {
    registro.db.ml_token_migracoes = []; registro.ops = []
    const { cofre, migracao } = montar({ cifrarFn })
    const r = await migracao.migrarConta(PILOTO)
    assert.equal(r.resultado, 'falhou'); assert.equal(r.etapa, 'criptografia')
    assert.equal(escritasNoCofre(), 0, 'nenhuma escrita no cofre')
    assert.equal((await cofre.obter(conta('cT'))).fonte, 'legado')
  }
})

// ── D4. Token incompleto e D5. conta sem credenciais ────────────────────────────────────────────────────────────
test('D4 TOKEN INCOMPLETO (só access, só refresh ou marcador): pré-verificação recusa, nada é gravado', async () => {
  for (const [a, r, falha] of [['AT-T', null, 'V11'], [null, 'RT-T', 'V10'], ['[protegido-no-cofre]', 'RT-T', 'V10']]) {
    Object.assign(conta('cT'), { access_token: a, refresh_token: r })
    const { migracao } = montar()
    const res = await migracao.migrarConta(PILOTO)
    assert.equal(res.resultado, 'recusada'); assert.ok(res.pre_verificacao.reprovadas.includes(falha), `${a}/${r}`)
    assert.equal(registro.db.ml_account_tokens.length, 0); assert.equal(registro.db.ml_token_migracoes.length, 0)
  }
})

test('D4b TOKEN INCOMPLETO no MEIO da migração (credencial some entre a pré-verificação e a gravação): falha segura', async () => {
  const { migracao } = montar()
  let n = 0
  registro.ganchos['ml_token_migracao_eventos.insert'] = () => { if (++n === 1) conta('cT').refresh_token = null }
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'falhou'); assert.equal(r.etapa, 'credencial')
  assert.equal(registro.db.ml_account_tokens.length, 0)
})

test('D5 CONTA SEM CREDENCIAIS (Shopee de teste): recusada mesmo estando no escopo; nada é gravado', async () => {
  const { migracao } = montar({ escopo: 's1' })
  const r = await migracao.migrarConta({ contaId: 's1', empresaId: 'e1', apelido: 'SHOPEE TESTE 1' })
  assert.equal(r.resultado, 'recusada')
  assert.ok(r.pre_verificacao.reprovadas.includes('V10') && r.pre_verificacao.reprovadas.includes('V11'))
  assert.equal(registro.db.ml_account_tokens.length, 0)
})

// ── D6. Reexecução / idempotência / duplicidade ──────────────────────────────────────────────────────────────────
test('D6 REEXECUÇÃO: conta já migrada só é CONFERIDA (nenhuma gravação no cofre); chamadas simultâneas = 1 execução', async () => {
  const { migracao } = montar()
  const [a, b] = await Promise.all([migracao.migrarConta(PILOTO), migracao.migrarConta(PILOTO)])
  assert.equal(a.resultado, 'migrada'); assert.equal(b, a, 'a segunda chamada simultânea recebe o MESMO resultado')
  assert.equal(registro.db.ml_account_tokens.length, 1); assert.equal(registro.db.ml_token_migracoes.length, 1)
  registro.ops = []
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'ja_migrada'); assert.equal(r.gravacoes_no_cofre, 0)
  assert.equal(escritasNoCofre(), 0)
  assert.equal(r.pos_verificacao.ok, true)
  assert.ok(eventos('cT').includes('reexecucao:ok'))
})

test('D6b DUPLICIDADE entre instâncias: migração em andamento em OUTRA instância → recusada; trava vencida → continua', async () => {
  const { migracao } = montar()
  registro.db.ml_token_migracoes.push({ ml_account_id: 'cT', empresa_id: 'e2', plataforma: 'mercadolivre', apelido: 'TARCISIOMORAISPEREIRA', situacao: 'em_andamento', tentativas: 1,
    trava_ate: new Date(Date.now() + 60e3).toISOString(), trava_dono: 'outra-instancia' })
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'recusada'); assert.ok(r.pre_verificacao.reprovadas.includes('V15'))
  assert.equal(registro.db.ml_account_tokens.length, 0)
  estado('cT').trava_ate = new Date(Date.now() - 1000).toISOString(); estado('cT').situacao = 'falhou' // a outra caiu
  assert.equal((await migracao.migrarConta(PILOTO)).resultado, 'migrada')
})

test('D6e BACKEND REINICIOU no meio da migração (registro preso em "em_andamento"): conta segue na tabela; depois de a trava vencer, retoma', async () => {
  const { cofre, migracao } = montar()
  registro.db.ml_token_migracoes.push({ ml_account_id: 'cT', empresa_id: 'e2', plataforma: 'mercadolivre', apelido: 'TARCISIOMORAISPEREIRA', situacao: 'em_andamento', tentativas: 1,
    trava_ate: new Date(Date.now() + 60e3).toISOString(), trava_dono: 'instancia-que-caiu' })
  assert.equal((await cofre.obter(conta('cT'))).fonte, 'legado', 'em andamento não é migrada: a tabela vale')
  assert.equal((await migracao.migrarConta(PILOTO)).resultado, 'recusada', 'trava ainda válida')
  estado('cT').trava_ate = new Date(Date.now() - 1000).toISOString()
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'migrada'); assert.equal(estado('cT').tentativas, 2)
})

test('D6c DUPLICIDADE: usuário/loja repetido em outra linha (outra empresa) → recusada (V12)', async () => {
  registro.db.ml_accounts.push({ id: 'cX', nickname: 'COPIA', platform: 'mercadolivre', ml_user_id: '999', active: true, empresa_id: 'e1', access_token: 'AT-X', refresh_token: 'RT-X' })
  const r = await montar().migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'recusada'); assert.ok(r.pre_verificacao.reprovadas.includes('V12'))
})

test('D6d RENOVAÇÃO NO MEIO da migração: a migração percebe a versão nova, confere de novo e migra o token MAIS NOVO', async () => {
  const { cofre, migracao } = montar()
  let feito = false
  registro.ganchos['ml_accounts.select'] = (q) => {
    // 1ª leitura da conta piloto DEPOIS da gravação no cofre → simula uma renovação (modo duplo grava nos dois lugares)
    if (!feito && linhaCofre('cT') && q.filtros.some((f) => f[0] === 'eq' && f[1] === 'id' && f[2] === 'cT')) {
      feito = true
      const c = conta('cT'); c.access_token = 'AT-T2'; c.refresh_token = 'RT-T2'; c.tokens_versao = (c.tokens_versao || 0) + 1
      Object.assign(linhaCofre('cT'), { access_token_cifrado: cifrar(K, 'AT-T2', 'cT'), refresh_token_cifrado: cifrar(K, 'RT-T2', 'cT'), atualizado_em: new Date().toISOString() })
    }
  }
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'migrada', JSON.stringify(r)); assert.ok(r.tentativas >= 2)
  assert.equal((await cofre.obter(conta('cT'))).access_token, 'AT-T2', 'o token mais novo vale')
})

// ── D7. Falha na conferência de integridade ──────────────────────────────────────────────────────────────────────
test('D7 FALHA NA CONFERÊNCIA DE INTEGRIDADE (refresh diferente / pacote de outra conta): não vira "migrada", segue na tabela', async () => {
  const casos = [
    ['refresh trocado', (k, texto, id) => cifrar(k, texto === 'RT-T' ? 'RT-ERRADO' : texto, id), 'refresh_igual'],
    ['pacote preso a OUTRA conta', (k, texto) => cifrar(k, texto, 'c1'), 'decifra']
  ]
  for (const [nome, cifrarFn, campo] of casos) {
    registro.db.ml_account_tokens = []; registro.db.ml_token_migracoes = []
    const { cofre, migracao } = montar({ cifrarFn })
    const r = await migracao.migrarConta(PILOTO)
    assert.equal(r.resultado, 'falhou', nome); assert.equal(r.etapa, 'integridade', nome)
    assert.equal(estado('cT').situacao, 'falhou')
    const ev = registro.db.ml_token_migracao_eventos.filter((e) => e.evento === 'falha').pop()
    assert.equal(ev.detalhes.conferencia[campo], false, `${nome}: auditoria registra qual conferência falhou`)
    assert.equal((await cofre.obter(conta('cT'))).fonte, 'legado', nome)
  }
})

test('D7b LEITURA OFICIAL não confirma (cofre muda de estado logo depois de marcar "migrada"): volta na hora para a tabela', async () => {
  const { cofre, migracao } = montar()
  registro.ganchos['ml_token_migracoes.update'] = (q) => { if (q.payload && q.payload.situacao === 'migrada' && linhaCofre('cT')) linhaCofre('cT').estado = 'reconectar' }
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'falhou'); assert.equal(r.etapa, 'leitura_oficial')
  assert.equal(estado('cT').situacao, 'falhou')
  assert.equal(await cofre.contaLeDoCofre('cT'), false)
  const t = await cofre.obter(conta('cT'))
  assert.equal(t.fonte, 'legado'); assert.equal(t.access_token, 'AT-T')
})

test('D7c AUDITORIA INDISPONÍVEL no início: não migra (nada no cofre)', async () => {
  const { migracao } = montar()
  registro.falhas['ml_token_migracao_eventos.insert'] = { message: 'auditoria fora' }
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'falhou'); assert.equal(r.etapa, 'auditoria')
  assert.equal(registro.db.ml_account_tokens.length, 0)
})

// ── D8. Isolamento entre empresas ────────────────────────────────────────────────────────────────────────────────
test('D8 ISOLAMENTO ENTRE EMPRESAS: empresa ou apelido errados, conta fora do escopo e pacote de uma conta noutra', async () => {
  const { cofre, migracao } = montar()
  const tentativas = [
    [{ ...PILOTO, empresaId: 'e1' }, 'V07'],
    [{ ...PILOTO, apelido: 'ADAO MATERIAIS' }, 'V08'],
    [{ contaId: 'c1', empresaId: 'e1', apelido: 'ADAO MATERIAIS' }, 'V09']
  ]
  for (const [args, falha] of tentativas) {
    const r = await migracao.migrarConta(args)
    assert.equal(r.resultado, 'recusada'); assert.ok(r.pre_verificacao.reprovadas.includes(falha), falha)
  }
  assert.equal(registro.db.ml_account_tokens.length, 0); assert.equal(registro.db.ml_token_migracoes.length, 0)
  await assert.rejects(() => migracao.migrarConta({ contaId: 'cT' }), /empresa_id e apelido/)
  assert.equal((await migracao.migrarConta(PILOTO)).resultado, 'migrada')
  // a linha cifrada da conta piloto, copiada para uma conta da TMP10, NÃO abre (o id da conta entra na cifra)
  registro.db.ml_account_tokens.push({ ...linhaCofre('cT'), ml_account_id: 'c1' })
  const c = await cofre.conferirConta('c1', conta('c1'))
  assert.equal(c.decifra, false)
  assert.equal((await cofre.obter(conta('c1'))).fonte, 'legado', 'c1 nem está no escopo: continua na tabela')
})

// ── D9. Preservação das conexões existentes ─────────────────────────────────────────────────────────────────────
test('D9 PRESERVAÇÃO DAS CONEXÕES: durante e depois do piloto, renovação/OAuth das contas da TMP10 seguem como no legado', async () => {
  const { cofre, migracao } = montar()
  // renovação de uma conta da TMP10 no MEIO da migração do piloto
  registro.ganchos['ml_token_migracao_eventos.insert'] = () => {}
  const [r, novo] = await Promise.all([
    migracao.migrarConta(PILOTO),
    cofre.renovar(conta('c3'), async (atual) => { assert.equal(atual.refresh_token, 'RT-3'); return { access_token: 'AT-3b', refresh_token: 'RT-3b', expires_at: new Date(Date.now() + 6 * 3600e3).toISOString() } })
  ])
  assert.equal(r.resultado, 'migrada'); assert.equal(novo, 'AT-3b')
  assert.equal(conta('c3').access_token, 'AT-3b'); assert.ok(!linhaCofre('c3'), 'conta da TMP10 não entrou no cofre')
  // OAuth (reconexão) de conta da TMP10 e da Shopee: só tabela
  await cofre.gravar({ id: 'c5', ml_user_id: '555', platform: 'shopee', empresa_id: 'e1' }, { access_token: 'AT-5b', refresh_token: 'RT-5b', expires_at: null })
  assert.equal(conta('c5').refresh_token, 'RT-5b'); assert.ok(!linhaCofre('c5'))
  // OAuth/renovação da conta piloto JÁ migrada: grava nos dois e o backend passa a usar o novo
  await cofre.renovar(conta('cT'), async (atual) => { assert.equal(atual.refresh_token, 'RT-T'); return { access_token: 'AT-T9', refresh_token: 'RT-T9', expires_at: new Date(Date.now() + 6 * 3600e3).toISOString() } })
  assert.equal(conta('cT').access_token, 'AT-T9', 'tabela atualizada (duplo)')
  assert.equal(decifrar(K, linhaCofre('cT').access_token_cifrado, 'cT'), 'AT-T9')
  assert.equal((await cofre.obter(conta('cT'))).access_token, 'AT-T9')
  assert.equal((await migracao.posVerificar(PILOTO)).ok, true)
  assert.equal(registro.db.alertas.length, 0)
})

test('D9b COFRE RECUSA gravação DEPOIS da migração: a conta volta a ler da tabela (que tem o token novo) — nada se perde', async () => {
  const { cofre, migracao } = montar()
  assert.equal((await migracao.migrarConta(PILOTO)).resultado, 'migrada')
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora' }
  await cofre.gravar(conta('cT'), { access_token: 'AT-NOVO', refresh_token: 'RT-NOVO', expires_at: null })
  assert.equal(estado('cT').situacao, 'falhou'); assert.equal(estado('cT').etapa, 'gravacao_apos_migracao')
  const t = await cofre.obter(conta('cT'))
  assert.equal(t.fonte, 'legado'); assert.equal(t.access_token, 'AT-NOVO')
  assert.ok(logs.some((l) => /VOLTOU a ler da tabela/.test(l)))
})

// ── Reversão e recuperação ───────────────────────────────────────────────────────────────────────────────────────
test('REVERSÃO: conta migrada volta a ler da tabela na hora; reverter de novo é recusado', async () => {
  const { cofre, migracao } = montar()
  await migracao.migrarConta(PILOTO)
  await assert.rejects(() => migracao.reverterConta({ contaId: 'cT' }), /empresa_id e apelido/)
  const r = await migracao.reverterConta({ ...PILOTO, motivo: 'teste' })
  assert.equal(r.resultado, 'revertida'); assert.equal(r.conta_le_da_tabela, true); assert.equal(r.tabela_restaurada_do_cofre, false)
  assert.equal((await cofre.obter(conta('cT'))).fonte, 'legado')
  assert.equal((await migracao.reverterConta(PILOTO)).resultado, 'recusada')
  assert.ok(eventos('cT').includes('reversao:ok'))
})

test('RECUPERAÇÃO: tabela recusou o token novo (cofre mais novo) → a reversão traz o token do cofre para a tabela antes', async () => {
  const { cofre, migracao } = montar()
  await migracao.migrarConta(PILOTO)
  registro.falhas['ml_accounts.update'] = { message: 'tabela fora' }
  const g = await cofre.gravar(conta('cT'), { access_token: 'AT-NOVO', refresh_token: 'RT-NOVO', expires_at: new Date(Date.now() + 6 * 3600e3).toISOString() })
  assert.deepEqual(g, { cofre: true, linha: false, pendente: false })
  delete registro.falhas['ml_accounts.update']
  assert.equal(conta('cT').access_token, 'AT-T', 'a tabela ficou velha')
  assert.equal((await cofre.obter(conta('cT'))).access_token, 'AT-NOVO', 'a conta migrada usa o cofre (mais novo)')
  const r = await migracao.reverterConta(PILOTO)
  assert.equal(r.resultado, 'revertida'); assert.equal(r.tabela_restaurada_do_cofre, true)
  assert.equal(conta('cT').access_token, 'AT-NOVO'); assert.equal(conta('cT').refresh_token, 'RT-NOVO')
  assert.equal((await cofre.obter(conta('cT'))).access_token, 'AT-NOVO')
})

test('R1 COFRE E CONTROLE FALHAM JUNTOS (situação fica "migrada", cofre VELHO): a reversão NÃO copia o cofre velho por cima da tabela nova', async () => {
  const { migracao } = montar()
  await migracao.migrarConta(PILOTO)
  const outraInstancia = montar() // sem memória do que aconteceu na primeira
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora' }
  registro.falhas['ml_token_migracoes.update'] = { message: 'controle fora' }
  await outraInstancia.cofre.gravar(conta('cT'), { access_token: 'AT-NOVO', refresh_token: 'RT-NOVO', expires_at: new Date(Date.now() + 6 * 3600e3).toISOString() })
  delete registro.falhas['ml_account_tokens.upsert']; delete registro.falhas['ml_token_migracoes.update']
  assert.equal(estado('cT').situacao, 'migrada', 'o registro da volta falhou')
  assert.equal(conta('cT').access_token, 'AT-NOVO', 'a tabela tem o token novo')
  const terceira = montar()
  const r = await terceira.migracao.reverterConta(PILOTO)
  assert.equal(r.resultado, 'revertida'); assert.equal(r.tabela_restaurada_do_cofre, false)
  assert.equal(conta('cT').access_token, 'AT-NOVO', 'o token novo NÃO foi sobrescrito pelo velho')
  assert.equal((await terceira.cofre.obter(conta('cT'))).access_token, 'AT-NOVO')
})

test('REVERSÃO AMBÍGUA (credenciais diferentes e validades iguais): recusa e não altera nada', async () => {
  const { migracao } = montar()
  await migracao.migrarConta(PILOTO)
  conta('cT').access_token = 'AT-DIFERENTE' // mesma validade: não dá para saber qual é o mais novo
  const antes = JSON.stringify([conta('cT'), linhaCofre('cT')])
  const r = await migracao.reverterConta(PILOTO)
  assert.equal(r.resultado, 'recusada'); assert.match(r.motivo, /não é possível saber/)
  assert.equal(JSON.stringify([conta('cT'), linhaCofre('cT')]), antes); assert.equal(estado('cT').situacao, 'migrada')
})

test('REMIGRAÇÃO com linha VELHA no cofre (depois de uma reversão): a linha velha nunca é usada e é realinhada pela tabela', async () => {
  const { cofre, migracao } = montar()
  await migracao.migrarConta(PILOTO)
  await migracao.reverterConta(PILOTO)
  Object.assign(conta('cT'), { access_token: 'AT-T5', refresh_token: 'RT-T5' }) // renovado fora do cofre
  assert.equal((await cofre.obter(conta('cT'))).access_token, 'AT-T5')
  const r = await migracao.migrarConta(PILOTO)
  assert.equal(r.resultado, 'migrada'); assert.equal(r.acao_no_cofre, 'atualizada')
  assert.equal((await cofre.obter(conta('cT'))).access_token, 'AT-T5')
})

test('R8 CHAVE PERDIDA/TROCADA: conta migrada passa a ler da tabela (duplo), reverte sem bloquear e remigra com a chave nova', async () => {
  const { migracao } = montar()
  assert.equal((await migracao.migrarConta(PILOTO)).resultado, 'migrada')
  const nova = criarCofreTokens({ sb, chave: 'f'.repeat(64), modo: 'duplo', log, esperaMs: 2, escopo: 'cT', exigirMigracaoConfirmada: true })
  const migNova = criarMigracaoTokens({ sb, cofre: nova, log, esperaMs: 1 })
  const t = await nova.obter(conta('cT'))
  assert.equal(t.fonte, 'legado'); assert.equal(t.access_token, 'AT-T', 'cofre ilegível no duplo: a tabela vale, a conexão não cai')
  assert.equal((await migNova.posVerificar(PILOTO)).ok, false, 'pós-verificação acusa o problema')
  const rev = await migNova.reverterConta(PILOTO)
  assert.equal(rev.resultado, 'revertida'); assert.equal(rev.tabela_restaurada_do_cofre, false)
  const pre = await migNova.preVerificar(PILOTO)
  assert.equal(pre.apta, true, JSON.stringify(pre.reprovadas))
  assert.equal(pre.verificacoes.find((v) => v.id === 'A04').ok, false, 'aviso: linha antiga ilegível será realinhada')
  const r = await migNova.migrarConta(PILOTO)
  assert.equal(r.resultado, 'migrada'); assert.equal(r.acao_no_cofre, 'atualizada')
  assert.equal(decifrar(lerChave('f'.repeat(64)), linhaCofre('cT').access_token_cifrado, 'cT'), 'AT-T')
})

test('PRÉ-VERIFICAÇÃO: "todas" não é aceito na migração conta por conta; cofre pendente/reconectar bloqueia', async () => {
  let r = await montar({ escopo: 'todas' }).migracao.preVerificar(PILOTO)
  assert.ok(r.reprovadas.includes('V04'))
  registro.db.ml_account_tokens.push({ ml_account_id: 'cT', access_token_cifrado: cifrar(K, 'AT-T', 'cT'), refresh_token_cifrado: cifrar(K, 'RT-T', 'cT'), estado: 'reconectar' })
  r = await montar().migracao.preVerificar(PILOTO)
  assert.ok(r.reprovadas.includes('V13'))
})

test('AUDITORIA: limpar() remove qualquer token que escape para detalhes ou mensagens', () => {
  const x = limpar({ m: 'erro com AT-SEGREDO-123 no meio', l: ['RT-SEGREDO-456'], n: 1 }, ['AT-SEGREDO-123', 'RT-SEGREDO-456'])
  assert.deepEqual(x, { m: 'erro com [removido] no meio', l: ['[removido]'], n: 1 })
})
