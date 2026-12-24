// PREMIUM → CLÁSSICO — Mercado Livre e banco simulados.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarTrocaDeTipo } = require('../src/anuncios/tipo')
const { explicarErro, criarClienteAnuncios } = require('../src/anuncios/servico')
const conta = { id: 'c1', nickname: 'TMP', ml_user_id: '7' }, U = { id: 'adm' }, A = 'MLB10001', B = 'MLB10002', C = 'MLB10003', D = 'MLB10004'
function montar({ mudar, semHist } = {}) {
  const it = {}; for (const [id, t, s] of [[A, 'gold_pro', 'active'], [B, 'gold_pro', 'paused'], [C, 'gold_special', 'active'], [D, 'gold_pro', 'closed']]) it[id] = { id, seller_id: 7, title: id, price: 100, status: s, category_id: 'X', listing_type_id: t }
  const env = [], alt = []
  const ml = { item: async (c, id) => ({ ...it[id] }), mudarTipo: async (c, id, t) => { env.push([id, t]); if (mudar) return mudar(it[id], t); it[id].listing_type_id = t } }
  const mlPromo = { idsDaConta: async () => Object.keys(it), detalhes: async (c, ids) => ids.map((i) => it[i]) }
  const sb = { from: () => { const f = []; let u; const q = { select: () => q, limit: () => q, contains: (c, v) => { f.push((r) => v.every((x) => r[c].includes(x))); return q }, eq: (c, v) => { f.push((r) => r[c] === v); return q }, update: (x) => { u = x; return q },
    insert: (l) => ({ select: async () => (semHist ? { error: { code: 'x' } } : (alt.push({ id: 'h' + alt.length, ...l }), { data: [{ id: 'h' + (alt.length - 1) }], error: null })) }), then: (ok) => { const l = alt.filter((r) => f.every((g) => g(r))); if (u) l.forEach((r) => Object.assign(r, u)); ok({ data: l, error: null }) } }; return q } }
  const s = criarTrocaDeTipo({ sb, ml, mlPromo, log: () => {}, explicarErro, esperar: async () => {}, apoio: { contaML: async () => conta, tarifa: async (c, { tipoAnuncio }) => ({ percentual: tipoAnuncio === 'gold_pro' ? 16.5 : 11.5 }) } })
  return { s, it, env, alt, ir: (itens, para) => s.trocar('e', U, 'c1', { itens, para, confirmar: true }).then((r) => r.resultado) }
}
const falha = (st, m) => { throw Object.assign(new Error(m), { statusML: st, doML: true }) }
test('conferir: só Premium ativo ou pausado, com a comissão antes e depois; nada é enviado', async () => {
  const m = montar(), r = await m.s.conferir('e', 'c1'); assert.deepEqual(r.itens.map((i) => i.item_id), [A, B]); assert.equal(r.itens[0].economia, 5); assert.equal(r.classicos, 1); assert.equal(m.env.length, 0)
})
test('troca, relê, grava o histórico e não repete quem já é Clássico; volta só quem o TMP10 trocou', async () => {
  const m = montar(), r = await m.ir([A, B, C, D]); assert.deepEqual(r.map((x) => x.situacao), ['trocado', 'trocado', 'ja_estava', 'nao_mudou']); assert.deepEqual(m.env, [[A, 'gold_special'], [B, 'gold_special']])
  assert.equal(m.alt.length, 2); assert.equal(m.alt[0].estado, 'aplicado'); assert.equal(m.alt[0].antes.tipo, 'gold_pro')
  const v = await m.ir([A, C], 'premium'); assert.deepEqual(v.map((x) => x.situacao), ['trocado', 'nao_mudou']); assert.equal(m.it[A].listing_type_id, 'gold_pro')
})
test('recusa do ML, resposta perdida, preço que muda, sem histórico e sem confirmar', async () => {
  const a = montar({ mudar: () => falha(400, 'not allowed') }), ra = await a.ir([A]); assert.equal(ra[0].situacao, 'recusado'); assert.match(ra[0].motivo, /not allowed/); assert.equal(a.alt[0].estado, 'recusado')
  const b = montar({ mudar: (i, t) => { i.listing_type_id = t; falha(503, 'x') } }); assert.equal((await b.ir([A]))[0].situacao, 'trocado'); assert.equal(b.env.length, 1)
  const c = montar({ mudar: (i, t) => { i.listing_type_id = t; i.price = 90 } }), rc = await c.ir([A]); assert.match(rc[0].aviso, /preço/); assert.equal(c.alt[0].estado, 'parcial')
  const d = montar({ semHist: true }); assert.equal((await d.ir([A]))[0].situacao, 'erro'); assert.equal(d.env.length, 0)
  await assert.rejects(montar().s.trocar('e', U, 'c1', { itens: [A] }), /Confirme/); await assert.rejects(montar().ir(Array.from({ length: 11 }, (_, i) => 'MLB2000' + i)), /1 a 10/)
})
test('cliente usa o endereço oficial', async () => {
  let x; const ml = criarClienteAnuncios({ http: { post: async (u, b) => { x = [u, b]; return { data: {} } } }, getToken: async () => 't' }); await ml.mudarTipo(conta, A, 'gold_special')
  assert.deepEqual(x, ['https://api.mercadolibre.com/items/MLB10001/listing_type', { id: 'gold_special' }])
})
