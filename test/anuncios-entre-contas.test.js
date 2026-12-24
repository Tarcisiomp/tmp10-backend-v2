// CRIAR ANÚNCIO DE UMA CONTA EM OUTRA — Mercado Livre e banco simulados: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarClienteAnuncios, explicarErro } = require('../src/anuncios/servico')
const { criarNovoAnuncio } = require('../src/anuncios/criar')
const { chaveProduto, quantidadeDoTitulo, tituloDeTela } = require('../src/anuncios/equivalencia')

const EMP = 'e1', ID = 'MLB6721105636', ADM = { id: 'adm' }
const CONTAS = { adao: { id: 'adao', nickname: 'ADAO', ml_user_id: '11' }, rib: { id: 'rib', nickname: 'RIBEIRAO', ml_user_id: '22' } }
const DESC_ADAO = 'A placa de drywall de 30 cm por 30 cm é um painel leve, resistente e versátil, ideal para revestimento de paredes e execução de forros em ambientes internos.'
const DESC = 'Fechou um buraco na parede? Este recorte de gesso acartonado mede 30 x 30 cm e 12,5 mm de espessura. Corte no tamanho do dano, fixe e faça o acabamento com massa.'
const PED = { conta_origem: 'adao', titulo: 'Recorte Drywall 30x30 Tapar Buraco Parede Gesso Acartonado', preco: 55.99, estoque: 50, descricao: DESC, fotos: ['F-10001', 'F-10002'], ficha: {} }
const cp = (x) => JSON.parse(JSON.stringify(x))
function montar({ modelo = {}, sku = 'PlacaGesso30x30', espelho = [{ conta_id: 'rib', item_id: 'MLB1', titulo: 'Gesso 5kg', sku: 'gesso5kg', status_ml: 'active' }], vivosRib = [], tags = ['user_product_seller'], custo = 10, post, erroEspelho } = {}) {
  const itens = { [ID]: { id: ID, seller_id: 11, family_name: 'Placa Drywall 30x30cm', title: 'Placa Drywall 30x30cm', price: 55.99, status: 'active', category_id: 'C', listing_type_id: 'gold_special', condition: 'new', shipping: { mode: 'me2' }, variations: [], sale_terms: [],
    pictures: [{ id: 'F-10001', secure_url: 'https://f/1.jpg' }, { id: 'F-10002', secure_url: 'https://f/2.jpg' }], attributes: [{ id: 'BRAND', value_name: 'Gesso' }, { id: 'SELLER_SKU', value_name: sku }], ...modelo } }
  vivosRib.forEach((x) => { itens[x.id] = { seller_id: 22, attributes: [{ id: 'SELLER_SKU', value_name: sku }], status: 'active', title: 'outro', ...x } })
  const desc = { [ID]: DESC_ADAO }, criados = [], alt = [], chamadas = [], fretes = []
  const dono = (op) => op.headers.Authorization.replace('Bearer tk-', '')
  const http = { put: async () => { throw new Error('nunca altera') },
    get: async (u, op) => { chamadas.push([dono(op), u]); if (/users\/\d+$/.test(u)) return { data: { tags } }; if (/categories/.test(u)) return { data: [] }
      if (/items\/search/.test(u)) { const v = u.match(/users\/(\d+)/)[1], s = decodeURIComponent(u.match(/seller_sku=([^&]+)/)[1]); return { data: { results: Object.values(itens).filter((i) => String(i.seller_id) === v && i.attributes.some((a) => a.id === 'SELLER_SKU' && a.value_name === s)).map((i) => i.id) } } }
      const id = u.match(/items\/(MLB\d+)/)[1]; if (/description/.test(u)) return { data: { plain_text: desc[id] || '' } }; return { data: cp(itens[id]) } },
    post: async (u, c, op) => { const m = u.match(/items\/(MLB\d+)\/description/); if (m) { desc[m[1]] = c.plain_text; return { data: {} } }
      const nasce = () => { const id = 'MLB700000' + (criados.length + 1); criados.push({ conta: dono(op), corpo: cp(c) }); itens[id] = { ...cp(c), id, seller_id: 22, title: c.family_name || c.title, status: 'active', date_created: new Date().toISOString() }; return itens[id] }
      if (post) post(nasce); return { data: cp(nasce()) } } }
  const sb = { from: (t) => { const f = []; let acao = 's', p; const q = {}; for (const m of ['select', 'order', 'limit', 'range']) q[m] = () => q
    q.eq = (c, v) => { if (c !== 'empresa_id') f.push((r) => r[c] === v); return q }; q.insert = (x) => { acao = 'i'; p = x; return q }; q.update = (x) => { acao = 'u'; p = x; return q }
    q.then = (ok, no) => Promise.resolve().then(() => {
      if (t === 'promocoes_anuncios') return erroEspelho ? { data: null, error: { message: 'x' } } : { data: espelho.filter((r) => f.every((g) => g(r))), error: null }
      if (t === 'products') return { data: custo === null ? [] : [{ sku, name: 'Placa', custo_produto: custo }], error: null }
      if (acao === 'i') { const n = { id: 'h' + alt.length, ...cp(p) }; alt.push(n); return { data: [n], error: null } }
      const l = alt.filter((r) => f.every((g) => g(r))); if (acao === 'u') l.forEach((r) => Object.assign(r, cp(p))); return { data: l, error: null }
    }).then(ok, no); return q } }
  const apoio = { contaML: async (e, id) => { if (!CONTAS[id]) throw new Error('Conta não encontrada nesta empresa.'); return CONTAS[id] }, impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 11.5, fixa: 0, adicional: 0 }), freteDaLoja: async (c) => { fretes.push(c.id); return { valor: 6.95 } } }
  const ml = criarClienteAnuncios({ http, getToken: async (c) => 'tk-' + c.id, esperar: async () => {} })
  const s = criarNovoAnuncio({ sb, ml, apoio, log: () => {}, explicarErro, esperar: async () => {} })
  const fazer = async (x = {}) => { const anuncio = { ...PED, ...x }, p = await s.preparar(EMP, 'rib', ID, anuncio); return { p, r: await s.criar(EMP, ADM, 'rib', ID, { anuncio, digital: p.digital, confirmar: true }) } }
  return { s, itens, criados, desc, alt, chamadas, fretes, fazer }
}

test('cria na conta de destino: lê o modelo com a conta de origem, publica com a de destino, fotos pelo endereço, histórico', async () => {
  const m = montar(), { p, r } = await m.fazer(), c = m.criados[0]
  assert.equal(m.criados.length, 1); assert.equal(c.conta, 'rib'); assert.equal(r.novo_item, 'MLB7000001'); assert.equal(m.desc.MLB7000001, DESC); assert.deepEqual(r.problemas, [])
  assert.deepEqual(c.corpo.pictures, [{ source: 'https://f/1.jpg' }, { source: 'https://f/2.jpg' }]); assert.equal(c.corpo.price, 55.99); assert.equal(c.corpo.available_quantity, 50); assert.equal(c.corpo.family_name, PED.titulo)
  assert.equal(p.resumo.conta, 'RIBEIRAO'); assert.equal(p.resumo.conta_origem, 'ADAO'); assert.match(p.avisos.join(' '), /ADAO/)
  assert.ok(m.chamadas.filter((x) => x[1].includes(ID)).every((x) => x[0] === 'adao')); assert.deepEqual([...new Set(m.fretes)], ['adao'])
  assert.equal(m.alt[0].conta_id, 'rib'); assert.equal(m.alt[0].estado, 'aplicado'); assert.equal(m.desc[ID], DESC_ADAO, 'o modelo não muda')
})
test('destino sem "produto por família" recebe title', async () => { const m = montar({ tags: [] }); await m.fazer(); assert.equal(m.criados[0].corpo.title, PED.titulo); assert.ok(!('family_name' in m.criados[0].corpo)) })
test('mesmo kit só com título e descrição novos: não publica e diz qual melhorar', async () => {
  const m = montar({ espelho: [{ conta_id: 'rib', item_id: 'MLB55', titulo: 'x', sku: 'placagesso30X30', status_ml: 'paused' }] }); await assert.rejects(m.fazer(), /RIBEIRAO já tem este produto \(MLB55\)/); assert.equal(m.criados.length, 0); assert.equal(m.alt.length, 0)
  const v = montar({ vivosRib: [{ id: 'MLB66' }] }); await assert.rejects(v.fazer(), /já tem este produto \(MLB66\)/); assert.equal(v.criados.length, 0)
})
test('mesmo produto com outro nome de SKU é reconhecido', async () => {
  const m = montar({ sku: 'Kit2TelaPreta10cm', espelho: [{ conta_id: 'rib', item_id: 'MLB77', titulo: 'x', sku: '2UNTelaPreto10CM', status_ml: 'active' }] }); await assert.rejects(m.fazer(), /já tem este produto \(MLB77\)/)
  const g = montar({ sku: 'Kit4kggesso', espelho: [{ conta_id: 'rib', item_id: 'MLB78', titulo: 'x', sku: 'gesso4kg', status_ml: 'active' }] }); await assert.rejects(g.fazer(), /MLB78/)
})
test('kit misto é liberado mesmo com 11 anúncios de outros kits; se já existe, não publica', async () => {
  const onze = Array.from({ length: 11 }, (_, i) => ({ conta_id: 'rib', item_id: 'MLB90' + i, titulo: 'kit 4', sku: 'kit4tela10cmpreto', status_ml: 'active' }))
  const a = montar({ sku: '2Tela10cmE2Tela15cmPreto', espelho: onze }); await a.fazer(); assert.equal(a.criados.length, 1)
  const b = montar({ sku: '2Tela10cmE2Tela15cmPreto', espelho: [...onze, { conta_id: 'rib', item_id: 'MLB99', titulo: 'x', sku: '02Tela10cmE02Tela15cmPreta', status_ml: 'active' }] }); await assert.rejects(b.fazer(), /MLB99/)
})
test('anúncio de outra conta ou já encerrado não impede; tela sem SKU com a mesma quantidade vira aviso', async () => {
  const m = montar({ espelho: [{ conta_id: 'adao', item_id: ID, titulo: 'x', sku: 'PlacaGesso30x30', status_ml: 'active' }, { conta_id: 'rib', item_id: 'MLB2', titulo: 'y', sku: 'PlacaGesso30x30', status_ml: 'closed' }] }); await m.fazer(); assert.equal(m.criados.length, 1)
  const t = montar({ sku: 'kit8tela10cmbranco', espelho: [{ conta_id: 'rib', item_id: 'MLB3', titulo: '8 Tela Ralo Protetor Contra Barata', sku: null, status_ml: 'active' }] }); assert.match((await t.fazer()).p.avisos.join(' '), /SEM SKU.*MLB3/)
})
test('recusa: descrição copiada, título repetido, prejuízo, SKU sem custo, foto de fora, modelo de outra conta, lista vazia ou com falha', async () => {
  for (const [o, x, re] of [[{}, { descricao: DESC_ADAO + ' Aproveite.' }, /quase igual/], [{ espelho: [{ conta_id: 'rib', item_id: 'MLB8', titulo: 'acartonado gesso parede buraco tapar 30x30 drywall recorte', sku: 'z', status_ml: 'active' }] }, {}, /Já existe um anúncio com este título/], [{}, { preco: 15 }, /prejuízo/], [{ custo: null }, {}, /não está cadastrado/], [{}, { fotos: ['X-99999'] }, /fotos do anúncio modelo/], [{ modelo: { seller_id: 22 } }, {}, /não é da conta de origem/], [{}, { conta_origem: 'xx' }, /Conta não encontrada/], [{ espelho: [] }, {}, /Atualizar anúncios/], [{ erroEspelho: true }, {}, /Nada foi criado/], [{ modelo: { catalog_listing: true } }, {}, /catálogo/], [{ modelo: { variations: [{ id: 1 }] } }, {}, /variações/]]) { const m = montar(o); await assert.rejects(m.fazer(x), re); assert.equal(m.criados.length, 0); assert.equal(m.alt.length, 0) }
})
test('Mercado Livre não responde: acha o que nasceu e não cria dois', async () => {
  const m = montar({ post: (nasce) => { nasce(); throw Object.assign(new Error('x'), { response: { status: 503, data: {} } }) } }); const { r } = await m.fazer(); assert.equal(r.novo_item, 'MLB7000001'); assert.equal(m.criados.length, 1)
})
test('equivalência: nomes das 3 contas caem na mesma chave, e produtos diferentes não se misturam', () => {
  const k = chaveProduto
  for (const g of [['kit2tela10cmpreto', '2UNTelaPreto10CM', 'kit2TelaPreta10cm', '2tela10cmpreto'], ['10telaralo15cmpreto', 'Kit10TelaPreta15cm', 'kit10tela15cmpreto'], ['4tela10cmbranco', '4telaCorBranca10cm', 'kit4tela10cmBranco'], ['1TelaParaMax10cm', '1tela10cmparamax', '1TelaParamax10CM'], ['1raloprot15cmmax', '1tela15cmparamax'], ['Kit4TelaCinza10cm', 'kit4tela10cmCinza', '4TelaCinza10cm'], ['Sifao Cromado UniPrime', '1SifaoCromadoUniPrime', 'sif-crom-extens']]) assert.equal(new Set(g.map(k)).size, 1, g.join())
  const dif = ['kit2tela10cmpreto', 'kit2tela15cmpreto', 'kit3tela10cmpreto', 'kit2tela10cmbranco', 'Kit2TelaCinza10cm', '1Tela10cm1Tela15cmPreto', '2Tela10cmE2Tela15cmPreto', 'Kit10Paramax10CM', '2grelha10redon', '2grelha10quad', 'gesso5kg', 'gesso8kg', 'telaegrelhainoxquad10', 'telaegrelhainoxquad15', '2Tela10Preto2GrelhaRedonda10Inox', '02De10cmE01De15cmPreto']; assert.equal(new Set(dif.map(k)).size, dif.length)
  assert.equal(k(''), null); assert.equal(quantidadeDoTitulo('Kit 4 Tela Ralo'), 4); assert.equal(quantidadeDoTitulo('Tela Ralo 10cm'), 1); assert.ok(tituloDeTela('4 Telinha Anti Insetos')); assert.ok(!tituloDeTela('Tampa Ralo Contra Barata'))
})
