// ANÚNCIO PARADO — banco e Mercado Livre simulados: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarDescontoAutomatico } = require('../src/promocoes/descontoAutomatico')
const { criarAnunciosParados } = require('../src/promocoes/anunciosParados')
const { paginaPromocoes } = require('../src/promocoes/pagina')

const EMP = 'emp', CONTA = 'c1', conta = { id: CONTA, empresa_id: EMP, nickname: 'LOJA', ml_user_id: '9' }
const AGORA = Date.parse('2026-12-24T05:00:00Z') // 2h de Brasília
const dias = (n) => new Date(AGORA - n * 864e5).toISOString()
const pedido = (id, n, x = {}) => ({ empresa_id: EMP, account_nickname: 'LOJA', items: [{ ml_item_id: id, qty: 1 }], status: 'enviado', ml_status: 'paid', created_at_ml: dias(n), ...x })
function montar({ itens, pedidos = [pedido('MLB99999', 1)], real = true, erroVendas = false, parados, limite = 200, antesDoEnvio } = {}) {
  parados = arguments[0] && 'parados' in arguments[0] ? parados : { ads_pct: 17 }
  const db = { promocoes_relampago_config: [{ empresa_id: EMP, conta_id: CONTA, ligado: true, pausado: false, limite_rodada: limite, ultima_rodada: { ativados: 7, desconto_proprio: { x: 1 }, parados } }], promocoes_relampago_adesoes: [], products: [],
    ml_orders: pedidos.map((p, i) => ({ id: i, ...p })) }
  const from = (t) => {
    const f = []; let acao = 'select', p = null, uma = false, faixa = null; const q = {}
    q.select = () => q; q.limit = () => q; q.order = () => q; q.range = (a, b) => { faixa = [a, b]; return q }
    q.eq = (c, v) => { f.push((r) => r[c] === v); return q }; q.gte = (c, v) => { f.push((r) => r[c] >= v); return q }; q.in = (c, v) => { f.push((r) => v.includes(r[c])); return q }
    q.insert = (x) => { acao = 'insert'; p = x; return q }; q.update = (x) => { acao = 'update'; p = x; return q }; q.maybeSingle = () => { uma = true; return q }
    q.then = (ok, ruim) => Promise.resolve().then(() => {
      if (t === 'ml_orders' && erroVendas) return { data: null, error: { message: 'fora do ar' } }
      if (acao === 'insert') { const n = { id: 'a' + db[t].length, ...p }; db[t].push(n); return { data: [n], error: null } }
      let l = db[t].filter((r) => f.every((g) => g(r)))
      if (acao === 'update') l.forEach((r) => Object.assign(r, p))
      if (faixa) l = l.slice(faixa[0], faixa[1] + 1)
      return { data: uma ? l[0] || null : l.map((x) => ({ ...x })), error: null }
    }).then(ok, ruim)
    return q
  }
  const envios = [], consultas = {}
  const ml = { esperar: async () => {}, idsDaConta: async () => Object.keys(itens),
    detalhes: async (c, ids) => ids.map((id) => ({ id, title: id, price: itens[id].preco, status: itens[id].status || 'active', available_quantity: itens[id].estoque ?? 10, seller_id: itens[id].dono || 9, date_created: itens[id].criado || dias(400), category_id: 'C', listing_type_id: 'g', shipping: {}, attributes: [] })),
    promocoesDoItem: async (c, id) => { consultas[id] = (consultas[id] || 0) + 1; if (antesDoEnvio && consultas[id] === 2) antesDoEnvio(itens[id]); return itens[id].promos || [] },
    enviarDescontoProprio: async (c, id, x) => { envios.push({ id, ...x }); itens[id].promos = [...(itens[id].promos || []), { type: 'PRICE_DISCOUNT', status: 'started', price: x.preco }]; return { price: x.preco } } }
  const servico = { apoio: { contaML: async () => conta, impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 11.5, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: 6.95 }),
    produtosPorItem: async (e, c, ids) => new Map(ids.filter((i) => itens[i].custo).map((i) => [i, { custo_produto: itens[i].custo, custo_embalagem: 0 }])) } }
  const base = { sb: { from }, ml, servico, log: () => {}, agora: () => AGORA, execucaoReal: () => real, pausaMs: 0 }
  const s = criarAnunciosParados({ ...base, descontoAuto: criarDescontoAutomatico(base) })
  return { s, db, envios, itens, cfg: () => db.promocoes_relampago_config[0], conferir: (o) => s.rodada(EMP, CONTA, o), auto: () => s.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' }) }
}
const CAMP = (p) => [{ type: 'DEAL', name: 'Natal', status: 'started', price: p }]
const acha = (r, id) => r.lista.find((a) => a.item_id === id)

test('o caso real MLB3857285382: em campanha a 62,99 → baixa para ~45 com 30% livre já com o Ads; preço cheio fica', async () => {
  const m = montar({ itens: { MLB3857285382: { preco: 69.99, custo: 4, promos: CAMP(62.99) } } })
  const a = acha(await m.auto(), 'MLB3857285382')
  assert.equal(a.situacao, 'ativado'); assert.equal(a.preco_hoje, 62.99); assert.equal(a.desconto_pct, 36); assert.equal(a.preco_novo, 44.79)
  assert.ok(a.livre_pct >= 30 && a.livre_pct < 31); assert.ok(Math.abs(a.sobra - (44.79 * 0.545 - 10.95)) < 0.02)
  const maisUm = 69.99 * 0.63; assert.ok((maisUm * 0.545 - 10.95) / maisUm < 0.30, 'um ponto a mais já não deixaria 30%')
  assert.deepEqual(m.envios, [{ id: 'MLB3857285382', preco: 44.79, inicio: '2026-12-24T00:00:00', fim: '2027-01-22T23:59:59' }])
  assert.equal(m.db.promocoes_relampago_adesoes[0].calculo.regra, 'parado_30_dias'); assert.equal(m.db.promocoes_relampago_adesoes[0].calculo.ads_pct, 17)
  assert.equal(m.cfg().ultima_rodada.ativados, 7); assert.deepEqual(m.cfg().ultima_rodada.desconto_proprio, { x: 1 })
  await m.auto(); assert.equal(m.envios.length, 1, 'no dia seguinte não repete')
})
test('quem vendeu, é novo, está pausado ou sem estoque não é parado; venda cancelada e venda de 31 dias não contam', async () => {
  const i = { preco: 69.99, custo: 4, promos: CAMP(62.99) }
  const m = montar({ itens: { MLB10001: { ...i }, MLB10002: { ...i, criado: dias(10) }, MLB10003: { ...i, status: 'paused' }, MLB10004: { ...i, estoque: 0 }, MLB10005: { ...i }, MLB10006: { ...i } },
    pedidos: [pedido('MLB10001', 29), pedido('MLB10005', 2, { status: 'cancelado' }), pedido('MLB10005', 3, { ml_status: 'cancelled' }), pedido('MLB10006', 31), pedido('MLB99999', 1)] })
  const r = await m.auto(); assert.deepEqual(m.envios.map((e) => e.id).sort(), ['MLB10005', 'MLB10006']); assert.equal(r.parados, 2)
})
test('lê todas as páginas de pedidos (venda depois do pedido 1.000 também conta)', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4 } }, pedidos: [...Array.from({ length: 1000 }, () => pedido('MLB99999', 1)), pedido('MLB10001', 5)] })
  assert.equal((await m.auto()).parados, 0); assert.equal(m.envios.length, 0)
})
test('sem conseguir ler as vendas, ou com pedidos sem atualizar: para e não envia nada', async () => {
  const itens = { MLB10001: { preco: 69.99, custo: 4 } }
  const a = montar({ itens, erroVendas: true }); await assert.rejects(a.auto(), /ler as vendas/); assert.equal(a.envios.length, 0)
  const b = montar({ itens, pedidos: [pedido('MLB99999', 9)] }); await assert.rejects(b.auto(), /nenhum pedido/); assert.equal(b.envios.length, 0)
  assert.match((await b.s.situacao(EMP, CONTA)).falha, /nenhum pedido/)
})
test('não mexe: já mais barato, já com desconto próprio, sem custo, sem margem com o Ads', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: CAMP(40) }, MLB10002: { preco: 69.99, custo: 4, promos: [{ type: 'PRICE_DISCOUNT', status: 'started', price: 65 }] }, MLB10003: { preco: 69.99 }, MLB10004: { preco: 69.99, custo: 15 } } })
  const r = await m.auto(); assert.equal(m.envios.length, 0)
  assert.deepEqual([r.ja_mais_baratos, r.ja_tem_desconto, r.sem_custo, r.sem_margem], [1, 1, 1, 1])
})
test('mais de 50%: vai para CONFERIR; o automático não envia, o administrador pode marcar', async () => {
  const m = montar({ itens: { MLB10001: { preco: 199.99, custo: 4 } } })
  const a = acha(await m.auto(), 'MLB10001'); assert.equal(a.situacao, 'conferir'); assert.ok(a.desconto_pct > 50); assert.equal(m.envios.length, 0)
  await m.conferir({ enviar: true, itens: [{ item_id: 'MLB10001', preco_novo: a.preco_novo }] }); assert.equal(m.envios.length, 1)
})
test('envio escolhido: só os marcados; preço menor que o visto, ou anúncio de outra conta, não vai', async () => {
  const i = { preco: 69.99, custo: 4, promos: CAMP(62.99) }
  const m = montar({ itens: { MLB10001: { ...i }, MLB10002: { ...i }, MLB10003: { ...i }, MLB10004: { ...i, dono: 5 } } })
  const r = await m.conferir({ enviar: true, itens: [{ item_id: 'MLB10001', preco_novo: 44.79 }, { item_id: 'MLB10002', preco_novo: 50 }, { item_id: 'MLB10004', preco_novo: 44.79 }] })
  assert.deepEqual(m.envios.map((e) => e.id), ['MLB10001']); assert.equal(acha(r, 'MLB10002').situacao, 'mudou')
})
test('na última conferência apareceu promoção mais barata: não envia', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: CAMP(62.99) } }, antesDoEnvio: (i) => { i.promos = CAMP(39) } })
  await m.auto(); assert.equal(m.envios.length, 0)
})
test('só conferir, simulação, conta pausada e limite da rodada', async () => {
  const itens = () => ({ MLB10001: { preco: 69.99, custo: 4 }, MLB10002: { preco: 69.98, custo: 4 } })
  const a = montar({ itens: itens() }); assert.equal((await a.conferir()).aprovados, 2); assert.equal(a.envios.length, 0)
  const b = montar({ itens: itens(), real: false }); await b.auto(); assert.equal(b.envios.length, 0)
  const c = montar({ itens: itens() }); c.cfg().pausado = true; await assert.rejects(c.auto(), /PAUSADAS/); assert.equal(c.envios.length, 0)
  const d = montar({ itens: itens(), limite: 1 }); await d.auto(); assert.equal(d.envios.length, 1)
})
test('nasce desligado; só liga depois de conferir com o mesmo Ads; Ads é obrigatório', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4 } }, parados: undefined })
  assert.equal((await m.s.rodadaAutomatica()).contas, 0)
  await assert.rejects(m.conferir(), /Ads pesa/); await assert.rejects(m.s.salvar(EMP, CONTA, { ligado: true }), /Conferir agora/)
  await m.conferir({ ads: 17 }); await m.s.salvar(EMP, CONTA, { ligado: true }); assert.equal(m.envios.length, 0)
  assert.equal((await m.s.rodadaAutomatica()).contas, 1); assert.equal(m.envios.length, 1)
  await m.s.salvar(EMP, CONTA, { ligado: false }); assert.equal((await m.s.rodadaAutomatica()).contas, 0)
})
const LIB = { modo: 'liberar' }
test('LIBERAR: grupo 1 com Ads, grupo 2 só fora do Ads, grupo 3 com sobra mínima; o que dá prejuízo fica fora', async () => {
  // livre = 71,5% do preço (comissão 11,5% e imposto 17%) menos custo e envio de 6,95; Ads 17%
  const m = montar({ itens: { MLB10001: { preco: 70, custo: 15 }, MLB10002: { preco: 70, custo: 28 }, MLB10003: { preco: 70, custo: 34.5 }, MLB10004: { preco: 70, custo: 45 }, MLB10005: { preco: 70 } } })
  const r = await m.conferir({ ...LIB, ads: 17 })
  const livre = (p, c, ads) => (p * (0.715 - ads) - 6.95 - c) / p
  const [a, b, c] = ['MLB10001', 'MLB10002', 'MLB10003'].map((x) => acha(r, x))
  assert.deepEqual([a.grupo, b.grupo, c.grupo], [1, 2, 3]); assert.deepEqual([a.fora_do_ads, b.fora_do_ads, c.fora_do_ads], [false, true, true])
  assert.ok(livre(a.preco_novo, 15, 0.17) >= 0.0999 && livre(a.preco_novo - 0.7, 15, 0.17) < 0.10)
  assert.ok(livre(b.preco_novo, 28, 0) >= 0.0999 && livre(b.preco_novo - 0.7, 28, 0) < 0.10)
  assert.ok(livre(c.preco_novo, 34.5, 0) >= 0.0299); assert.match(b.motivo, /FORA do Ads/)
  assert.equal(acha(r, 'MLB10004'), undefined); assert.equal(r.sem_margem, 1); assert.equal(r.sem_custo, 1); assert.deepEqual(r.grupos, { 1: 1, 2: 1, 3: 1 }); assert.equal(m.envios.length, 0)
  await assert.rejects(m.conferir({ ...LIB, enviar: true }), /só envia os anúncios marcados/)
  await m.conferir({ ...LIB, enviar: true, itens: [{ item_id: 'MLB10001', preco_novo: a.preco_novo }, { item_id: 'MLB10004', preco_novo: 66 }] })
  assert.deepEqual(m.envios.map((e) => e.id), ['MLB10001'], 'o de prejuízo não vai nem marcado')
  assert.equal(m.db.promocoes_relampago_adesoes[0].calculo.regra, 'parado_liberado_grupo_1')
})
test('LIBERAR: nenhum preço sai com prejuízo, em custos e preços variados', async () => {
  const itens = {}; let n = 20000
  for (const preco of [12.9, 24.99, 47.5, 69.99, 118, 399.9]) for (const f of [0.05, 0.2, 0.35, 0.5, 0.6, 0.7]) itens['MLB' + (++n)] = { preco, custo: Math.round(preco * f * 100) / 100, promos: CAMP(Math.round(preco * 90) / 100) }
  const m = montar({ itens }), r = await m.conferir({ ...LIB, ads: 24 }); assert.ok(r.lista.length > 5)
  for (const a of r.lista) { const i = itens[a.item_id], ads = a.fora_do_ads ? 0 : 0.24, l = a.preco_novo * (0.715 - ads) - 6.95 - i.custo; assert.ok(l > 0, a.item_id); assert.ok(a.preco_novo < a.preco_hoje) }
})
test('LIBERAR não serve para ligar o automático, e o automático nunca usa esse modo', async () => {
  const m = montar({ itens: { MLB10001: { preco: 70, custo: 15 } }, parados: undefined })
  await m.conferir({ ...LIB, ads: 17 }); await assert.rejects(m.s.salvar(EMP, CONTA, { ligado: true }), /Conferir agora/)
  await assert.rejects(m.conferir({ ...LIB, origem: 'automatico' }), /Modo inválido/)
  await m.conferir({ ads: 17 }); await m.s.salvar(EMP, CONTA, { ligado: true }); await m.s.rodadaAutomatica(); assert.equal(m.envios.length, 0, 'com 30% livre este não baixa')
})
test('a página continua com script válido e tem os botões novos', () => {
  const h = paginaPromocoes({ habilitada: true, origensErp: ['https://x.com'] })
  for (const s of h.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new Function(s[1])
  for (const id of ['paAds', 'paConf', 'paBaixar', 'paLigar', 'paLista', 'paModo', 'paG1', 'paG2', 'paG3', 'paCopiar']) assert.match(h, new RegExp(`id="${id}"`))
})
