// SEGUNDO APLICATIVO SHOPEE DESLIGADO (SHOPEE_APP2_HABILITADO ≠ 1): a loja do app2 para por completo
// (sem link, sem callback, sem renovação, sem pedidos, sem importação) e a loja do app principal segue IGUAL.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { registro, envTeste, chamar, TOKEN_ADMIN } = require('./helpers')
envTeste({ SHOPEE_PARTNER_ID: '1001', SHOPEE_PARTNER_KEY: 'chave-principal', SHOPEE_HOST: 'https://partner.shopeemobile.com',
  SHOPEE_APP2_PARTNER_ID: '2002', SHOPEE_APP2_PARTNER_KEY: 'chave-app2', SHOPEE_APP2_HABILITADO: '0', ESTOQUE_ENVIO_HABILITADO: '0' })
const app = require('../server')
const { criarTicket, segredoOAuth } = require('../src/seguranca/legado')
after(() => setTimeout(() => process.exit(0), 50))
const futuro = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString()
const vencido = () => new Date(Date.now() - 60 * 1000).toISOString()

test('app2 desligado: link e callback recusados; sync/renovação ignoram a loja do app2; a principal segue normal', async () => {
  registro.db = { ml_accounts: [
    { id: 'a22d', nickname: 'Adao Materiais Shopee', platform: 'shopee', ml_user_id: '351876554', active: true, empresa_id: 'e1', access_token: 'AT-ADAO', refresh_token: 'RT-ADAO', expires_at: futuro() },
    { id: '59f8', nickname: 'Nova', platform: 'shopee', ml_user_id: '998877', active: true, empresa_id: 'e1', access_token: 'AT-NOVA', refresh_token: 'RT-NOVA', expires_at: vencido(), shopee_app: 'app2' }],
    ml_orders: [], empresas: [{ id: 'e1', status: 'ativo' }], users: [{ id: 'u1', auth_id: 'auth-admin', active: true, empresa_id: 'e1', role: 'admin' }] }
  registro.auth.tokens = { 'sessao-admin': 'auth-admin' }
  const r1 = await chamar(app, 'POST', '/api/shopee/auth-link', { headers: { authorization: 'Bearer sessao-admin' }, body: { account_id: '59f8' } })
  assert.equal(r1.status, 503)
  const t = encodeURIComponent(criarTicket({ p: 'shopee-app2', accountId: '59f8', empresaId: 'e1', u: 'u1' }, segredoOAuth()))
  assert.equal((await chamar(app, 'GET', `/shopee/app2/auth/59f8?t=${t}`)).status, 400)
  assert.match(decodeURIComponent((await chamar(app, 'GET', `/shopee/app2/callback?code=a&shop_id=998877&t=${t}`)).location), /desligado/)
  const lojas = new Set(); let posts = 0
  registro.axiosPost = async () => { posts++; return { data: {} } }
  registro.axiosGet = async (url, op) => { lojas.add(op.params.shop_id); return { data: { response: { order_list: [], more: false } } } }
  assert.equal((await chamar(app, 'POST', '/api/sync', { headers: { 'x-admin-token': TOKEN_ADMIN } })).status, 200)
  assert.deepEqual([...lojas], [351876554], 'só a loja principal foi consultada'); assert.equal(posts, 0, 'nenhuma renovação (a do app2 venceu, mas está desligada)')
  assert.equal(registro.db.ml_accounts[1].access_token, 'AT-NOVA', 'token da loja do app2 intocado')
})
