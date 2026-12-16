// SEGUNDO APLICATIVO SHOPEE — servidor inteiro com banco e Shopee simulados, no modo de tokens de PRODUÇÃO (legado).
// Prova: a loja do app principal continua idêntica (mesma assinatura, mesmo partner_id, mesmo endereço, nenhuma
// gravação); a loja nova autoriza, renova e é chamada SÓ com as credenciais do app2; todas as travas recusam sem gravar.
const { test, beforeEach, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { registro, envTeste, chamar, TOKEN_ADMIN } = require('./helpers')
envTeste({ SHOPEE_PARTNER_ID: '1001', SHOPEE_PARTNER_KEY: 'chave-principal', SHOPEE_HOST: 'https://partner.shopeemobile.com',
  SHOPEE_APP2_PARTNER_ID: '2002', SHOPEE_APP2_PARTNER_KEY: 'chave-app2', SHOPEE_APP2_HOST: 'https://partner.shopeemobile.com', SHOPEE_APP2_HABILITADO: '1',
  ESTOQUE_ENVIO_HABILITADO: '0' })
const app = require('../server')
const { criarTicket, segredoOAuth } = require('../src/seguranca/legado')
const { criarAppsShopee } = require('../src/shopee/apps')
after(() => setTimeout(() => process.exit(0), 50))

const SEGREDO = segredoOAuth()
const espera = (ms) => new Promise((r) => setTimeout(r, ms))
const hmac = (chave, base) => crypto.createHmac('sha256', chave).update(base).digest('hex')
const futuro = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString()
const vencido = () => new Date(Date.now() - 60 * 1000).toISOString()
const E = 'e1'
// a loja que JÁ funciona (app principal) — nunca pode mudar
const PRINCIPAL = () => ({ id: 'a22d', nickname: 'Adao Materiais Shopee', platform: 'shopee', ml_user_id: '351876554', active: true, empresa_id: E,
  access_token: 'AT-ADAO', refresh_token: 'RT-ADAO', expires_at: futuro() })
// a conta escolhida para o app2 (hoje sem token, marcada pelo SQL 53)
const NOVA = () => ({ id: '59f8', nickname: 'tarcisiompereira@hotmail.com', platform: 'shopee', ml_user_id: 'shopee_1797014966089_8419', active: true, empresa_id: E,
  access_token: null, refresh_token: null, expires_at: null, shopee_app: 'app2' })
function preparar(extras = []) {
  registro.ops = []; registro.axiosGet = null; registro.axiosPost = null; registro.falhas = {}
  registro.db = { ml_accounts: [PRINCIPAL(), NOVA(), ...extras], ml_orders: [], products: [], product_shopee_links: [], empresas: [{ id: E, status: 'ativo' }],
    users: [{ id: 'u1', auth_id: 'auth-admin', active: true, empresa_id: E, role: 'admin', is_vendedor_externo: false }] }
  registro.auth.tokens = { 'sessao-admin': 'auth-admin' }
}
beforeEach(() => preparar())
const linha = (id) => registro.db.ml_accounts.find((c) => c.id === id)
// retrato da linha sem o tokens_versao que o banco simulado acrescenta ao ler (imita o gatilho do SQL 33)
const foto = (x) => JSON.stringify(x, (k, v) => (k === 'tokens_versao' ? undefined : v))
const ticket = (p, accountId) => encodeURIComponent(criarTicket({ p, accountId, empresaId: E, u: 'u1' }, SEGREDO))
const escritas = (tabela) => registro.ops.filter((o) => o.tabela === tabela && ['update', 'insert', 'upsert', 'delete'].includes(o.acao))

// ── escolha do app ──
test('apps: conta sem a coluna (como hoje) = app PRINCIPAL com assinatura IDÊNTICA à de antes', () => {
  const a = criarAppsShopee(process.env)
  assert.equal(a.appDe({}).nome, 'principal'); assert.equal(a.appDe({ shopee_app: null }).nome, 'principal'); assert.equal(a.appDe({ shopee_app: 'app2' }).nome, 'app2')
  assert.equal(a.appDe({ shopee_app: 'outro' }), null, 'app desconhecido = nenhum (falha fechada)')
  // fórmula antiga do server.js: HMAC(SHOPEE_PARTNER_KEY, SHOPEE_PARTNER_ID + path + timestamp + token + shopId)
  assert.equal(a.assinar(a.principal, '/api/v2/order/get_order_list', 1700000000, 'AT', 351876554), hmac('chave-principal', '1001/api/v2/order/get_order_list1700000000AT351876554'))
  assert.equal(a.assinar(a.app2, '/api/v2/order/get_order_list', 1700000000, 'AT', 9), hmac('chave-app2', '2002/api/v2/order/get_order_list1700000000AT9'))
  assert.equal(criarAppsShopee({ SHOPEE_APP2_PARTNER_ID: '2', SHOPEE_APP2_PARTNER_KEY: 'k' }).app2.habilitado, false, 'sem SHOPEE_APP2_HABILITADO=1 fica desligado')
  assert.equal(criarAppsShopee({ SHOPEE_APP2_HABILITADO: '1' }).app2.habilitado, false, 'sem credenciais fica desligado')
  assert.equal(criarAppsShopee({}).principal.host, 'https://partner.test-stable.shopeemobile.com', 'padrão do principal igual ao de antes')
  assert.ok(!JSON.stringify(a.situacao()).includes('chave'), 'situação não mostra segredo')
})

// ── link de conexão ──
test('link: a loja principal continua com o link de sempre; a conta do app2 recebe o link do app2', async () => {
  const h = { authorization: 'Bearer sessao-admin' }
  const r1 = await chamar(app, 'POST', '/api/shopee/auth-link', { headers: h, body: { account_id: 'a22d' } })
  assert.equal(r1.status, 200); assert.match(JSON.parse(r1.texto).url, /\/shopee\/auth\/a22d\?t=/)
  const r2 = await chamar(app, 'POST', '/api/shopee/auth-link', { headers: h, body: { account_id: '59f8' } })
  assert.equal(r2.status, 200); assert.match(JSON.parse(r2.texto).url, /\/shopee\/app2\/auth\/59f8\?t=/)
  const r3 = await chamar(app, 'GET', '/shopee/app2/auth/59f8?t=' + ticket('shopee-app2', '59f8'))
  assert.equal(r3.status, 302); assert.match(r3.location, /^https:\/\/partner\.shopeemobile\.com\/api\/v2\/shop\/auth_partner\?partner_id=2002&/)
  assert.match(r3.location, /redirect=[^&]*shopee%2Fapp2%2Fcallback/)
  const r4 = await chamar(app, 'GET', '/shopee/app2/auth/59f8?t=' + ticket('shopee', '59f8'))
  assert.equal(r4.status, 400, 'ticket do app principal não abre o app2')
  assert.equal(escritas('ml_accounts').length, 0)
})

// ── autorização do app2 ──
test('callback app2: troca o code COM AS CREDENCIAIS DO APP2 e grava só na conta nova; a principal fica idêntica', async () => {
  const antes = foto(linha('a22d'))
  const posts = []
  registro.axiosPost = async (url, corpo) => { posts.push([url, corpo]); return { data: { access_token: 'AT-NOVA', refresh_token: 'RT-NOVA', expire_in: 14400 } } }
  const r = await chamar(app, 'GET', `/shopee/app2/callback?code=abc&shop_id=998877&t=${ticket('shopee-app2', '59f8')}`)
  assert.match(r.location || '', /shopee_connected=true&shop_id=998877/)
  assert.equal(posts.length, 1)
  const u = new URL(posts[0][0])
  assert.equal(u.pathname, '/api/v2/auth/token/get'); assert.equal(u.searchParams.get('partner_id'), '2002')
  assert.equal(u.searchParams.get('sign'), hmac('chave-app2', `2002/api/v2/auth/token/get${u.searchParams.get('timestamp')}`))
  assert.deepEqual(posts[0][1], { code: 'abc', shop_id: 998877, partner_id: 2002 })
  const n = linha('59f8')
  assert.equal(n.access_token, 'AT-NOVA'); assert.equal(n.refresh_token, 'RT-NOVA'); assert.equal(n.ml_user_id, '998877'); assert.equal(n.shopee_partner_id, '2002'); assert.equal(n.shopee_app, 'app2')
  assert.equal(foto(linha('a22d')), antes, 'loja principal sem nenhuma alteração')
})

test('callback app2: TRAVAS — nenhuma delas grava nada nem chama a Shopee', async () => {
  let chamadas = 0
  registro.axiosPost = async () => { chamadas++; return { data: { access_token: 'X', refresh_token: 'Y', expire_in: 1 } } }
  const casos = [
    ['loja do app principal (351876554) recusada', `/shopee/app2/callback?code=abc&shop_id=351876554&t=${ticket('shopee-app2', '59f8')}`, /já está conectada/],
    ['conta principal com ticket do app2 recusada', `/shopee/app2/callback?code=abc&shop_id=998877&t=${ticket('shopee-app2', 'a22d')}`, /não é do segundo aplicativo/],
    ['ticket do app principal recusado', `/shopee/app2/callback?code=abc&shop_id=998877&t=${ticket('shopee', '59f8')}`, /inválido/],
    ['sem ticket recusado', '/shopee/app2/callback?code=abc&shop_id=998877', /inválido/],
    ['shop_id estranho recusado', `/shopee/app2/callback?code=abc&shop_id=1%20or%201&t=${ticket('shopee-app2', '59f8')}`, /code\/shop_id/]
  ]
  for (const [nome, url, motivo] of casos) {
    const antes = foto(registro.db.ml_accounts)
    const r = await chamar(app, 'GET', url)
    assert.match(decodeURIComponent(r.location || ''), /shopee_error=/, nome); assert.match(decodeURIComponent(r.location || ''), motivo, nome)
    assert.equal(foto(registro.db.ml_accounts), antes, nome + ': nada gravado')
  }
  assert.equal(chamadas, 0, 'a Shopee não foi chamada em nenhuma trava')
  // conta do app2 já conectada a OUTRA loja não troca de loja
  preparar(); Object.assign(linha('59f8'), { ml_user_id: '555', access_token: 'AT-555', refresh_token: 'RT-555', expires_at: futuro() })
  let r = await chamar(app, 'GET', `/shopee/app2/callback?code=abc&shop_id=998877&t=${ticket('shopee-app2', '59f8')}`)
  assert.match(decodeURIComponent(r.location), /já está conectada a outra loja/); assert.equal(linha('59f8').access_token, 'AT-555')
  // apelido repetido na empresa (os pedidos são separados pelo apelido)
  preparar([{ id: 'dup', nickname: 'tarcisiompereira@hotmail.com', platform: 'mercadolivre', ml_user_id: '42', active: true, empresa_id: E }])
  r = await chamar(app, 'GET', `/shopee/app2/callback?code=abc&shop_id=998877&t=${ticket('shopee-app2', '59f8')}`)
  assert.match(decodeURIComponent(r.location), /mesmo nome/); assert.equal(linha('59f8').access_token, null)
  assert.equal(chamadas, 0)
})

test('callback do app PRINCIPAL nunca grava na conta do app2', async () => {
  registro.axiosPost = async () => ({ data: { access_token: 'AT-P', refresh_token: 'RT-P', expire_in: 14400 } })
  const antes = foto(linha('59f8'))
  const r = await chamar(app, 'GET', `/shopee/callback?code=abc&shop_id=998877&t=${ticket('shopee', '59f8')}`)
  assert.match(decodeURIComponent(r.location || ''), /segundo aplicativo/)
  assert.equal(foto(linha('59f8')), antes)
})

// ── renovação e chamadas: cada loja com o SEU app ──
test('renovação e chamadas: loja do app2 renova e lê com o app2; a principal continua com o app de sempre', async () => {
  Object.assign(linha('59f8'), { ml_user_id: '998877', access_token: 'AT-VELHO', refresh_token: 'RT-NOVA', expires_at: vencido(), shopee_partner_id: '2002' })
  const fotoPrincipal = foto(linha('a22d'))
  const posts = [], gets = []
  registro.axiosPost = async (url, corpo) => { posts.push([url, corpo]); return { data: { access_token: 'AT-RENOVADO', refresh_token: 'RT-RENOVADO', expire_in: 14400 } } }
  registro.axiosGet = async (url, op) => { gets.push([url, op && op.params]); return { data: { response: { item: [], has_next_page: false } } } }
  const r = await chamar(app, 'POST', '/api/shopee/import-products', { headers: { 'x-admin-token': TOKEN_ADMIN }, body: { empresa_id: E } })
  assert.equal(r.status, 200)
  for (let i = 0; i < 80 && gets.length < 2; i++) await espera(25)
  // renovação: SÓ a loja do app2 (a principal não venceu), com as credenciais do app2
  assert.equal(posts.length, 1)
  const u = new URL(posts[0][0])
  assert.equal(u.pathname, '/api/v2/auth/access_token/get'); assert.equal(u.searchParams.get('partner_id'), '2002')
  assert.equal(u.searchParams.get('sign'), hmac('chave-app2', `2002/api/v2/auth/access_token/get${u.searchParams.get('timestamp')}`))
  assert.deepEqual(posts[0][1], { refresh_token: 'RT-NOVA', shop_id: 998877, partner_id: 2002 })
  assert.equal(linha('59f8').access_token, 'AT-RENOVADO')
  // leitura: cada loja assinada com o próprio app
  const porLoja = Object.fromEntries(gets.map(([url, p]) => [String(p.shop_id), { partner: p.partner_id, sign: p.sign, ts: p.timestamp, token: p.access_token, url }]))
  assert.equal(porLoja['351876554'].partner, 1001); assert.equal(porLoja['351876554'].token, 'AT-ADAO')
  assert.equal(porLoja['351876554'].sign, hmac('chave-principal', `1001/api/v2/product/get_item_list${porLoja['351876554'].ts}AT-ADAO351876554`))
  assert.equal(porLoja['998877'].partner, 2002); assert.equal(porLoja['998877'].token, 'AT-RENOVADO')
  assert.equal(porLoja['998877'].sign, hmac('chave-app2', `2002/api/v2/product/get_item_list${porLoja['998877'].ts}AT-RENOVADO998877`))
  // a linha da loja principal não recebeu nenhuma gravação
  assert.equal(foto(linha('a22d')), fotoPrincipal, 'loja principal sem nenhuma alteração')
  for (let i = 0; i < 40; i++) { const s = JSON.parse((await chamar(app, 'GET', '/api/shopee/import-products/status', { headers: { 'x-admin-token': TOKEN_ADMIN } })).texto); if (!s.running && !(s.status && s.status.running)) break; await espera(25) }
})

test('estoque: o cliente Shopee assina cada loja com o app dela (principal idêntico ao de antes)', async () => {
  const { criarShopee } = require('../src/estoque/plataformas')
  const a = criarAppsShopee(process.env)
  const vistos = []
  const axiosF = { get: async (url, op) => { vistos.push([url, op.params]); return { data: { response: { item_list: [] } } } }, post: async () => ({ data: {} }) }
  const antigo = criarShopee({ axios: axiosF, host: 'https://partner.shopeemobile.com', partnerId: '1001', assinar: (p, t, k, s) => a.assinar(a.principal, p, t, k, s), getToken: async (c) => c.access_token, refreshToken: async () => null })
  const novo = criarShopee({ axios: axiosF, host: 'https://partner.shopeemobile.com', partnerId: '1001', assinar: (p, t, k, s) => a.assinar(a.principal, p, t, k, s), getToken: async (c) => c.access_token, refreshToken: async () => null,
    appDaConta: (c) => { const x = a.appDe(c); if (!x || !x.habilitado) throw new Error('aplicativo desligado'); return { host: x.host, partnerId: x.partnerId, assinar: (p, t, k, s) => a.assinar(x, p, t, k, s) } } })
  const P = { nickname: 'Adao', ml_user_id: '351876554', access_token: 'AT-ADAO' }
  await antigo.lerItens(P, ['1']); await novo.lerItens(P, ['1'])
  const [v1, v2] = vistos.map((x) => ({ ...x[1], timestamp: 0, sign: undefined }))
  assert.deepEqual(v1, v2, 'loja principal: mesmos parâmetros antes e depois'); assert.equal(vistos[0][0], vistos[1][0])
  await novo.lerItens({ nickname: 'Nova', ml_user_id: '998877', access_token: 'AT-N', shopee_app: 'app2' }, ['2'])
  assert.equal(vistos[2][1].partner_id, 2002)
  await assert.rejects(novo.lerItens({ nickname: 'X', ml_user_id: '1', access_token: 'A', shopee_app: 'desconhecido' }, ['3']), /aplicativo desligado/)
  assert.equal(novo.ehSandbox(P), false); assert.equal(novo.ehSandbox(), false)
})

test('rastreio: a loja do pedido é procurada DENTRO da empresa do pedido (mesmo apelido em outra empresa não vale)', async () => {
  preparar([{ id: 'outra', nickname: 'Adao Materiais Shopee', platform: 'shopee', ml_user_id: '777', active: true, empresa_id: 'e2', access_token: 'AT-OUTRA', refresh_token: 'R', expires_at: futuro() }])
  registro.db.ml_orders = [{ id: 'o1', ml_order_id: 'SN1', empresa_id: E, account_nickname: 'Adao Materiais Shopee', platform: 'shopee', status: 'aguardando', tracking_number: null, created_at_ml: '2026-12-01' }]
  const gets = []
  registro.axiosGet = async (url, op) => { gets.push(op.params); return { data: { response: { tracking_number: 'BR123' } } } }
  await chamar(app, 'POST', '/api/shopee/check-tracking', { headers: { 'x-admin-token': TOKEN_ADMIN } })
  for (let i = 0; i < 40 && !gets.length; i++) await espera(25)
  assert.equal(gets.length, 1); assert.equal(gets[0].shop_id, 351876554, 'usou a loja da MESMA empresa do pedido'); assert.equal(gets[0].access_token, 'AT-ADAO')
})

test('pedidos: cada loja é sincronizada com o SEU app e cada pedido fica com a SUA conta (sem mistura)', async () => {
  Object.assign(linha('59f8'), { ml_user_id: '998877', access_token: 'AT-NOVA', refresh_token: 'RT-NOVA', expires_at: futuro(), shopee_partner_id: '2002' })
  const fotoPrincipal = foto(linha('a22d'))
  const assinaturas = []
  registro.axiosPost = async () => { throw new Error('nenhuma renovação esperada') }
  registro.axiosGet = async (url, op) => {
    const p = (op && op.params) || {}; const path = new URL(url).pathname
    const chave = p.partner_id === 1001 ? 'chave-principal' : p.partner_id === 2002 ? 'chave-app2' : '?'
    assinaturas.push({ shop: p.shop_id, partner: p.partner_id, ok: p.sign === hmac(chave, `${p.partner_id}${path}${p.timestamp}${p.access_token}${p.shop_id}`), token: p.access_token })
    const sn = `SN-${p.shop_id}`
    if (path.endsWith('get_order_list')) return { data: { response: { order_list: p.time_from > Date.now() / 1000 - 16 * 86400 ? [{ order_sn: sn }] : [], more: false } } }
    if (path.endsWith('get_order_detail')) return { data: { response: { order_list: [{ order_sn: sn, order_status: 'READY_TO_SHIP', create_time: Math.floor(Date.now() / 1000), total_amount: 10, item_list: [], fulfillment_flag: 'fulfilled_by_local_seller' }] } } }
    return { data: { response: {} } }
  }
  const r = await chamar(app, 'POST', '/api/sync', { headers: { 'x-admin-token': TOKEN_ADMIN } })
  assert.equal(r.status, 200)
  const porLoja = {}
  for (const a of assinaturas) { (porLoja[a.shop] = porLoja[a.shop] || new Set()).add(`${a.partner}|${a.ok}|${a.token}`) }
  assert.deepEqual([...porLoja[351876554]], ['1001|true|AT-ADAO'], 'loja principal: sempre o app principal, assinatura certa')
  assert.deepEqual([...porLoja[998877]], ['2002|true|AT-NOVA'], 'loja nova: sempre o app2, assinatura certa')
  const pedidos = registro.db.ml_orders.map((o) => `${o.ml_order_id}|${o.account_nickname}|${o.empresa_id}`).sort()
  assert.deepEqual(pedidos, ['SN-351876554|Adao Materiais Shopee|e1', 'SN-998877|tarcisiompereira@hotmail.com|e1'])
  assert.equal(foto(linha('a22d')), fotoPrincipal)
})
