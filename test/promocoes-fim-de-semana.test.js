// PROMOÇÃO DE FIM DE SEMANA — banco e Mercado Livre simulados: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarDescontoAutomatico } = require('../src/promocoes/descontoAutomatico')
const { criarFimDeSemana, ehTelaDeRalo } = require('../src/promocoes/fimDeSemana')
const { paginaPromocoes } = require('../src/promocoes/pagina')

const EMP = 'emp', CONTA = 'c1', conta = { id: CONTA, empresa_id: EMP, nickname: 'ADAO', ml_user_id: '9' }
const QUI = Date.parse('2026-12-24T15:00:00Z'), SEX = Date.parse('2026-12-25T03:05:00Z'), SEX6 = SEX + 6 * 36e5, SEG = Date.parse('2026-12-28T03:05:00Z')
const E = (status, msg) => Object.assign(new Error(msg), { status })
const TELA = 'Tela Ralo Protetor Contra Insetos 10cm'
function montar({ itens, cfg = { ads_pct: 17, conferido_ads: 17, ligado: true }, real = true, falhaPost, falhaSair } = {}) {
  const rel = { t: SEX }
  const db = { promocoes_relampago_config: [{ empresa_id: EMP, conta_id: CONTA, ligado: true, pausado: false, limite_rodada: 1, ultima_rodada: { ativados: 7, parados: { ligado: true }, ...(cfg ? { fim_de_semana: cfg } : {}) } }], promocoes_relampago_adesoes: [], products: [] }
  const from = (t) => {
    const f = []; let acao = 'select', p = null, uma = false; const q = {}
    q.select = () => q; q.limit = () => q; q.order = () => q; q.maybeSingle = () => { uma = true; return q }
    q.eq = (c, v) => { f.push((r) => r[c] === v); return q }; q.gte = (c, v) => { f.push((r) => r[c] >= v); return q }; q.in = (c, v) => { f.push((r) => v.includes(r[c])); return q }; q.like = (c, v) => { f.push((r) => r[c].startsWith(v.replace('%', ''))); return q }
    q.insert = (x) => { acao = 'insert'; p = x; return q }; q.update = (x) => { acao = 'update'; p = x; return q }
    q.then = (ok, ruim) => Promise.resolve().then(() => {
      if (acao === 'insert') { if (db[t].some((r) => r.item_id === p.item_id && r.oferta_id === p.oferta_id && ['enviando', 'ativado'].includes(r.estado))) return { data: null, error: { code: '23505' } }; const n = { id: 'a' + db[t].length, ...p }; db[t].push(n); return { data: [n], error: null } }
      const l = db[t].filter((r) => f.every((g) => g(r))); if (acao === 'update') l.forEach((r) => Object.assign(r, p))
      return { data: uma ? l[0] || null : l.map((x) => ({ ...x })), error: null }
    }).then(ok, ruim); return q
  }
  const acoes = [], posts = {}
  const vale = (x) => x.type !== 'PRICE_DISCOUNT' || Date.parse(x.finish_date + '-03:00') > rel.t
  const ml = { esperar: async () => {}, idsDaConta: async () => Object.keys(itens),
    detalhes: async (c, ids) => ids.map((id) => ({ id, title: itens[id].titulo || TELA, price: itens[id].preco, status: itens[id].status || 'active', available_quantity: 10, category_id: 'C', listing_type_id: 'g', shipping: {}, attributes: [] })),
    promocoesDoItem: async (c, id) => (itens[id].promos = (itens[id].promos || []).filter(vale)),
    sairDaPromocao: async (c, id, o) => { if (falhaSair) throw falhaSair; assert.equal(o.tipo, 'PRICE_DISCOUNT'); acoes.push(['sai', id]); itens[id].promos = itens[id].promos.filter((x) => x.type !== 'PRICE_DISCOUNT') },
    enviarDescontoProprio: async (c, id, x) => { posts[id] = (posts[id] || 0) + 1; const e = falhaPost && falhaPost(id, x, posts[id], itens[id]); if (e) throw e
      assert.ok(!(itens[id].promos || []).some((y) => y.type === 'PRICE_DISCOUNT'), 'ML só aceita um desconto próprio'); acoes.push(['entra', id, x.preco, x.inicio.slice(0, 10), x.fim.slice(0, 10)]); itens[id].promos = [...(itens[id].promos || []), { type: 'PRICE_DISCOUNT', status: 'started', price: x.preco, start_date: x.inicio, finish_date: x.fim }]; return {} } }
  const servico = { apoio: { contaML: async () => conta, impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 11.5, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: 6.95 }), produtosPorItem: async (e, c, ids) => new Map(ids.filter((i) => itens[i].custo).map((i) => [i, { custo_produto: itens[i].custo, custo_embalagem: 0 }])) } }
  const base = { sb: { from }, ml, servico, log: () => {}, agora: () => rel.t, execucaoReal: () => real, pausaMs: 0 }
  const s = criarFimDeSemana({ ...base, descontoAuto: criarDescontoAutomatico(base) })
  return { s, db, acoes, itens, rel, em: (t) => { rel.t = t; return s.rodadaAutomatica() }, fds: () => db.promocoes_relampago_config[0].ultima_rodada.fim_de_semana }
}
const DP = (p, fim = '2027-01-21T23:59:59') => [{ type: 'DEAL', name: 'Natal', status: 'started', price: p + 10 }, { type: 'PRICE_DISCOUNT', status: 'started', price: p, start_date: '2026-12-23T00:00:00', finish_date: fim }]
const preco = (m, id) => { const p = (m.itens[id].promos || []).find((x) => x.type === 'PRICE_DISCOUNT' && Date.parse(x.finish_date + '-03:00') > m.rel.t); return p ? p.price : null }

test('escolhe só as telas de ralo', () => {
  for (const t of [TELA, '10 Telinha Anti Insetos Mosquito 10cm', 'Ralo Anti Insetos Dengue Barata', 'Tampa Ralo Contra Mau Cheiro E Tela Ralo 10cm', 'Grelha Inox Redonda 15cm E Tela De Proteção', '2 Ralo Proteção Anti Escorpião E 2 Grelha Inox Redonda 10cm']) assert.ok(ehTelaDeRalo(t), t)
  for (const t of ['2 Tampa Ralo Borracha Contra Mau Cheiro Barata Escorpião', 'Kit 2 Ralos Tampa Grelha Inox', 'Torneira Cozinha', 'Protetor De Ralo Quadrado 10x10 Inox Rotativo Anti-inseto', 'Ralo Dengue Barata Inseto Anti Mau Cheiro Redondo Inox 15cm', 'Ralo Anti Inseto Dengue Barata Redonda Ou Quadrada Inox 10cm', 'Sifão Universal', 'Tela Mosquiteiro Janela', '']) assert.ok(!ehTelaDeRalo(t), t)
})
test('ciclo completo: sexta entra (10% livre com Ads), não repete, segunda volta o desconto anterior com o prazo dele', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) }, MLB10002: { preco: 69.99, custo: 4 }, MLB10003: { preco: 69.99, custo: 4, titulo: 'Torneira' }, MLB10004: { preco: 69.99 }, MLB10005: { preco: 69.99, custo: 33 } } })
  await m.em(QUI); assert.equal(m.acoes.length, 0, 'quinta não faz nada')
  await m.em(SEX); const novo = preco(m, 'MLB10001')
  assert.ok((novo * 0.545 - 10.95) / novo >= 0.0999 && ((novo - 0.7) * 0.545 - 10.95) / (novo - 0.7) < 0.10); assert.equal(preco(m, 'MLB10002'), novo)
  assert.deepEqual(m.acoes, [['sai', 'MLB10001'], ['entra', 'MLB10001', novo, '2026-12-25', '2026-12-27'], ['entra', 'MLB10002', novo, '2026-12-25', '2026-12-27']])
  await m.em(SEX6); await m.em(SEX + 864e5); assert.equal(m.acoes.length, 3, 'não repete')
  await m.em(SEG); assert.deepEqual(m.acoes.slice(3), [['entra', 'MLB10001', 44.79, '2026-12-28', '2027-01-21']]); assert.equal(preco(m, 'MLB10002'), null)
  await m.em(SEG + 6 * 36e5); assert.equal(m.acoes.length, 4)
  await m.em(SEX + 7 * 864e5); assert.equal(preco(m, 'MLB10001'), novo, 'na outra sexta entra de novo'); assert.equal(m.db.promocoes_relampago_config[0].ultima_rodada.parados.ligado, true)
})
test('ML recusa o preço: o desconto anterior volta na hora', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) } }, falhaPost: (id, x) => (x.preco < 40 ? E(400, 'ERROR_CREDIBILITY_DISCOUNTED_PRICE') : null) })
  await m.em(SEX); assert.equal(preco(m, 'MLB10001'), 44.79); await m.em(SEG); assert.equal(preco(m, 'MLB10001'), 44.79)
  assert.equal(m.db.promocoes_relampago_adesoes[0].estado, 'recusado')
})
test('ML demora a soltar o antigo: tenta de novo; e se nem o antigo voltar, volta na próxima conferência', async () => {
  const a = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) } }, falhaPost: (id, x, n) => (n <= 2 ? E(400, 'No candidates found for item') : null) })
  await a.em(SEX); assert.ok(preco(a, 'MLB10001') < 40)
  let fora = true
  const b = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) } }, falhaPost: (id, x) => (fora || x.preco < 40 ? E(400, 'x') : null) })
  await b.em(SEX); assert.equal(preco(b, 'MLB10001'), null); fora = false; await b.em(SEX6); assert.equal(preco(b, 'MLB10001'), 44.79)
})
test('resposta perdida (5xx) mas entrou: reconhece e na segunda volta o anterior', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) } }, falhaPost: (id, x, n, it) => { if (n > 1) return null; it.promos.push({ type: 'PRICE_DISCOUNT', status: 'started', price: x.preco, start_date: x.inicio, finish_date: x.fim }); return E(503, 'x') } })
  await m.em(SEX); const novo = preco(m, 'MLB10001'); await m.em(SEX6); assert.equal(preco(m, 'MLB10001'), novo)
  await m.em(SEG); assert.equal(preco(m, 'MLB10001'), 44.79)
})
test('não consegue tirar o antigo: não mexe em nada', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) } }, falhaSair: E(400, 'x') }); await m.em(SEX); assert.equal(preco(m, 'MLB10001'), 44.79); assert.equal(m.acoes.length, 0)
})
test('já mais barato, desmarcado, desligada, pausada, simulação: não envia', async () => {
  const i = () => ({ MLB10001: { preco: 69.99, custo: 4 } })
  for (const o of [{ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(20) } } }, { itens: i(), cfg: { ads_pct: 17, conferido_ads: 17, ligado: true, excluidos: ['MLB10001'] } }, { itens: i(), cfg: { ads_pct: 17, conferido_ads: 17, ligado: false } }, { itens: i(), cfg: null }, { itens: i(), real: false }]) { const m = montar(o); await m.em(SEX); assert.equal(m.acoes.length, 0) }
  const p = montar({ itens: i() }); p.db.promocoes_relampago_config[0].pausado = true; await p.em(SEX); assert.equal(p.acoes.length, 0)
})
test('desligada no meio: a volta de segunda acontece mesmo assim; encerrar volta na hora', async () => {
  const i = () => ({ MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) } })
  const a = montar({ itens: i() }); await a.em(SEX); await a.s.salvar(EMP, CONTA, { ligado: false }); a.db.promocoes_relampago_config[0].pausado = true; await a.em(SEG); assert.equal(preco(a, 'MLB10001'), 44.79)
  const b = montar({ itens: i() }); await b.em(SEX); assert.notEqual(preco(b, 'MLB10001'), 44.79); const r = await b.s.restaurar(EMP, CONTA, { encerrar: true }); assert.deepEqual([r.encerrados, r.voltaram, r.erros], [1, 1, 0]); assert.equal(preco(b, 'MLB10001'), 44.79)
})
test('relatório antes de ligar: mostra hoje × fim de semana, não envia; não liga sem conferir; colocar fora do fim de semana é recusado', async () => {
  const m = montar({ itens: { MLB10001: { preco: 69.99, custo: 4, promos: DP(44.79) } }, cfg: null }); m.rel.t = QUI
  await assert.rejects(m.s.salvar(EMP, CONTA, { ligado: true }), /Conferir agora/); await assert.rejects(m.s.rodada(EMP, CONTA, {}), /Ads pesa/)
  const a = (await m.s.rodada(EMP, CONTA, { ads: 17 })).lista[0]; assert.equal(a.preco_hoje, 44.79); assert.equal(a.troca, true); assert.ok(a.sobra < a.sobra_hoje && a.sobra > 0); assert.ok(Math.abs(a.sobra_hoje - 13.46) < 0.03); assert.equal(m.acoes.length, 0)
  await m.s.salvar(EMP, CONTA, { ligado: true, excluidos: [] }); await assert.rejects(m.s.rodada(EMP, CONTA, { enviar: true }), /sexta/); assert.equal(m.fds().ligado, true)
})
test('página válida, com os botões novos', () => {
  const h = paginaPromocoes({ habilitada: true, origensErp: ['https://x.com'] })
  for (const s of h.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new Function(s[1])
  for (const id of ['fsAds', 'fsConf', 'fsLigar', 'fsSalvar', 'fsColocar', 'fsEncerrar', 'fsLista']) assert.match(h, new RegExp(`id="${id}"`))
})
