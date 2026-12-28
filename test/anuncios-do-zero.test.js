// CRIAR ANÚNCIO DO ZERO COM CORES — Mercado Livre e banco simulados: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarClienteAnuncios, explicarErro } = require('../src/anuncios/servico')
const { chaveTitulo } = require('../src/anuncios/criar')
const { criarDoZero } = require('../src/anuncios/doZero')
const cp = (x) => JSON.parse(JSON.stringify(x)), CORES = ['Amarelo', 'Roxo', 'Azul']
const PED = (o = {}) => ({ titulo: 'Bolsa De Praia E Piscina Grande Com Necessaire Tela', descricao: 'Bolsa de tela para praia e piscina com necessaire da mesma cor. Mede 35 x 45 cm.', preco: 250, categoria: 'MLB100', tipo: 'gold_special', embalagem: { altura: 5, largura: 36, comprimento: 46, peso: 250 }, ficha: { BRAND: 'Genérica', MODEL: 'Praia' }, fotos: ['F-CAPA1'], opcoes: CORES.map((c, i) => ({ cor: c, sku: 'BOLSA-' + c.toUpperCase(), estoque: 1, fotos: ['F-COR0' + i] })), ...o })
function montar({ tags = ['user_product_seller'], custo = 140, espelho = [], recusa, some, frete = 22 } = {}) {
  const itens = {}, desc = {}, hist = [], criados = [], links = []
  const http = { put: async () => { throw new Error('nunca altera') }, get: async (u) => {
    if (/domain_discovery/.test(u)) return { data: [{ category_id: 'MLB100', category_name: 'Bolsas', domain_name: 'Bolsas' }] }
    if (/shipping_options/.test(u)) { assert.match(decodeURIComponent(u), /dimensions=5x36x46,250&item_price=250/); if (frete === null) throw { response: { status: 400, data: {} } }; return { data: { coverage: { all_country: { list_cost: frete } } } } }
    if (/categories/.test(u)) return { data: [{ id: 'BRAND', name: 'Marca', tags: { required: true } }, { id: 'MODEL', name: 'Modelo', tags: { required: true } }, { id: 'COLOR', name: 'Cor', tags: { allow_variations: true } }, { id: 'EMPTY_GTIN_REASON', name: 'Motivo', tags: {}, values: [{ id: '9', name: 'O produto não tem código cadastrado' }] }] }
    if (/items\/search/.test(u)) { const s = decodeURIComponent(u.match(/seller_sku=([^&]+)/)[1]); return { data: { results: Object.values(itens).filter((i) => JSON.stringify(i).includes(`"${s}"`)).map((i) => i.id) } } }
    if (/users\/\d+$/.test(u)) return { data: { tags } }; return { data: cp(itens[u.match(/items\/(MLB\d+)/)[1]]) } },
  post: async (u, c) => { const m = u.match(/items\/(MLB\d+)\/description/); if (m) { desc[m[1]] = c.plain_text; return { data: {} } }
    if (recusa && recusa(c)) throw { response: { status: 400, data: { message: 'cor recusada' } } }
    const id = 'MLB900000' + (criados.length + 1); criados.push(cp(c)); itens[id] = { ...cp(c), id, seller_id: 11, title: c.title || c.family_name, status: 'active' }; if (some && criados.length === 1) throw new Error('caiu'); return { data: cp(itens[id]) } } }
  const sb = { from: (t) => { let a = 's', p, f = [], dentro = null; const q = {}; q.upsert = (x) => { links.push(cp(x)); return Promise.resolve({ error: null }) }; for (const m of ['select', 'order', 'range']) q[m] = () => q; q.in = (k, v) => { dentro = v; return q }; q.eq = (k, v) => { f.push([k, v]); return q }; q.insert = (x) => { a = 'i'; p = x; return q }; q.update = (x) => { a = 'u'; p = x; return q }
    q.then = (ok, no) => Promise.resolve().then(() => { if (t === 'products') return { data: custo === null ? [] : dentro.map((sku) => ({ sku, custo_produto: custo })), error: null }; if (t === 'promocoes_anuncios') return { data: espelho, error: null }
      if (a === 'i') { assert.match(p.item_id, /^MLB[0-9]{5,15}$/); hist.push({ id: 'h' + hist.length, ...cp(p) }); return { data: [hist.at(-1)], error: null } } const h = hist.find((x) => x.id === f.find((y) => y[0] === 'id')[1]); Object.assign(h, cp(p)); return { data: [h], error: null } }).then(ok, no); return q } }
  const ml = criarClienteAnuncios({ http, getToken: async () => 'tk', esperar: async () => {} })
  const s = criarDoZero({ sb, ml, chaveTitulo, explicarErro, log: () => {}, esperar: async () => {}, apoio: { contaML: async (e, id) => ({ id, nickname: 'ADAO', ml_user_id: '11' }), impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 14, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: 7 }) } })
  return { s, links, criados, desc, hist, itens, fazer: async (o) => { const anuncio = PED(o), p = await s.preparar('e', 'c1', anuncio); return { p, r: await s.criar('e', { id: 'u' }, 'c1', { anuncio, digital: p.digital, confirmar: true }) } } }
}
test('conta no modelo novo: um anúncio por cor com o mesmo family_name, foto da cor primeiro, descrição e histórico', async () => {
  const m = montar(), { p, r } = await m.fazer(); assert.equal(m.criados.length, 3); assert.ok(p.calculo.lucro > 0 && p.calculo.envio === 22)
  assert.equal(new Set(m.criados.map((c) => c.family_name)).size, 1); assert.ok(m.criados.every((c) => !('title' in c) && !('variations' in c) && c.shipping.free_shipping && c.available_quantity === 1)); assert.deepEqual(m.criados[1].pictures, [{ id: 'F-COR01' }, { id: 'F-CAPA1' }])
  const a = Object.fromEntries(m.criados[1].attributes.map((x) => [x.id, x.value_name])); assert.deepEqual([a.COLOR, a.SELLER_SKU, a.SELLER_PACKAGE_WEIGHT, a.EMPTY_GTIN_REASON], ['Roxo', 'BOLSA-ROXO', '250 g', 'O produto não tem código cadastrado'])
  assert.equal(r.anuncios.length, 3); assert.equal(Object.keys(m.desc).length, 3); assert.equal(m.hist[0].estado, 'aplicado'); await assert.rejects(m.fazer(), /já estão nesta conta/)
})
test('conta no modelo antigo: um anúncio só, com as cores em variations', async () => {
  const m = montar({ tags: [] }), { r } = await m.fazer(), c = m.criados[0]; assert.equal(m.criados.length, 1); assert.equal(c.title, PED().titulo); assert.deepEqual(c.variations.map((v) => [v.attribute_combinations[0].value_name, v.available_quantity, v.price, v.attributes[0].value_name]), CORES.map((x) => [x, 1, 250, 'BOLSA-' + x.toUpperCase()])); assert.equal(c.pictures.length, 4); assert.deepEqual(r.anuncios[0].cores, CORES)
})
test('recusas: prejuízo, sem cadastro, ficha incompleta, título repetido, frete sem resposta, digital trocada', async () => {
  const t = (o, x) => montar(o).s.preparar('e', 'c1', PED(x)); await assert.rejects(t({ custo: 200 }), /recusado/); await assert.rejects(t({ custo: null }), /não está cadastrado/); await assert.rejects(t({}, { ficha: { BRAND: 'x' } }), /Modelo \(MODEL\)/); await assert.rejects(t({ frete: null }), /frete/)
  await assert.rejects(t({ espelho: [{ item_id: 'MLB1', titulo: 'Tela Necessaire com grande piscina e praia de Bolsa' }] }), /este título/); const m = montar(); await assert.rejects(m.s.criar('e', { id: 'u' }, 'c1', { anuncio: PED(), digital: 'x', confirmar: true }), /mudou/); assert.equal(m.criados.length, 0)
})
test('uma cor recusada não derruba as outras e a segunda tentativa cria só a que falta; resposta perdida não duplica', async () => {
  let ruim = true; const m = montar({ recusa: (c) => ruim && JSON.stringify(c).includes('"Roxo"') }), { r } = await m.fazer(); assert.deepEqual(r.anuncios.map((x) => !!x.item), [true, false, true]); assert.equal(m.hist[0].estado, 'parcial'); ruim = false
  const b = await m.fazer(); assert.deepEqual(b.r.anuncios.map((x) => x.cores[0]), ['Roxo']); assert.equal(m.criados.length, 3); const n = montar({ some: true }); await n.fazer(); assert.equal(n.criados.length, 3)
})
test('cada cor criada fica ligada ao estoque do TMP10; dá para ligar as que já existem', async () => {
  const m = montar(); await m.fazer(); assert.deepEqual(m.links.map((l) => [l.sku, l.ml_item_id, l.account_nickname, l.quantity]), CORES.map((c, i) => ['BOLSA-' + c.toUpperCase(), 'MLB900000' + (i + 1), 'ADAO', 1]))
  m.links.length = 0; const r = await m.s.ligarEstoque('e', { id: 'u' }, 'c1', ['MLB9000002']); assert.deepEqual(r, { ligados: [{ item: 'MLB9000002', sku: 'BOLSA-ROXO' }], fora: [] }); m.itens.MLB9000003.seller_id = 99; assert.match((await m.s.ligarEstoque('e', { id: 'u' }, 'c1', ['MLB9000003'])).fora[0].motivo, /não é desta conta/); await assert.rejects(m.s.ligarEstoque('e', { id: 'u' }, 'c1', ['x']), /1 a 50/)
})
