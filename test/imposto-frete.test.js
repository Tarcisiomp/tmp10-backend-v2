// IMPOSTO DO FRETE — marketplaces e banco SIMULADOS (nada sai da máquina).
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const dre = require('../src/inteligencia/dre')
const { criarImpostoFrete } = require('../src/financeiro/impostoFrete')
const E = 'emp', VIG = [{ empresa_id: E, desde: '2000-01-01', produto_pct: 17, frete_pct: 0 }, { empresa_id: E, desde: '2027-01-01', produto_pct: 25, frete_pct: 23 }]
const venda = (o) => ({ id: 'x', empresa_id: E, ml_order_id: '1', platform: 'mercadolivre', account_nickname: 'ADAO', status: 'pago', total_amount: 100, sale_fee: 10, paid_amount: 90, shipping_cost_ml: 0, created_at_ml: '2027-01-05T12:00:00Z', items: [{ sku: 'a', qty: 1 }], frete_cliente: 10, ...o })
const calc = (o, v = VIG) => dre.calcularVendas({ pedidosMarketplace: [venda(o)], produtos: [{ sku: 'a', custo_produto: 40 }], impostoGlobalPct: 25, vigencias: v })[0].valores

function banco(t) {
  return { from: (n) => { const f = [], q = {}; let up = null, lim = 1e9, de = 0, ate = 1e9
    const campo = (c, g) => { f.push((r) => g(r[c])); return q }
    Object.assign(q, { select: () => q, order: () => q, limit: (v) => { lim = v; return q }, range: (a, b) => { de = a; ate = b; return q }, eq: (c, v) => campo(c, (x) => x === v), neq: (c, v) => campo(c, (x) => x !== v), is: (c, v) => campo(c, (x) => (x ?? null) === v), gte: (c, v) => campo(c, (x) => Date.parse(x) >= Date.parse(v)), lte: (c, v) => campo(c, (x) => Date.parse(x) <= Date.parse(v)),
      update: (x) => { up = x; return q }, insert: (x) => { t[n].push(x); return q }, upsert: (x) => { const i = t[n].findIndex((r) => r.empresa_id === x.empresa_id && r.desde === x.desde); if (i >= 0) Object.assign(t[n][i], x); else t[n].push(x); return q }, maybeSingle: async () => ({ data: (t[n] || []).filter((r) => f.every((g) => g(r)))[0] || null, error: null }),
      then: (ok) => { if (!t[n]) return ok({ data: null, error: { code: '42P01', message: `relation "${n}" does not exist` } }); const l = t[n].filter((r) => f.every((g) => g(r))); if (up) l.forEach((r) => Object.assign(r, up)); ok({ data: l.slice(de, ate + 1).slice(0, lim), error: null }) } }); return q } }
}
function monta(vendas, { costs = {}, escrow = {} } = {}) {
  const t = { ml_orders: vendas, ml_accounts: [{ nickname: 'ADAO', empresa_id: E }, { nickname: 'Loja', empresa_id: E }], imposto_vigencias: VIG.map((x) => ({ ...x })), config_financeiro: [{ id: 'c', empresa_id: E, imposto_global: 25 }], despesas_fixas: [], ml_devolucoes: [] }, pedidos = []
  const s = criarImpostoFrete({ sb: banco(t), http: { get: async (u) => { pedidos.push(u); const k = u.split('/')[4]; if (!(k in costs)) throw new Error('404'); return { data: { receiver: { cost: costs[k] }, senders: [] } } } }, getToken: async () => 'tk', escrowShopee: async (c, id) => escrow[id] || null, agora: () => Date.parse('2027-01-10T15:00:00Z'), log: () => {}, esperar: async () => {} })
  return { t, s, pedidos }
}

test('Mercado Livre: 25% no produto + 23% no frete do cliente; o frete não vira venda', () => {
  const v = calc({}); assert.equal(v.faturamento, 100); assert.equal(v.imposto_frete, 2.3); assert.equal(v.imposto_interno, 27.3); assert.ok(Math.abs(v.lucro - 22.7) < 1e-9)
})
test('Shopee: o total já vem com o frete, então ele sai da venda e do lucro', () => {
  const v = calc({ platform: 'shopee', total_amount: 110 }); assert.equal(v.faturamento, 100); assert.ok(Math.abs(v.lucro - 22.7) < 1e-9)
})
test('venda de 2026 fica com 17% e sem imposto no frete; a virada é à meia-noite de Brasília', () => {
  assert.equal(calc({ created_at_ml: '2027-01-01T02:59:00Z' }).imposto_interno, 17); assert.equal(calc({ created_at_ml: '2027-01-01T03:00:00Z' }).imposto_interno, 27.3)
})
test('sem o SQL 63 a conta é a de antes', () => { const v = calc({ frete_cliente: undefined }, []); assert.equal(v.imposto_interno, 25); assert.equal(v.imposto_frete, 0); assert.equal(calc({ platform: 'shopee', frete_cliente: null }, []).faturamento, 100) })
test('rotina: lê o ML e a Shopee, conta o frete do carrinho uma vez e não mexe em 2026', async () => {
  const m = monta([venda({ id: 'a', shipment_id: 's1', frete_cliente: null }), venda({ id: 'b', shipment_id: 's1', frete_cliente: null }), venda({ id: 'c', shipment_id: 's2', frete_cliente: null }), venda({ id: 'd', platform: 'shopee', account_nickname: 'Loja', ml_order_id: 'SH', frete_cliente: null }),
    venda({ id: 'e', platform: 'shopee', account_nickname: 'Loja', ml_order_id: 'SEM', total_amount: 24.54, sale_fee: 7.63, paid_amount: 4.87, frete_cliente: null }), venda({ id: 'f', shipment_id: 's9', frete_cliente: null }), venda({ id: 'g', shipment_id: 's1', created_at_ml: '2026-12-30T12:00:00Z', frete_cliente: null })], { costs: { s1: 9.99, s2: 0 }, escrow: { SH: { freteCliente: 8 } } })
  const r = await m.s.completar(); const v = Object.fromEntries(m.t.ml_orders.map((o) => [o.id, o.frete_cliente])); assert.deepEqual(v, { a: 9.99, b: 0, c: 0, d: 8, e: 12.04, f: null, g: null }); assert.deepEqual(r, { feitos: 5, falhas: 1 })
  const n = m.pedidos.length; await m.s.completar(); assert.equal(m.pedidos.length, n) // a que falhou espera 6 h
})
test('por mês e por conta, com as vendas ainda sem leitura avisadas; anulada fica fora', async () => {
  const m = monta([venda({ id: 'a' }), venda({ id: 'b', platform: 'shopee', account_nickname: 'Loja', total_amount: 60 }), venda({ id: 'c', frete_cliente: null }), venda({ id: 'd', created_at_ml: '2026-12-10T12:00:00Z' }), venda({ id: 'z', ml_order_id: '99' })]); m.t.ml_devolucoes.push({ empresa_id: E, anulada: true, ml_order_id: '99' })
  const r = await m.s.mensal(E, 12); assert.deepEqual(r.meses.map((x) => [x.mes, x.vendas, x.com_frete, x.sem_leitura, x.vendido, x.frete, x.imposto_frete]), [['2027-01', 3, 2, 1, 250, 20, 4.6], ['2026-12', 1, 1, 0, 100, 10, 0]]); assert.equal(r.meses[0].contas.length, 2); assert.deepEqual(r.atual, { produto_pct: 25, frete_pct: 23 })
})
test('mudar o imposto vale de hoje em diante, e as promoções recebem o do produto', async () => {
  const m = monta([]); await m.s.salvar(E, { name: 'T' }, { produto_pct: '26,5', frete_pct: '' }); assert.equal(m.t.config_financeiro[0].imposto_global, 26.5); assert.deepEqual(m.t.imposto_vigencias.map((x) => [x.desde, x.produto_pct, x.frete_pct]), [['2000-01-01', 17, 0], ['2027-01-01', 25, 23], ['2027-01-10', 26.5, 23]])
  await assert.rejects(() => m.s.salvar(E, {}, { produto_pct: 'abc' }), /imposto do produto/)
})
