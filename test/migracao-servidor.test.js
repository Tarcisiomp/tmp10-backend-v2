// ETAPA 0.10 — servidor INTEIRO com TOKENS_MODO=duplo e TOKENS_CONTAS_COFRE só com a conta piloto (banco e APIs
// simulados; nada acessa a internet). Prova pelas rotas reais: plano, pré-verificação, migração, pós-verificação,
// histórico e reversão SEM token na resposta; o webhook do ML usa o cofre SÓ para a conta piloto migrada; as contas da
// TMP10 continuam na tabela (inclusive a reconexão OAuth); rotas exigem X-Admin-Token, {"confirmar": true} e UMA conta.
const { test, beforeEach, after } = require('node:test')
const assert = require('node:assert/strict')
const { registro, envTeste, chamar, TOKEN_ADMIN } = require('./helpers')
const CHAVE = 'e'.repeat(64)
envTeste({ TOKENS_MODO: 'duplo', TOKENS_CHAVE: CHAVE, TOKENS_CONTAS_COFRE: 'cT', ESTOQUE_ENVIO_HABILITADO: '0' })
const app = require('../server')
const { decifrar, lerChave } = require('../src/seguranca/cofreTokens')
after(() => setTimeout(() => process.exit(0), 50))

const K = lerChave(CHAVE)
const espera = (ms) => new Promise((r) => setTimeout(r, ms))
const ADM = { 'x-admin-token': TOKEN_ADMIN }
const BASE = '/api/seguranca/tokens/migracao'
const CORPO = { confirmar: true, empresa_id: 'e2', apelido: 'TARCISIOMORAISPEREIRA' }
const j = (r) => JSON.parse(r.texto)
const SEGREDOS = /AT-T\b|RT-T\b|AT-1\b|RT-1\b|AT-5\b|RT-5\b|v1\./

beforeEach(() => {
  registro.ops = []; registro.axiosGet = null; registro.axiosPost = null; registro.falhas = {}; registro.ganchos = {}
  registro.unicos = { ml_token_migracoes: [['ml_account_id']] }
  const exp = new Date(Date.now() + 5 * 3600 * 1000).toISOString()
  registro.db = {
    empresas: [{ id: 'e1', nome_empresa: 'TMP10' }, { id: 'e2', nome_empresa: 'Tarcisio' }],
    ml_accounts: [
      { id: 'c1', nickname: 'ADAO MATERIAIS', platform: 'mercadolivre', ml_user_id: '111', active: true, empresa_id: 'e1', access_token: 'AT-1', refresh_token: 'RT-1', expires_at: exp },
      { id: 'c5', nickname: 'SHOPEE TMP10', platform: 'shopee', ml_user_id: '555', active: true, empresa_id: 'e1', access_token: 'AT-5', refresh_token: 'RT-5', expires_at: exp },
      { id: 's1', nickname: 'SHOPEE TESTE 1', platform: 'shopee', ml_user_id: '901', active: true, empresa_id: 'e1', access_token: null, refresh_token: null, expires_at: null },
      { id: 'cT', nickname: 'TARCISIOMORAISPEREIRA', platform: 'mercadolivre', ml_user_id: '999', active: true, empresa_id: 'e2', access_token: 'AT-T', refresh_token: 'RT-T', expires_at: exp }
    ],
    ml_account_tokens: [], ml_token_migracoes: [], ml_token_migracao_eventos: [], ml_orders: [], alertas: []
  }
})

async function webhookAuth(userId) {
  const auths = []
  registro.axiosGet = async (url, op) => { auths.push(op && op.headers && op.headers.Authorization); return { data: { status: 'shipped' } } }
  const r = await chamar(app, 'POST', '/ml/notifications', { body: { topic: 'shipments', resource: `/shipments/${userId}5`, user_id: Number(userId) } })
  assert.equal(r.status, 200)
  for (let i = 0; i < 40 && !auths.length; i++) await espera(25)
  return auths[0]
}

test('rotas da migração exigem X-Admin-Token', async () => {
  for (const [m, c] of [['GET', `${BASE}/plano`], ['GET', `${BASE}/conta/cT/pre-verificacao`], ['POST', `${BASE}/conta/cT/migrar`], ['POST', `${BASE}/conta/cT/reverter`], ['GET', `${BASE}/conta/cT/historico`]]) {
    const r = await chamar(app, m, c, { body: CORPO })
    assert.ok([401, 403].includes(r.status), `${m} ${c} → ${r.status}`)
  }
  assert.equal(registro.db.ml_account_tokens.length, 0)
})

test('migrar/reverter exigem {"confirmar": true}, UMA conta e id válido', async () => {
  for (const [corpo, caminho] of [[{ empresa_id: 'e2', apelido: 'TARCISIOMORAISPEREIRA' }, 'cT'], [{ ...CORPO, conta_id: ['cT', 'c1'] }, 'cT'], [{ ...CORPO, contas: ['c1'] }, 'cT'], [CORPO, 'c%20T']]) {
    const r = await chamar(app, 'POST', `${BASE}/conta/${caminho}/migrar`, { headers: ADM, body: corpo })
    assert.equal(r.status, 400, JSON.stringify(corpo))
  }
  assert.equal((await chamar(app, 'POST', `${BASE}/conta/cT/reverter`, { headers: ADM, body: {} })).status, 400)
  assert.equal(registro.db.ml_account_tokens.length, 0)
})

test('FLUXO COMPLETO pelas rotas: plano → pré → migrar → webhook usa o cofre só na piloto → pós → histórico → reverter', async () => {
  const plano = await chamar(app, 'GET', `${BASE}/plano`, { headers: ADM })
  assert.equal(plano.status, 200); assert.doesNotMatch(plano.texto, SEGREDOS)
  assert.equal(j(plano).plano.ordem_sugerida[0].apelido, 'TARCISIOMORAISPEREIRA')
  assert.deepEqual(j(plano).plano.escopo.contas, ['cT'])

  const pre = await chamar(app, 'GET', `${BASE}/conta/cT/pre-verificacao?empresa_id=e2&apelido=TARCISIOMORAISPEREIRA`, { headers: ADM })
  assert.equal(j(pre).pre_verificacao.apta, true, pre.texto); assert.doesNotMatch(pre.texto, SEGREDOS)
  assert.match(pre.headers['cache-control'] || '', /no-store/)

  // antes da migração: as duas contas usam a tabela
  assert.equal(await webhookAuth('999'), 'Bearer AT-T')
  assert.equal(registro.db.ml_account_tokens.length, 0, 'webhook não criou linha no cofre')

  const mig = await chamar(app, 'POST', `${BASE}/conta/cT/migrar`, { headers: ADM, body: CORPO })
  assert.equal(mig.status, 200); assert.equal(j(mig).migracao.resultado, 'migrada', mig.texto); assert.doesNotMatch(mig.texto, SEGREDOS)
  assert.deepEqual(registro.db.ml_account_tokens.map((l) => l.ml_account_id), ['cT'])
  assert.equal(decifrar(K, registro.db.ml_account_tokens[0].access_token_cifrado, 'cT'), 'AT-T')

  // depois: piloto pelo cofre (mesmo token), TMP10 pela tabela; trocar o token da tabela da piloto prova a fonte
  registro.db.ml_accounts.find((c) => c.id === 'cT').access_token = 'AT-SO-NA-TABELA'
  assert.equal(await webhookAuth('999'), 'Bearer AT-T', 'conta piloto migrada usa o cofre')
  registro.db.ml_accounts.find((c) => c.id === 'cT').access_token = 'AT-T'
  assert.equal(await webhookAuth('111'), 'Bearer AT-1', 'conta da TMP10 continua na tabela')
  assert.equal(registro.db.ml_account_tokens.length, 1)

  const pos = await chamar(app, 'GET', `${BASE}/conta/cT/pos-verificacao?empresa_id=e2`, { headers: ADM })
  assert.equal(j(pos).pos_verificacao.ok, true, pos.texto); assert.doesNotMatch(pos.texto, SEGREDOS)

  const st = await chamar(app, 'GET', '/api/seguranca/tokens/status', { headers: ADM })
  assert.doesNotMatch(st.texto, SEGREDOS)
  assert.equal(j(st).contas.find((c) => c.id === 'cT').no_escopo, true)
  assert.equal(j(st).contas.find((c) => c.id === 'c1').no_escopo, false)

  const de_novo = await chamar(app, 'POST', `${BASE}/conta/cT/migrar`, { headers: ADM, body: CORPO })
  assert.equal(j(de_novo).migracao.resultado, 'ja_migrada'); assert.equal(j(de_novo).migracao.gravacoes_no_cofre, 0)

  const rev = await chamar(app, 'POST', `${BASE}/conta/cT/reverter`, { headers: ADM, body: { ...CORPO, motivo: 'teste de volta' } })
  assert.equal(j(rev).reversao.resultado, 'revertida', rev.texto)
  registro.db.ml_accounts.find((c) => c.id === 'cT').access_token = 'AT-T-TABELA'
  assert.equal(await webhookAuth('999'), 'Bearer AT-T-TABELA', 'depois da reversão a piloto volta para a tabela')

  const hist = await chamar(app, 'GET', `${BASE}/conta/cT/historico`, { headers: ADM })
  assert.doesNotMatch(hist.texto, SEGREDOS)
  assert.deepEqual(j(hist).historico.eventos.map((e) => e.evento).sort(), ['concluida', 'inicio', 'reexecucao', 'reversao'])
})

test('conta da TMP10 pela rota: recusada (fora de TOKENS_CONTAS_COFRE) e nada gravado', async () => {
  const r = await chamar(app, 'POST', `${BASE}/conta/c1/migrar`, { headers: ADM, body: { confirmar: true, empresa_id: 'e1', apelido: 'ADAO MATERIAIS' } })
  assert.equal(j(r).migracao.resultado, 'recusada'); assert.ok(j(r).migracao.pre_verificacao.reprovadas.includes('V09'))
  assert.equal(registro.db.ml_account_tokens.length, 0); assert.equal(registro.db.ml_token_migracoes.length, 0)
})

test('rota antiga /tokens/migrar SEM conta_id respeita o escopo: só a piloto pode ser copiada (e não vira "migrada")', async () => {
  const r = await chamar(app, 'POST', '/api/seguranca/tokens/migrar', { headers: ADM, body: { confirmar: true } })
  assert.equal(r.status, 200)
  assert.equal(j(r).resultado.fora_do_escopo, 3)
  assert.deepEqual(registro.db.ml_account_tokens.map((l) => l.ml_account_id), ['cT'])
  assert.equal(registro.db.ml_token_migracoes.length, 0, 'copiar não é migrar: a conta continua lendo da tabela')
  registro.db.ml_accounts.find((c) => c.id === 'cT').access_token = 'AT-TABELA-VALE'
  assert.equal(await webhookAuth('999'), 'Bearer AT-TABELA-VALE')
})

// ── Reconexão OAuth no modo duplo com escopo ──
const { criarTicket, segredoOAuth } = require('../src/seguranca/legado')
const SEGREDO = segredoOAuth()
test('OAuth ML de conta da TMP10 (fora do escopo): conecta como antes, token só na tabela, cofre intocado', async () => {
  registro.axiosPost = async (url) => (/oauth\/token/.test(url) ? { data: { access_token: 'AT-OAUTH', refresh_token: 'RT-OAUTH', expires_in: 21600, user_id: 111 } } : { data: {} })
  registro.axiosGet = async (url) => (/users\/me/.test(url) ? { data: { id: 111, nickname: 'ADAO MATERIAIS' } } : { data: { results: [], paging: { total: 0 } } })
  const t = criarTicket({ p: 'ml', accountId: 'c1', empresaId: 'e1', u: 'u1' }, SEGREDO)
  const r = await chamar(app, 'GET', `/ml/callback?code=abc&state=${encodeURIComponent(t)}`)
  assert.match(r.location || '', /ml_connected=true/)
  assert.equal(registro.db.ml_accounts.find((c) => c.id === 'c1').access_token, 'AT-OAUTH')
  assert.equal(registro.db.ml_account_tokens.length, 0)
})

test('OAuth ML da conta piloto (no escopo, já migrada): token novo nos DOIS lugares e o backend passa a usá-lo', async () => {
  await chamar(app, 'POST', `${BASE}/conta/cT/migrar`, { headers: ADM, body: CORPO })
  registro.axiosPost = async (url) => (/oauth\/token/.test(url) ? { data: { access_token: 'AT-T-NOVO', refresh_token: 'RT-T-NOVO', expires_in: 21600, user_id: 999 } } : { data: {} })
  registro.axiosGet = async (url) => (/users\/me/.test(url) ? { data: { id: 999, nickname: 'TARCISIOMORAISPEREIRA' } } : { data: { results: [], paging: { total: 0 } } })
  const t = criarTicket({ p: 'ml', accountId: 'cT', empresaId: 'e2', u: 'u2' }, SEGREDO)
  const r = await chamar(app, 'GET', `/ml/callback?code=abc&state=${encodeURIComponent(t)}`)
  assert.match(r.location || '', /ml_connected=true/)
  assert.equal(registro.db.ml_accounts.find((c) => c.id === 'cT').access_token, 'AT-T-NOVO')
  assert.equal(decifrar(K, registro.db.ml_account_tokens[0].access_token_cifrado, 'cT'), 'AT-T-NOVO')
})
