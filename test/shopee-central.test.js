// CENTRAL SHOPEE — conta, travas e envios, com a Shopee simulada. Nenhuma chamada real.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EMP, C1, C2, banco, lojaShopee } = require('./shopee-central-simulador')
const { comissao, precoParaMargem, medirExtra, calcular } = require('../src/shopee/central/calculo')
const { criarServicoShopee, hostDaShopee } = require('../src/shopee/central/servico')
const U = { id: 'u1' }
async function montar() {
  const { db, sb } = banco(), sh = lojaShopee(), fila = []
  const s = criarServicoShopee({ sb, shopee: sh, estoque: { sincronizar: async (x) => { fila.push(...x.skus); return { destinos: 1 } } }, http: { get: async () => ({ data: Buffer.from([0xff, 0xd8, 1]) }) }, log: () => {}, esperar: async () => {} })
  for (const c of [C1, C2]) { await s.atualizar(EMP, c); await s._memoria.get(c).fim }
  return { db, sb, sh, s, fila, env: (p) => sh.chamadas.filter((c) => c.p === p) }
}
const ESCRITA = /add_|update_|delete_|end_|unlist|init_/
const promo = (o = {}) => ({ itens: ['1001', '1002', '1003', '1004'], modo: 'margem', margem: 30, maximo: 20, dias: 30, ...o })

test('taxa da Shopee igual às vendas reais das duas lojas (dez/2026)', () => {
  for (const [p, t] of [[15.99, 7.7], [23.9, 9.28], [17.99, 8.1], [12.5, 7], [58.89, 16.28]]) assert.ok(Math.abs(comissao(p) - t) <= 0.02, `${p}`)
  for (const [p, t] of [[15.99, 8.5], [19.95, 9.49], [22.99, 10.25], [8.99, 6.74], [29.99, 12]]) assert.ok(Math.abs(comissao(p, 5) - t) <= 0.02, `${p}`)
  assert.equal(comissao(80), 27.2); assert.equal(comissao(100), 34); assert.equal(comissao(200), 54)
  assert.equal(medirExtra([...Array(20)].map((_, i) => ({ preco: 20 + i, taxa: comissao(20 + i, 5) }))).extra, 5); assert.equal(medirExtra([]).extra, null)
})
test('preço para 30%: é o menor que deixa a margem, e sem custo não calcula', () => {
  const c = { custo: 4.3, imposto: 17, extra: 5 }, p = precoParaMargem({ ...c, margem: 30 })
  assert.ok(calcular({ ...c, preco: p }).margem >= 30 && calcular({ ...c, preco: p - 0.5 }).margem < 30, String(p)); assert.equal(precoParaMargem({ ...c, custo: null, margem: 30 }), null)
})
test('lista: custo por SKU que só muda maiúscula, sem custo não vira zero, taxa extra por loja', async () => {
  const { s } = await montar(), l = await s.lista(EMP, C1), m = l.itens.find((i) => i.item_id === '1002').modelos[0]
  assert.equal(m.custo, 4.3); assert.equal(m.sku_custo, '02-PRETA-10CM'); assert.equal(m.nome, '02 DE 10CM'); assert.equal(l.itens.find((i) => i.item_id === '1004').modelos[0].margem, null)
  assert.equal(l.taxa.extra, 0); assert.equal(l.itens.find((i) => i.item_id === '1001').modelos[0].vinculo, 'sim')
})
test('promoção: conferir não envia; aplicar entra só no que deixa 30%, nunca sem custo nem com prejuízo', async () => {
  const { s, sh, db, env } = await montar(); sh.chamadas.length = 0
  const c = await s.promoConferir(EMP, C1, promo()), sit = Object.fromEntries(c.linhas.map((l) => [l.sku, l.situacao]))
  assert.equal(sh.chamadas.filter((x) => ESCRITA.test(x.p)).length, 0)
  assert.deepEqual(sit, { LIGADO: 'entrar', CARO: 'nao_entra', 'SEM-CUSTO': 'nao_entra', '02-Preta-10Cm': 'nao_entra', 'TELA-15': 'entrar' })
  await assert.rejects(s.promoAplicar(EMP, U, C1, { ...promo(), digital: c.digital }), /Confirme/); await assert.rejects(s.promoAplicar(EMP, U, C1, { ...promo(), digital: 'x', confirmar: true }), /Algo mudou/)
  assert.equal(env('discount/add_discount').length, 0)
  const r = await s.promoAplicar(EMP, U, C1, { ...promo(), digital: c.digital, confirmar: true })
  assert.equal(r.linhas.filter((l) => l.situacao === 'entrou').length, 2); for (const l of r.linhas.filter((x) => x.situacao === 'entrou')) assert.ok(l.margem >= 30 && l.desconto <= 20)
  assert.equal(db.shopee_alteracoes.at(-1).estado, 'aplicado'); assert.equal(sh.lojas[900].descontos[0].itens.length, 2)
  // segundo bloco entra na MESMA promoção; repetir igual não envia de novo; trocar muda o preço na promoção que já existe
  const c2 = await s.promoConferir(EMP, C1, promo()); assert.ok(c2.linhas.filter((l) => l.preco).every((l) => l.situacao === 'ja_esta'))
  const t = promo({ itens: ['1001'], maximo: 5 }), c3 = await s.promoConferir(EMP, C1, t); assert.equal(c3.linhas[0].situacao, 'trocar')
  const r3 = await s.promoAplicar(EMP, U, C1, { ...t, digital: c3.digital, confirmar: true }); assert.equal(r3.linhas[0].situacao, 'trocou'); assert.equal(sh.lojas[900].descontos.length, 1)
})
test('promoção: item recusado aparece como recusado; promoção vazia é apagada; sem histórico nada é enviado', async () => {
  const { s, sh, sb, env } = await montar(); sh.falhar.item = 1001; const p = promo({ itens: ['1001'] }), c = await s.promoConferir(EMP, C1, p)
  const r = await s.promoAplicar(EMP, U, C1, { ...p, digital: c.digital, confirmar: true }); assert.equal(r.linhas[0].situacao, 'recusado'); assert.equal(r.linhas[0].motivo, 'item em outra campanha'); assert.equal(sh.lojas[900].descontos.length, 0)
  delete sh.falhar.item; sb.falhar = 'shopee_alteracoes'; const n = env('discount/add_discount').length
  await assert.rejects(s.promoAplicar(EMP, U, C1, { ...p, digital: c.digital, confirmar: true }), /SQL 60/); assert.equal(env('discount/add_discount').length, n)
})
test('promoção com desconto fixo não passa quando daria prejuízo', async () => {
  const { s } = await montar(), c = await s.promoConferir(EMP, C1, promo({ modo: 'pct', desconto_pct: 40 })), x = c.linhas.find((l) => l.sku === 'CARO'); assert.equal(x.situacao, 'nao_entra'); assert.match(x.motivo, /prejuízo/)
})
test('tirar um item e encerrar a promoção', async () => {
  const { s, sh } = await montar(), c = await s.promoConferir(EMP, C1, promo()), r = await s.promoAplicar(EMP, U, C1, { ...promo(), digital: c.digital, confirmar: true })
  await s.promoTirar(EMP, U, C1, { promocao_id: r.promocao_id, item_id: '1001', model_id: '0', confirmar: true }); assert.equal(sh.lojas[900].descontos[0].itens.length, 1)
  await s.promoTirar(EMP, U, C1, { promocao_id: r.promocao_id, confirmar: true }); assert.equal(sh.lojas[900].descontos.length, 0)
})
test('preço: sobe até a margem, não baixa, não mexe no que está em promoção, recusa prejuízo', async () => {
  const { s, sh } = await montar(), p = { itens: ['1001', '1002', '1003', '1004'], margem: 30 }, c = await s.precoConferir(EMP, C1, p), por = Object.fromEntries(c.linhas.map((l) => [l.sku, l]))
  assert.equal(por['02-Preta-10Cm'].situacao, 'mudar'); assert.equal(por.LIGADO.situacao, 'nao_muda'); assert.equal(por['SEM-CUSTO'].motivo, 'sem custo cadastrado')
  const r = await s.precoAplicar(EMP, U, C1, { ...p, digital: c.digital, confirmar: true }); assert.ok(r.linhas.filter((l) => l.situacao === 'mudou').length >= 2); assert.equal(sh.lojas[900].itens.find((i) => i.item_id === 1002).model[0].price, por['02-Preta-10Cm'].preco)
  const q = { itens: ['1003'], precos: { 1003: { 0: 20 } } }, d = await s.precoConferir(EMP, C1, q); assert.match(d.linhas[0].motivo, /prejuízo/)
  const e = await s.promoConferir(EMP, C1, promo({ itens: ['1001'] })); await s.promoAplicar(EMP, U, C1, { ...promo({ itens: ['1001'] }), digital: e.digital, confirmar: true })
  assert.match((await s.precoConferir(EMP, C1, { itens: ['1001'], precos: { 1001: { 0: 60 } } })).linhas[0].motivo, /em promoção/)
})
test('editar título, descrição, fotos e pausar', async () => {
  const { s, sh } = await montar(), al = { titulo: 'Produto Simples Com Nome Novo', situacao: 'UNLIST', fotos: ['br-foto-1001-bbb'] }, c = await s.editarConferir(EMP, C1, '1001', { alteracoes: al })
  assert.deepEqual(await s.editarAplicar(EMP, U, C1, '1001', { alteracoes: al, digital: c.digital, confirmar: true }), { feito: true, difere: [] }); const i = sh.lojas[900].itens.find((x) => x.item_id === 1001); assert.equal(i.item_name, al.titulo); assert.equal(i.item_status, 'UNLIST')
  await assert.rejects(s.editarConferir(EMP, C1, '1001', { alteracoes: { titulo: 'curto' } }), /10 a 120/)
})
const novo = (o = {}) => ({ modelo: { conta: C1, item: '1002' }, titulo: 'Protetor De Ralo Preto Anti Barata Uniprime', descricao: 'Texto próprio da loja B com tudo explicado.', fotos: ['br-foto-1002-aaa'], modelos: [{ model_id: '5001', sku: '02-Preta-10Cm', preco: 34.9, estoque: 50 }, { model_id: '5002', sku: 'TELA-15', preco: 29.9, estoque: 40 }], ...o })
test('criar em outra loja: nasce escondido, com variações e fotos da loja nova, publica e liga o estoque', async () => {
  const { s, sh, env, db, fila } = await montar(), c = await s.novoConferir(EMP, C2, { anuncio: novo() }); assert.equal(env('product/add_item').length, 0); assert.ok(c.variacoes.every((v) => v.lucro > 0))
  const r = await s.novoCriar(EMP, U, C2, { anuncio: novo(), digital: c.digital, confirmar: true }), i = sh.lojas[901].itens[0], a = env('product/add_item')[0].corpo
  assert.equal(r.novo_item, String(i.item_id)); assert.equal(i.item_status, 'NORMAL'); assert.equal(a.item_status, 'UNLIST'); assert.match(a.image.image_id_list[0], /br-nova/); assert.equal(a.tax_info.ncm, '39229000'); assert.ok(!('cest' in a.tax_info))
  assert.deepEqual(i.model.map((m) => [m.model_sku, m.price, m.est]), [['02-Preta-10Cm', 34.9, 50], ['TELA-15', 29.9, 40]]); assert.deepEqual(r.problemas, [])
  assert.equal(r.vinculo.ligados, 2); assert.deepEqual(r.vinculo.cadastrados, ['02-Preta-10Cm']); assert.deepEqual(fila, ['TELA-15']); assert.equal(db.products.find((p) => p.sku === '02-Preta-10Cm').custo_produto, 4); assert.equal(db.products.find((p) => p.sku === '02-Preta-10Cm').estoque_atual, null)
  await assert.rejects(s.novoConferir(EMP, C2, { anuncio: novo({ titulo: 'Outro Título Bem Diferente Para Ralo' }) }), /já vende/)
})
test('criar: só uma das variações; se as variações falham, o anúncio incompleto é apagado', async () => {
  const { s, sh } = await montar(), a = novo({ modelos: [{ model_id: '5002', sku: 'TELA-15', preco: 29.9, estoque: 4 }] }); let c = await s.novoConferir(EMP, C2, { anuncio: a }); sh.falhar['product/init_tier_variation'] = 'variation error'
  await assert.rejects(s.novoCriar(EMP, U, C2, { anuncio: a, digital: c.digital, confirmar: true }), /apagado/); assert.equal(sh.lojas[901].itens.length, 0)
  delete sh.falhar['product/init_tier_variation']; sh.padraoQuebrado(true); c = await s.novoConferir(EMP, C2, { anuncio: a }); await s.novoCriar(EMP, U, C2, { anuncio: a, digital: c.digital, confirmar: true })
  const i = sh.lojas[901].itens[0]; assert.equal(i.model.length, 1); assert.deepEqual(i.model[0].tier_index, [0]); assert.equal(i.tier_variation[0].option_list[0].option, '01 DE 15CM')
})
test('criar: recusa prejuízo, sem custo, título repetido e SKU repetido', async () => {
  const { s } = await montar(), t = (o) => s.novoConferir(EMP, C2, { anuncio: novo(o) }), m = (sku, preco) => ({ modelos: [{ model_id: '5001', sku, preco, estoque: 1 }] })
  await assert.rejects(t(m('CARO', 30)), /prejuízo/); await assert.rejects(t(m('NADA', 30)), /sem custo/); await assert.rejects(t({ titulo: 'Preta Variações Com Ralo de Tela' }), /diferente do anúncio modelo/)
  await assert.rejects(t({ modelos: [{ model_id: '5001', sku: 'TELA-15', preco: 40, estoque: 1 }, { model_id: '5002', sku: 'TELA-15', preco: 40, estoque: 1 }] }), /SKU repetido/)
})
test('ligar estoque: não troca vínculo de outro anúncio e avisa o que ficou de fora', async () => {
  const { s, db, fila } = await montar(); db.product_shopee_links[0].item_id = 9999
  const r = await s.vincular(EMP, U, C1, { itens: ['1001', '1002', '1004'], confirmar: true }); assert.equal(r.ligados, 2); assert.deepEqual(r.fora.map((f) => f.sku), ['LIGADO', 'SEM-CUSTO'].filter((x) => r.fora.some((f) => f.sku === x))); assert.deepEqual(fila, ['TELA-15']); assert.equal(db.product_shopee_links.find((l) => l.sku === 'LIGADO').item_id, 9999)
})
test('só baixa foto de endereço da Shopee', () => { assert.ok(hostDaShopee('https://cf.shopee.com.br/file/x')); assert.ok(hostDaShopee('https://down-br.img.susercontent.com/file/x')); for (const u of ['http://cf.shopee.com.br/x', 'https://shopee.com.br.mau.com/x', 'https://169.254.169.254/', 'nada']) assert.ok(!hostDaShopee(u)) })
test('loja que ainda não foi conectada aparece desligada e por último', async () => {
  const { s, db } = await montar(); db.ml_accounts.unshift({ id: '44444444-4444-4444-8444-444444444444', nickname: 'Loja C', platform: 'shopee', ml_user_id: 'shopee_123_9', active: true, empresa_id: EMP })
  const l = await s.contas(EMP); assert.equal(l.at(-1).apelido, 'Loja C'); assert.equal(l.at(-1).liberada, false); assert.equal(l.at(-1).conectada, false)
})
test('criar do zero: categoria, ficha, pacote e fotos por opção; envio e fiscal vêm da referência', async () => {
  const { s, sh, env } = await montar(), pac = { peso: 0.3, medidas: { altura: 5, largura: 15, comprimento: 18 } }
  const cat = (await s.categorias(EMP, C1, { titulo: 'Grelha inox para ralo' })).categorias[0]; assert.equal(cat.nome, 'Casa > Ralos'); assert.equal(cat.atributos[0].nome, 'Material do produto'); assert.equal(cat.atributos[0].obrigatorio, true)
  const zero = (o = {}) => ({ categoria_id: 77, atributos: [{ id: 5, valores: [{ id: 9, nome: 'Inox' }] }], ncm: '7325.99.10', cest: '10.061.00', variacao: 'Modelo', opcoes: [{ nome: '10cm', sku: 'TELA-15', preco: 34.99, estoque: 90, foto: 'br-op-9-aaaa', ...pac }, { nome: '15cm', sku: '02-Preta-10Cm', preco: 39.99, estoque: 80, foto: 'br-op-9-bbbb', ...pac }], ...o })
  const an = (z, o = {}) => ({ modelo: { conta: C1, item: '1001' }, titulo: 'Grelha Inox Para Ralo De Banheiro', descricao: 'Grelha de aço inox para ralo de banheiro.', fotos: ['br-capa-9-aaaa'], permitir_repetido: true, zero: z, ...o })
  const c = await s.novoConferir(EMP, C1, { anuncio: an(zero()) }), r = await s.novoCriar(EMP, U, C1, { anuncio: an(zero()), digital: c.digital, confirmar: true }), b = env('product/add_item')[0].corpo, i = sh.lojas[900].itens.find((x) => String(x.item_id) === r.novo_item)
  assert.equal(b.category_id, 77); assert.deepEqual([b.tax_info.ncm, b.tax_info.cest, b.tax_info.origin], ['73259910', '1006100', '0']); assert.deepEqual(b.logistic_info, [{ logistic_id: 90001, enabled: true, is_free: false }]); assert.deepEqual(b.image.image_id_list, ['br-capa-9-aaaa'])
  assert.equal(i.item_status, 'NORMAL'); assert.deepEqual(i.model.map((m) => [m.model_sku, m.price]), [['TELA-15', 34.99], ['02-Preta-10Cm', 39.99]]); assert.equal(i.tier_variation[0].option_list[1].image.image_id, 'br-op-9-bbbb')
  const t = (z, o) => s.novoConferir(EMP, C1, { anuncio: an(z, { titulo: 'Outro Nome Para Ralo Inox Novo', ...o }) })
  await assert.rejects(t(zero({ atributos: [] })), /exige nesta categoria: Material do produto/); await assert.rejects(t(zero({ ncm: '1' })), /NCM/); await assert.rejects(t(zero({ opcoes: [{ nome: 'x', sku: 'TELA-15', preco: 30, estoque: 1 }] })), /peso/); await assert.rejects(t(zero({ opcoes: [{ nome: 'x', sku: 'CARO', preco: 30, estoque: 1, ...pac }] })), /prejuízo/)
  assert.equal((await t(zero({ ncm: '' }))).fiscal.ncm, '39229000')
  await assert.rejects(s.novoConferir(EMP, C2, { anuncio: an(zero()) }), /mesma loja/)
  const um = an(zero({ opcoes: [{ nome: '', sku: 'KIT-20', preco: 120, estoque: 9, ...pac }] }), { titulo: 'Kit Vinte Telas Para Ralo' }), d = await s.novoConferir(EMP, C1, { anuncio: um }), q = await s.novoCriar(EMP, U, C1, { anuncio: um, digital: d.digital, confirmar: true })
  assert.equal(sh.lojas[900].itens.find((x) => String(x.item_id) === q.novo_item).item_sku, 'KIT-20')
})
test('promoção automática: 30% quando dá, senão 20%, senão fica de fora; não mexe em quem já tem e só roda ligada', async () => {
  const { s, sh, db, env } = await montar(); let a = await s.autoLer(EMP, C1); assert.deepEqual([a.ligado, a.margem, a.margem_minima], [false, 30, 20]); await assert.rejects(s.autoIniciar(EMP, U, C1), /Ligue/)
  await s.autoTodas(); assert.equal(sh.lojas[900].descontos.length, 0)
  await s.autoSalvar(EMP, U, C1, { ligado: true }); await assert.rejects(s.autoSalvar(EMP, U, C1, { margem_minima: 40 }), /mínima/)
  // KIT-20 custa 40,30: a R$ 105 sobra ~25% no cheio → só entra pela margem mínima
  sh.lojas[900].itens.push({ ...sh.lojas[900].itens[0], item_id: 1005, item_name: 'Kit Vinte Peças Para Casa', item_sku: 'KIT-20', price: 0, est: 5 }); const kit = sh.lojas[900].itens.at(-1); const { calcular: k } = require('../src/shopee/central/calculo'); kit.price = [...Array(400)].map((_, i) => 110 + i).find((p) => { const m = k({ preco: p, custo: 40.3, imposto: 17 }).margem; return m >= 25 && m < 29 })
  await s.autoTodas(); const d = sh.lojas[900].descontos; assert.equal(d.length, 1); const por = new Map(d[0].itens.map((x) => [`${x.item_id}:${x.model_id}`, x.preco]))
  assert.ok(!por.has('1003:0') && !por.has('1004:0')); for (const [id, custo, cheio, piso] of [['1001:0', 5.3, 39.9, 30], ['1005:0', 40.3, kit.price, 20]]) { const m = k({ preco: por.get(id), custo, imposto: 17 }).margem; assert.ok(m >= piso && por.get(id) <= cheio * 0.951, `${id} ${m}`) }
  a = await s.autoLer(EMP, C1); assert.equal(a.resumo.sem_custo, 1); assert.ok(a.resumo.com_minima >= 1 && a.resumo.com_desejada >= 1 && a.resumo.sem_margem >= 1); assert.ok(a.ultima_rodada)
  const antes = JSON.stringify(d), n = env('discount/add_discount_item').length + env('discount/update_discount_item').length; await s.autoTodas(); assert.equal(env('discount/add_discount_item').length + env('discount/update_discount_item').length, n); assert.equal(JSON.stringify(sh.lojas[900].descontos), antes)
  assert.equal((await s.autoLer(EMP, C1)).resumo.ja_tinham, d[0].itens.length); assert.equal(sh.lojas[901].descontos.length, 0)
  await s.autoSalvar(EMP, U, C1, { ligado: false }); sh.lojas[900].descontos.length = 0; await s.autoTodas(); assert.equal(sh.lojas[900].descontos.length, 0)
  db.shopee_promo_auto[0].ligado = true; sh.falhar['discount/add_discount'] = 'limite'; await s.autoTodas(); assert.ok((await s.autoLer(EMP, C1)).resumo.recusados > 0)
})
test('variação nova de anúncio que já está em promoção entra na MESMA promoção (a Shopee recusa o anúncio em duas)', async () => {
  const { s, sh, env } = await montar(), L = sh.lojas[900]; L.itens.find((i) => i.item_id === 1002).model[0].price = 39.9
  L.descontos.push({ discount_id: 555, discount_name: 'promo 001', status: 'ongoing', start_time: 1, end_time: 9e9, itens: [{ item_id: 1002, model_id: 5002, preco: 40 }] })
  await s.autoSalvar(EMP, U, C1, { ligado: true }); await s.autoTodas(); const a = (await s.autoLer(EMP, C1)).resumo
  assert.equal(a.recusados, 0); assert.equal(a.ja_tinham, 1); const p1 = L.descontos.find((d) => d.discount_id === 555); assert.deepEqual(p1.itens.map((x) => x.model_id).sort(), [5001, 5002]); assert.equal(p1.itens.find((x) => x.model_id === 5002).preco, 40)
  const nova = L.descontos.find((d) => d.discount_id !== 555); assert.ok(nova.itens.some((x) => x.item_id === 1001) && !nova.itens.some((x) => x.item_id === 1002))
})

test('troca só as fotos das opções: mesmos model_id, SKU, preço e estoque; opção de outro anúncio é recusada', async () => {
  for (const quebra of [false, true]) { const { s, sh, env } = await montar(); sh.padraoQuebrado(quebra); const i = sh.lojas[900].itens.find((x) => x.item_id === 1002), antes = JSON.stringify(i.model), id = String(i.model[0].model_id), ix = i.model[0].tier_index[0], outras = i.tier_variation[0].option_list.map((o) => o.image.image_id)
    const alteracoes = { fotos_opcoes: { [id]: 'br-foto-nova-1' } }, c = await s.editarConferir(EMP, C1, '1002', { alteracoes }); await s.editarAplicar(EMP, U, C1, '1002', { alteracoes, digital: c.digital, confirmar: true })
    assert.deepEqual(i.tier_variation[0].option_list.map((o) => o.image.image_id), outras.map((o, n) => (n === ix ? 'br-foto-nova-1' : o))); assert.equal(JSON.stringify(i.model), antes); assert.equal(env('product/update_tier_variation').length, quebra ? 2 : 1); assert.equal(env('product/update_item').length, 0)
    await assert.rejects(s.editarConferir(EMP, C1, '1002', { alteracoes: { fotos_opcoes: { 999: 'br-foto-nova-1' } } }), /inválida/) }
})
test('robô da Shopee respeita a margem própria do kit novo de tela branca (50%)', async () => {
  const { db, s, sh } = await montar(), i = sh.lojas[900].itens.find((x) => x.item_id === 1001); db.products.push({ empresa_id: EMP, sku: '7Tela10cmBranco', custo_produto: 14, custo_embalagem: 0.3, estoque_atual: 9 }); i.item_sku = '7Tela10cmBranco'; i.price = 199.99
  await s.atualizar(EMP, C1); await s._memoria.get(C1).fim; const p = { itens: ['1001'], modo: 'margem', margem: 30, margem_minima: 20, maximo: 20, dias: 30 }
  const robo = (await s.promoConferir(EMP, C1, { ...p, so_sem_promocao: true })).linhas[0], mao = (await s.promoConferir(EMP, C1, p)).linhas[0]
  assert.equal(mao.situacao, 'entrar'); assert.ok(robo.situacao === 'nao_entra' ? /50%/.test(robo.motivo) : robo.margem >= 50)
})
