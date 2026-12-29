// DESCONTO PRÓPRIO AUTOMÁTICO — banco e Mercado Livre simulados: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarDescontoAutomatico } = require('../src/promocoes/descontoAutomatico')
const { paginaPromocoes } = require('../src/promocoes/pagina')

const EMP = 'emp', CONTA = 'c1', conta = { id: CONTA, empresa_id: EMP, nickname: 'LOJA' }
const AGORA = Date.parse('2026-12-23T05:30:00Z') // 2h30 de Brasília
function banco() {
  const db = { promocoes_relampago_config: [{ empresa_id: EMP, conta_id: CONTA, ligado: true, pausado: false, limite_rodada: 200, ultima_rodada: { ativados: 7 } }], promocoes_relampago_adesoes: [], products: [{ empresa_id: EMP, sku: 'NOVO', custo_produto: 4, custo_embalagem: 0.3 }] }
  const from = (t) => {
    const f = []; let acao = 'select', p = null, uma = false; const q = {}
    q.select = () => q; q.limit = () => q
    q.eq = (c, v) => { f.push((r) => r[c] === v); return q }; q.in = (c, v) => { f.push((r) => v.includes(r[c])); return q }
    q.insert = (x) => { acao = 'insert'; p = x; return q }; q.update = (x) => { acao = 'update'; p = x; return q }
    q.maybeSingle = () => { uma = true; return q }
    q.then = (ok, ruim) => Promise.resolve().then(() => {
      if (acao === 'insert') {
        if (db[t].some((r) => r.item_id === p.item_id && r.oferta_id === p.oferta_id && ['enviando', 'ativado'].includes(r.estado))) return { data: null, error: { code: '23505' } }
        const n = { id: 'a' + db[t].length, ...p }; db[t].push(n); return { data: [n], error: null }
      }
      const l = db[t].filter((r) => f.every((g) => g(r)))
      if (acao === 'update') l.forEach((r) => Object.assign(r, p))
      return { data: uma ? l[0] || null : l.map((x) => ({ ...x })), error: null }
    }).then(ok, ruim)
    return q
  }
  return { db, sb: { from } }
}
function montar({ itens, real = true, falha = {}, frete = 5.65 } = {}) {
  const { db, sb } = banco(); const envios = []
  const ml = {
    esperar: async () => {}, idsDaConta: async () => Object.keys(itens),
    detalhes: async (c, ids) => ids.map((id) => ({ id, title: id, price: itens[id].preco, status: itens[id].status || 'active', available_quantity: itens[id].estoque ?? 10, category_id: 'C', listing_type_id: 'g', shipping: {}, attributes: itens[id].sku ? [{ id: 'SELLER_SKU', value_name: itens[id].sku }] : [] })),
    promocoesDoItem: async (c, id) => itens[id].promos || [],
    enviarDescontoProprio: async (c, id, x) => { envios.push({ id, ...x }); const e = falha[id] && falha[id](x); if (e) throw e; itens[id].promos = [{ type: 'PRICE_DISCOUNT', status: 'pending', price: x.preco }]; return { price: x.preco } }
  }
  const servico = { apoio: { contaML: async () => conta, impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 16.5, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: frete }),
    produtosPorItem: async (e, c, ids) => new Map(ids.filter((i) => itens[i].custo).map((i) => [i, { custo_produto: itens[i].custo, custo_embalagem: 0 }])) } }
  const d = criarDescontoAutomatico({ sb, ml, servico, log: () => {}, agora: () => AGORA, execucaoReal: () => real, pausaMs: 0 })
  return { d, db, envios, itens, rodar: (o) => d.rodada(EMP, CONTA, { enviar: true, origem: 'automatico', ...o }) }
}

test('coloca só em quem está sem promoção, com o maior desconto até 20% que deixa 30% livre', async () => {
  const m = montar({ itens: {
    MLB10001: { preco: 69.99, custo: 4 }, // folga: 20%
    MLB10002: { preco: 73.99, custo: 17 }, // 30% livre só com desconto menor
    MLB10003: { preco: 73.99, custo: 25 }, // nem 5%: fora
    MLB10004: { preco: 69.99, custo: 4, promos: [{ type: 'DEAL', status: 'started', price: 60 }] },
    MLB10005: { preco: 69.99, custo: 4, status: 'paused' }, MLB10006: { preco: 69.99, custo: 4, estoque: 0 },
    MLB10007: { preco: 69.99 } // sem custo
  } })
  const r = await m.rodar()
  assert.deepEqual(m.envios.map((e) => e.id).sort(), ['MLB10001', 'MLB10002'])
  const p = Object.fromEntries(r.lista.map((a) => [a.item_id, a]))
  assert.equal(p.MLB10001.desconto_pct, 20); assert.equal(p.MLB10001.preco_oferta, 55.99)
  assert.ok(p.MLB10002.desconto_pct > 5 && p.MLB10002.desconto_pct < 20 && p.MLB10002.margem_pct >= 30)
  const d = p.MLB10002.desconto_pct + 1, preco = 73.99 * (100 - d) / 100
  assert.ok((preco * 0.665 - 5.65 - 17) / preco < 0.30, 'um ponto a mais já passaria do limite')
  assert.equal(r.sem_custo, 1); assert.equal(r.sem_margem, 1); assert.equal(r.com_promocao, 1); assert.equal(r.anuncios_ativos, 5)
  assert.ok(m.envios.every((e) => e.inicio === '2026-12-23T00:00:00' && e.fim === '2027-01-21T23:59:59'), '30 dias contando o primeiro')
  assert.equal(m.db.promocoes_relampago_config[0].ultima_rodada.ativados, 7, 'não apaga o resumo das campanhas')
  await m.rodar(); assert.equal(m.envios.length, 2, 'segunda conferência não repete')
})
test('anúncio novo sem vínculo: usa o produto de SKU igual', async () => {
  const m = montar({ itens: { MLB10008: { preco: 69.99, sku: 'NOVO' }, MLB10009: { preco: 69.99, sku: 'OUTRO' } } })
  const r = await m.rodar(); assert.deepEqual(m.envios.map((e) => e.id), ['MLB10008']); assert.equal(r.sem_custo, 1)
})
test('campanha que só começa daqui a dias não conta; a que começa em até 24 h conta', async () => {
  const m = montar({ itens: { MLB10010: { preco: 69.99, custo: 4, promos: [{ type: 'DEAL', status: 'pending', start_date: '2027-01-05T00:00:00-03:00' }] }, MLB10011: { preco: 69.99, custo: 4, promos: [{ type: 'DEAL', status: 'pending', start_date: '2026-12-23T12:00:00-03:00' }] } } })
  await m.rodar(); assert.deepEqual(m.envios.map((e) => e.id), ['MLB10010'])
})
test('ML recusou 30 dias: tenta 14; recusa de preço não repete; erro 5xx não repete', async () => {
  const E = (status, msg) => Object.assign(new Error(msg), { status })
  const m = montar({ itens: { MLB10012: { preco: 69.99, custo: 4 }, MLB10013: { preco: 69.98, custo: 4 }, MLB10014: { preco: 69.97, custo: 4 } },
    falha: { MLB10012: (x) => (x.fim.startsWith('2027-01-21') ? E(400, 'period exceeded') : null), MLB10013: () => E(400, 'ERROR_CREDIBILITY_DISCOUNTED_PRICE'), MLB10014: () => E(503, 'x') } })
  const r = await m.rodar()
  assert.deepEqual(m.envios.filter((e) => e.id === 'MLB10012').map((e) => e.fim), ['2027-01-21T23:59:59', '2027-01-05T23:59:59'])
  assert.equal(m.envios.length, 4); assert.equal(r.ativados, 1); assert.equal(r.recusados, 1); assert.equal(r.erros, 1)
})
test('só avaliar, simulação e conta pausada: nada vai ao Mercado Livre', async () => {
  const itens = { MLB10015: { preco: 69.99, custo: 4 } }
  const a = montar({ itens }); assert.equal((await a.rodar({ enviar: false })).aprovados, 1); assert.equal(a.envios.length, 0)
  const b = montar({ itens, real: false }); await b.rodar(); assert.equal(b.envios.length, 0)
  const c = montar({ itens }); c.db.promocoes_relampago_config[0].pausado = true; await assert.rejects(c.rodar(), /PAUSADAS/); await c.d.rodadaAutomatica(); assert.equal(c.envios.length, 0)
})
test('a página continua com script válido e tem os botões novos', () => {
  const h = paginaPromocoes({ habilitada: true, origensErp: ['https://x.com'] })
  for (const s of h.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new Function(s[1])
  assert.match(h, /id="daRodar"/)
})
test('kit novo de tela branca: o robô só dá o desconto que deixa 50% livre', async () => {
  const m = montar({ itens: { MLB10020: { preco: 199.99, custo: 14, sku: '7Tela10cmBranco' }, MLB10021: { preco: 199.99, custo: 14, sku: '7Tela10cmPreto' }, MLB10022: { preco: 78.99, custo: 14, sku: '3Tela10cmE3Tela15cmBranco' } } })
  const r = await m.rodar(), p = Object.fromEntries(r.lista.map((a) => [a.item_id, a]))
  assert.ok(p.MLB10020.margem_pct >= 50 && p.MLB10020.desconto_pct < 20 || p.MLB10020.margem_pct >= 50); assert.equal(p.MLB10021.desconto_pct, 20); assert.ok(!m.envios.some((e) => e.id === 'MLB10022'), 'sem 50%, fica sem desconto')
})
