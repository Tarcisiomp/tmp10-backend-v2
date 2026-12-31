// PREÇO DE ATACADO e OBJETIVOS — Mercado Livre simulado. Nenhuma chamada real.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarAtacado } = require('../src/anuncios/atacado')
const { criarClienteAnuncios } = require('../src/anuncios/servico')
const U = { id: 'u1' }, ID = 'MLB1000001', P = { minimo: 3, desconto_pct: 10 }

function monta({ item = {}, custo = 20, custos = null, promos = [], faixas = [], tags = ['business'], antigas = [], rec = { recommendations: [{ quantity: 3, discount: { percentage: 6 } }] }, recusar = null, perf = null } = {}) {
  const it = { id: ID, seller_id: 7, title: 'Kit', status: 'active', price: 100, category_id: 'C', listing_type_id: 'gold_special', shipping: { free_shipping: true }, variations: [], attributes: [{ id: 'SELLER_SKU', value_name: 'A' }], ...item }
  const envios = [], gravou = {}; let atual = faixas, versao = 9, velhas = antigas
  const ml = { item: async () => JSON.parse(JSON.stringify(it)), vendedor: async () => ({ tags }), precos: async () => ({ version: versao, prices: [{ id: '1', amount: it.price, conditions: {} }, ...velhas], price_per_quantity: atual }), recomendacaoAtacado: async () => rec,
    gravarAtacado: async (c, id, v, f, tirar) => { envios.push(tirar ? { v, f, tirar } : { v, f }); if (tirar) velhas = []; if (recusar) throw Object.assign(new Error(recusar), { statusML: 400, doML: true }); versao++; atual = f.map((x, i) => ({ id: String(20 + i), ...x })) },
    objetivos: async () => { if (!perf) throw Object.assign(new Error('nf'), { statusML: 404 }); return perf } }
  const sb = { from: (t) => { const q = { select: () => q, eq: () => q, in: () => q, insert: (v) => { (gravou[t] = gravou[t] || []).push(v); return q }, update: (v) => { (gravou[t + ':u'] = gravou[t + ':u'] || []).push(v); return q }, then: (a, b) => Promise.resolve({ data: t === 'products' ? custos || [] : [{ id: 'h' }], error: null }).then(a, b) }; return q } }
  const apoio = { contaML: async () => ({ id: 'c', nickname: 'LOJA', ml_user_id: '7' }), impostoDaEmpresa: async () => 10, produtosPorItem: async () => new Map(custo === null ? [] : [[ID, { sku: 'A', custo_produto: custo, custo_embalagem: 0 }]]), tarifa: async () => ({ percentual: 12, fixo: 0, percentage_fee: 12, fixed_fee: 0 }), freteDaLoja: async () => ({ valor: 15, custo: 15 }) }
  const s = criarAtacado({ sb, ml, apoio, mlPromo: { promocoesDoItem: async () => promos }, explicarErro: (e) => e.message, log: () => {}, esperar: async () => {} })
  return { s, envios, gravou, conferir: (o) => s.conferir('e', 'c', ID, { ...P, ...o }), aplicar: (o) => s.aplicar('e', U, 'c', ID, { ...P, confirmar: true, ...o }) }
}
const promo = (price, status = 'started') => ({ type: 'SELLER_CAMPAIGN', status, price })

test('aplica 3 unidades com 10%, com a versão do preço, e repetir não envia de novo', async () => {
  const m = monta(), r = await m.aplicar(); assert.equal(r.situacao, 'aplicado'); assert.equal(r.preco_atacado, 90); assert.ok(r.lucro > 0)
  assert.deepEqual(m.envios, [{ v: 9, f: [{ type: 'discount_percentage', percentage: 10, conditions: { context_restrictions: ['channel_marketplace', 'user_type_business'], min_purchase_unit: 3, eligible: true } }] }])
  assert.equal(m.gravou['anuncios_alteracoes:u'][0].estado, 'aplicado'); assert.equal((await m.aplicar()).situacao, 'ja_tem'); assert.equal(m.envios.length, 1)
})
test('o lucro é conferido no menor preço: promoção ativa ou marcada soma com o atacado', async () => {
  assert.equal((await monta({ promos: [promo(80), promo(70, 'pending')] }).conferir()).preco_atacado, 63)
  const m = monta({ custo: 45, promos: [promo(75)] }); assert.equal((await monta({ custo: 45 }).conferir()).situacao, 'pode'); assert.equal((await m.conferir()).situacao, 'bloqueado'); await assert.rejects(m.aplicar(), /preju/); assert.equal(m.envios.length, 0)
})
test('sem custo, conta não liberada, outro atacado, desconto abaixo do exigido ou sem confirmar: nada é enviado', async () => {
  for (const [cfg, o, msg] of [[{ custo: null }, {}, /custo|vinculado/i], [{ tags: [] }, {}, /não liberou/], [{ faixas: [{ id: '5', percentage: 5, conditions: { min_purchase_unit: 2 } }] }, {}, /outro preço de atacado/], [{ rec: { recommendations: [{ quantity: 3, discount: { percentage: 12.5 } }] } }, {}, /12,5%/], [{ rec: { recommendations: [{ quantity: 3, is_incoherent_quantity: true }] } }, {}, /não aceita/], [{}, { confirmar: false }, /Confirme/], [{}, { minimo: 1 }, /2 a 100/], [{}, { desconto_pct: 60 }, /inválido/], [{ item: { status: 'closed' } }, {}, /closed/], [{ item: { seller_id: 8 } }, {}, /não é desta conta/]]) { const m = monta(cfg); await assert.rejects(m.aplicar(o), msg); assert.equal(m.envios.length, 0) }
})
test('frete das 3 unidades juntas maior que o contado desconta do lucro e pode bloquear', async () => {
  const rec = (cost) => ({ recommendations: [{ quantity: 3, discount: { percentage: 6 }, shipping: { cost } }] }), a = await monta({ rec: rec(20) }).conferir(), b = await monta({ rec: rec(60) }).conferir()
  assert.equal(a.situacao, 'pode'); assert.equal(Math.round((a.lucro - b.lucro) * 100) / 100, 5); assert.equal((await monta({ rec: rec(400) }).conferir()).situacao, 'bloqueado')
})
test('atacado antigo em reais: só troca se pedirem, tirando o antigo; com prejuízo não troca', async () => {
  const antigas = [{ id: '7', amount: 99.9, conditions: { min_purchase_unit: 3 } }], m = monta({ antigas })
  await assert.rejects(m.aplicar(), /outro preço/); assert.equal(m.envios.length, 0)
  const r = await m.aplicar({ substituir: true }); assert.equal(r.situacao, 'aplicado'); assert.equal(m.envios[0].tirar, true); assert.equal(r.faixas.length, 1); assert.equal(r.faixas[0].desconto_pct, 10)
  const n = monta({ antigas, custo: 70 }); await assert.rejects(n.aplicar({ substituir: true }), /preju/); assert.equal(n.envios.length, 0)
  const k = monta({ faixas: [{ id: '5', percentage: 5, conditions: { min_purchase_unit: 2 } }] }); await k.aplicar({ substituir: true }); assert.equal(k.envios[0].tirar, undefined)
})
test('variações: vale o maior custo; variação sem custo bloqueia', async () => {
  const v = (s) => ({ id: s, price: 100, attributes: [{ id: 'SELLER_SKU', value_name: s }] }), item = { variations: [v('A'), v('B')] }
  assert.equal((await monta({ item, custos: [{ sku: 'A', custo_produto: 10 }, { sku: 'B', custo_produto: 30 }] }).conferir()).custo, 30)
  assert.equal((await monta({ item, custos: [{ sku: 'A', custo_produto: 10 }, { sku: 'B', custo_produto: 80 }] }).conferir()).situacao, 'bloqueado')
  assert.match((await monta({ item, custos: [{ sku: 'A', custo_produto: 10 }] }).conferir()).motivo, /B/)
})
test('recusa do Mercado Livre fica no histórico; remover tira a faixa; sem recomendação segue', async () => {
  const m = monta({ recusar: 'Amount above recommended' }); await assert.rejects(m.aplicar(), /Amount/); assert.equal(m.gravou['anuncios_alteracoes:u'][0].estado, 'recusado')
  const n = monta({ rec: '' }); await n.aplicar(); assert.equal((await n.aplicar({ remover: true })).situacao, 'removido'); assert.deepEqual(n.envios[1], { v: 10, f: [] })
})
test('objetivos: devolve só o que falta; sem cálculo do Mercado Livre não é erro', async () => {
  const perf = { score: 69, level_wording: 'Satisfatória', buckets: [{ variables: [{ key: 'GTIN', rules: [{ key: 'HAS_GTIN', status: 'COMPLETED' }] }, { key: 'TS', title: 't', rules: [{ key: 'TS_MAIN', status: 'PENDING', progress: 0.5, mode: 'OPPORTUNITY', wordings: { title: 'Complete' } }] }] }] }
  const r = await monta({ perf }).s.objetivos('e', 'c', ID); assert.equal(r.nota, 69); assert.deepEqual(r.faltam, [{ grupo: 'TS', regra: 'TS_MAIN', aviso: false, feito: 0.5, texto: 'Complete' }])
  assert.equal((await monta().s.objetivos('e', 'c', ID)).calculado, false)
})
test('cliente: endereço e cabeçalhos como a documentação do Mercado Livre pede', async () => {
  const l = [], http = { get: async (u, o) => { l.push([u, o.headers]); return { data: {} } }, post: async (u, b, o) => { l.push([u, o.headers, b]); return { data: {} } } }, c = criarClienteAnuncios({ http, getToken: async () => 't' })
  await c.precos({}, ID); await c.gravarAtacado({}, ID, 9, []); await c.objetivos({}, ID)
  assert.match(l[0][0], /\/items\/MLB1000001\/prices\?display_version=true$/); assert.equal(l[0][1]['show-all-prices'], 'true'); assert.match(l[1][0], /\/items\/MLB1000001\/prices\/price-per-quantity$/); assert.equal(l[1][1]['X-Version'], '9'); assert.deepEqual(l[1][2], { price_per_quantity: [] }); assert.match(l[2][0], /\/item\/MLB1000001\/performance$/)
})
