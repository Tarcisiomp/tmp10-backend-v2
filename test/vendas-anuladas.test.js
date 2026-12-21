// Etapa C das devoluções: vendas ANULADAS no ML (ml_devolucoes, SQL 57) saem do DRE, dos indicadores e da tela Financeiro.
// Banco simulado em memória (nada acessa o Supabase).
const test = require('node:test')
const assert = require('node:assert')
const { criarServico } = require('../src/inteligencia/servico')

const EMP = 'emp-a'
function bancoFalso(tabelas, { semTabela = [] } = {}) {
  return {
    from(nome) {
      const f = []
      const q = {
        select() { return q }, order() { return q }, limit() { return q },
        eq(c, v) { f.push((r) => r[c] === v); return q }, neq(c, v) { f.push((r) => r[c] !== v); return q },
        gte(c, v) { f.push((r) => r[c] >= v); return q }, lte(c, v) { f.push((r) => r[c] <= v); return q },
        in(c, v) { f.push((r) => v.includes(r[c])); return q },
        range(a, b) { q._range = [a, b]; return q },
        _res() {
          if (semTabela.includes(nome)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${nome}' in the schema cache` } }
          let l = (tabelas[nome] || []).filter((r) => f.every((fn) => fn(r)))
          if (q._range) l = l.slice(q._range[0], q._range[1] + 1)
          return { data: l, error: null }
        },
        maybeSingle() { const r = q._res(); return Promise.resolve({ data: r.data ? r.data[0] || null : null, error: r.error }) },
        then(ok, erro) { return Promise.resolve(q._res()).then(ok, erro) }
      }
      return q
    }
  }
}
const ped = (id, dia, valor, extra = {}) => ({ id, ml_order_id: id, empresa_id: EMP, account_nickname: 'ADAO MATERIAIS', platform: 'mercadolivre', order_type: 'NORMAL', status: 'embalado',
  total_amount: valor, sale_fee: 10, shipping_cost_ml: 5, taxes_amount: 0, created_at_ml: dia + 'T15:00:00.000Z', items: [{ sku: 'TELA', qty: 1 }], custos_confirmados: true, ...extra })
const base = () => ({
  ml_orders: [
    ped('1001', '2026-12-20', 100), ped('1002', '2026-12-20', 71.09), ped('1003', '2026-12-19', 50),
    ped('1004', '2026-12-05', 40), ped('1005', '2026-12-20', 30, { platform: 'shopee', account_nickname: 'Loja Shopee' }), ped('1006', '2026-12-20', 25, { account_nickname: 'RIBEIRÃO SHOP' })
  ],
  products: [{ id: 1, sku: 'TELA', empresa_id: EMP, custo_produto: 20 }],
  revenda_pedidos: [], revenda_produtos: [], revenda_vendedores: [], revenda_gastos: [], empresas: [{ id: EMP }],
  config_financeiro: [{ empresa_id: EMP, imposto_global: 0 }], despesas_fixas: [], despesas_avulsas: [],
  ml_devolucoes: [
    { empresa_id: EMP, ml_order_id: '1002', anulada: true, tipo: 'devolucao', valor_venda: 71.09 },
    { empresa_id: EMP, ml_order_id: '1004', anulada: true, tipo: 'cancelamento', valor_venda: 40 },
    { empresa_id: EMP, ml_order_id: '1003', anulada: false, tipo: 'devolucao', valor_venda: 50 },
    { empresa_id: EMP, ml_order_id: '1005', anulada: true, tipo: 'devolucao', valor_venda: 30 },
    { empresa_id: EMP, ml_order_id: '1006', anulada: true, tipo: 'devolucao', valor_venda: 25 },
    { empresa_id: 'outra', ml_order_id: '1001', anulada: true, tipo: 'devolucao', valor_venda: 100 }
  ]
})
const agora = () => new Date('2026-12-20T18:00:00Z')

test('indicadores: venda anulada sai do dia em que foi vendida; devolução não reembolsada continua; Shopee e outra empresa não afetam', async () => {
  const s = criarServico({ sb: bancoFalso(base()), log: () => {}, agora })
  const ind = await s.indicadores(EMP)
  // hoje (20/12): 1001 (100) + 1005 Shopee (30) contam; 1002 e 1006 anuladas
  assert.strictEqual(ind.hoje.faturamento, 130)
  assert.deepStrictEqual(ind.hoje.vendas_anuladas, { qtd: 2, valor: 96.09 })
  assert.strictEqual(ind.hoje.pedidos, 2)
  // ontem (19/12): 1003 tem devolução NÃO reembolsada → continua
  assert.strictEqual(ind.ontem.faturamento, 50)
  // mês: 1004 (cancelada em 05/12) também fora
  assert.strictEqual(ind.mes.faturamento, 180)
  assert.deepStrictEqual(ind.mes.vendas_anuladas, { qtd: 3, valor: 136.09 })
  // lucro: a tarifa e o frete da venda anulada também saem (o ML estornou)
  assert.strictEqual(ind.hoje.lucro, 130 - 2 * (10 + 5 + 20))
})

test('tela Financeiro: total, filtro por conta e filtro Shopee', async () => {
  const s = criarServico({ sb: bancoFalso(base()), log: () => {}, agora })
  const tudo = await s.vendasDetalhadas(EMP, { periodo: 'mes' })
  assert.strictEqual(tudo.resumo.faturamento, 180)
  assert.ok(!tudo.vendas.some((v) => ['1002', '1004', '1006'].includes(String(v.pedido || v.id))), 'anuladas não aparecem na lista de vendas')
  assert.deepStrictEqual(tudo.resumo.vendas_anuladas, { qtd: 3, valor: 136.09 })
  const rib = await s.vendasDetalhadas(EMP, { periodo: 'mes', conta: 'RIBEIRÃO SHOP' })
  assert.strictEqual(rib.resumo.faturamento, 0); assert.deepStrictEqual(rib.resumo.vendas_anuladas, { qtd: 1, valor: 25 })
  const shopee = await s.vendasDetalhadas(EMP, { periodo: 'mes', marketplace: 'shopee' })
  assert.strictEqual(shopee.resumo.faturamento, 30); assert.deepStrictEqual(shopee.resumo.vendas_anuladas, { qtd: 0, valor: 0 })
})

test('sem o SQL 57 (tabela ausente): tudo igual a antes', async () => {
  const s = criarServico({ sb: bancoFalso(base(), { semTabela: ['ml_devolucoes'] }), log: () => {}, agora })
  const ind = await s.indicadores(EMP)
  assert.strictEqual(ind.mes.faturamento, 316.09)
  assert.deepStrictEqual(ind.mes.vendas_anuladas, { qtd: 0, valor: 0 })
})

test('frete de devolução cobrado pelo ML sai do lucro no dia da cobrança (empresa, ML e conta; não na Shopee)', async () => {
  const b = base()
  b.ml_devolucoes.push({ empresa_id: EMP, ml_order_id: '1003', anulada: false, tipo: 'devolucao', valor_venda: 50, conta_apelido: 'ADAO MATERIAIS', frete_devolucao: 12.07, frete_devolucao_data: '2026-12-20' })
  b.ml_devolucoes.push({ empresa_id: EMP, ml_order_id: '1007', anulada: true, tipo: 'devolucao', valor_venda: 10, conta_apelido: 'RIBEIRÃO SHOP', frete_devolucao: 8, frete_devolucao_data: '2026-12-02' })
  b.ml_devolucoes.push({ empresa_id: 'outra', ml_order_id: '1', anulada: false, tipo: 'devolucao', frete_devolucao: 99, frete_devolucao_data: '2026-12-20' })
  const s = criarServico({ sb: bancoFalso(b), log: () => {}, agora })
  const ind = await s.indicadores(EMP)
  assert.strictEqual(ind.hoje.frete_devolucao, 12.07)
  assert.strictEqual(ind.hoje.lucro, 130 - 2 * (10 + 5 + 20) - 12.07)
  assert.strictEqual(ind.ontem.frete_devolucao, 0)
  assert.strictEqual(ind.mes.frete_devolucao, 20.07)
  const adao = await s.vendasDetalhadas(EMP, { periodo: 'mes', conta: 'ADAO MATERIAIS' })
  assert.strictEqual(adao.resumo.frete_devolucao, 12.07)
  const shopee = await s.vendasDetalhadas(EMP, { periodo: 'mes', marketplace: 'shopee' })
  assert.strictEqual(shopee.resumo.frete_devolucao, 0)
  const tudo = await s.vendasDetalhadas(EMP, { periodo: 'mes' })
  assert.strictEqual(tudo.resumo.frete_devolucao, 20.07)
})
