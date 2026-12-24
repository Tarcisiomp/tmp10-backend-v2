// CRIAR ANÚNCIO A PARTIR DE OUTRO — Mercado Livre e banco simulados: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarClienteAnuncios, criarServicoAnuncios, explicarErro } = require('../src/anuncios/servico')
const { criarNovoAnuncio, chaveTitulo } = require('../src/anuncios/criar')

const EMP = 'e1', ID = 'MLB6564522266', conta = { id: 'c1', nickname: 'TMP', ml_user_id: '77' }, ADM = { id: 'adm' }
const DESC = 'Kit com 5 telas para ralo, na cor preta. Encaixa por baixo da grelha e ajuda a barrar insetos.'
const PED = { titulo: 'Kit 5 Protetor De Ralo Preto Contra Barata E Escorpião 10cm', preco: 76.99, estoque: 100, descricao: DESC, fotos: ['F-10001', 'F-10002'], ficha: { MODEL: 'Protetor de ralo preto' } }
const cp = (x) => JSON.parse(JSON.stringify(x))
function montar({ modelo = {}, custo = 10, espelho = [], post, erroTitulos } = {}) {
  const itens = { [ID]: { id: ID, seller_id: 77, family_name: 'Tela Protetora 10cm', title: 'Tela Protetora 10cm Preto', price: 76.99, status: 'paused', category_id: 'C', currency_id: 'BRL', listing_type_id: 'gold_special', condition: 'new', shipping: { mode: 'me2' }, variations: [], pictures: [{ id: 'F-10001' }], sale_terms: [{ id: 'WARRANTY_TYPE', value_id: '1', value_name: 'Garantia' }, { id: 'INVOICE', value_name: 'x' }],
    attributes: [{ id: 'BRAND', value_id: '9', value_name: 'UniPrime' }, { id: 'MODEL', value_name: 'X' }, { id: 'SELLER_SKU', value_name: 'kit5tela10cmpreto' }, { id: 'GTIN', value_name: '789' }, { id: 'LIDO', value_name: 'z' }, { id: 'ITEM_CONDITION', value_name: 'Novo' }], ...modelo } }
  const desc = {}, criados = [], alt = [], falha = (status, message) => Object.assign(new Error('x'), status ? { response: { status, data: { message } } } : {})
  const nascer = (c) => { const id = 'MLB700000' + (criados.length + 1); criados.push(cp(c)); itens[id] = { ...cp(c), id, seller_id: 77, title: (c.family_name || c.title) + ' Preto', status: 'active', permalink: 'https://x/' + id, date_created: new Date().toISOString() }; return itens[id] }
  const http = { put: async () => { throw falha(500) },
    get: async (u) => { if (/categories/.test(u)) return { data: [{ id: 'LIDO', tags: { read_only: true } }] }; if (/items\/search/.test(u)) { const s = decodeURIComponent(u.match(/seller_sku=([^&]+)/)[1]); return { data: { results: Object.values(itens).filter((i) => i.attributes.some((a) => a.id === 'SELLER_SKU' && a.value_name === s)).map((i) => i.id) } } }
      const id = u.match(/items\/(MLB\d+)/)[1]; if (/description/.test(u)) return { data: { plain_text: desc[id] || '' } }; return { data: cp(itens[id]) } },
    post: async (u, c) => { const m = u.match(/items\/(MLB\d+)\/description/); if (m) { desc[m[1]] = c.plain_text; return { data: {} } } assert.match(u, /\/items$/); if (post) { const r = post(c, nascer, falha); if (r) return r } return { data: cp(nascer(c)) } } }
  const sb = { from: (t) => { const f = []; let acao = 's', p; const q = {}; for (const m of ['select', 'order', 'limit', 'range']) q[m] = () => q
    q.eq = (c, v) => { f.push((r) => r[c] === v); return q }; q.insert = (x) => { acao = 'i'; p = x; return q }; q.update = (x) => { acao = 'u'; p = x; return q }
    q.then = (ok, no) => Promise.resolve().then(() => {
      if (t === 'promocoes_anuncios') return erroTitulos ? { data: null, error: { message: 'x' } } : { data: espelho.map((x, i) => ({ item_id: 'MLB90000' + i, titulo: x })), error: null }
      if (t === 'products') return { data: custo === null ? [] : [{ sku: 'kit5tela10cmpreto', name: 'Kit 5', custo_produto: custo }], error: null }
      if (acao === 'i') { if (alt.some((r) => r.item_id === p.item_id && r.estado === 'enviando')) return { data: null, error: { code: '23505' } }; const n = { id: 'h' + alt.length, ...cp(p) }; alt.push(n); return { data: [n], error: null } }
      const l = alt.filter((r) => f.every((g) => g(r))); if (acao === 'u') l.forEach((r) => Object.assign(r, cp(p))); return { data: l, error: null }
    }).then(ok, no); return q } }
  const apoio = { contaML: async () => conta, impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 11.5, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: 6.95 }), produtosPorItem: async () => new Map() }
  const ml = criarClienteAnuncios({ http, getToken: async () => 'tk', esperar: async () => {} })
  const s = criarNovoAnuncio({ sb, ml, apoio, log: () => {}, explicarErro, esperar: async () => {} }), hist = criarServicoAnuncios({ sb, ml, apoio, mlPromo: {}, log: () => {} })
  const fazer = async (x = {}) => { const anuncio = { ...PED, ...x }, p = await s.preparar(EMP, 'c1', ID, anuncio); return s.criar(EMP, ADM, 'c1', ID, { anuncio, digital: p.digital, confirmar: true }) }
  return { s, hist, itens, criados, desc, alt, fazer }
}

test('cria: título e ficha novos, SKU e fotos do modelo, descrição, histórico e número de volta', async () => {
  const m = montar(), r = await m.fazer(), c = m.criados[0], a = Object.fromEntries(c.attributes.map((x) => [x.id, x]))
  assert.equal(r.novo_item, 'MLB7000001'); assert.equal(r.situacao, 'active'); assert.deepEqual(r.problemas, []); assert.equal(m.desc.MLB7000001, DESC)
  assert.equal(c.family_name, PED.titulo); assert.ok(!('title' in c)); assert.equal(c.price, 76.99); assert.equal(c.available_quantity, 100); assert.deepEqual(c.pictures, [{ id: 'F-10001' }, { id: 'F-10002' }])
  assert.deepEqual(a.BRAND, { id: 'BRAND', value_id: '9', value_name: 'UniPrime' }); assert.equal(a.MODEL.value_name, 'Protetor de ralo preto'); assert.equal(a.SELLER_SKU.value_name, 'kit5tela10cmpreto'); assert.ok(!a.LIDO && !a.ITEM_CONDITION); assert.deepEqual(c.sale_terms.map((x) => x.id), ['WARRANTY_TYPE'])
  assert.equal(m.alt[0].estado, 'aplicado'); const h = (await m.hist.historico(EMP, 'c1', ID)).alteracoes[0]; assert.match(h.campos[0], /MLB7000001/); assert.equal(h.voltar, null)
  assert.equal(m.itens[ID].status, 'paused', 'o modelo não muda')
})
test('conta sem family_name usa title', async () => { const m = montar({ modelo: { family_name: null } }); await m.fazer(); assert.equal(m.criados[0].title, PED.titulo); assert.ok(!('family_name' in m.criados[0])) })
test('título igual é recusado: em outra conta, só trocando a ordem/acento, igual ao modelo, ou criado agora há pouco', async () => {
  assert.equal(chaveTitulo('Kit 5 Tela, RALO Proteção'), chaveTitulo('protecao ralo kit tela 5'))
  const a = montar({ espelho: ['10CM escorpiao e barata contra preto ralo de protetor 5 kit'] }); await assert.rejects(a.fazer(), /Já existe um anúncio com este título/); assert.equal(a.criados.length, 0)
  const b = montar(); await assert.rejects(b.fazer({ titulo: 'Protetora Tela 10cm' }), /Já existe/)
  const c = montar(); await c.fazer(); await assert.rejects(c.fazer(), /Já existe/); assert.equal(c.criados.length, 1)
  await assert.rejects(montar({ erroTitulos: true }).fazer(), /títulos/)
})
test('recusa: prejuízo, SKU sem cadastro, catálogo, variações, dados inválidos, sem confirmar, digital diferente', async () => {
  for (const [o, x, re] of [[{}, { preco: 15 }, /prejuízo/], [{ custo: null }, {}, /não está cadastrado/], [{ modelo: { catalog_listing: true } }, {}, /catálogo/], [{ modelo: { variations: [{ id: 1 }] } }, {}, /variações/], [{ modelo: { seller_id: 5 } }, {}, /não é desta conta/], [{}, { titulo: 'x'.repeat(61) }, /60 letras/], [{}, { estoque: 0 }, /estoque/], [{}, { fotos: [] }, /fotos/], [{}, { descricao: 'curta' }, /descrição/], [{}, { ficha: { SELLER_SKU: 'y' } }, /não pode/]]) { const m = montar(o); await assert.rejects(m.fazer(x), re); assert.equal(m.criados.length, 0); assert.equal(m.alt.length, 0) }
  const m = montar(); await assert.rejects(m.s.criar(EMP, ADM, 'c1', ID, { anuncio: PED, digital: 'x' }), /Confirme/); await assert.rejects(m.s.criar(EMP, ADM, 'c1', ID, { anuncio: PED, digital: 'x', confirmar: true }), /mudou/); assert.equal(m.criados.length, 0)
})
test('ML recusa: mensagem clara e histórico; resposta perdida: acha o anúncio que nasceu e não cria outro', async () => {
  const a = montar({ post: (c, n, f) => { throw f(400, 'Validation error') } }); await assert.rejects(a.fazer(), /Validation error/); assert.equal(a.alt[0].estado, 'recusado')
  const b = montar({ post: (c, n, f) => { n(c); throw f(503, 'x') } }), r = await b.fazer(); assert.equal(r.novo_item, 'MLB7000001'); assert.equal(b.criados.length, 1)
  const d = montar({ post: (c, n, f) => { throw f(0) } }); await assert.rejects(d.fazer(), /não criar dois/); assert.equal(d.alt[0].estado, 'erro')
})
