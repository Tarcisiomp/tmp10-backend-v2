// TROCAR SKU de anúncio pronto — Mercado Livre e Shopee simulados. Nenhuma chamada real.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarTrocaDeSku } = require('../src/anuncios/trocarSku')
const { EMP, C1, banco, lojaShopee } = require('./shopee-central-simulador')
const { criarServicoShopee } = require('../src/shopee/central/servico')
const U = { id: 'u1' }, ID = 'MLB1000001', DE = 'kit21Tampa1Tela', PARA = '2Tampa2Tela'

function ml({ item = {}, recusar = false, ignorar = false } = {}) {
  const it = { id: ID, seller_id: 7, title: 'Kit', status: 'active', available_quantity: 9, variations: [], attributes: [{ id: 'BRAND', value_name: 'X' }, { id: 'SELLER_SKU', value_name: DE }], ...item }, puts = [], gravou = {}
  const cli = { item: async () => JSON.parse(JSON.stringify(it)), alterar: async (c, id, corpo) => { puts.push(corpo); if (recusar) throw Object.assign(new Error('não pode'), { statusML: 400 }); if (!ignorar) it.attributes.find((a) => a.id === 'SELLER_SKU').value_name = corpo.attributes[0].value_name } }
  const sb = { from: (t) => { const f = {}, q = { select: () => q, limit: () => q, eq: (k, v) => { f[k] = v; return q }, insert: (v) => { (gravou[t] = gravou[t] || []).push(v); return q }, update: (v) => { (gravou[t + ':u'] = gravou[t + ':u'] || []).push(v); return q }, upsert: (v) => { (gravou[t] = gravou[t] || []).push(v); return q }, then: (a, b) => Promise.resolve({ data: t === 'products' ? [DE, PARA].filter((s) => s === f.sku).map((sku) => ({ sku })) : [{ id: 'h' }], error: null }).then(a, b) }; return q } }
  const s = criarTrocaDeSku({ sb, ml: cli, apoio: { contaML: async () => ({ id: 'c', nickname: 'LOJA', ml_user_id: '7' }) }, explicarErro: (e) => e.message, log: () => {}, esperar: async () => {} })
  return { puts, gravou, t: (o) => s.trocar('e', U, 'c', ID, { sku_atual: DE, novo_sku: PARA, confirmar: true, ...o }) }
}
test('Mercado Livre: envia só o SKU, liga o estoque no SKU novo e repetir não envia de novo', async () => {
  const m = ml(), r = await m.t(); assert.deepEqual(m.puts, [{ attributes: [{ id: 'SELLER_SKU', value_name: PARA }] }]); assert.equal(r.sku, PARA)
  assert.equal(m.gravou.product_ml_links[0].sku, PARA); assert.equal(m.gravou.product_ml_links[0].ml_item_id, ID); assert.equal(m.gravou['anuncios_alteracoes:u'][0].estado, 'aplicado'); assert.equal(m.gravou['promocoes_anuncios:u'][0].sku, PARA)
  await m.t(); assert.equal(m.puts.length, 1)
})
test('Mercado Livre: sem confirmar, SKU errado, não cadastrado, com variação ou de outra conta não envia nada', async () => {
  for (const [cfg, o, msg] of [[{}, { confirmar: false }, /Confirme/], [{}, { sku_atual: 'OUTRO' }, /e não OUTRO/], [{}, { novo_sku: 'NAO-TEM' }, /não está cadastrado/], [{ item: { variations: [{ id: 1 }] } }, {}, /variações/], [{ item: { seller_id: 8 } }, {}, /não é desta conta/]]) { const m = ml(cfg); await assert.rejects(m.t(o), msg); assert.equal(m.puts.length, 0); assert.equal(m.gravou.product_ml_links, undefined) }
})
test('Mercado Livre: recusado ou não confirmado não mexe na ligação do estoque', async () => {
  for (const [cfg, est] of [[{ recusar: true }, 'recusado'], [{ ignorar: true }, 'erro']]) { const m = ml(cfg); await assert.rejects(m.t()); assert.equal(m.gravou.product_ml_links, undefined); assert.equal(m.gravou['anuncios_alteracoes:u'][0].estado, est) }
})

function shopee() {
  const { db, sb } = banco(), sh = lojaShopee(); db.product_shopee_links.push({ empresa_id: EMP, sku: 'TELA-15', shop_id: '900', item_id: 1002, model_id: 5002 })
  const s = criarServicoShopee({ sb, shopee: sh, estoque: { sincronizar: async () => ({}) }, http: {}, log: () => {}, esperar: async () => {} })
  return { db, sh, t: (trocas, o = {}) => s.trocarSku(EMP, U, C1, '1002', { trocas, confirmar: true, ...o }), envios: () => sh.chamadas.filter((c) => c.p === 'product/update_model') }
}
const T = (o) => ({ model_id: '5002', sku_atual: 'TELA-15', novo_sku: 'KIT-20', ...o })
test('Shopee: muda só o SKU da opção e passa a ligação do estoque; repetir não envia de novo', async () => {
  const m = shopee(), r = await m.t([T()]); assert.deepEqual(m.envios()[0].corpo, { item_id: 1002, model: [{ model_id: 5002, model_sku: 'KIT-20' }] }); assert.deepEqual(r.linhas, [{ model_id: '5002', antes: 'TELA-15', sku: 'KIT-20', mudou: true, estoque_ligado: true }])
  assert.equal(m.db.product_shopee_links.at(-1).sku, 'KIT-20'); assert.equal(m.db.product_shopee_links[0].sku, 'LIGADO'); assert.equal(m.db.shopee_alteracoes.at(-1).estado, 'aplicado')
  const o = m.sh.lojas[900].itens.find((i) => i.item_id === 1002).model; assert.equal(o.find((x) => x.model_id === 5001).model_sku, '02-Preta-10Cm'); assert.equal(o.find((x) => x.model_id === 5002).price, 45)
  await m.t([T()]); assert.equal(m.envios().length, 1)
})
test('Shopee: trava pedido errado e recusa não mexe na ligação', async () => {
  for (const [l, o, msg] of [[[T()], { confirmar: false }, /Confirme/], [[T({ sku_atual: 'X' })], {}, /e não X/], [[T({ novo_sku: 'NAO-TEM' })], {}, /não está cadastrado/], [[T({ novo_sku: 'LIGADO' })], {}, /já está ligado/], [[T(), T()], {}, /sem repetir/], [[T({ model_id: '9' })], {}, /Opção não encontrada/]]) { const m = shopee(); await assert.rejects(m.t(l, o), msg); assert.equal(m.envios().length, 0) }
  const m = shopee(); m.sh.falhar['product/update_model'] = 'recusou'; await assert.rejects(m.t([T()]), /recusou/); assert.equal(m.db.product_shopee_links.at(-1).sku, 'TELA-15'); assert.equal(m.db.shopee_alteracoes.at(-1).estado, 'recusado')
})
