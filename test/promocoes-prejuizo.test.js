// Promoções ativas com prejuízo: análise (só leitura) e remoção conferida ao vivo (21/12/2026)
const test = require('node:test')
const assert = require('node:assert')
const { criarPrejuizo } = require('../src/promocoes/prejuizo')

const CONTA = { id: '11111111-1111-1111-1111-111111111111', nickname: 'ADAO', empresa_id: 'e1' }
// MLB1: relâmpago a R$ 15 com custo 19 → prejuízo. MLB2: desconto próprio a R$ 90 com custo 10 → lucro.
// MLB3: campanha paga 100% pelo ML. MLB4: liquidação com prejuízo (não removível pela API).
const VIVOS = {
  MLB1: { id: 'MLB1', title: 'Tubo ligação', price: 15, original_price: 39.9, status: 'active', category_id: 'C', listing_type_id: 'gold_special', shipping: { free_shipping: false } },
  MLB2: { id: 'MLB2', title: 'Ralo', price: 90, original_price: 100, status: 'active', category_id: 'C', listing_type_id: 'gold_special', shipping: { free_shipping: true } },
  MLB3: { id: 'MLB3', title: 'Telinha', price: 20, original_price: 25, status: 'active', category_id: 'C', listing_type_id: 'gold_special', shipping: { free_shipping: false } },
  MLB4: { id: 'MLB4', title: 'Torneira', price: 12, original_price: 40, status: 'active', category_id: 'C', listing_type_id: 'gold_special', shipping: { free_shipping: false } }
}
const CUSTO = { MLB1: 19, MLB2: 10, MLB3: 2, MLB4: 25 }
function promos(id) {
  if (id === 'MLB1') return [{ type: 'LIGHTNING', status: 'started', price: 15, original_price: 39.9, id: null }]
  if (id === 'MLB2') return [{ type: 'PRICE_DISCOUNT', status: 'started', price: 90, original_price: 100 }]
  if (id === 'MLB3') return [{ type: 'PRICE_MATCHING_MELI_ALL', status: 'started', price: 20, original_price: 25, id: 'P-X', meli_percentage: 100, seller_percentage: 0 }]
  if (id === 'MLB4') return [{ type: 'CLEARANCE', status: 'started', price: 12, original_price: 40, id: 'P-CL' }]
  return []
}

function montar({ real = true, depois = null } = {}) {
  const deletes = []
  const ml = {
    esperar: async () => {},
    detalhes: async (c, ids) => ids.map((i) => VIVOS[i]).filter(Boolean),
    promocoesDoItem: async (c, id) => (depois && depois[id]) || promos(id),
    sairDaPromocao: async (c, id, op) => { deletes.push({ id, ...op }) }
  }
  const sb = {
    from(t) {
      const q = { _t: t, select() { return q }, eq() { return q }, neq() { return q }, gte() { return q }, order() { return q },
        range: async () => ({ data: t === 'promocoes_anuncios' ? Object.keys(VIVOS).map((item_id) => ({ item_id })) : [], error: null }),
        limit: async () => ({ data: t === 'promocoes_relampago_config' ? [{ empresa_id: 'e1', conta_id: CONTA.id }] : [], error: null }),
        then(r) { return r({ data: t === 'ml_accounts' ? [CONTA] : [], error: null }) } }
      return q
    }
  }
  const servico = {
    atualizarEspelhoDosItens: async () => {},
    apoio: {
      contaML: async () => CONTA,
      impostoDaEmpresa: async () => 10,
      produtosPorItem: async (e, c, ids) => new Map(ids.map((i) => [i, { sku: 'S-' + i, custo_produto: CUSTO[i], custo_embalagem: 0.3 }])),
      tarifa: async () => ({ percentual: 16.5, fixa: 0, adicional: 0 }),
      freteDaLoja: async () => ({ valor: 6.95, origem: 'piso' })
    }
  }
  const p = criarPrejuizo({ sb, ml, servico, log: () => {}, removerReal: () => real, pausaMs: 0 })
  return { p, deletes }
}

test('análise: marca só as promoções que dão prejuízo; paga pelo ML não conta', async () => {
  const { p } = montar()
  const r = await p.analisarConta('e1', CONTA)
  const por = Object.fromEntries(r.itens.map((x) => [x.item_id, x]))
  assert.strictEqual(por.MLB1.situacao, 'prejuizo'); assert.ok(por.MLB1.lucro < 0); assert.strictEqual(por.MLB1.removivel, true)
  assert.strictEqual(por.MLB2.situacao, 'lucro')
  assert.strictEqual(por.MLB3.situacao, 'pago_pelo_ml')
  assert.strictEqual(por.MLB4.situacao, 'prejuizo'); assert.strictEqual(por.MLB4.removivel, false)
  assert.strictEqual(r.resumo.com_prejuizo, 2); assert.strictEqual(r.resumo.removiveis, 1)
  assert.strictEqual(r.itens[0].situacao, 'prejuizo')
})

test('remoção: só administrador e só com lista', async () => {
  const { p } = montar()
  await assert.rejects(() => p.remover('e1', { id: 'u', role: 'funcionario' }, CONTA.id, [{ item_id: 'MLB1', tipo_ml: 'LIGHTNING' }]), /administrador/)
  await assert.rejects(() => p.remover('e1', { id: 'u', role: 'admin' }, CONTA.id, []), /lista/)
})

test('remoção real: tira só o que AINDA dá prejuízo; lucro e liquidação ficam', async () => {
  const { p, deletes } = montar()
  const r = await p.remover('e1', { id: 'u', role: 'admin' }, CONTA.id, [
    { item_id: 'MLB1', tipo_ml: 'LIGHTNING' }, { item_id: 'MLB2', tipo_ml: 'PRICE_DISCOUNT' }, { item_id: 'MLB4', tipo_ml: 'CLEARANCE', promocao_id: 'P-CL' }])
  assert.strictEqual(r.removidos, 1); assert.strictEqual(r.ignorados, 2)
  assert.deepStrictEqual(deletes.map((d) => [d.id, d.tipo]), [['MLB1', 'LIGHTNING']])
})

test('remoção: se a promoção já saiu ou passou a dar lucro, não envia nada', async () => {
  const { p, deletes } = montar({ depois: { MLB1: [{ type: 'LIGHTNING', status: 'finished', price: 15, original_price: 39.9 }] } })
  const r = await p.remover('e1', { id: 'u', role: 'admin' }, CONTA.id, [{ item_id: 'MLB1', tipo_ml: 'LIGHTNING' }])
  assert.strictEqual(r.removidos, 0); assert.strictEqual(deletes.length, 0)
})

test('simulação: com a remoção real desligada, nada é enviado ao ML', async () => {
  const { p, deletes } = montar({ real: false })
  const r = await p.remover('e1', { id: 'u', role: 'admin' }, CONTA.id, [{ item_id: 'MLB1', tipo_ml: 'LIGHTNING' }])
  assert.strictEqual(r.simulados, 1); assert.strictEqual(deletes.length, 0)
})

test('cliente ML: DELETE oficial com o tipo (e promotion_id/offer_id quando o tipo pede)', async () => {
  const { criarClienteML } = require('../src/promocoes/mercadoLivre')
  const urls = []
  const http = { delete: async (u) => { urls.push(u); return { data: {} } } }
  const ml = criarClienteML({ http, getToken: async () => 'T', esperar: async () => {} })
  await ml.sairDaPromocao(CONTA, 'MLB1', { tipo: 'LIGHTNING' })
  await ml.sairDaPromocao(CONTA, 'MLB2', { tipo: 'DEAL', promocaoId: 'P-1' })
  await ml.sairDaPromocao(CONTA, 'MLB3', { tipo: 'PRE_NEGOTIATED', promocaoId: 'P-2', ofertaId: 'OF-9' })
  assert.match(urls[0], /\/seller-promotions\/items\/MLB1\?promotion_type=LIGHTNING&app_version=v2$/)
  assert.match(urls[1], /promotion_type=DEAL&promotion_id=P-1&app_version=v2$/)
  assert.match(urls[2], /promotion_type=PRE_NEGOTIATED&promotion_id=P-2&offer_id=OF-9&app_version=v2$/)
})

test('programada com prejuízo também é vista e tirada antes de começar', async () => {
  const { p, deletes } = montar({ depois: { MLB1: [{ type: 'LIGHTNING', status: 'pending', price: 15, original_price: 39.9, id: 'LGH-MLB1000' }] } })
  const a = await p.analisarConta('e1', CONTA)
  assert.strictEqual(a.itens.find((x) => x.item_id === 'MLB1').status, 'pending')
  const r = await p.remover('e1', { id: 'u', role: 'admin' }, CONTA.id, [{ item_id: 'MLB1', tipo_ml: 'LIGHTNING', promocao_id: 'LGH-MLB1000' }])
  assert.strictEqual(r.removidos, 1); assert.strictEqual(deletes.length, 1)
})

test('guarda automática: tira só o prejuízo; lucro, paga pelo ML e liquidação ficam; em simulação não envia', async () => {
  const a = montar()
  const r = await a.p.rodadaAutomatica()
  assert.strictEqual(r[0].removidos, 1)
  assert.deepStrictEqual(a.deletes.map((d) => d.id), ['MLB1'])
  const b = montar({ real: false })
  await b.p.rodadaAutomatica()
  assert.strictEqual(b.deletes.length, 0)
})
