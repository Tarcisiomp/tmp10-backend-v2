// ETAPA 0 — servidor inteiro com TOKENS_MODO=cofre (banco e APIs simulados).
// Prova que: a linha da conta só tem marcador; o backend usa o token DECIFRADO do cofre; a renovação grava no cofre;
// as rotas de administração não devolvem token; a página /seguranca/cofre não contém dados.
const { test, beforeEach, after } = require('node:test')
const assert = require('node:assert/strict')
const { registro, envTeste, chamar, TOKEN_ADMIN } = require('./helpers')
const CHAVE = 'b'.repeat(64)
envTeste({ TOKENS_MODO: 'cofre', TOKENS_CHAVE: CHAVE, ESTOQUE_ENVIO_HABILITADO: '0' })
const app = require('../server')
const { cifrar, decifrar, lerChave, MARCADOR } = require('../src/seguranca/cofreTokens')
after(() => setTimeout(() => process.exit(0), 50))

const K = lerChave(CHAVE)
const espera = (ms) => new Promise((r) => setTimeout(r, ms))
const futuro = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString()
const vencido = () => new Date(Date.now() - 60 * 1000).toISOString()

// (o cofre tem cache de 20 s por conta dentro do processo: cada cenário usa sua própria conta)
function preparar(expira, id = 'c1', mlUser = '111') {
  registro.ops = []; registro.axiosGet = null; registro.axiosPost = null; registro.falhas = {}
  registro.db = {
    ml_accounts: [{ id, nickname: 'ADAO', platform: 'mercadolivre', ml_user_id: mlUser, active: true, empresa_id: 'e1',
      access_token: MARCADOR, refresh_token: MARCADOR, expires_at: expira }],
    ml_account_tokens: [{ ml_account_id: id, access_token_cifrado: cifrar(K, 'AT-DO-COFRE', id), refresh_token_cifrado: cifrar(K, 'RT-DO-COFRE', id), expires_at: expira, chave_versao: 'v1' }],
    ml_orders: []
  }
}
beforeEach(() => preparar(futuro()))

test('webhook do ML usa o token decifrado do cofre (nunca o marcador da tabela)', async () => {
  const auths = []
  registro.axiosGet = async (url, op) => { auths.push(op && op.headers && op.headers.Authorization); return { data: { status: 'shipped' } } }
  const r = await chamar(app, 'POST', '/ml/notifications', { body: { topic: 'shipments', resource: '/shipments/555', user_id: 111 } })
  assert.equal(r.status, 200)
  for (let i = 0; i < 20 && !auths.length; i++) await espera(25)
  assert.deepEqual(auths, ['Bearer AT-DO-COFRE'])
})

test('token vencido: renova com o refresh_token do cofre e grava o novo no cofre; a tabela só recebe marcador', async () => {
  preparar(vencido(), 'c-vencida', '112')
  const posts = []
  registro.axiosPost = async (url, corpo) => { posts.push([url, corpo]); return { data: { access_token: 'AT-NOVO', refresh_token: 'RT-NOVO', expires_in: 21600 } } }
  const auths = []
  registro.axiosGet = async (url, op) => { auths.push(op && op.headers && op.headers.Authorization); return { data: { status: 'shipped' } } }
  await chamar(app, 'POST', '/ml/notifications', { body: { topic: 'shipments', resource: '/shipments/556', user_id: 112 } })
  for (let i = 0; i < 40 && !auths.length; i++) await espera(25)
  assert.equal(posts.length, 1); assert.match(posts[0][0], /oauth\/token/)
  assert.equal(posts[0][1].refresh_token, 'RT-DO-COFRE')
  assert.deepEqual(auths, ['Bearer AT-NOVO'])
  const linha = registro.db.ml_account_tokens[0]
  assert.equal(decifrar(K, linha.access_token_cifrado, 'c-vencida'), 'AT-NOVO')
  assert.equal(decifrar(K, linha.refresh_token_cifrado, 'c-vencida'), 'RT-NOVO')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
  assert.equal(registro.db.ml_accounts[0].refresh_token, MARCADOR)
})

test('rotas de administração do cofre: status sem nenhum token na resposta', async () => {
  const r = await chamar(app, 'GET', '/api/seguranca/tokens/status', { headers: { 'x-admin-token': TOKEN_ADMIN } })
  assert.equal(r.status, 200)
  const j = JSON.parse(r.texto)
  assert.equal(j.modo, 'cofre'); assert.equal(j.resumo.no_cofre_ok, 1)
  assert.doesNotMatch(r.texto, /AT-DO-COFRE|RT-DO-COFRE|v1\./)
})

test('migrar/limpar/restaurar exigem {"confirmar": true}', async () => {
  for (const acao of ['migrar', 'limpar-legado', 'restaurar-legado']) {
    const r = await chamar(app, 'POST', `/api/seguranca/tokens/${acao}`, { headers: { 'x-admin-token': TOKEN_ADMIN }, body: {} })
    assert.equal(r.status, 400, acao)
  }
})

test('página /seguranca/cofre: só a ferramenta, sem dados e sem cache', async () => {
  const r = await chamar(app, 'GET', '/seguranca/cofre')
  assert.equal(r.status, 200)
  assert.match(r.texto, /Cofre de tokens/)
  assert.match(r.headers['cache-control'] || '', /no-store/)
  assert.doesNotMatch(r.texto, /AT-DO-COFRE|ADAO|e1/)
})

// ── Conexões novas (OAuth) no modo cofre: a autorização vai para o cofre e a tabela fica só com marcador ──
const { criarTicket, segredoOAuth } = require('../src/seguranca/legado')
const SEGREDO = segredoOAuth()

test('OAuth ML (reconexão de conta existente): tokens no cofre, marcador na tabela, redireciona com sucesso', async () => {
  registro.axiosPost = async (url) => (/oauth\/token/.test(url) ? { data: { access_token: 'AT-OAUTH', refresh_token: 'RT-OAUTH', expires_in: 21600, user_id: 111 } } : { data: {} })
  registro.axiosGet = async (url) => (/users\/me/.test(url) ? { data: { id: 111, nickname: 'ADAO' } } : { data: { results: [], paging: { total: 0 } } })
  const t = criarTicket({ p: 'ml', accountId: 'c1', empresaId: 'e1', u: 'u1' }, SEGREDO)
  const r = await chamar(app, 'GET', `/ml/callback?code=abc&state=${encodeURIComponent(t)}`)
  assert.match(r.location || '', /ml_connected=true/)
  assert.equal(registro.db.ml_accounts.length, 1, 'não duplicou a conta')
  assert.equal(registro.db.ml_accounts[0].access_token, MARCADOR)
  assert.equal(decifrar(K, registro.db.ml_account_tokens[0].access_token_cifrado, 'c1'), 'AT-OAUTH')
})

test('OAuth ML (conta NOVA): linha criada e, logo depois, tokens no cofre + marcador', async () => {
  registro.axiosPost = async (url) => (/oauth\/token/.test(url) ? { data: { access_token: 'AT-NOVA', refresh_token: 'RT-NOVA', expires_in: 21600, user_id: 999 } } : { data: {} })
  registro.axiosGet = async (url) => (/users\/me/.test(url) ? { data: { id: 999, nickname: 'NOVA' } } : { data: { results: [], paging: { total: 0 } } })
  const t = criarTicket({ p: 'ml', accountId: 'nova', empresaId: 'e1', u: 'u1' }, SEGREDO)
  const r = await chamar(app, 'GET', `/ml/callback?code=abc&state=${encodeURIComponent(t)}`)
  assert.match(r.location || '', /ml_connected=true/)
  const nova = registro.db.ml_accounts.find((c) => c.ml_user_id === '999')
  assert.ok(nova, 'conta criada')
  assert.equal(nova.access_token, MARCADOR, 'depois de salvar no cofre a linha fica só com marcador')
  const cof = registro.db.ml_account_tokens.find((l) => l.ml_account_id === nova.id)
  assert.equal(decifrar(K, cof.refresh_token_cifrado, nova.id), 'RT-NOVA')
})

test('OAuth Shopee: autorização no cofre, marcador na linha da conta da empresa do ticket', async () => {
  registro.db.ml_accounts.push({ id: 'c9', nickname: 'TMP SHOPEE', platform: 'shopee', ml_user_id: null, active: true, empresa_id: 'e1', access_token: null, refresh_token: null, expires_at: null })
  registro.axiosPost = async () => ({ data: { access_token: 'AT-SH', refresh_token: 'RT-SH', expire_in: 14400 } })
  const t = criarTicket({ p: 'shopee', accountId: 'c9', empresaId: 'e1', u: 'u1' }, SEGREDO)
  const r = await chamar(app, 'GET', `/shopee/callback?code=abc&shop_id=777&t=${encodeURIComponent(t)}`)
  assert.match(r.location || '', /shopee_connected=true/)
  const c9 = registro.db.ml_accounts.find((c) => c.id === 'c9')
  assert.equal(c9.ml_user_id, '777'); assert.equal(c9.access_token, MARCADOR)
  assert.equal(decifrar(K, registro.db.ml_account_tokens.find((l) => l.ml_account_id === 'c9').access_token_cifrado, 'c9'), 'AT-SH')
})

test('VERIF. 3 — OAuth no modo cofre: se o cofre não gravar, NÃO mostra sucesso e a linha não recebe token nem marcador', async () => {
  registro.axiosPost = async (url) => (/oauth\/token/.test(url) ? { data: { access_token: 'AT-FALHA', refresh_token: 'RT-FALHA', expires_in: 21600, user_id: 4242 } } : { data: {} })
  registro.axiosGet = async (url) => (/users\/me/.test(url) ? { data: { id: 4242, nickname: 'NOVA2' } } : { data: { results: [], paging: { total: 0 } } })
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora do ar' }
  const t = criarTicket({ p: 'ml', accountId: 'nova2', empresaId: 'e1', u: 'u1' }, SEGREDO)
  const r = await chamar(app, 'GET', `/ml/callback?code=abc&state=${encodeURIComponent(t)}`)
  delete registro.falhas['ml_account_tokens.upsert']
  assert.match(r.location || '', /ml_error=true/); assert.doesNotMatch(r.location || '', /ml_connected/)
  const linha = registro.db.ml_accounts.find((c) => c.ml_user_id === '4242')
  assert.equal(linha.access_token, undefined, 'sem token e sem marcador na tabela')
  assert.ok(!JSON.stringify(registro.db).includes('AT-FALHA'), 'token não foi parar em nenhuma tabela')
})

test('REVISÃO 3a — OAuth ML pendente: sem sucesso falso e SEM sincronizar pedidos com o token pendente', async () => {
  const urls = []
  registro.axiosPost = async (url) => (/oauth\/token/.test(url) ? { data: { access_token: 'AT-P', refresh_token: 'RT-P', expires_in: 21600, user_id: 5151 } } : { data: {} })
  registro.axiosGet = async (url, op) => { urls.push([url, op && op.headers && op.headers.Authorization]); return /\/users\/\d+$/.test(url) ? { data: { id: 5151, nickname: 'PEND' } } : { data: { results: [], paging: { total: 0 } } } }
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora do ar' }
  const t = criarTicket({ p: 'ml', accountId: 'pend', empresaId: 'e1', u: 'u1' }, SEGREDO)
  const r = await chamar(app, 'GET', `/ml/callback?code=abc&state=${encodeURIComponent(t)}`)
  delete registro.falhas['ml_account_tokens.upsert']
  await espera(100)
  assert.match(r.location || '', /ml_error=true/); assert.doesNotMatch(r.location || '', /ml_connected/)
  assert.equal(urls.filter(([u]) => /orders\/search/.test(u)).length, 0, 'nenhuma sincronização de pedidos')
  assert.deepEqual(urls.map(([u]) => u), ['https://api.mercadolibre.com/users/5151'], 'só a identificação da conta (exigida pelo OAuth)')
})

test('REVISÃO 3b — OAuth Shopee pendente: sem sucesso falso; linha sem token e sem marcador', async () => {
  registro.db.ml_accounts.push({ id: 'cS', nickname: 'TMP SHOPEE 2', platform: 'shopee', ml_user_id: null, active: true, empresa_id: 'e1', access_token: null, refresh_token: null, expires_at: null })
  registro.axiosPost = async () => ({ data: { access_token: 'AT-SP', refresh_token: 'RT-SP', expire_in: 14400 } })
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora do ar' }
  const t = criarTicket({ p: 'shopee', accountId: 'cS', empresaId: 'e1', u: 'u1' }, SEGREDO)
  const r = await chamar(app, 'GET', `/shopee/callback?code=abc&shop_id=888&t=${encodeURIComponent(t)}`)
  delete registro.falhas['ml_account_tokens.upsert']
  assert.match(r.location || '', /shopee_error=/); assert.doesNotMatch(r.location || '', /shopee_connected/)
  const cS = registro.db.ml_accounts.find((c) => c.id === 'cS')
  assert.equal(cS.access_token, null); assert.ok(!JSON.stringify(registro.db.ml_accounts).includes('AT-SP'))
})

test('REVISÃO 2d — servidor: token vencido + cofre fora do ar na renovação → nenhuma chamada usa token novo ou velho', async () => {
  preparar(vencido(), 'c-renov-pend', '113')
  registro.axiosPost = async () => ({ data: { access_token: 'AT-NOVO-PEND', refresh_token: 'RT-NOVO-PEND', expires_in: 21600 } })
  const auths = []
  registro.axiosGet = async (url, op) => { auths.push(op && op.headers && op.headers.Authorization); return { data: { status: 'shipped' } } }
  registro.falhas['ml_account_tokens.upsert'] = { message: 'cofre fora do ar' }
  await chamar(app, 'POST', '/ml/notifications', { body: { topic: 'shipments', resource: '/shipments/777', user_id: 113 } })
  await espera(200)
  delete registro.falhas['ml_account_tokens.upsert']
  assert.ok(!auths.includes('Bearer AT-NOVO-PEND'), 'token pendente não usado')
  assert.ok(!auths.includes('Bearer AT-DO-COFRE'), 'token velho (vencido) não usado')
})
