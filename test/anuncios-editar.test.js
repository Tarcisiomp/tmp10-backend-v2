// EDITAR ANÚNCIO — Mercado Livre e banco simulados: nada acessa a internet nem a produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarServicoAnuncios, criarClienteAnuncios } = require('../src/anuncios/servico')

const EMP = 'e1', ID = 'MLB1000001', conta = { id: 'c1', empresa_id: EMP, nickname: 'LOJA', ml_user_id: '77' }, ADM = { id: 'adm' }
function montar({ item = {}, custo = 4, sem59 = false, recusar = null, ignorar = null } = {}) {
  const alt = [], puts = []
  const it = { id: ID, seller_id: 77, title: 'Tela Ralo', price: 39.98, status: 'active', sold_quantity: 0, category_id: 'C', listing_type_id: 'g', shipping: {}, available_quantity: 9, variations: [],
    attributes: [{ id: 'BRAND', name: 'Marca', value_name: 'Uniprime' }, { id: 'MODEL', name: 'Modelo', value_name: 'X' }, { id: 'SELLER_SKU', value_name: 'SKU1' }], pictures: [{ id: 'FOTO-1' }, { id: 'FOTO-2' }, { id: 'FOTO-3' }], ...item }
  let desc = 'texto antigo'
  const copia = (x) => JSON.parse(JSON.stringify(x)), falha = (status, message) => Object.assign(new Error('x'), { response: { status, data: { message } } })
  const http = {
    get: async (u) => {
      if (/\/description$/.test(u)) return { data: { plain_text: desc } }
      if (/visits/.test(u)) return { data: { total_visits: 200 } }
      if (/categories/.test(u)) return { data: [{ id: 'LINE', name: 'Linha', tags: {} }, { id: 'GTIN', name: 'Código', tags: {} }] }
      return { data: copia(it) }
    },
    put: async (u, c, o) => {
      assert.equal(o.headers.Authorization, 'Bearer tk'); puts.push(copia(c))
      if (recusar && recusar in c) throw falha(400, 'item.price: automation is active')
      if (ignorar && ignorar in c) return { data: {} }
      if ('plain_text' in c) desc = c.plain_text
      if ('price' in c) it.price = c.price
      if ('status' in c) it.status = c.status
      if ('title' in c) it.title = c.title
      if (c.attributes) for (const a of c.attributes) { const x = it.attributes.find((y) => y.id === a.id); if (x) Object.assign(x, { value_id: a.value_id, value_name: a.value_name }); else it.attributes.push({ ...a }) }
      if (c.pictures) it.pictures = c.pictures
      if (c.variations) { it.variations = c.variations.map((v) => ({ ...it.variations.find((y) => y.id === v.id), ...v })); if ('price' in c.variations[0]) it.price = c.variations[0].price }
      return { data: {} }
    },
    post: async () => ({ data: { id: 'FOTO-9', variations: [{ secure_url: 'https://x/9.jpg' }] } })
  }
  const sb = { from: (t) => {
    const f = []; let acao = 'select', p; const q = {}
    for (const m of ['select', 'order', 'limit', 'range', 'gte', 'contains']) q[m] = () => q
    q.eq = (c, v) => { f.push((r) => r[c] === v); return q }; q.lt = (c, v) => { f.push((r) => r[c] < v); return q }
    q.insert = (x) => { acao = 'insert'; p = x; return q }; q.update = (x) => { acao = 'update'; p = x; return q }
    q.then = (ok, no) => Promise.resolve().then(() => {
      if (t === 'ml_orders') return { data: [{ items: [{ ml_item_id: ID, qty: 2 }], total_amount: 24, status: 'x', created_at_ml: new Date(Date.now() - 3 * 864e5).toISOString() }], error: null }
      if (sem59) return { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.anuncios_alteracoes' in the schema cache" } }
      if (acao === 'insert') { if (alt.some((r) => r.item_id === p.item_id && r.estado === 'enviando')) return { data: null, error: { code: '23505' } }; const n = { id: 'h' + alt.length, ...copia(p) }; alt.push(n); return { data: [n], error: null } }
      const l = alt.filter((r) => f.every((g) => g(r))); if (acao === 'update') l.forEach((r) => Object.assign(r, copia(p))); return { data: l, error: null }
    }).then(ok, no)
    return q
  } }
  const s = criarServicoAnuncios({ sb, log: () => {}, ml: criarClienteAnuncios({ http, getToken: async () => 'tk', esperar: async () => {} }), mlPromo: { promocoesDoItem: async () => [{ id: 'P1', name: 'Natal', type: 'DEAL', status: 'started', price: 30 }] },
    apoio: { contaML: async (e, c) => { if (e !== EMP || c !== 'c1') throw Object.assign(new Error('Conta não encontrada'), { status: 404 }); return conta }, impostoDaEmpresa: async () => 17, tarifa: async () => ({ percentual: 11.5, fixa: 0, adicional: 0 }), freteDaLoja: async () => ({ valor: 6.85 }),
      produtosPorItem: async () => new Map(custo ? [[ID, { custo_produto: custo, custo_embalagem: 0.3 }]] : []) } })
  const mudar = async (alteracoes) => { const p = await s.preparar(EMP, 'c1', ID, alteracoes); return { p, r: await s.aplicar(EMP, ADM, 'c1', ID, { alteracoes, digital: p.digital, confirmar: true }) } }
  return { s, it, puts, alt, mudar, desc: () => desc }
}

test('abrir: só lê, junta vendas, visitas, conta e ficha (sem itens de identificação)', async () => {
  const m = montar(), a = await m.s.abrir(EMP, 'c1', ID)
  assert.equal(m.puts.length, 0); assert.equal(a.visitas_30d, 200); assert.equal(a.vendas.dias_sem_vender, 3); assert.equal(a.vendas.unidades_30d, 2); assert.equal(a.vendas.meses[0].preco_medio, 12)
  assert.deepEqual(a.ficha.map((x) => x.id).sort(), ['BRAND', 'LINE', 'MODEL']); assert.deepEqual(a.bloqueios, {}); assert.ok(a.calculo.lucro > 0)
})
test('preço: mostra a conta e avisos, envia só o preço, grava antes e depois, confere e volta', async () => {
  const m = montar(), { p, r } = await m.mudar({ preco: 24.9 })
  assert.equal(p.calculo.depois.lucro, 6.66); assert.ok(p.avisos.some((x) => /Natal/.test(x)))
  assert.deepEqual(m.puts, [{ price: 24.9 }]); assert.equal(r.estado, 'aplicado'); assert.equal(r.etapas[0].conferido, true); assert.equal(m.alt[0].antes.preco, 39.98)
  const h = await m.s.historico(EMP, 'c1', ID); assert.deepEqual(h.alteracoes[0].voltar, { preco: 39.98 })
  await m.mudar(h.alteracoes[0].voltar); assert.equal(m.it.price, 39.98)
})
test('mudança de faixa de envio gera aviso', async () => { const p = await montar().s.preparar(EMP, 'c1', ID, { preco: 85 }); assert.ok(p.avisos.some((x) => /faixa/.test(x))) })
test('preço com prejuízo ou sem custo: recusado, nada enviado', async () => {
  const a = montar(); await assert.rejects(a.mudar({ preco: 12 }), /prejuízo/); assert.equal(a.puts.length, 0)
  const b = montar({ custo: null }); await assert.rejects(b.mudar({ preco: 24.9 }), /custo do produto não cadastrado/); assert.equal(b.puts.length, 0)
})
test('sem confirmar, ou anúncio mudou depois da conferência: nada enviado', async () => {
  const m = montar(), alteracoes = { preco: 24.9 }, p = await m.s.preparar(EMP, 'c1', ID, alteracoes)
  await assert.rejects(m.s.aplicar(EMP, ADM, 'c1', ID, { alteracoes, digital: p.digital }), /Confirme/)
  await assert.rejects(m.s.aplicar(EMP, ADM, 'c1', ID, { alteracoes: { preco: 23.9 }, digital: p.digital, confirmar: true }), /mudou desde/)
  m.it.price = 35; await assert.rejects(m.s.aplicar(EMP, ADM, 'c1', ID, { alteracoes, digital: p.digital, confirmar: true }), /mudou desde/)
  assert.equal(m.puts.length, 0); assert.equal(m.alt.length, 0)
})
test('sem o SQL 59: avisa e nada é enviado; alteração em andamento bloqueia outra', async () => {
  const m = montar({ sem59: true }); await assert.rejects(m.mudar({ preco: 24.9 }), /SQL 59/); assert.equal(m.puts.length, 0)
  const n = montar(); n.alt.push({ item_id: ID, estado: 'enviando', criado_em: new Date().toISOString() }); await assert.rejects(n.mudar({ preco: 24.9 }), /em andamento/); assert.equal(n.puts.length, 0)
})
test('título: travado depois da venda e no catálogo', async () => {
  await assert.rejects(montar({ item: { sold_quantity: 5 } }).mudar({ titulo: 'Novo' }), /primeira venda/)
  await assert.rejects(montar({ item: { catalog_listing: true } }).mudar({ fotos: ['FOTO-2'] }), /catálogo/)
  await assert.rejects(montar().mudar({ titulo: 'x'.repeat(61) }), /limite é 60/)
  const m = montar(); await m.mudar({ titulo: 'Tela Anti Insetos' }); assert.deepEqual(m.puts, [{ title: 'Tela Anti Insetos' }])
})
test('ficha: só o que mudou; o resto continua; SKU não pode', async () => {
  const m = montar(), { r } = await m.mudar({ ficha: { MODEL: 'Protetor de ralo', BRAND: 'Uniprime', LINE: 'Casa' } })
  assert.deepEqual(m.puts, [{ attributes: [{ id: 'MODEL', value_name: 'Protetor de ralo' }, { id: 'LINE', value_name: 'Casa' }] }]); assert.equal(r.estado, 'aplicado'); assert.deepEqual(r.ficha_perdida, [])
  await assert.rejects(montar().mudar({ ficha: { SELLER_SKU: 'Z' } }), /não pode ser alterado/)
})
test('variações: preço vai para TODAS; foto nova entra em todas; nenhuma variação some', async () => {
  const v = [{ id: 1, price: 39.98, picture_ids: ['FOTO-1', 'FOTO-2'] }, { id: 2, price: 39.98, picture_ids: ['FOTO-3'] }]
  const m = montar({ item: { variations: v } }); await m.mudar({ preco: 24.9 }); assert.deepEqual(m.puts, [{ variations: [{ id: 1, price: 24.9 }, { id: 2, price: 24.9 }] }]); assert.equal(m.it.variations.length, 2)
  const n = montar({ item: { variations: v } }); await n.mudar({ fotos: ['FOTO-9', 'FOTO-3', 'FOTO-1'] })
  assert.deepEqual(n.puts[0].variations, [{ id: 1, picture_ids: ['FOTO-9', 'FOTO-1'] }, { id: 2, picture_ids: ['FOTO-9', 'FOTO-3'] }])
  await assert.rejects(montar({ item: { variations: v } }).mudar({ fotos: ['FOTO-1'] }), /sem nenhuma foto/)
  await assert.rejects(montar({ item: { variations: [{ id: 1, price: 10 }, { id: 2, price: 20 }] } }).mudar({ preco: 30 }), /preços diferentes/)
})
test('uma etapa recusada: para as seguintes, explica e registra "parcial"', async () => {
  const m = montar({ recusar: 'price' }), { r } = await m.mudar({ descricao: 'texto novo', preco: 24.9, situacao: 'paused' })
  assert.equal(r.estado, 'parcial'); assert.deepEqual(r.etapas.map((e) => [e.campo, e.ok]), [['descricao', true], ['preco', false], ['situacao', false]]); assert.match(r.etapas[1].mensagem, /automatização de preços LIGADA/)
  assert.equal(m.puts.length, 2); assert.equal(m.it.status, 'active'); assert.equal(m.desc(), 'texto novo'); assert.equal(m.alt[0].estado, 'parcial')
})
test('ML aceitou mas não mudou: aparece como não conferido', async () => { const { r } = await montar({ ignorar: 'price' }).mudar({ preco: 24.9 }); assert.equal(r.etapas[0].conferido, false) })
test('anúncio de outra conta e outra empresa: recusado', async () => {
  await assert.rejects(montar({ item: { seller_id: 99 } }).s.abrir(EMP, 'c1', ID), /não é desta conta/); await assert.rejects(montar().s.abrir('e2', 'c1', ID), /Conta não encontrada/); await assert.rejects(montar().s.abrir(EMP, 'c1', 'MLB1/../x'), /inválido/)
})
test('foto: só JPG ou PNG de verdade', async () => {
  const m = montar(); await assert.rejects(m.s.enviarFoto(EMP, 'c1', Buffer.from('<svg>')), /JPG ou PNG/); assert.equal((await m.s.enviarFoto(EMP, 'c1', Buffer.from([0xff, 0xd8, 1]))).foto.id, 'FOTO-9')
})
test('ficha: "N/A" vai como não se aplica do Mercado Livre, é conferido e repetir não envia de novo', async () => {
  const m = montar(), { r } = await m.mudar({ ficha: { LINE: 'N/A' } }); assert.deepEqual(m.puts, [{ attributes: [{ id: 'LINE', value_id: '-1', value_name: null }] }]); assert.equal(r.estado, 'aplicado')
  assert.equal((await m.s.abrir(EMP, 'c1', ID)).ficha.find((a) => a.id === 'LINE').valor, 'N/A'); await assert.rejects(m.s.preparar(EMP, 'c1', ID, { ficha: { LINE: 'N/A' } })); assert.equal(m.puts.length, 1)
})
test('em revisão esperando correção: deixa trocar fotos, título e descrição; preço e ficha continuam travados; outra revisão trava tudo', async () => {
  const FOTOS = { fotos: ['FOTO-3', 'FOTO-1'] }, a = montar({ item: { status: 'under_review', sub_status: ['waiting_for_patch'] } })
  const p = await a.s.preparar(EMP, 'c1', ID, FOTOS); await a.s.aplicar(EMP, ADM, 'c1', ID, { alteracoes: FOTOS, digital: p.digital, confirmar: true }); assert.deepEqual(a.puts, [{ pictures: [{ id: 'FOTO-3' }, { id: 'FOTO-1' }] }])
  await assert.rejects(a.s.preparar(EMP, 'c1', ID, { preco: 50 }), /under_review/); await assert.rejects(a.s.preparar(EMP, 'c1', ID, { ficha: { LINE: 'Z' } }), /under_review/)
  await assert.rejects(montar({ item: { status: 'under_review', sub_status: ['forbidden'] } }).s.preparar(EMP, 'c1', ID, FOTOS), /under_review/)
})
