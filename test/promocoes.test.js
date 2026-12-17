// CENTRAL DE PROMOÇÕES — testes de aceitação 1 a 9 da especificação, no SERVIDOR INTEIRO, com banco em memória e o
// Mercado Livre SIMULADO (respostas no formato da documentação oficial). Nada acessa produção nem a internet.
// As regras do BANCO (SQL 50) são testadas em PostgreSQL real: docs/sql/testes-promocoes/rodar-ciclo-sql50.sh.
const { test, after } = require('node:test')
// Estes testes cobrem o MECANISMO de prejuízo confirmado com limites configurados (o padrão da v7 é 0 = nenhum prejuízo).
process.env.PROMOCOES_PREJUIZO_MAX_ITEM_PCT = process.env.PROMOCOES_PREJUIZO_MAX_ITEM_PCT || '10'
process.env.PROMOCOES_PREJUIZO_MAX_LOTE = process.env.PROMOCOES_PREJUIZO_MAX_LOTE || '200'
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { registro, envTeste, chamar } = require('./helpers')
const { calcularItem, tarifaDaResposta } = require('../src/promocoes/calculo')
const { classificarPromocoes } = require('../src/promocoes/classificar')

const EA = '0a000000-0000-4000-8000-00000000000a', EB = '0b000000-0000-4000-8000-00000000000b'
const U = { admA: 'a1000000-0000-4000-8000-000000000001', funA: 'a1000000-0000-4000-8000-000000000002', vendA: 'a1000000-0000-4000-8000-000000000003', admB: 'b1000000-0000-4000-8000-000000000001' }
const CONTA_A = 'ca000000-0000-4000-8000-00000000000a', CONTA_B = 'cb000000-0000-4000-8000-00000000000b', SHOPEE_A = 'cc000000-0000-4000-8000-00000000000c'
const SEGREDO_A = 'APP_USR-TOKEN-DA-CONTA-A-0123456789', SEGREDO_B = 'APP_USR-TOKEN-DA-CONTA-B-9876543210'
const SENHA = 'senha-de-login-forte-1', PIN_ADM = '482915', PIN_FUN = '730264'
const N = 1200 // anúncios da conta A (mais de 100, várias páginas)

envTeste({ COMANDOS_HABILITADO: '1', COMANDOS_EMPRESAS_PILOTO: `${EA},${EB}`, PROMOCOES_HABILITADO: '1', PROMOCOES_PAUSA_MS: '0', ESTOQUE_ENVIO_HABILITADO: '0' })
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
  // o 10 fica SEM promoção: é o anúncio do cenário de prejuízo pequeno do TESTE 7 (com desconto próprio ativo ele seria inelegível)
  if (i % 5 === 0 && i !== 10) return [{ id: 'PD-' + i, type: 'PRICE_DISCOUNT', status: 'started', price: 95, original_price: 100 }]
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

// ═════════ unidade: cálculo e classificação ═════════
test('cálculo: conta exata — preço 100, 10% → lucro R$ 20,30 e margem 22,56% (todos os custos, sem duplicar)', () => {
  const c = calcularItem({ precoOriginal: 100, descontoPct: 10, produto: { custo_produto: 30, custo_embalagem: 2, custo_saquinho: 0.5, custo_frete: 0, custo_outros: 1 },
    impostoPct: 6, tarifa: { percentual: 12, fixa: 0, adicional: 0 }, frete: { valor: 20 } })
  assert.equal(c.preco_promocional, 90); assert.equal(c.valor_desconto, 10); assert.equal(c.comissao, 10.8); assert.equal(c.taxas, 0); assert.equal(c.frete, 20)
  assert.equal(c.impostos, 5.4); assert.equal(c.embalagem, 2.5); assert.equal(c.outros, 1); assert.equal(c.custo_produto, 30)
  assert.equal(c.liquido_receber, 59.2); assert.equal(c.lucro, 20.3); assert.equal(c.margem_pct, 22.56); assert.equal(c.situacao, 'lucro')
})
test('cálculo: aporte do Mercado Livre entra como receita (não é descontado do lucro da loja)', () => {
  const base = { precoOriginal: 100, descontoPct: 20, produto: { custo_produto: 30 }, impostoPct: 0, tarifa: { percentual: 10, fixa: 0, adicional: 0 }, frete: { valor: 0 } }
  const sem = calcularItem(base), com = calcularItem({ ...base, aporteMarketplace: 5 })
  assert.equal(com.lucro - sem.lucro, 5)
})
test('cálculo: dado faltando → indisponível, sem lucro "definitivo" (imposto, custo, comissão, frete)', () => {
  const ok = { precoOriginal: 100, descontoPct: 10, produto: { custo_produto: 30 }, impostoPct: 6, tarifa: { percentual: 12, fixa: 0 }, frete: { valor: 0 } }
  for (const [mudar, texto] of [[{ impostoPct: null }, /imposto não configurado/], [{ produto: { custo_produto: null } }, /custo do produto/], [{ produto: null }, /sem produto vinculado/], [{ tarifa: null }, /comissão/], [{ frete: null }, /frete/]]) {
    const c = calcularItem({ ...ok, ...mudar })
    assert.equal(c.situacao, 'indisponivel'); assert.equal(c.lucro, null); assert.equal(c.margem_pct, null); assert.match(c.pendencias.join(' '), texto)
  }
})
test('cálculo: cores — prejuízo, abaixo da margem mínima e lucro; tarifa lida da resposta oficial', () => {
  const b = { precoOriginal: 100, produto: { custo_produto: 60 }, impostoPct: 6, tarifa: { percentual: 12, fixa: 0 }, frete: { valor: 20 } }
  assert.equal(calcularItem({ ...b, descontoPct: 10 }).situacao, 'prejuizo')
  // 100 − 5% = 95; líquido 95 − 11,40 − 20 = 63,60; − imposto 5,70 − custo 40 = 17,90 → margem 18,84%: abaixo de 25%, acima de 15%
  assert.equal(calcularItem({ ...b, produto: { custo_produto: 40 }, descontoPct: 5, margemMinimaPct: 25 }).situacao, 'abaixo_minimo')
  assert.equal(calcularItem({ ...b, produto: { custo_produto: 40 }, descontoPct: 5, margemMinimaPct: 15 }).situacao, 'lucro')
  assert.deepEqual(tarifaDaResposta([{ listing_type_id: 'gold_pro', sale_fee_details: { percentage_fee: 16 } }, { listing_type_id: 'gold_special', sale_fee_details: { percentage_fee: 12, fixed_fee: 6.5, financing_add_on_fee: 1 } }], 'gold_special'), { percentual: 12, fixa: 6.5, adicional: 1 })
})
test('classificação: distingue sem promoção, desconto próprio, campanha, benefício do ML, compartilhado, convite e encerrada', () => {
  assert.equal(classificarPromocoes([]).situacao, 'sem_promocao')
  assert.equal(classificarPromocoes([{ type: 'PRICE_DISCOUNT', status: 'started' }]).situacao, 'desconto_proprio')
  assert.equal(classificarPromocoes([{ type: 'DEAL', status: 'started' }]).situacao, 'campanha_marketplace')
  assert.equal(classificarPromocoes([{ type: 'PRICE_MATCHING_MELI_ALL', status: 'started', meli_percentage: 10, seller_percentage: 0 }]).situacao, 'financiada_marketplace')
  assert.equal(classificarPromocoes([{ type: 'MARKETPLACE_CAMPAIGN', status: 'started', meli_percentage: 5, seller_percentage: 15 }]).situacao, 'compartilhado')
  const conv = classificarPromocoes([{ id: 'P-1', type: 'DEAL', status: 'candidate' }])
  assert.equal(conv.situacao, 'sem_promocao'); assert.equal(conv.candidatas.length, 1, 'convite é campanha disponível, não promoção ativa')
  assert.equal(classificarPromocoes([{ type: 'PRICE_DISCOUNT', status: 'finished' }]).teve_encerrada, true)
})

// ═════════ servidor ═════════
test('página /promocoes sem dados; rotas exigem sessão; vendedor externo não entra; Shopee aparece como não suportada', async () => {
  const p = await chamar(app, 'GET', '/promocoes')
  assert.equal(p.status, 200); assert.match(p.texto, /Central de Promoções/); assert.match(p.texto, /ATIVAR PROMOÇÕES/); assert.ok(!p.texto.includes(EA) && !p.texto.includes(SEGREDO_A))
  assert.equal((await api(null, 'GET', '/api/promocoes/contas')).status, 401)
  assert.equal((await api(U.vendA, 'GET', '/api/promocoes/contas')).status, 403)
  const c = await api(U.admA, 'GET', '/api/promocoes/contas')
  assert.equal(c.status, 200)
  assert.deepEqual(c.j.contas.map((x) => [x.apelido, x.plataforma, x.suportada]), [['TARCISIO', 'mercadolivre', true], ['LOJA SHOPEE', 'shopee', false]])
  const s = await api(U.admA, 'POST', P(SHOPEE_A) + '/sincronizar')
  assert.equal(s.status, 501); assert.match(s.j.error, /Shopee/)
})

test('TESTE 1 — Pesquisa: sincroniza pela API, pesquisa, separa sem promoção / promovidos / campanhas / elegíveis', async () => {
  const s = await api(U.admA, 'POST', P(CONTA_A) + '/sincronizar')
  assert.equal(s.status, 202)
  const fim = await esperarAte(async () => { const r = await api(U.admA, 'GET', P(CONTA_A) + '/sincronizacao'); return r.j.sincronizacao && r.j.sincronizacao.estado !== 'em_andamento' ? r.j.sincronizacao : null }, 60000)
  assert.equal(fim.estado, 'concluida'); assert.equal(fim.total, N); assert.equal(fim.erros, 0)
  assert.equal(registro.db.promocoes_anuncios.filter((a) => a.conta_id === CONTA_A).length, N, 'todos os anúncios, além de 100 e de 1.000')
  const todos = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?por_pagina=50')
  assert.equal(todos.j.total, N); assert.equal(todos.j.anuncios.length, 50)
  const porSku = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?q=SKU-1037')
  assert.deepEqual(porSku.j.anuncios.map((a) => a.item_id), [id(1037)])
  assert.equal((await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?q=' + id(12))).j.anuncios[0].item_id, id(12), 'por código do anúncio')
  const porNome = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?q=modelo%200042')
  assert.equal(porNome.j.anuncios[0].item_id, id(42))
  const generica = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?marca=GENERICA'); assert.equal(generica.j.total, N / 3)
  const cat = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?categoria=MLB1499'); assert.equal(cat.j.total, N / 2)
  const conta = (f) => registro.db.promocoes_anuncios.filter((a) => a.conta_id === CONTA_A && f(a)).length
  const sem = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?filtro=sem_promocao')
  assert.equal(sem.j.total, conta((a) => a.situacao_promo === 'sem_promocao'))
  const em = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?filtro=em_promocao')
  assert.equal(em.j.total + sem.j.total, N)
  assert.equal(registro.db.promocoes_anuncios.find((a) => a.item_id === id(3)).situacao_promo, 'compartilhado')
  assert.equal(registro.db.promocoes_anuncios.find((a) => a.item_id === id(4)).situacao_promo, 'financiada_marketplace')
  assert.equal(registro.db.promocoes_anuncios.find((a) => a.item_id === id(5)).situacao_promo, 'desconto_proprio')
  const camp = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?filtro=com_campanhas')
  assert.ok(camp.j.total > 0 && camp.j.anuncios.every((a) => a.qtd_candidatas > 0))
  const ineleg = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?filtro=inelegiveis&por_pagina=200')
  assert.ok(ineleg.j.total > 0 && ineleg.j.anuncios.every((a) => a.elegivel === false))
  assert.ok(ineleg.j.anuncios.some((a) => /paused/.test(a.motivo_inelegivel)), 'pausado no ML = inelegível, com motivo')
  const enc = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?filtro=encerradas')
  assert.ok(enc.j.total > 0 && enc.j.anuncios.every((a) => a.teve_encerrada && a.situacao_promo === 'sem_promocao'))
  const campanhas = await api(U.admA, 'GET', P(CONTA_A) + '/campanhas')
  assert.equal(campanhas.j.campanhas[0].id, 'P-MLB1'); assert.equal(campanhas.j.campanhas[0].candidatos_na_conta, conta((a) => a.qtd_candidatas > 0))
  // margem atual no preço de hoje (filtro "por margem"): só para quem tem custo cadastrado
  const comMargem = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?margem_min=0&por_pagina=200')
  assert.ok(comMargem.j.total > 0 && comMargem.j.total <= 40)
  // toda chamada ao ML foi com o token DA CONTA (do cofre), nunca de outra
  assert.ok(chamadasML.length > N && chamadasML.every((c) => c.auth === 'Bearer ' + SEGREDO_A))
})

test('TESTE 2 — Seleção automática (filtro e página) só acrescenta APROVADOS; individual pode marcar bloqueado; remover/limpar continuam', async () => {
  // sem desconto definido, a seleção automática não aprova ninguém e avisa
  const semDesc = await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'adicionar', filtro: { filtro: 'todos' } })
  assert.equal(semDesc.j.afetados, 0); assert.match(semDesc.j.aviso, /Defina o desconto geral/)
  await api(U.admA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 10 })
  // verdade do servidor: aprovação de cada um dos 1.200 anúncios pelo cálculo
  const aprovados = new Set()
  for (let k = 0; k < N; k += 200) {
    const c = await api(U.admA, 'POST', P(CONTA_A) + '/calcular', { item_ids: Array.from({ length: 200 }, (_, j) => id(k + j + 1)) })
    for (const i of c.j.itens) if (i.aprovado) aprovados.add(i.item_id)
  }
  assert.ok(aprovados.size > 0 && aprovados.size < N)
  const r = await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'adicionar', filtro: { filtro: 'todos' } })
  assert.equal(r.status, 200); assert.equal(r.j.afetados, aprovados.size); assert.equal(r.j.ignorados, N - aprovados.size)
  assert.ok(r.j.ignorados_por_motivo.inelegivel > 0 && r.j.ignorados_por_motivo.sem_custo > 0)
  assert.deepEqual(sel(CONTA_A).map((s) => s.item_id).sort(), [...aprovados].sort(), 'só os aprovados ficaram selecionados')
  assert.deepEqual([r.j.resumo.selecionados, r.j.resumo.aprovados, r.j.resumo.bloqueados], [aprovados.size, aprovados.size, 0])
  for (const n of [3, 4]) assert.ok(!aprovados.has(id(n)), 'compartilhado (3) e benefício do ML (4) nunca entram')
  // remover por filtro e limpar continuam iguais
  const rem = await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'remover', filtro: { marca: 'GENERICA' } })
  assert.equal(rem.j.selecionados, [...aprovados].filter((x) => iDe(x) % 3 !== 0).length)
  assert.equal((await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'limpar' })).j.selecionados, 0)
  // página: só aprovados
  const pg1 = await api(U.admA, 'GET', P(CONTA_A) + '/anuncios?pagina=1&por_pagina=50')
  const pagina = await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'adicionar', ids: pg1.j.anuncios.map((a) => a.item_id), modo: 'pagina' })
  assert.ok(sel(CONTA_A).every((s) => aprovados.has(s.item_id))); assert.equal(pagina.j.afetados + pagina.j.ignorados, 50)
  // individual: pode marcar um bloqueado (fica marcado e aparece como bloqueado no resumo)
  const ind = await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'adicionar', ids: [id(3)] })
  assert.ok(sel(CONTA_A).some((s) => s.item_id === id(3))); assert.equal(ind.j.resumo.bloqueados, 1); assert.equal(ind.j.resumo.por_motivo.inelegivel, 1)
  await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'limpar' })
})

const PRIMEIROS_50 = Array.from({ length: 50 }, (_, k) => id(k + 1))
test('TESTE 3 — Desconto geral: 50 produtos a 10%, todos recebem o geral', async () => {
  const r = await api(U.admA, 'POST', P(CONTA_A) + '/selecao', { acao: 'adicionar', ids: PRIMEIROS_50 })
  assert.equal(r.j.selecionados, 50)
  const g = await api(U.admA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 10 })
  assert.equal(g.status, 200); assert.equal(g.j.rascunho.desconto_geral, 10)
  const c = await api(U.admA, 'POST', P(CONTA_A) + '/calcular', { item_ids: PRIMEIROS_50 })
  assert.equal(c.j.itens.length, 50)
  assert.ok(c.j.itens.every((i) => i.origem_desconto === 'geral' && i.calculo.desconto_pct === 10))
  assert.equal(c.j.itens.find((i) => i.item_id === id(2)).calculo.preco_promocional, 90)
})

test('TESTE 4 — Desconto individual: um a 20%, outro a 5%, os demais continuam em 10%; trocar o geral pede confirmação', async () => {
  assert.equal((await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(2), { desconto: 20 })).j.item.calculo.desconto_pct, 20)
  assert.equal((await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(6), { desconto: 5 })).j.item.calculo.desconto_pct, 5)
  const c = await api(U.admA, 'POST', P(CONTA_A) + '/calcular', { item_ids: PRIMEIROS_50 })
  const d = Object.fromEntries(c.j.itens.map((i) => [i.item_id, [i.calculo.desconto_pct, i.origem_desconto]]))
  assert.deepEqual(d[id(2)], [20, 'individual']); assert.deepEqual(d[id(6)], [5, 'individual'])
  assert.equal(Object.values(d).filter(([p, o]) => p === 10 && o === 'geral').length, 48)
  // novo geral SEM confirmar → recusado e nada muda
  const semConf = await api(U.admA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 12 })
  assert.equal(semConf.status, 409); assert.equal(semConf.j.pede_confirmacao, true); assert.equal(semConf.j.individuais, 2)
  assert.equal(registro.db.promocoes_rascunhos.find((r) => r.conta_id === CONTA_A).desconto_geral, 10)
  // manter individuais
  await api(U.admA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 12, substituir_individuais: false })
  const c2 = await api(U.admA, 'POST', P(CONTA_A) + '/calcular', { item_ids: [id(1), id(2)] })
  assert.deepEqual(c2.j.itens.map((i) => i.calculo.desconto_pct).sort(), [12, 20])
  // volta para 10 mantendo; o individual só muda o próprio anúncio
  await api(U.admA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 10, substituir_individuais: false })
  // ajuste individual exige o anúncio selecionado
  assert.equal((await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(900), { desconto: 15 })).status, 409)
  assert.equal((await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(1), { desconto: 100 })).status, 400)
})

test('TESTE 5 — Cálculo financeiro no servidor: custo, comissão, taxas, frete, embalagem, impostos, lucro e margem', async () => {
  const c = await api(U.admA, 'POST', P(CONTA_A) + '/calcular', { item_ids: [id(1), id(8), id(41)] })
  const k = Object.fromEntries(c.j.itens.map((i) => [i.item_id, i.calculo]))
  // anúncio 1: R$100, frete grátis (R$20 pela loja), 10% → mesmo resultado da conta à mão
  assert.deepEqual([k[id(1)].preco_promocional, k[id(1)].custo_produto, k[id(1)].comissao, k[id(1)].taxas, k[id(1)].frete, k[id(1)].embalagem, k[id(1)].impostos, k[id(1)].outros, k[id(1)].liquido_receber, k[id(1)].lucro, k[id(1)].margem_pct],
    [90, 30, 10.8, 0, 20, 2.5, 5.4, 1, 59.2, 20.3, 22.56])
  // anúncio 8: sem frete grátis → frete da loja 0
  assert.equal(k[id(8)].frete, 0); assert.equal(k[id(8)].lucro, 40.3)
  // anúncio 41: sem custo cadastrado → cálculo indisponível (cinza), sem lucro definitivo
  assert.equal(k[id(41)].situacao, 'indisponivel'); assert.equal(k[id(41)].lucro, null)
  // a comissão foi consultada NO PREÇO PROMOCIONAL
  assert.ok(chamadasML.some((x) => x.url.includes('/sites/MLB/listing_prices?price=90&')))
  // empresa sem imposto configurado → indisponível com o aviso
  const sem = registro.db.config_financeiro.splice(0)
  const c2 = await api(U.admA, 'POST', P(CONTA_A) + '/calcular', { item_ids: [id(1)] })
  assert.equal(c2.j.itens[0].calculo.situacao, 'indisponivel'); assert.match(c2.j.itens[0].calculo.pendencias.join(), /imposto não configurado/)
  registro.db.config_financeiro.push(...sem)
})

test('TESTE 6 — Prejuízo: alerta na linha, corrige no próprio campo, autorização consciente registrada', async () => {
  // anúncio 9 custa R$85: a 10% dá prejuízo
  let r = await api(U.admA, 'POST', P(CONTA_A) + '/calcular', { item_ids: [id(9)] })
  assert.equal(r.j.itens[0].calculo.situacao, 'prejuizo'); assert.ok(r.j.itens[0].calculo.margem_pct < 0)
  const umPorCento = await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { desconto: 1 })
  assert.equal(umPorCento.status, 400, 'v7: 1% é recusado (ML exige no mínimo 5%)'); assert.match(umPorCento.j.error, /mínimo 5%/)
  const corrigido = await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { desconto: 5 })
  assert.equal(corrigido.j.item.calculo.desconto_pct, 5)
  assert.notEqual(corrigido.j.item.calculo.lucro, r.j.itens[0].calculo.lucro, 'recalculou na hora')
  // volta a 10% e tenta manter com prejuízo SEM a confirmação específica
  await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { desconto: 10 })
  const semFrase = await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { autorizar_prejuizo: true })
  assert.equal(semFrase.status, 400); assert.equal(semFrase.j.pede_confirmacao, true)
  const ok = await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { autorizar_prejuizo: true, confirmacao: 'ASSUMO O PREJUIZO' })
  assert.equal(ok.status, 200); assert.equal(ok.j.item.prejuizo_autorizado, true)
  const s = sel(CONTA_A).find((x) => x.item_id === id(9))
  assert.equal(s.autorizado_por, U.admA); assert.ok(s.autorizado_em)
  // mudar o desconto derruba a autorização (ela foi dada para outro número)
  await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { desconto: 12 })
  assert.equal(sel(CONTA_A).find((x) => x.item_id === id(9)).prejuizo_autorizado, false)
  await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { desconto: 10 })
  await api(U.admA, 'PUT', P(CONTA_A) + '/anuncios/' + id(9), { autorizar_prejuizo: true, confirmacao: 'ASSUMO O PREJUIZO' })
  // anúncio 10 com prejuízo NÃO autorizado: fica fora do lote, os outros seguem
  registro.db.products.find((p) => p.sku === 'SKU-10').custo_produto = 90
})

let LOTE = null, CMD = null
const confirmar = async (quem, lote, extra = {}) => {
  const s = await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)
  return api(quem, 'POST', `/api/promocoes/lotes/${lote}/confirmar`, { confirmar: true, itens_hash: s.j.lote.itens_hash, aceito_prejuizo: false, ...extra })
}
test('TESTE 7 — ATIVAR: revalida, limite de prejuízo, ALERTA com valores, confirmação EXPLÍCITA sem PIN e sem 2ª pessoa; SIMULADO (nada vai ao ML)', async () => {
  const antes = postsML.length
  // anúncio 10: prejuízo PEQUENO (R$ 4,50 = 5% do preço, dentro do limite de 10%); 7 e 9: prejuízo GRANDE (acima do limite)
  registro.db.products.find((p) => p.sku === 'SKU-10').custo_produto = 74.8
  const r1 = await api(U.admA, 'POST', P(CONTA_A) + '/lotes'); assert.equal(r1.status, 202)
  LOTE = r1.j.lote.id
  const pronto = await esperarAte(async () => { const s = await api(U.admA, 'GET', `/api/promocoes/lotes/${LOTE}`); return s.j.lote.estado !== 'preparando' ? s.j : null }, 30000)
  assert.equal(pronto.lote.estado, 'pronto')
  const t = pronto.lote.totais
  assert.equal(t.selecionados, 50)
  const it = (n) => registro.db.promocoes_lote_itens.find((x) => x.lote_id === LOTE && x.item_id === id(n))
  // acima do limite máximo: fora SEMPRE (o 9 tinha até a autorização "ASSUMO O PREJUIZO" — não libera acima do limite)
  assert.equal(t.fora_limite, 2); assert.equal(it(7).estado, 'fora_prejuizo'); assert.equal(it(9).estado, 'fora_prejuizo')
  assert.match(it(7).motivo, /acima do limite máximo de 10% por anúncio/); assert.match(it(9).motivo, /prejuízo de R\$ 34,70 \(38,56% do preço\) acima do limite máximo/)
  assert.equal(it(7).calculo.taxas, 6.5)
  // dentro do limite: entra, marcado para a confirmação do prejuízo
  assert.equal(it(10).estado, 'incluido'); assert.equal(it(10).prejuizo_autorizado, true); assert.equal(it(10).calculo.lucro, -4.5)
  assert.equal(t.prejuizo_autorizado, 1); assert.equal(t.prejuizo_total, 4.5); assert.equal(t.bloqueio_lote, null)
  // 27 (antes 34): os 7 anúncios com desconto próprio JÁ ATIVO no ML agora ficam inelegíveis (o ML recusa um segundo)
  assert.equal(t.incluidos, 27)
  assert.equal(it(5).estado, 'inelegivel'); assert.match(it(5).motivo, /já tem desconto próprio ativo/)
  assert.equal(it(3).estado, 'inelegivel', 'em campanha cofinanciada: conflito'); assert.match(it(3).motivo, /já está em Desconto compartilhado \(loja \+ ML\)/)
  assert.equal(it(41).estado, 'fora_dados', 'sem custo: fora'); assert.equal(it(17).estado, 'inelegivel', 'pausado no ML')
  assert.equal(it(2).desconto_pct, 20); assert.equal(it(6).desconto_pct, 5); assert.equal(it(1).desconto_pct, 10)
  // segundo ATIVAR na mesma conta enquanto este está aberto → recusado (sem duplicidade)
  const dup = await api(U.admA, 'POST', P(CONTA_A) + '/lotes'); assert.equal(dup.status, 409); assert.equal(dup.j.lote_id, LOTE)
  // NADA vai à Central nem ao ML sem a confirmação explícita
  assert.equal(registro.db.comandos.filter((c) => c.parametros && c.parametros.lote_id === LOTE).length, 0)
  const velha = await api(U.admA, 'POST', `/api/promocoes/lotes/${LOTE}/enviar`); assert.equal(velha.status, 410, 'a rota antiga não envia mais')
  const semClique = await api(U.admA, 'POST', `/api/promocoes/lotes/${LOTE}/confirmar`, {}); assert.equal(semClique.status, 400)
  const outroLote = await confirmar(U.admA, LOTE, { itens_hash: 'f'.repeat(64) }); assert.equal(outroLote.status, 409); assert.match(outroLote.j.error, /O lote mudou/)
  // há prejuízo → ALERTA com valores e motivo; sem confirmar o prejuízo, nada acontece
  const alerta = await confirmar(U.admA, LOTE)
  assert.equal(alerta.status, 409); assert.equal(alerta.j.pede_confirmacao_prejuizo, true)
  assert.equal(alerta.j.prejuizo.quantidade, 1); assert.equal(alerta.j.prejuizo.total, 4.5)
  const a10 = alerta.j.prejuizo.itens[0]; assert.equal(a10.anuncio, id(10)); assert.equal(a10.lucro, -4.5); assert.equal(a10.preco_promocional, 90); assert.equal(a10.custo, 74.8); assert.match(a10.motivo, /não cobre custo, taxas, frete e impostos/)
  assert.match(alerta.j.error, /1 anúncio\(s\) deste lote terão PREJUÍZO \(total R\$ 4,50\)/)
  const lista = await api(U.admA, 'GET', `/api/promocoes/lotes/${LOTE}/itens?prejuizo=1`); assert.deepEqual(lista.j.itens.map((x) => x.item_id), [id(10)])
  assert.equal(registro.db.comandos.filter((c) => c.parametros && c.parametros.lote_id === LOTE).length, 0, 'nada registrado sem confirmar')
  // funcionário sem a permissão de ATIVAR (dada pelo admin) não envia — é a única permissão que continua existindo
  const fun = await confirmar(U.funA, LOTE, { aceito_prejuizo: true })
  assert.equal(fun.status, 403); assert.equal(fun.j.comando.estado, 'recusado')
  assert.equal((await api(U.admA, 'GET', `/api/promocoes/lotes/${LOTE}`)).j.lote.estado, 'recusado')
  // prepara de novo e o ADMIN confirma — SEM cadastrar PIN, SEM permissão dada por PIN, SEM segunda pessoa
  const r2 = await api(U.admA, 'POST', P(CONTA_A) + '/lotes'); assert.equal(r2.status, 202); LOTE = r2.j.lote.id
  await esperarAte(async () => (await api(U.admA, 'GET', `/api/promocoes/lotes/${LOTE}`)).j.lote.estado === 'pronto')
  const env = await confirmar(U.admA, LOTE, { aceito_prejuizo: true })
  assert.equal(env.status, 200, env.texto); CMD = env.j.comando; assert.equal(CMD.estado, 'simulado'); assert.equal(CMD.resultado.enviado_ao_marketplace, false)
  assert.match(CMD.previa.resumo, /Desconto próprio em 27 anúncio\(s\) da conta TARCISIO/); assert.match(CMD.previa.resumo, /1 com PREJUÍZO confirmado \(R\$ 4,50\)/)
  assert.equal(CMD.previa.confirmacao.prejuizo_confirmado, true); assert.equal(CMD.previa.lote.itens_hash.length, 64)
  // repetir o clique devolve o MESMO pedido (idempotência)
  const rep = await confirmar(U.admA, LOTE, { aceito_prejuizo: true }); assert.equal(rep.j.comando.id, CMD.id)
  const fim = await api(U.admA, 'GET', `/api/promocoes/lotes/${LOTE}`)
  assert.equal(fim.j.lote.estado, 'simulado'); assert.equal(fim.j.contagem.simulado, 27); assert.equal(fim.j.contagem.ativado, 0)
  assert.equal(postsML.length, antes, 'NENHUM envio ao Mercado Livre')
  // auditoria: quem confirmou, o que confirmou (lote, impressão digital, prejuízo aceito), sem aprovação por PIN
  const c = registro.db.comandos.find((x) => x.id === CMD.id)
  assert.equal(c.usuario_id, U.admA); assert.equal(c.exige_aprovacao, false); assert.deepEqual(c.parametros, { lote_id: LOTE, itens_hash: CMD.previa.lote.itens_hash, aceito_prejuizo: 'sim' })
  const eventos = registro.db.comandos_eventos.filter((e) => e.comando_id === CMD.id).map((e) => e.tipo)
  assert.deepEqual(eventos.filter((e) => e !== 'duplicado'), ['criado', 'validado', 'previa', 'simulado'])
  assert.equal(registro.db.comandos_aprovacoes.length, 0, 'nenhuma aprovação'); assert.equal(registro.db.aprovacao_pins.length, 0, 'ninguém cadastrou PIN')
  const h = await api(U.admA, 'GET', P(CONTA_A) + '/historico')
  const l = h.j.lotes.find((x) => x.id === LOTE)
  assert.equal(l.comando.estado, 'simulado'); assert.equal(l.criado_por, U.admA)
  assert.equal(putsML.length, 0, 'nenhum PUT ao Mercado Livre')
  assert.ok(!chamadasML.some((x) => new URL(x.url).pathname.startsWith('/items/MLB')), 'nenhum acesso a /items/{id} (preço-base)')
})

test('TESTE 7b/8 — Executor (envio real, NÃO ligado a rota): ativa, grava a resposta, falha isolada, retomada sem duplicar', async () => {
  const { criarExecutor } = require('../src/promocoes/execucao')
  const { createClient } = require('@supabase/supabase-js')
  const sbTeste = createClient()
  const rotas = app._router.stack.map((c) => c.handle).find((h) => h && h.ml && h.servico)
  const ex = criarExecutor({ sb: sbTeste, ml: rotas.ml, pausaMs: 0 })
  // lote de teste controlado com 4 anúncios autorizados (não é o lote da Central)
  const L = { id: crypto.randomUUID(), empresa_id: EA, conta_id: CONTA_A, inicio: '2026-12-16', fim: '2026-12-22', estado: 'executando' }
  registro.db.promocoes_lotes.push(L)
  for (const n of [1, 2, 8, 11]) registro.db.promocoes_lote_itens.push({ lote_id: L.id, empresa_id: EA, conta_id: CONTA_A, item_id: id(n), preco_original: 100, desconto_pct: 10, preco_promocional: 90, estado: 'pendente', tentativas: 0,
    calculo: { preco_promocional: 90, custo_produto: 30, custo_ausente: false, pendencias: [], lucro: 20.3, margem_pct: 22.56, situacao: 'lucro' }, prejuizo_autorizado: false })
  falharPost = { [id(2)]: 'credibilidade', [id(8)]: 'incerto' }
  const conta = registro.db.ml_accounts.find((c) => c.id === CONTA_A)
  const antes = postsML.length
  await ex.executar(L, conta)
  const est = Object.fromEntries(registro.db.promocoes_lote_itens.filter((x) => x.lote_id === L.id).map((x) => [x.item_id, x]))
  assert.equal(est[id(1)].estado, 'ativado'); assert.deepEqual(est[id(1)].resposta, { price: 90, original_price: 100 })
  assert.equal(est[id(2)].estado, 'rejeitado'); assert.match(est[id(2)].erro, /not credible/)
  assert.equal(est[id(11)].estado, 'ativado', 'a falha do anúncio 2 não parou os outros')
  // anúncio 8: o ML aplicou mas respondeu 502 → na nova tentativa o executor CONFERE no ML e não reenvia
  assert.equal(est[id(8)].estado, 'ativado'); assert.match(est[id(8)].resposta.conferido, /já estava ativo/)
  const posts8 = postsML.slice(antes).filter((p) => p.item === id(8)).length
  assert.equal(posts8, 1, 'anúncio 8 enviado UMA vez só')
  assert.ok(postsML.slice(antes).every((p) => p.corpo.promotion_type === 'PRICE_DISCOUNT' && p.corpo.deal_price === 90 && p.auth === 'Bearer ' + SEGREDO_A))
  // retomar o lote: nada é reenviado
  const n = postsML.length
  await ex.executar(L, conta)
  assert.equal(postsML.length, n, 'retomada sem duplicidade')
  // conta de outra empresa não executa o lote
  await assert.rejects(ex.executar(L, registro.db.ml_accounts.find((c) => c.id === CONTA_B)), /não pertence/)
})

test('TESTE 9 — Isolamento: cada conta só nos próprios anúncios; tokens nunca saem; empresa B não vê nada de A', async () => {
  for (const [m, c] of [['GET', P(CONTA_A) + '/anuncios'], ['POST', P(CONTA_A) + '/sincronizar'], ['GET', P(CONTA_A) + '/historico'], ['PUT', P(CONTA_A) + '/rascunho'], ['POST', P(CONTA_A) + '/lotes'], ['GET', P(CONTA_A) + '/campanhas']]) {
    const rr = await api(U.admB, m, c, m === 'GET' ? undefined : {}); assert.equal(rr.status, 404, `${m} ${c} ${rr.texto}`)
  }
  assert.equal((await api(U.admB, 'GET', `/api/promocoes/lotes/${LOTE}`)).status, 404)
  assert.equal((await api(U.admB, 'POST', `/api/promocoes/lotes/${LOTE}/confirmar`, { confirmar: true, itens_hash: 'a'.repeat(64) })).status, 404)
  // B sincroniza a própria conta: só o anúncio dela, com o token dela
  await api(U.admB, 'POST', P(CONTA_B) + '/sincronizar')
  await esperarAte(async () => { const r = await api(U.admB, 'GET', P(CONTA_B) + '/sincronizacao'); return r.j.sincronizacao && r.j.sincronizacao.estado === 'concluida' })
  const b = await api(U.admB, 'GET', P(CONTA_B) + '/anuncios')
  assert.deepEqual(b.j.anuncios.map((a) => a.item_id), ['MLB9000001'])
  assert.ok(chamadasML.filter((c) => c.url.includes('/users/222/')).every((c) => c.auth === 'Bearer ' + SEGREDO_B))
  // anúncio de A pedido na seleção da conta B é ignorado
  const s = await api(U.admB, 'POST', P(CONTA_B) + '/selecao', { acao: 'adicionar', ids: [id(1), 'MLB9000001'] })
  assert.equal(s.j.selecionados, 1)
  assert.ok(registro.db.promocoes_selecao.filter((x) => x.empresa_id === EB).every((x) => x.item_id === 'MLB9000001'))
  // nenhum token em nenhuma resposta de toda a bateria
  assert.ok(respostas.every((t) => !t.includes(SEGREDO_A) && !t.includes(SEGREDO_B)))
  assert.ok(registro.logs.every((l) => !l.includes(SEGREDO_A) && !l.includes(SEGREDO_B)))
})

test('desligada: sem PROMOCOES_HABILITADO as rotas respondem 503 sem tocar em nada', async () => {
  const { criarRotasPromocoes } = require('../src/promocoes/rotas')
  const express = require('express')
  const a = express(); a.use(express.json())
  const ops = registro.ops.length
  a.use(criarRotasPromocoes({ sb: { from() { throw new Error('não deveria tocar no banco') } }, env: {}, http: {}, getToken: async () => { throw new Error('não') }, urlItensML: () => '', entradasItensML: () => [], log: () => {} }))
  const r = await chamar(a, 'GET', '/api/promocoes/contas', { headers: { authorization: 'Bearer tok-' + U.admA } })
  assert.equal(r.status, 503); assert.match(r.texto, /desligada/)
  assert.equal(registro.ops.length, ops)
})
