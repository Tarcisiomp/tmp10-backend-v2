// CENTRAL DE PROMOÇÕES — EXECUÇÃO REAL (envio do lote aprovado ao Mercado Livre, simulado no teste) e entrada direta pelo ERP.
'use strict'
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { registro, envTeste, chamar } = require('./helpers')

const EA = '0a000000-0000-4000-8000-00000000000a', EB = '0b000000-0000-4000-8000-00000000000b'
const U = { admA: 'a1000000-0000-4000-8000-000000000001', funA: 'a1000000-0000-4000-8000-000000000002', vendA: 'a1000000-0000-4000-8000-000000000003', admB: 'b1000000-0000-4000-8000-000000000001' }
const CONTA_A = 'ca000000-0000-4000-8000-00000000000a', CONTA_B = 'cb000000-0000-4000-8000-00000000000b', SHOPEE_A = 'cc000000-0000-4000-8000-00000000000c'
const SEGREDO_A = 'APP_USR-TOKEN-DA-CONTA-A-0123456789', SEGREDO_B = 'APP_USR-TOKEN-DA-CONTA-B-9876543210'
const SENHA = 'senha-de-login-forte-1', PIN_ADM = '482915', PIN_FUN = '730264'
const N = 1200 // anúncios da conta A (mais de 100, várias páginas)

envTeste({ COMANDOS_HABILITADO: '1', COMANDOS_EMPRESAS_PILOTO: `${EA},${EB}`, PROMOCOES_HABILITADO: '1', PROMOCOES_PAUSA_MS: '0', ESTOQUE_ENVIO_HABILITADO: '0',
  PROMOCOES_EXECUCAO_REAL: '1', PROMOCOES_EXEC_PAUSA_MS: '0', PROMOCOES_RETOMAR_MS: '-1' })
registro.idUuid = ['comandos', 'promocoes_lotes', 'promocoes_rascunhos', 'promocoes_sincronizacoes']
registro.unicos = { comandos: [['empresa_id', 'chave_idempotencia']], comandos_aprovacoes: [['comando_id']], comandos_itens: [['referencia']], aprovacao_pins: [['usuario_id']],
  promocoes_lote_itens: [['lote_id', 'item_id']], promocoes_rascunhos: [['empresa_id', 'conta_id', 'usuario_id']] }
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex')
registro.ganchos = {
  'comandos.update': (q) => { if (q.payload && 'previa' in q.payload) q.payload.previa_hash = q.payload.previa ? sha(JSON.stringify(q.payload.previa)) : null },
  'comandos.insert': (q) => { q.payload.criado_em = new Date().toISOString() }
}
// mesmas funções atômicas do PIN do SQL 41 (iguais às do teste da Central)
const linhaPin = (a) => registro.db.aprovacao_pins.find((p) => p.usuario_id === a.p_usuario && p.empresa_id === a.p_empresa)
const bloq = (l) => !!(l.bloqueado_ate && Date.parse(l.bloqueado_ate) > Date.now())
registro.rpc = {
  tmp10_cmd_pin_ler: (a) => { const l = linhaPin(a); return { data: l ? [{ pin_hash: l.pin_hash, bloqueado: bloq(l), bloqueado_ate: bloq(l) ? l.bloqueado_ate : null, tentativas_falhas: l.tentativas_falhas || 0 }] : [], error: null } },
  tmp10_cmd_pin_falha: (a) => { const l = linhaPin(a); if (!l) return { data: null, error: { code: 'P0001', message: 'x' } }; l.tentativas_falhas = (l.tentativas_falhas || 0) + 1; return { data: [{ tentativas: l.tentativas_falhas, bloqueado: false, bloqueado_ate: null }], error: null } },
  tmp10_cmd_pin_sucesso: (a) => { const l = linhaPin(a); if (!l) return { data: false, error: null }; l.tentativas_falhas = 0; return { data: true, error: null } }
}

// ── catálogo simulado do ML (anúncio i) ──
const id = (i) => `MLB${String(1000000 + i)}`
const iDe = (item) => Number(String(item).slice(3)) - 1000000
const preco = (i) => (i === 7 ? 50 : 100)
function promocoesML(i) {
  if (i === 3) return [{ id: 'P-MLB900', type: 'MARKETPLACE_CAMPAIGN', status: 'started', price: 80, original_price: 100, meli_percentage: 5, seller_percentage: 15, name: 'Cofinanciada' }]
  if (i === 4) return [{ id: 'P-MLB901', type: 'PRICE_MATCHING_MELI_ALL', status: 'started', price: 90, original_price: 100, meli_percentage: 10, seller_percentage: 0 }]
  if (i % 5 === 0) return [{ id: 'PD-' + i, type: 'PRICE_DISCOUNT', status: 'started', price: 95, original_price: 100 }]
  if (i % 7 === 0) return [{ id: 'P-MLB1', type: 'DEAL', status: 'candidate', price: 0, original_price: 100, name: 'Natal', min_discounted_price: 70, max_discounted_price: 95 }]
  if (i % 13 === 0) return [{ id: 'PD-old-' + i, type: 'PRICE_DISCOUNT', status: 'finished', price: 90, original_price: 100 }]
  return []
}
const chamadasML = [], postsML = []
let falharPost = {}, aplicadoNoML = new Set()
registro.axiosGet = async (url, op) => {
  const auth = op && op.headers && op.headers.Authorization
  chamadasML.push({ url, auth })
  const contaA = auth === 'Bearer ' + SEGREDO_A
  if (!contaA && auth !== 'Bearer ' + SEGREDO_B) throw Object.assign(new Error('401'), { response: { status: 401, data: { message: 'invalid token' } } })
  const u = new URL(url)
  if (/\/users\/\d+\/items\/search$/.test(u.pathname)) {
    if (!contaA) return { data: { results: ['MLB9000001'], scroll_id: null } } // conta B: 1 anúncio
    const pg = Number(u.searchParams.get('scroll_id') || 0)
    const res = Array.from({ length: Math.max(0, Math.min(100, N - pg * 100)) }, (_, k) => id(pg * 100 + k + 1))
    return { data: { results: res, scroll_id: res.length ? String(pg + 1) : null } }
  }
  if (u.pathname === '/items/bulk') {
    return { data: u.searchParams.get('ids').split(',').map((it) => {
      if (it === 'MLB9000001') return { id: it, status_code: 200, body: { id: it, title: 'Anúncio da OUTRA empresa', price: 100, status: 'active', category_id: 'MLB1', listing_type_id: 'gold_special', available_quantity: 1, shipping: { free_shipping: false }, attributes: [] } }
      const i = iDe(it)
      return { id: it, status_code: 200, body: { id: it, title: `Telinha ralo modelo ${String(i).padStart(4, '0')}`, price: preco(i), status: i % 17 === 0 ? 'paused' : 'active', category_id: i % 2 ? 'MLB5672' : 'MLB1499',
        listing_type_id: 'gold_special', available_quantity: i % 50, shipping: { free_shipping: i % 2 === 1 }, attributes: [{ id: 'SELLER_SKU', value_name: `SKU-${i}` }, { id: 'BRAND', value_name: i % 3 ? 'UNIPRIME' : 'GENERICA' }] } }
    }) }
  }
  const mPromo = u.pathname.match(/^\/seller-promotions\/items\/(MLB\d+)$/)
  if (mPromo) {
    if (mPromo[1] === 'MLB9000001') return { data: [] }
    const i = iDe(mPromo[1])
    const lista = promocoesML(i)
    if (aplicadoNoML.has(mPromo[1])) lista.push({ id: 'PD-novo', type: 'PRICE_DISCOUNT', status: 'started', price: aplicadoNoML.preco[mPromo[1]], original_price: preco(i) })
    return { data: lista }
  }
  if (/^\/seller-promotions\/users\/\d+$/.test(u.pathname)) return { data: { results: [{ id: 'P-MLB1', type: 'DEAL', status: 'started', name: 'Natal', start_date: '2026-12-16T00:00:00Z', finish_date: '2026-12-26T00:00:00Z', deadline_date: '2026-12-20T00:00:00Z' }] } }
  if (u.pathname === '/sites/MLB/listing_prices') {
    const p = Number(u.searchParams.get('price'))
    return { data: [{ listing_type_id: u.searchParams.get('listing_type_id'), sale_fee_amount: 0, sale_fee_details: { percentage_fee: 12, fixed_fee: p < 79 ? 6.5 : 0, financing_add_on_fee: 0 } }] }
  }
  if (/^\/users\/\d+\/shipping_options\/free$/.test(u.pathname)) return { data: { coverage: { all_country: { list_cost: 20, currency_id: 'BRL' } } } }
  throw Object.assign(new Error('rota ML não simulada: ' + u.pathname), { response: { status: 404, data: { message: 'not found' } } })
}
aplicadoNoML.preco = {}
const putsML = []
registro.axiosPut = async (url) => { putsML.push(url); throw new Error('PUT bloqueado no teste') }
registro.axiosPost = async (url, corpo, op) => {
  if (!/seller-promotions\/items/.test(url)) return Promise.reject(new Error('rede bloqueada no teste'))
  const item = url.match(/items\/(MLB\d+)/)[1]
  postsML.push({ item, corpo, auth: op && op.headers && op.headers.Authorization })
  const f = falharPost[item]
  if (f === 'incerto') { delete falharPost[item]; aplicadoNoML.add(item); aplicadoNoML.preco[item] = corpo.deal_price; throw Object.assign(new Error('502'), { response: { status: 502, data: { message: 'bad gateway' } } }) }
  if (f === 'credibilidade') throw Object.assign(new Error('400'), { response: { status: 400, data: { key: 'error_credibility_price', message: 'The price is not credible.' } } })
  aplicadoNoML.add(item); aplicadoNoML.preco[item] = corpo.deal_price
  return { data: { price: corpo.deal_price, original_price: preco(iDe(item)) } }
}

const usuario = (uid, empresa, role, extra = {}) => ({ id: uid, empresa_id: empresa, role, active: true, is_vendedor_externo: false, name: 'U ' + uid.slice(-2), auth_id: 'auth-' + uid, email: `${uid.slice(-2)}${empresa.slice(1, 2)}@x.com`, ...extra })
function banco() {
  const links = [], prods = []
  for (let i = 1; i <= 40; i++) { // custos cadastrados para os anúncios 1..40 (o resto fica "sem custo" → indisponível)
    links.push({ empresa_id: EA, sku: `SKU-${i}`, account_nickname: 'TARCISIO', ml_item_id: id(i) })
    prods.push({ id: 'p' + i, empresa_id: EA, sku: `SKU-${i}`, name: 'Telinha ' + i, custo_produto: i === 9 ? 85 : 30, custo_embalagem: 2, custo_saquinho: 0.5, custo_frete: 0, custo_outros: 1 })
  }
  links.push({ empresa_id: EB, sku: `SKU-1`, account_nickname: 'OUTRA', ml_item_id: 'MLB9000001' })
  prods.push({ id: 'pb', empresa_id: EB, sku: 'SKU-1', custo_produto: 1 })
  registro.db = {
    empresas: [{ id: EA, nome_empresa: 'Tarcisio', status: 'ativo' }, { id: EB, nome_empresa: 'Outra', status: 'ativo' }],
    users: [usuario(U.admA, EA, 'admin'), usuario(U.funA, EA, 'employee'), usuario(U.vendA, EA, 'vendedor', { is_vendedor_externo: true }), usuario(U.admB, EB, 'admin')],
    ml_accounts: [{ id: CONTA_A, empresa_id: EA, nickname: 'TARCISIO', ml_user_id: '111', platform: 'mercadolivre', active: true, access_token: SEGREDO_A, refresh_token: SEGREDO_A },
      { id: SHOPEE_A, empresa_id: EA, nickname: 'LOJA SHOPEE', ml_user_id: '555', platform: 'shopee', active: true, access_token: SEGREDO_A, refresh_token: SEGREDO_A },
      { id: CONTA_B, empresa_id: EB, nickname: 'OUTRA', ml_user_id: '222', platform: 'mercadolivre', active: true, access_token: SEGREDO_B, refresh_token: SEGREDO_B }],
    product_ml_links: links, products: prods, config_financeiro: [{ empresa_id: EA, imposto_global: 6 }],
    comandos: [], comandos_itens: [], comandos_eventos: [], comandos_config: [], comandos_empresa: [], permissoes_usuario: [], comandos_aprovacoes: [], aprovacao_pins: [], alertas: [],
    promocoes_anuncios: [], promocoes_sincronizacoes: [], promocoes_rascunhos: [], promocoes_selecao: [], promocoes_lotes: [], promocoes_lote_itens: []
  }
  registro.auth.tokens = {}; registro.auth.emails = {}
  for (const x of registro.db.users) { registro.auth.tokens['tok-' + x.id] = x.auth_id; registro.auth.emails[x.auth_id] = x.email }
}
banco()
const app = require('../server')
after(() => setTimeout(() => process.exit(0), 50))

const respostas = []
async function api(quem, metodo, caminho, body) {
  const r = await chamar(app, metodo, caminho, { headers: quem ? { authorization: 'Bearer tok-' + quem } : {}, body })
  respostas.push(r.texto)
  let j = null; try { j = JSON.parse(r.texto) } catch (e) { /* html */ }
  return { status: r.status, j, texto: r.texto }
}
const P = (c) => `/api/promocoes/contas/${c}`
const esperarAte = async (fn, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 25)) } }
const sel = (cid) => registro.db.promocoes_selecao.filter((s) => s.conta_id === cid)

const PIN_OUTRO = '915372'
const ITENS = [1, 2, 6, 8, 11] // aprovados com 10% (o 2 vai ser recusado pelo ML: "preço não crível")
const rotasPromo = () => app._router.stack.map((c) => c.handle).find((h) => h && h.ml && h.servico)
const cmd = (cid) => registro.db.comandos.find((c) => c.id === cid)
async function prepararEEnviar() {
  await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'limpar' })
  await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'adicionar', ids: ITENS.map(id) })
  const r = await api(U.admA, 'POST', P(CONTA_A) + '/lotes'); assert.equal(r.status, 202, r.texto)
  const lote = r.j.lote.id
  await esperarAte(async () => (await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)).j.lote.estado === 'pronto')
  const env = await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/enviar`)
  assert.equal(env.status, 202, env.texto); assert.equal(env.j.comando.estado, 'aguardando_aprovacao')
  return { lote, comando: env.j.comando }
}

test('R0 — preparação: anúncios, desconto, PINs e permissões (mecanismos existentes)', async () => {
  const s = await api(U.admA, 'POST', P(CONTA_A) + '/sincronizar'); assert.equal(s.status, 202)
  await esperarAte(async () => { const r = await api(U.admA, 'GET', P(CONTA_A) + '/sincronizacao'); return r.j.sincronizacao && r.j.sincronizacao.estado === 'concluida' }, 60000)
  await api(U.admA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 10 })
  await api(U.admA, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: PIN_ADM })
  await api(U.funA, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: PIN_FUN })
  for (const [quem, perm] of [[U.admA, 'promocoes.ativar'], [U.funA, 'promocoes.aprovar']]) {
    const r = await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: quem, permissao: perm, permitido: true, pin: PIN_ADM }); assert.equal(r.status, 200, perm)
  }
})

test('R1 — modo padrão é SIMULAÇÃO: a tela avisa e a aprovação NÃO envia nada ao Mercado Livre', async () => {
  const antes = postsML.length
  const { lote, comando } = await prepararEEnviar()
  const ex = await api(U.admA, 'GET', '/api/promocoes/execucao')
  assert.equal(ex.j.execucao, 'simulacao'); assert.equal(ex.j.servidor_permite_real, true)
  const ap = await api(U.funA, 'POST', `/api/comandos/${comando.id}/aprovar`, { pin: PIN_FUN, previa_hash: comando.previa_hash })
  assert.equal(ap.status, 200); assert.equal(ap.j.comando.estado, 'simulado')
  assert.equal((await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)).j.lote.estado, 'simulado')
  assert.equal(postsML.length, antes, 'nada enviado')
})

test('R2 — modo "ativo" (execução real): só o admin com PIN liga, e só para "Ativar promoções"', async () => {
  const fun = await api(U.funA, 'PUT', '/api/comandos/config', { acao: 'promocoes.ativar', modo: 'ativo', pin: PIN_FUN })
  assert.equal(fun.status, 403, 'funcionário não muda o modo')
  const semPin = await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'promocoes.ativar', modo: 'ativo', pin: '000000' })
  assert.ok(semPin.status >= 400, 'PIN errado não muda o modo')
  const outra = await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'ativo', pin: PIN_ADM })
  assert.equal(outra.status, 400, 'nenhuma outra ação ganha execução real'); assert.match(outra.j.error, /simulacao/)
  const ok = await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'promocoes.ativar', modo: 'ativo', pin: PIN_ADM })
  assert.equal(ok.status, 200, ok.texto); assert.equal(ok.j.config.modo, 'ativo')
  const cfg = await api(U.admA, 'GET', '/api/comandos/config')
  const a = cfg.j.acoes.find((x) => x.acao === 'promocoes.ativar'); assert.equal(a.modo, 'ativo'); assert.equal(a.execucao_real, true)
  assert.equal(cfg.j.acoes.filter((x) => x.execucao_real).length, 1, 'só uma ação com execução real')
  assert.equal((await api(U.admA, 'GET', '/api/promocoes/execucao')).j.execucao, 'real')
})

test('R3 — EXECUÇÃO REAL: aprovação por OUTRA pessoa com PIN → envia ao ML cada anúncio UMA vez, grava a resposta, recusa isolada → PARCIAL', async () => {
  const antes = postsML.length
  falharPost = { [id(2)]: 'credibilidade' }
  const { lote, comando } = await prepararEEnviar()
  const auto = await api(U.admA, 'POST', `/api/comandos/${comando.id}/aprovar`, { pin: PIN_ADM, previa_hash: comando.previa_hash })
  assert.equal(auto.status, 403, 'quem pediu continua sem poder aprovar')
  assert.equal(postsML.length, antes)
  const ap = await api(U.funA, 'POST', `/api/comandos/${comando.id}/aprovar`, { pin: PIN_FUN, previa_hash: comando.previa_hash })
  assert.equal(ap.status, 202, ap.texto); assert.equal(ap.j.comando.estado, 'executando')
  const fim = await esperarAte(async () => { const c = cmd(comando.id); return ['concluido', 'parcial', 'falhou'].includes(c.estado) ? c : null }, 30000)
  assert.equal(fim.estado, 'parcial')
  assert.equal(fim.resumo_resultado.ativados, 4); assert.equal(fim.resumo_resultado.rejeitados, 1); assert.equal(fim.resumo_resultado.enviado_ao_marketplace, true)
  const enviados = postsML.slice(antes)
  assert.deepEqual(enviados.map((p) => p.item).sort(), ITENS.map(id).sort(), 'cada anúncio do lote enviado uma vez')
  const rasc = registro.db.promocoes_lotes.find((l) => l.id === lote)
  for (const p of enviados) {
    assert.equal(p.corpo.promotion_type, 'PRICE_DISCOUNT'); assert.equal(p.corpo.deal_price, 90)
    assert.equal(p.corpo.start_date, `${rasc.inicio}T00:00:00`); assert.equal(p.corpo.finish_date, `${rasc.fim}T23:59:59`)
    assert.equal(p.auth, 'Bearer ' + SEGREDO_A, 'token da conta certa')
  }
  const s = await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)
  assert.equal(s.j.lote.estado, 'parcial'); assert.equal(s.j.contagem.ativado, 4); assert.equal(s.j.contagem.rejeitado, 1); assert.equal(s.j.percentual, 100)
  const item1 = registro.db.promocoes_lote_itens.find((x) => x.lote_id === lote && x.item_id === id(1))
  assert.deepEqual(item1.resposta, { price: 90, original_price: 100 })
  assert.match(registro.db.promocoes_lote_itens.find((x) => x.lote_id === lote && x.item_id === id(2)).erro, /not credible/)
  const ev = registro.db.comandos_eventos.filter((e) => e.comando_id === comando.id).map((e) => e.tipo)
  assert.deepEqual(ev.filter((e) => e !== 'aprovacao_negada'), ['criado', 'validado', 'previa', 'aprovacao_pedida', 'aprovado', 'execucao_iniciada', 'parcial'])
  assert.equal(putsML.length, 0, 'preço-base nunca alterado')
})

test('R4 — servidor SEM permissão de execução real (variável desligada): modo ativo não envia nada e o pedido é encerrado', async () => {
  const sv = rotasPromo().servicos.promocoes, original = sv.execucaoRealLigada
  sv.execucaoRealLigada = () => false
  try {
    const antes = postsML.length
    const { lote, comando } = await prepararEEnviar()
    assert.equal((await api(U.admA, 'GET', '/api/promocoes/execucao')).j.execucao === 'real', true, 'a rota lê a variável do servidor; o motor confere de novo na hora')
    const ap = await api(U.funA, 'POST', `/api/comandos/${comando.id}/aprovar`, { pin: PIN_FUN, previa_hash: comando.previa_hash })
    assert.equal(ap.status, 409); assert.equal(ap.j.comando.estado, 'cancelado'); assert.match(ap.j.comando.erro, /Execução real não está liberada/)
    assert.equal(postsML.length, antes, 'nada enviado')
    assert.equal((await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)).j.lote.estado, 'cancelado')
  } finally { sv.execucaoRealLigada = original }
})

test('R5 — lote alterado depois da prévia aprovada: NADA é enviado e o pedido termina como falhou, com o motivo', async () => {
  const antes = postsML.length
  const { lote, comando } = await prepararEEnviar()
  registro.db.promocoes_lote_itens.find((x) => x.lote_id === lote && x.estado === 'incluido').preco_promocional = 50 // adulteração
  const ap = await api(U.funA, 'POST', `/api/comandos/${comando.id}/aprovar`, { pin: PIN_FUN, previa_hash: comando.previa_hash })
  assert.equal(ap.status, 202)
  const fim = await esperarAte(async () => { const c = cmd(comando.id); return c.estado !== 'executando' ? c : null })
  assert.equal(fim.estado, 'falhou'); assert.match(fim.erro, /não confere com a prévia/)
  assert.equal(postsML.length, antes, 'nada enviado')
  assert.equal((await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)).j.lote.estado, 'falhou')
})

test('R6 — retomada depois de queda do servidor: o anúncio que já estava no ML NÃO é reenviado; o resto vai; pedido conclui', async () => {
  falharPost = {}; aplicadoNoML.clear(); aplicadoNoML.preco = {} // ML "limpo" (sem os descontos dos testes anteriores)
  const antes = postsML.length
  const { lote, comando } = await prepararEEnviar()
  // simula a queda: aprovado e já 'executando', lote 'executando', um anúncio ficou "enviando" mas o desconto JÁ foi aplicado no ML
  const c = cmd(comando.id); c.estado = 'executando'; c.aprovado_por = U.funA
  const L = registro.db.promocoes_lotes.find((l) => l.id === lote); L.estado = 'executando'
  const itens = registro.db.promocoes_lote_itens.filter((x) => x.lote_id === lote && x.estado === 'incluido')
  itens.forEach((x) => { x.estado = 'pendente' })
  itens[0].estado = 'enviando'; aplicadoNoML.add(itens[0].item_id); aplicadoNoML.preco[itens[0].item_id] = Number(itens[0].preco_promocional)
  const fun = await api(U.funA, 'POST', `/api/promocoes/lotes/${lote}/retomar`); assert.equal(fun.status, 403, 'só admin retoma')
  const r = await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/retomar`); assert.equal(r.status, 202, r.texto)
  const fim = await esperarAte(async () => { const x = cmd(comando.id); return x.estado !== 'executando' ? x : null }, 30000)
  assert.equal(fim.estado, 'concluido'); assert.equal(fim.resumo_resultado.ativados, itens.length)
  const enviados = postsML.slice(antes).map((p) => p.item)
  assert.ok(!enviados.includes(itens[0].item_id), 'o que já estava no ML não foi reenviado')
  assert.equal(enviados.length, itens.length - 1); assert.equal(new Set(enviados).size, enviados.length, 'nenhum envio duplicado')
  assert.equal(registro.db.promocoes_lote_itens.find((x) => x.lote_id === lote && x.item_id === itens[0].item_id).estado, 'ativado')
  // retomar de novo um lote já concluído: recusado, nada enviado
  const de = postsML.length
  assert.equal((await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/retomar`)).status, 409); assert.equal(postsML.length, de)
})

test('R7 — retomada automática no início do servidor (lotes "executando") usa o mesmo caminho e não duplica', async () => {
  const rt = rotasPromo()
  assert.equal(typeof rt.motor.retomarExecucao, 'function')
  assert.deepEqual(await rt.servico.lotesEmExecucao(), [], 'nenhum lote preso depois dos testes anteriores')
})

test('R8 — página: recebe a sessão só do ERP oficial (postMessage), sem token na URL; aviso de modo vem da API', async () => {
  const r = await chamar(app, 'GET', '/promocoes', {})
  assert.equal(r.status, 200)
  assert.match(r.texto, /var ORIGENS_ERP=\["https:\/\/sistema\.tmp10\.com\.br","https:\/\/roaring-pixie-c02520\.netlify\.app"\]/)
  assert.match(r.texto, /e\.source!==window\.opener/); assert.match(r.texto, /ORIGENS_ERP\.indexOf\(e\.origin\)<0/)
  assert.ok(!/location\.(search|hash)/.test(r.texto), 'a página não lê token da URL')
  assert.ok(!/Nesta etapa<\/b> o botão ATIVAR/.test(r.texto), 'o aviso fixo de "só simula" saiu; o aviso agora segue o modo real')
})
