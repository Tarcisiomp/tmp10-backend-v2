// EMBALAGEM, CÓDIGO DE BARRAS E MOTIVO DA REVISÃO — tudo simulado: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarCompletar, medidasDe, MEDIDAS } = require('../src/anuncios/completar')
const { criarNovoAnuncio } = require('../src/anuncios/criar')
const { criarServicoAnuncios, explicarErro } = require('../src/anuncios/servico')
const at = (o) => Object.entries(o).map(([id, value_name]) => ({ id, value_name }))
const emb = (h, w, l, p) => ({ SELLER_PACKAGE_HEIGHT: h, SELLER_PACKAGE_WIDTH: w, SELLER_PACKAGE_LENGTH: l, SELLER_PACKAGE_WEIGHT: p })
const CONTAS = { adao: { id: 'adao', nickname: 'ADAO', ml_user_id: '1' }, rib: { id: 'rib', nickname: 'RIB', ml_user_id: '2' }, tmp: { id: 'tmp', nickname: 'TMP', ml_user_id: '3' } }
const SKU = 'ref4446', U = { id: 'u' }
const DESC = 'Um bico fica no tanque e o outro na lavadora, sem trocar a mangueira toda hora. Abre com um quarto de volta.'
function montar({ modelo = {}, outros = [], categoria = [], barcode } = {}) {
  const itens = { MLB10001: { id: 'MLB10001', seller_id: 1, title: 'Modelo', status: 'active', category_id: 'C', listing_type_id: 'gold_special', pictures: [{ id: 'F-10001', secure_url: 'https://f/1.jpg' }], attributes: at({ BRAND: 'Lotus', SELLER_SKU: SKU, ...modelo }) } }
  const espelho = [{ item_id: 'MLB10001', sku: SKU, conta_id: 'adao', status_ml: 'active' }, { item_id: 'MLB999', sku: 'gesso5kg', conta_id: 'tmp', status_ml: 'active' }]
  outros.forEach((o, i) => { const id = o.id || 'MLB2000' + i, c = o.conta || 'rib'; itens[id] = { id, seller_id: Number(CONTAS[c].ml_user_id), status: 'active', category_id: 'C', attributes: at({ SELLER_SKU: o.sku || SKU, ...o.at }), ...(o.item || {}) }; espelho.push({ item_id: id, sku: o.sku || SKU, conta_id: c, status_ml: 'active' }) })
  const criados = [], fretes = []
  const ml = { item: async (c, id) => { if (!itens[id]) throw new Error('x'); return JSON.parse(JSON.stringify(itens[id])) }, descricao: async (c, id) => ({ texto: itens[id].desc || '' }), freteEstimado: async (c, x) => { fretes.push(x); return { coverage: { all_country: { list_cost: 21.5 } } } }, alterarDescricao: async (c, id, e, t) => { itens[id].desc = t }, anunciosDoSku: async () => [], vendedor: async () => ({ tags: [] }), fichaDaCategoria: async () => categoria,
    criar: async (c, corpo) => { criados.push({ conta: c.id, corpo }); itens.MLB70001 = { ...corpo, id: 'MLB70001', status: 'active' }; return itens.MLB70001 } }
  const sb = { from: (t) => { const f = []; let ins; const q = {}; for (const m of ['select', 'order', 'limit', 'range', 'update']) q[m] = () => q; q.eq = (c, v) => { if (c === 'conta_id') f.push((r) => r[c] === v); return q }; q.insert = (x) => { ins = x; return q }
    q.then = (ok, no) => Promise.resolve({ data: t === 'promocoes_anuncios' ? espelho.filter((r) => f.every((g) => g(r))) : t === 'products' ? [{ sku: SKU, name: 'P', custo_produto: 10, barcode }] : [{ id: 'h', ...(ins || {}) }], error: null }).then(ok, no); return q } }
  const contaML = async (e, id) => CONTAS[id]
  const s = criarNovoAnuncio({ sb, ml, explicarErro, log: () => {}, esperar: async () => {}, apoio: { contaML, impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 11.5, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: 7 }) } })
  const ped = (x) => ({ conta_origem: 'adao', titulo: 'Torneira Dupla Tanque E Lavadora Lotus', preco: 59.99, estoque: 5, descricao: DESC, fotos: ['F-10001'], ...x })
  const fazer = async (x) => { const anuncio = ped(x), p = await s.preparar('e', 'tmp', 'MLB10001', anuncio); await s.criar('e', U, 'tmp', 'MLB10001', { anuncio, digital: p.digital, confirmar: true }); return { p, a: Object.fromEntries(criados[0].corpo.attributes.map((y) => [y.id, y.value_name])) } }
  return { s, ped, fazer, criados, fretes, dados: criarCompletar({ sb, ml, contaML }) }
}

test('embalagem que falta vem do mesmo produto em outra conta; a do modelo, quando completa, não muda', async () => {
  const m = montar({ outros: [{ at: emb('10 cm', '12 cm', '15 cm', '400 g') }] }), { p, a } = await m.fazer()
  assert.deepEqual(MEDIDAS.map((x) => a[x]), ['10 cm', '12 cm', '15 cm', '400 g']); assert.match(p.avisos.join(' '), /copiada do anúncio MLB20000, em RIB/)
  const n = montar({ modelo: emb('1 cm', '2 cm', '3 cm', '50 g'), outros: [{ at: emb('10 cm', '12 cm', '15 cm', '400 g') }] }), r = await n.fazer()
  assert.equal(r.a.SELLER_PACKAGE_WEIGHT, '50 g'); assert.doesNotMatch(r.p.avisos.join(' '), /Embalagem/)
})
test('medida: a que mais se repete; no empate a mais pesada; incompleta e de outro produto não valem', async () => {
  const m = montar({ outros: [{ at: emb('9 cm', '9 cm', '9 cm', '1 kg') }, { at: emb('5 cm', '5 cm', '5 cm', '300 g') }, { conta: 'tmp', at: emb('5 cm', '5 cm', '5 cm', '300 g') }, { sku: 'gesso5kg', at: emb('30 cm', '30 cm', '30 cm', '5 kg') }] })
  const l = await m.dados.procurar('e', SKU); assert.equal(l.length, 4); const e = m.dados.escolherMedidas(l); assert.equal(e.medidas.SELLER_PACKAGE_WEIGHT, '300 g'); assert.equal(e.divergentes, 1)
  assert.equal(m.dados.escolherMedidas([{ medidas: emb('1', '1', '1', '900 g') }, { medidas: emb('1', '1', '1', '1 kg') }]).medidas.SELLER_PACKAGE_WEIGHT, '1 kg')
  assert.equal(medidasDe(at({ SELLER_PACKAGE_HEIGHT: '3 cm' }), {}), null); assert.equal(medidasDe([], { dimensions: '10x20x30,500' }).SELLER_PACKAGE_WEIGHT, '500 g'); assert.equal(m.dados.escolherMedidas([]), null)
})
test('sem medida em lugar nenhum: não inventa', async () => { const { a, p } = await montar().fazer(); assert.equal(a.SELLER_PACKAGE_WEIGHT, undefined); assert.doesNotMatch(p.avisos.join(' '), /Embalagem/) })
test('kit: tira o código da peça avulsa e informa o motivo da categoria; sem essa opção, recusa', async () => {
  const cat = [{ id: 'EMPTY_GTIN_REASON', values: [{ id: '1', name: 'O produto é artesanal' }, { id: '2', name: 'O produto é um kit ou um pack' }] }]
  const { a } = await montar({ modelo: { GTIN: '7890000000017' }, categoria: cat }).fazer({ codigo_barras: 'kit' }); assert.equal(a.GTIN, undefined); assert.equal(a.EMPTY_GTIN_REASON, 'O produto é um kit ou um pack')
  const n = montar(); await assert.rejects(n.s.preparar('e', 'tmp', 'MLB10001', n.ped({ codigo_barras: 'kit' })), /não aceita "kit"/)
})
test('código de barras: só o que já está num anúncio do mesmo produto', async () => {
  const m = montar({ outros: [{ at: { GTIN: '7891234567895' } }] }); assert.equal((await m.fazer({ codigo_barras: '7891234567895' })).a.GTIN, '7891234567895')
  await assert.rejects(m.s.preparar('e', 'tmp', 'MLB10001', m.ped({ codigo_barras: '7890000000000' })), /não está em nenhum anúncio/); await assert.rejects(m.s.preparar('e', 'tmp', 'MLB10001', m.ped({ codigo_barras: 'abc' })), /inválido/)
})
test('variações: lê só a variação do mesmo produto', async () => {
  const m = montar({ outros: [{ sku: SKU, item: { attributes: at({ BRAND: 'X', GTIN: '111' }), variations: [{ attributes: at({ SELLER_SKU: 'outro', GTIN: '222' }) }, { attributes: at({ SELLER_SKU: SKU, GTIN: '7891234567895', ...emb('4 cm', '4 cm', '4 cm', '90 g') }) }] } }] })
  const x = (await m.s.dadosDoProduto('e', 'adao', 'MLB10001')).anuncios.find((a) => a.conta === 'RIB'); assert.equal(x.gtin, '7891234567895'); assert.equal(x.medidas.SELLER_PACKAGE_WEIGHT, '90 g')
})
test('motivo da revisão aparece ao abrir; anúncio normal não consulta; falha na consulta não derruba', async () => {
  let n = 0; const it = { id: 'MLB500001', seller_id: 1, status: 'under_review', sub_status: ['waiting_for_patch'], title: 'T', price: 10, attributes: [], pictures: [], category_id: 'C' }
  const mk = (item, mod) => criarServicoAnuncios({ sb: {}, mlPromo: {}, log: () => {}, apoio: { contaML: async () => CONTAS.adao }, ml: { item: async () => item, descricao: async () => ({ existe: true, texto: '' }), fichaDaCategoria: async () => [], moderacao: async () => { n++; return mod() } } })
  const r = (await mk(it, () => [{ name: 'X', wordings: [{ type: 'REASON', value: '<b>Foto</b> ruim' }, { type: 'REMEDY', value: 'Troque a foto' }] }]).abrir('e', 'adao', 'MLB500001')).revisao
  assert.equal(r.avisos[0].motivo, 'Foto ruim'); assert.equal(r.avisos[0].solucao, 'Troque a foto'); assert.deepEqual(r.detalhe, ['waiting_for_patch'])
  assert.deepEqual((await mk(it, () => { throw new Error('x') }).abrir('e', 'adao', 'MLB500001')).revisao.avisos, []); n = 0
  assert.equal((await mk({ ...it, status: 'active', sub_status: [] }, () => []).abrir('e', 'adao', 'MLB500001')).revisao, null); assert.equal(n, 0)
})
test('embalagem digitada vale mais que a do modelo; incompleta ou absurda é recusada', async () => {
  const m = montar({ modelo: emb('1 cm', '2 cm', '3 cm', '50 g') }), { a, p } = await m.fazer({ embalagem: { altura: '6', largura: '15', comprimento: '20.2', peso_g: '5300' } })
  assert.deepEqual(MEDIDAS.map((x) => a[x]), ['6 cm', '15 cm', '21 cm', '5300 g']); assert.match(p.avisos.join(' '), /Embalagem digitada/)
  await assert.rejects(m.s.preparar('e', 'tmp', 'MLB10001', m.ped({ embalagem: { altura: '', largura: '15', comprimento: '20', peso_g: '100' } })), /3 medidas e o peso/)
  await assert.rejects(m.s.preparar('e', 'tmp', 'MLB10001', m.ped({ embalagem: { altura: 0, largura: 15, comprimento: 20, peso_g: 100 } })), /inválido/)
  assert.equal((await montar({ modelo: emb('1 cm', '2 cm', '3 cm', '50 g') }).fazer({ embalagem: { altura: '', peso_g: '' } })).a.SELLER_PACKAGE_WEIGHT, '50 g')
})

test('pacote do mesmo produto: usa o código de 1 unidade e frete grátis a partir de R$ 79; fora disso recusa', async () => {
  const base = { codigo_barras: 'unidade', sku: 'kit3ref4446', preco: 179.97, embalagem: { altura: 26, largura: 22, comprimento: 11, peso_g: 690 }, ficha: { SALE_FORMAT: 'Pack', UNITS_PER_PACK: '3' } }, md = { modelo: { GTIN: '7890000000017' } }
  const m = montar(md), { a, p } = await m.fazer(base); assert.equal(a.GTIN, '7890000000017'); assert.equal(a.EMPTY_GTIN_REASON, undefined); assert.equal(m.criados[0].corpo.shipping.free_shipping, true); assert.equal(p.calculo.envio, 21.5); assert.equal(m.fretes[0].medidas, '26x22x11,690')
  const nao = async (x, re, y = md) => { const n = montar(y); await assert.rejects(n.s.preparar('e', 'tmp', 'MLB10001', n.ped({ ...base, ...x })), re); assert.equal(n.criados.length, 0) }
  await nao({ sku: 'kit3outro' }, /só vale para pacote/); await nao({ sku: SKU }, /só vale para pacote/); await nao({ ficha: { SALE_FORMAT: 'Pack', UNITS_PER_PACK: '2' } }, /só vale para pacote/); await nao({ ficha: { SALE_FORMAT: 'Unidade', UNITS_PER_PACK: '3' } }, /só vale para pacote/); await nao({}, /não tem código/, {})
})
test('pacote: modelo sem código usa o do cadastro do produto; código errado ou vazio é recusado; o do modelo vale primeiro', async () => {
  const x = { codigo_barras: 'unidade', sku: 'kit3ref4446', preco: 179.97, embalagem: { altura: 26, largura: 22, comprimento: 11, peso_g: 690 }, ficha: { SALE_FORMAT: 'Pack', UNITS_PER_PACK: '3' } }
  const { p, a } = await montar({ barcode: '7908027205046' }).fazer(x); assert.equal(a.GTIN, '7908027205046'); assert.match(p.avisos.join(' '), /7908027205046, do cadastro/)
  assert.equal((await montar({ barcode: '7908027205046', modelo: { GTIN: '7908027201017' } }).fazer(x)).a.GTIN, '7908027201017')
  await assert.rejects(montar({ barcode: '7908027205047' }).fazer(x), /está errado/); await assert.rejects(montar().fazer(x), /nem o cadastro/)
})
