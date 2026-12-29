// DESCONTO ESCOLHIDO EM TODAS AS PROMOÇÕES — Mercado Livre e banco simulados.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarDescontoEscolhido } = require('../src/promocoes/descontoEscolhido')
const ID = 'MLB8228225042', conta = { id: 'c1', nickname: 'TMP', ml_user_id: '7' }, U = { id: 'adm' }
const PD = { type: 'PRICE_DISCOUNT', status: 'candidate', price: 0, original_price: 76.99, min_discounted_price: 15.4, max_discounted_price: 69.29 }
const DEAL = { id: 'P-1', name: 'Anittaço', type: 'DEAL', status: 'candidate', price: 0, original_price: 76.99, min_discounted_price: 15.4, max_discounted_price: 74.68, start_date: '2027-01-05T00:00:00', finish_date: '2027-01-18T00:00:00' }
function montar({ promos = [DEAL, PD], custo = 10, real = true, falhas = {}, presa = false } = {}) {
  const env = [], reg = []; let vivo = JSON.parse(JSON.stringify(promos))
  const falhar = (n) => { const f = (falhas[n] || []).shift(); if (f) throw Object.assign(new Error(f[1] || 'x'), { status: f[0] }) }
  const ml = { esperar: async () => {}, detalhes: async () => [{ id: ID, seller_id: 7, title: 'T', price: 76.99, status: 'active', available_quantity: 5, attributes: [] }], promocoesDoItem: async () => vivo,
    enviarDescontoProprio: async (c, i, x) => { env.push(['proprio', x.preco, x.inicio, x.fim]); falhar('proprio') }, participarCampanha: async (c, i, x) => { env.push(['campanha', x.promocaoId, x.tipo, x.preco]); falhar('campanha') }, sairDaPromocao: async (c, i, x) => { env.push(['sair', x.tipo]); falhar('sair'); if (!presa) vivo = vivo.filter((y) => !(y.type === x.tipo && y.status !== 'candidate')) } }
  const sb = { from: () => { let u, id; const q = { insert: (l) => { if (reg.some((r) => r.oferta_id === l.oferta_id && ['enviando', 'ativado'].includes(r.estado))) return { select: async () => ({ error: { code: '23505' } }) }; reg.push({ id: reg.length, ...l }); return { select: async () => ({ data: [{ id: reg.length - 1 }], error: null }) } }, update: (x) => { u = x; return q }, eq: (c, v) => { if (c === 'id') id = v; return q }, then: (ok) => { Object.assign(reg[id], u); ok({ error: null }) } }; return q } }
  const servico = { atualizarEspelhoDosItens: async () => 1, apoio: { contaML: async () => conta, impostoDaEmpresa: async () => 17, produtosPorItem: async () => new Map(), tarifa: async () => ({ percentual: 16.5, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: 6.95 }) } }
  const descontoAuto = { apoio: { completarPeloSku: async (e, v, p) => { if (custo !== null) p.set(ID, { sku: 'k', custo_produto: custo }) } } }
  const s = criarDescontoEscolhido({ sb, ml, servico, descontoAuto, log: () => {}, agora: () => Date.parse('2026-12-24T04:00:00Z'), execucaoReal: () => real, esperaMs: 0 })
  const ped = { itens: [ID], desconto_pct: 10 }, fazer = async () => { const c = await s.conferir('e', 'c1', ped); return s.aplicar('e', U, 'c1', { ...ped, digital: c.digital, confirmar: true }) }
  return { s, env, reg, ped, fazer }
}
test('10% em todas: campanha primeiro, depois o desconto próprio por 30 dias, no mesmo preço', async () => {
  const m = montar(), c = await m.s.conferir('e', 'c1', m.ped); assert.equal(m.env.length, 0); assert.equal(c.itens[0].preco, 69.29); assert.ok(c.itens[0].lucro > 0)
  const r = await m.fazer(); assert.deepEqual(r.itens[0].promocoes.map((p) => p.situacao), ['entrou', 'entrou'])
  assert.deepEqual(m.env, [['campanha', 'P-1', 'DEAL', 69.29], ['proprio', 69.29, '2026-12-24T00:00:00', '2027-01-22T23:59:59']]); assert.deepEqual(m.reg.map((x) => x.estado), ['ativado', 'ativado'])
})
test('preço fixo do ML, relâmpago e fora da faixa não entram; prejuízo e sem custo recusados', async () => {
  const m = montar({ promos: [{ ...DEAL, max_discounted_price: 60 }, { id: 'S', type: 'SMART', status: 'candidate', price: 50 }, { type: 'LIGHTNING', status: 'candidate' }] }), r = await m.fazer()
  assert.ok(r.itens[0].promocoes.every((p) => p.situacao === 'nao_entra' && p.motivo)); assert.equal(m.env.length, 0)
  for (const custo of [60, null]) { const x = montar({ custo }), y = await x.fazer(); assert.ok(y.itens[0].motivo); assert.equal(x.env.length, 0) }
})
test('desconto próprio com outro preço é trocado; se o novo falhar, o anterior volta', async () => {
  const at = { ...PD, status: 'started', price: 61.59, finish_date: '2027-01-22T23:59:59' }
  const m = montar({ promos: [at] }); assert.equal((await m.fazer()).itens[0].promocoes[0].situacao, 'trocou'); assert.deepEqual(m.env.map((x) => x.slice(0, 2)), [['sair', 'PRICE_DISCOUNT'], ['proprio', 69.29]])
  const f = montar({ promos: [at], falhas: { proprio: [[400, 'ERROR_CREDIBILITY']] } }), r = await f.fazer(); assert.equal(r.itens[0].promocoes[0].situacao, 'recusado'); assert.match(r.itens[0].promocoes[0].motivo, /anterior voltou/); assert.equal(f.env[2][1], 61.59)
  const j = montar({ promos: [{ ...at, price: 69.29 }] }); assert.equal((await j.fazer()).itens[0].promocoes[0].situacao, 'ja_esta'); assert.equal(j.env.length, 0)
})
test('30 dias recusado tenta 14; campanha recusada não impede o próprio; travas', async () => {
  const m = montar({ falhas: { campanha: [[400, 'nao']], proprio: [[400, 'date']] } }), r = await m.fazer(); assert.deepEqual(r.itens[0].promocoes.map((p) => p.situacao), ['recusado', 'entrou']); assert.equal(m.env[2][3], '2027-01-06T23:59:59')
  await assert.rejects(m.s.aplicar('e', U, 'c1', m.ped), /Confirme/); await assert.rejects(m.s.aplicar('e', U, 'c1', { ...m.ped, digital: 'x', confirmar: true }), /mudou/)
  await assert.rejects(m.s.conferir('e', 'c1', { ...m.ped, desconto_pct: 4 }), /5 a 70/); await assert.rejects(m.s.conferir('e', 'c1', { itens: ['x'], desconto_pct: 10 }), /anúncios/); await assert.rejects(montar({ real: false }).fazer(), /desligado/)
})

test('tirar da promoção: campanha programada e desconto próprio saem; a do ML fica; prova pela releitura', async () => {
  const at = [{ ...PD, status: 'started', price: 31.99 }, { ...DEAL, status: 'pending', price: 36.46 }, { id: 'S', type: 'SMART', status: 'started', price: 50, meli_percentage: 5, seller_percentage: 5 }], ped = { itens: [ID] }
  const go = async (m, x = ped) => { const c = await m.s.tirarConferir('e', 'c1', x); assert.equal(m.env.length, 0); return m.s.tirar('e', U, 'c1', { ...x, digital: c.digital, confirmar: true }) }
  const m = montar({ promos: at }), r = await go(m); assert.deepEqual(m.env, [['sair', 'DEAL'], ['sair', 'PRICE_DISCOUNT']])
  assert.deepEqual(Object.fromEntries(r.itens[0].promocoes.map((p) => [p.tipo, p.situacao])), { DEAL: 'saiu', PRICE_DISCOUNT: 'saiu', SMART: 'fica' })
  const so = montar({ promos: at }); await go(so, { ...ped, tipos: ['PRICE_DISCOUNT'] }); assert.deepEqual(so.env, [['sair', 'PRICE_DISCOUNT']])
  const f = montar({ promos: at, falhas: { sair: [[400, 'nao pode']] } }), y = await go(f); assert.equal(y.itens[0].promocoes.find((p) => p.tipo === 'DEAL').situacao, 'recusado')
  const pr = montar({ promos: at, presa: true }), z = await go(pr); assert.equal(z.itens[0].promocoes.find((p) => p.tipo === 'PRICE_DISCOUNT').situacao, 'conferir')
  await assert.rejects(m.s.tirar('e', U, 'c1', ped), /Confirme/); await assert.rejects(m.s.tirar('e', U, 'c1', { ...ped, digital: 'x', confirmar: true }), /mudou/)
  await assert.rejects(m.s.tirarConferir('e', 'c1', { ...ped, tipos: ['SMART'] }), /Só dá/); await assert.rejects(m.s.tirarConferir('e', 'c1', { itens: [] }), /anúncios/); await assert.rejects(go(montar({ promos: at, real: false })), /desligado/)
})
