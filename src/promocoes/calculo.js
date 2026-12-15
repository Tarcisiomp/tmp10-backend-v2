// CENTRAL DE PROMOÇÕES — cálculo do lucro líquido de UM anúncio num preço promocional.
//
// Mesmas regras de custo do DRE do TMP10 (src/inteligencia/dre.js), para o número da Central bater com o do Financeiro:
//   custo do produto ........ products.custo_produto (sem ele: cálculo indisponível)
//   embalagem ............... products.custo_embalagem + products.custo_saquinho
//   frete do produto ........ products.custo_frete (o DRE desconta este E o frete do marketplace, cada um uma vez)
//   outros custos ........... products.custo_outros
//   imposto interno ......... config_financeiro.imposto_global (% sobre o valor da venda; sem ele: indisponível)
// Do Mercado Livre (consultados pela API oficial, nunca inventados):
//   comissão ................ sale_fee_details.percentage_fee × preço promocional   (GET /sites/MLB/listing_prices)
//   taxas ................... sale_fee_details.fixed_fee + financing_add_on_fee      (mesma consulta, no preço promocional)
//   frete pago pela loja .... GET /users/{id}/shipping_options/free?item_id=          (só quando o anúncio tem frete grátis)
//   aporte do marketplace ... parte do desconto paga pelo ML em campanha cofinanciada (vem da própria campanha)
//
// O aporte do ML entra como receita da loja: a parte que o ML paga NÃO é descontada do lucro da loja.
// Margem = lucro ÷ preço efetivo de venda (preço promocional) × 100.
// Faltou qualquer dado necessário → situação 'indisponivel' e lucro/margem NULOS (nunca um número "definitivo" chutado).

const r2 = (v) => Math.round(v * 100) / 100
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

function precoComDesconto(precoOriginal, descontoPct) {
  return r2(precoOriginal * (1 - descontoPct / 100))
}

// entrada:
//   precoOriginal, descontoPct
//   produto: { custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros } | null
//   impostoPct: número | null
//   tarifa: { percentual, fixa, adicional } | null   (já no preço promocional)
//   frete: { valor } | null   (null = não foi possível obter; { valor: 0 } = a loja não paga frete)
//   aporteMarketplace: R$ pagos pelo ML no desconto (0 no desconto próprio)
//   margemMinimaPct: número | null
function calcularItem({ precoOriginal, descontoPct, produto, impostoPct, tarifa, frete, aporteMarketplace = 0, margemMinimaPct = null }) {
  const pendencias = []
  const po = num(precoOriginal)
  const dp = num(descontoPct)
  if (po === null || po <= 0) pendencias.push('preço original do anúncio não informado')
  if (dp === null || dp < 0 || dp >= 100) pendencias.push('desconto inválido')
  const precoPromo = po !== null && dp !== null && dp >= 0 && dp < 100 ? precoComDesconto(po, dp) : null
  const valorDesconto = precoPromo !== null ? r2(po - precoPromo) : null

  const custo = produto ? num(produto.custo_produto) : null
  if (!produto) pendencias.push('anúncio sem produto vinculado no TMP10 — custo desconhecido')
  else if (!custo) pendencias.push('custo do produto não cadastrado')
  const embalagem = produto ? r2((num(produto.custo_embalagem) || 0) + (num(produto.custo_saquinho) || 0)) : 0
  const freteProduto = produto ? r2(num(produto.custo_frete) || 0) : 0
  const outros = produto ? r2(num(produto.custo_outros) || 0) : 0

  const imp = num(impostoPct)
  if (imp === null) pendencias.push('imposto não configurado (Financeiro → Configurações) — lucro não pode ser calculado com segurança')

  let comissao = null, taxas = null
  if (!tarifa || num(tarifa.percentual) === null) pendencias.push('comissão do Mercado Livre não obtida para este preço')
  else if (precoPromo !== null) {
    comissao = r2(precoPromo * num(tarifa.percentual) / 100)
    taxas = r2((num(tarifa.fixa) || 0) + (num(tarifa.adicional) || 0))
  }
  let freteLoja = null
  if (!frete || num(frete.valor) === null) pendencias.push('frete pago pela loja não obtido')
  else freteLoja = r2(num(frete.valor))

  const aporte = r2(num(aporteMarketplace) || 0)
  const impostos = imp !== null && precoPromo !== null ? r2(precoPromo * imp / 100) : null

  const base = {
    preco_original: po, desconto_pct: dp, valor_desconto: valorDesconto, preco_promocional: precoPromo,
    aporte_marketplace: aporte, custo_produto: custo, comissao, taxas, frete: freteLoja, frete_produto: freteProduto,
    embalagem, impostos, outros, liquido_receber: null, lucro: null, margem_pct: null, situacao: 'indisponivel', pendencias
  }
  if (pendencias.length) return base

  // valor que o marketplace repassa (preço + aporte do ML − comissão − taxas − frete pago pela loja)
  base.liquido_receber = r2(precoPromo + aporte - comissao - taxas - freteLoja)
  base.lucro = r2(base.liquido_receber - impostos - custo - embalagem - freteProduto - outros)
  base.margem_pct = precoPromo > 0 ? r2(base.lucro / precoPromo * 100) : null
  const min = num(margemMinimaPct)
  base.situacao = base.lucro < 0 ? 'prejuizo' : (min !== null && base.margem_pct < min ? 'abaixo_minimo' : 'lucro')
  return base
}

// Tarifa a partir da resposta de GET /sites/MLB/listing_prices (lista ou objeto) para o tipo de anúncio.
function tarifaDaResposta(resposta, listingTypeId) {
  const lista = Array.isArray(resposta) ? resposta : (resposta ? [resposta] : [])
  const t = lista.find((x) => x && x.listing_type_id === listingTypeId) || (lista.length === 1 ? lista[0] : null)
  if (!t || !t.sale_fee_details) return null
  const d = t.sale_fee_details
  const percentual = num(d.percentage_fee) !== null ? num(d.percentage_fee) : num(d.meli_percentage_fee)
  if (percentual === null) return null
  return { percentual, fixa: num(d.fixed_fee) || 0, adicional: num(d.financing_add_on_fee) || 0 }
}

module.exports = { calcularItem, tarifaDaResposta, precoComDesconto, r2 }
