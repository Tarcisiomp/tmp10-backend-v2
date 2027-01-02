// Leitura dos dados REAIS de uma empresa para o DRE e os agentes.
// Toda consulta tem .eq(<coluna da empresa>, empresaId) — a empresa vem sempre da sessão (rotas.js), nunca do navegador.
// O Supabase devolve no máximo 1000 linhas por vez: lerTudo() pagina até acabar.
const LOTE = 1000

// Toda leitura paginada termina com .order('id') — ordem única, para nenhuma página pular ou repetir linha.
async function lerTudo(montar, limite = 200000) {
  const linhas = []
  for (let de = 0; ; de += LOTE) {
    if (de >= limite) throw Object.assign(new Error('Volume de dados grande demais para este período. Escolha um período menor.'), { status: 413 })
    const { data, error } = await montar().order('id', { ascending: true }).range(de, de + LOTE - 1)
    if (error) throw new Error(error.message)
    const lote = data || []
    linhas.push(...lote)
    if (lote.length < LOTE) break
  }
  return linhas
}
// .in() com listas grandes vira URL gigante: divide em pedaços
async function lerPorIds(montar, ids, tamanho = 150) {
  const saida = []
  for (let i = 0; i < ids.length; i += tamanho) {
    const parte = ids.slice(i, i + tamanho)
    saida.push(...await lerTudo(() => montar(parte)))
  }
  return saida
}
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v))

async function pedidosMarketplace(sb, empresaId, ini, fim) {
  const ler = (extra) => lerTudo(() => sb.from('ml_orders')
    .select('id, ml_order_id, account_nickname, platform, order_type, status, total_amount, sale_fee, shipping_cost_ml, taxes_amount, created_at_ml, items, custos_confirmados' + extra)
    .eq('empresa_id', empresaId)
    .gte('created_at_ml', ini.toISOString())
    .lte('created_at_ml', fim.toISOString())
    .neq('status', 'cancelado')) // mesma regra das telas do ERP
  // frete_cliente: SQL 63. Sem a coluna, o relatório segue como antes.
  try { return await ler(', frete_cliente') } catch (e) { if (/frete_cliente/.test(String(e && e.message))) return ler(''); throw e }
}

async function produtos(sb, empresaId) {
  return lerTudo(() => sb.from('products')
    .select('id, sku, name, active, custo_produto, custo_embalagem, custo_frete, imposto_pct, custo_saquinho, custo_outros, estoque_atual, estoque_minimo, estoque_alerta, preco_venda, ml_item_id')
    .eq('empresa_id', empresaId))
}

// Imposto com data de início (SQL 63). Sem a tabela → lista vazia: vale a % geral para tudo, como antes.
async function vigenciasImposto(sb, empresaId) {
  try {
    const { data, error } = await sb.from('imposto_vigencias').select('desde, produto_pct, frete_pct').eq('empresa_id', empresaId).order('desde', { ascending: true })
    if (error) { if (/42P01|PGRST205|does not exist|Could not find the table/i.test(String(error.code) + ' ' + String(error.message))) return []; throw new Error(error.message) }
    return (data || []).map((v) => ({ desde: String(v.desde).slice(0, 10), produto_pct: num(v.produto_pct), frete_pct: num(v.frete_pct) || 0 }))
  } catch (e) { if (/does not exist|Could not find the table/i.test(String(e && e.message))) return []; throw e }
}

async function configFinanceira(sb, empresaId) {
  const { data: cfg, error } = await sb.from('config_financeiro').select('imposto_global').eq('empresa_id', empresaId).limit(1).maybeSingle()
  if (error) throw new Error(error.message)
  const { data: desp, error: e2 } = await sb.from('despesas_fixas').select('id, nome, valor, categoria').eq('empresa_id', empresaId).eq('ativo', true)
  if (e2) throw new Error(e2.message)
  return { impostoGlobalPct: num(cfg && cfg.imposto_global), vigencias: await vigenciasImposto(sb, empresaId), configurado: !!cfg, despesasFixas: desp || [] }
}

// Gastos do dia (SQL 56: despesas_avulsas) — cada gasto conta só na data em que aconteceu.
// Se a tabela ainda não foi criada (ou foi desligada pelo 56-reverter), devolve lista vazia:
// o relatório continua funcionando só com as despesas fixas.
const TABELA_AUSENTE = /42P01|PGRST205|does not exist|Could not find the table/i
async function despesasAvulsas(sb, empresaId, de, ate) {
  try {
    return await lerTudo(() => sb.from('despesas_avulsas').select('id, data, descricao, valor')
      .eq('empresa_id', empresaId).eq('ativo', true).gte('data', de).lte('data', ate))
  } catch (e) {
    if (TABELA_AUSENTE.test(String(e && e.message))) return []
    throw e
  }
}

// Vendas ANULADAS no Mercado Livre (SQL 57: ml_devolucoes, Etapa B das devoluções) — reembolso total ao cliente
// ou pedido cancelado depois da compra. O ML estorna venda, tarifa e frete: a venda não aconteceu e sai do DRE.
// Sem a tabela (SQL 57 não rodado ou desligado pelo 57-reverter) → lista vazia: o relatório segue como antes.
async function vendasAnuladas(sb, empresaId) {
  try {
    return await lerTudo(() => sb.from('ml_devolucoes').select('ml_order_id, tipo, valor_venda, conta_apelido')
      .eq('empresa_id', empresaId).eq('anulada', true))
  } catch (e) {
    if (TABELA_AUSENTE.test(String(e && e.message))) return []
    throw e
  }
}

// Frete de devolução cobrado pelo ML (SQL 58: colunas em ml_devolucoes), no dia em que o ML cobrou.
// Sem a tabela/colunas → lista vazia (o relatório segue como antes).
async function fretesDevolucao(sb, empresaId, de, ate) {
  try {
    return await lerTudo(() => sb.from('ml_devolucoes').select('ml_order_id, conta_apelido, frete_devolucao, frete_devolucao_data')
      .eq('empresa_id', empresaId).neq('frete_devolucao', 0).gte('frete_devolucao_data', de).lte('frete_devolucao_data', ate))
  } catch (e) {
    if (TABELA_AUSENTE.test(String(e && e.message)) || /42703|column .* does not exist/i.test(String(e && e.message))) return []
    throw e
  }
}

async function vendasExternas(sb, empresaId, { ini, fim, de, ate }) {
  const pedidos = await lerTudo(() => sb.from('revenda_pedidos')
    .select('id, numero_pedido, vendedor_id, cliente_id, valor_total, status, created_at, com_nota_fiscal')
    .eq('empresa_id', empresaId)
    .gte('created_at', ini.toISOString())
    .lte('created_at', fim.toISOString())
    .neq('status', 'cancelado'))
  const ids = pedidos.map((p) => p.id)
  const itens = ids.length ? await lerPorIds((parte) => sb.from('revenda_pedido_itens').select('id, pedido_id, produto_id, quantidade, valor_unitario, valor_total, custo_unitario').in('pedido_id', parte), ids) : []
  const comissoes = ids.length ? await lerPorIds((parte) => sb.from('revenda_comissoes').select('pedido_id, vendedor_id, valor_comissao').eq('empresa_id', empresaId).in('pedido_id', parte), ids) : []
  const produtosRev = await lerTudo(() => sb.from('revenda_produtos').select('id, descricao, codigo, estoque, preco_custo, valor_venda, ativo').eq('empresa_id', empresaId))
  const vendedores = await lerTudo(() => sb.from('revenda_vendedores').select('id, nome, user_id, ativo').eq('empresa_id', empresaId))
  const gastos = await lerTudo(() => sb.from('revenda_gastos').select('id, descricao, valor, data, categoria')
    .eq('empresa_id', empresaId).gte('data', de).lte('data', ate))
  const { data: emp, error } = await sb.from('empresas').select('revenda_percentual_nf').eq('id', empresaId).maybeSingle()
  if (error) throw new Error(error.message)
  return { pedidos, itens, comissoes, produtos: produtosRev, vendedores, gastos, percentualNF: num(emp && emp.revenda_percentual_nf) }
}

async function anuncios(sb, empresaId) {
  const ml = await lerTudo(() => sb.from('product_ml_links').select('sku, account_nickname, ml_item_id, quantity').eq('empresa_id', empresaId))
  const shopee = await lerTudo(() => sb.from('product_shopee_links').select('sku, shop_id, item_id, model_id, quantity').eq('empresa_id', empresaId))
  return { ml, shopee }
}

async function financeiro(sb, empresaId) {
  const pagar = await lerTudo(() => sb.from('fin_contas_pagar').select('id, fornecedor, descricao, valor, vencimento, status, categoria')
    .eq('empresa_id', empresaId).in('status', ['pendente', 'vencido']))
  const receber = await lerTudo(() => sb.from('contas_receber').select('id, cliente_nome, valor, data_vencimento, status')
    .eq('tenant_empresa_id', empresaId).in('status', ['a_receber', 'vencido']))
  const contas = await lerTudo(() => sb.from('fin_contas').select('id, nome, tipo, saldo_atual, ativo').eq('empresa_id', empresaId))
  return { pagar, receber, contas: contas.filter((c) => c.ativo !== false) }
}

module.exports = { lerTudo, lerPorIds, pedidosMarketplace, produtos, configFinanceira, despesasAvulsas, vendasAnuladas, fretesDevolucao, vendasExternas, anuncios, financeiro, num }
