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
const MSG_SEM_CUSTO = 'Bloqueado: custo do produto não cadastrado.'
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

// Faixa de desconto próprio (PRICE_DISCOUNT) aceita pelo Mercado Livre: no mínimo 5% e menos de 80%.
const DESCONTO_MIN_ML = 5
const DESCONTO_MAX_ML = 80 // exclusivo
const MSG_FAIXA_DESCONTO = `desconto fora da faixa aceita pelo Mercado Livre (mínimo ${DESCONTO_MIN_ML}% e menor que ${DESCONTO_MAX_ML}%)`
function descontoNaFaixaML(pct) { const n = num(pct); return n !== null && n >= DESCONTO_MIN_ML && n < DESCONTO_MAX_ML }

// Preço promocional ARREDONDADO PARA BAIXO (centavos inteiros): o desconto real nunca fica menor que o digitado.
// Ex.: R$ 158,10 com 5% = 150,195 → R$ 150,19 (desconto real 5,003%). Antes subia para 150,20 (4,997%) e o ML recusava.
function precoComDesconto(precoOriginal, descontoPct) {
  const poC = Math.round(Number(precoOriginal) * 100)
  const dBp = Math.round(Number(descontoPct) * 100)
  return Math.floor(poC * (10000 - dBp) / 10000) / 100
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
  else if (dp > 0 && !descontoNaFaixaML(dp)) pendencias.push(MSG_FAIXA_DESCONTO) // 0% = margem no preço de hoje (sem promoção)
  const precoPromo = po !== null && dp !== null && dp >= 0 && dp < 100 ? precoComDesconto(po, dp) : null
  const valorDesconto = precoPromo !== null ? r2(po - precoPromo) : null

  // Custo confiável = número MAIOR que zero. Zero, vazio, negativo ou anúncio sem produto vinculado = custo ausente:
  // nunca é estimado nem tratado como "custo zero".
  const custoLido = produto ? num(produto.custo_produto) : null
  const custo = custoLido !== null && custoLido > 0 ? custoLido : null
  if (!produto) pendencias.push(MSG_SEM_CUSTO + ' Anúncio sem produto vinculado no TMP10.')
  else if (custo === null) pendencias.push(MSG_SEM_CUSTO)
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
    embalagem, impostos, outros, liquido_receber: null, lucro: null, margem_pct: null, situacao: 'indisponivel', pendencias,
    custo_ausente: custo === null
  }
  if (pendencias.length) return base
  return fecharResultado(base, margemMinimaPct)
}

// A FÓRMULA do lucro, num lugar só (usada pelo cálculo da tela, pelo lote e pela revalidação antes da Central):
// valor que o marketplace repassa = preço promocional + aporte do ML − comissão − taxas − frete pago pela loja;
// lucro = repasse − impostos − custo − embalagem − frete do produto − outros; margem = lucro ÷ preço promocional.
function fecharResultado(base, margemMinimaPct) {
  base.liquido_receber = r2(base.preco_promocional + base.aporte_marketplace - base.comissao - base.taxas - base.frete)
  base.lucro = r2(base.liquido_receber - base.impostos - base.custo_produto - base.embalagem - base.frete_produto - base.outros)
  base.margem_pct = base.preco_promocional > 0 ? r2(base.lucro / base.preco_promocional * 100) : null
  const min = num(margemMinimaPct)
  base.situacao = base.lucro < 0 ? 'prejuizo' : (min !== null && base.margem_pct < min ? 'abaixo_minimo' : 'lucro')
  return base
}

// Recalcula um cálculo JÁ FEITO (do lote) com os custos e o imposto de AGORA — mesmos componentes do Mercado Livre
// (preço, comissão, taxas, frete, aporte) e a mesma fórmula. Usado na revalidação antes de enviar à Central.
function recalcularComCustosAtuais(salvo, { produto, impostoPct, margemMinimaPct = null }) {
  if (!salvo || salvo.preco_promocional === null || salvo.comissao === null || salvo.taxas === null || salvo.frete === null) return null
  const custoLido = produto ? num(produto.custo_produto) : null
  const custo = custoLido !== null && custoLido > 0 ? custoLido : null
  const imp = num(impostoPct)
  const pendencias = []
  if (!produto) pendencias.push(MSG_SEM_CUSTO + ' Anúncio sem produto vinculado no TMP10.')
  else if (custo === null) pendencias.push(MSG_SEM_CUSTO)
  if (imp === null) pendencias.push('imposto não configurado (Financeiro → Configurações) — lucro não pode ser calculado com segurança')
  const base = { ...salvo, custo_produto: custo, custo_ausente: custo === null, pendencias,
    embalagem: produto ? r2((num(produto.custo_embalagem) || 0) + (num(produto.custo_saquinho) || 0)) : 0,
    frete_produto: produto ? r2(num(produto.custo_frete) || 0) : 0, outros: produto ? r2(num(produto.custo_outros) || 0) : 0,
    impostos: imp !== null ? r2(salvo.preco_promocional * imp / 100) : null, liquido_receber: null, lucro: null, margem_pct: null, situacao: 'indisponivel' }
  if (pendencias.length) return base
  return fecharResultado(base, margemMinimaPct)
}

// REGRA ÚNICA de aprovação de um anúncio para o lote — usada no cálculo da tela, na preparação do lote, na
// revalidação antes da Central, na prévia da Central e no executor. Ordem:
//   1) custo ausente → bloqueado ("Bloqueado: custo do produto não cadastrado.")
//   2) outro dado faltando → bloqueado
//   3) margem abaixo da mínima configurada → bloqueado (a autorização de prejuízo NÃO libera a margem mínima)
//   4) prejuízo ACIMA DO LIMITE MÁXIMO por anúncio (servidor) → bloqueado SEMPRE (nenhuma confirmação libera)
//   5) prejuízo dentro do limite e ainda não confirmado → fica de fora até a confirmação explícita no envio do lote
//   Margem IGUAL à mínima é aprovada (regra: margem ≥ mínima). A comparação usa a margem com 2 casas, a mesma da tela.
//
// LIMITES MÁXIMOS DE PREJUÍZO (definidos só no servidor; a tela não muda):
//   PROMOCOES_PREJUIZO_MAX_ITEM_PCT — prejuízo máximo por anúncio, em % do preço promocional (padrão 10)
//   PROMOCOES_PREJUIZO_MAX_LOTE     — prejuízo máximo somado do lote, em R$ (padrão 200)
// REGRA DA LOJA (v7): NENHUM prejuízo. O padrão agora é 0 nos dois limites — anúncio com lucro negativo é BLOQUEADO
// e nenhuma confirmação libera. Só uma variável no servidor (valor > 0) voltaria a permitir prejuízo.
function limitesPrejuizo(env = process.env) {
  const n = (v, padrao) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : padrao)
  return { maxItemPct: n(env.PROMOCOES_PREJUIZO_MAX_ITEM_PCT, 0), maxLote: n(env.PROMOCOES_PREJUIZO_MAX_LOTE, 0) }
}
// prejuízo somado (positivo, em R$) de uma lista de cálculos
function prejuizoTotal(calculos) { return r2((calculos || []).reduce((t, k) => t + (k && k.lucro < 0 ? -k.lucro : 0), 0)) }
// o lote passa no limite máximo de prejuízo somado?
function avaliarLimiteLote(totalPrejuizo, limites = limitesPrejuizo()) {
  if (totalPrejuizo > limites.maxLote + 1e-9) return { aprovado: false, motivo: `Bloqueado: o prejuízo somado do lote (R$ ${brlTxt(totalPrejuizo)}) passa do limite máximo de R$ ${brlTxt(limites.maxLote)}. Reduza os descontos ou retire anúncios com prejuízo.` }
  return { aprovado: true, motivo: null }
}
function brlTxt(v) { return Number(v).toFixed(2).replace('.', ',') }
function avaliarBloqueio(calculo, { margemMinimaPct = null, prejuizoAutorizado = false, limites = limitesPrejuizo() } = {}) {
  if (!calculo) return { aprovado: false, bloqueio: 'dados', motivo: 'Bloqueado: cálculo indisponível.' }
  if (calculo.custo_ausente || calculo.custo_produto === null || !(Number(calculo.custo_produto) > 0)) {
    const semVinculo = (calculo.pendencias || []).some((p) => /sem produto vinculado/.test(p))
    return { aprovado: false, bloqueio: 'sem_custo', motivo: MSG_SEM_CUSTO + (semVinculo ? ' Anúncio sem produto vinculado no TMP10.' : '') }
  }
  if ((calculo.pendencias || []).length || calculo.lucro === null || calculo.margem_pct === null) {
    return { aprovado: false, bloqueio: 'dados', motivo: 'Bloqueado: ' + ((calculo.pendencias || []).join('; ') || 'cálculo indisponível') + '.' }
  }
  const min = num(margemMinimaPct)
  if (min !== null && calculo.margem_pct < min) {
    return { aprovado: false, bloqueio: 'margem_minima', motivo: `Bloqueado: margem de ${fmtPct(calculo.margem_pct)} abaixo da mínima de ${fmtPct(min)}.` }
  }
  if (calculo.lucro < 0 && (limites.maxItemPct <= 0 || -calculo.margem_pct > limites.maxItemPct + 1e-9)) {
    if (limites.maxItemPct <= 0) return { aprovado: false, bloqueio: 'prejuizo_limite', motivo: `Bloqueado: daria prejuízo de R$ ${brlTxt(-calculo.lucro)} (${fmtPct(-calculo.margem_pct)} do preço). Regra da loja: nenhum anúncio com prejuízo. Reduza o desconto.` }
    return { aprovado: false, bloqueio: 'prejuizo_limite', motivo: `Bloqueado: prejuízo de R$ ${brlTxt(-calculo.lucro)} (${fmtPct(-calculo.margem_pct)} do preço) acima do limite máximo de ${fmtPct(limites.maxItemPct)} por anúncio.` }
  }
  if (calculo.lucro < 0 && !prejuizoAutorizado) {
    return { aprovado: false, bloqueio: 'prejuizo', motivo: `Prejuízo de R$ ${brlTxt(-calculo.lucro)} (${fmtPct(-calculo.margem_pct)} do preço): só é enviado se você confirmar o prejuízo no envio do lote.` }
  }
  return { aprovado: true, bloqueio: null, motivo: null }
}
function fmtPct(v) { return String(Number(v).toFixed(2)).replace(/\.?0+$/, '').replace('.', ',') + '%' }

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

// OFERTA RELÂMPAGO (e outras ofertas em que o Mercado Livre define a faixa de PREÇO, não um % de desconto):
// lucro no PREÇO FINAL informado. Mesmos custos, mesma fórmula (fecharResultado) e mesmas pendências de calcularItem;
// a diferença é que o preço não vem de um % (a faixa aceita é a da própria oferta, conferida por quem chama).
function calcularNoPreco({ precoOriginal, precoFinal, produto, impostoPct, tarifa, frete, aporteMarketplace = 0, margemMinimaPct = null }) {
  const po = num(precoOriginal)
  const pf = num(precoFinal)
  const pendencias = []
  if (po === null || po <= 0) pendencias.push('preço original do anúncio não informado')
  if (pf === null || pf <= 0) pendencias.push('preço da oferta não informado')
  else if (po !== null && !(pf < po)) pendencias.push('o preço da oferta não é menor que o preço atual do anúncio')
  // desconto equivalente (informativo) e preço: só com os dois preços válidos
  const r = calcularItem({ precoOriginal: po, descontoPct: 0, produto, impostoPct, tarifa: null, frete, aporteMarketplace, margemMinimaPct })
  const base = { ...r, pendencias: [...pendencias, ...r.pendencias.filter((x) => !/comissão do Mercado Livre/.test(x))] }
  base.preco_promocional = pf
  base.desconto_pct = po && pf ? r2((1 - pf / po) * 100) : null
  base.valor_desconto = po && pf ? r2(po - pf) : null
  base.impostos = base.impostos !== null && pf !== null ? r2(pf * num(impostoPct) / 100) : null
  base.comissao = null; base.taxas = null
  if (!tarifa || num(tarifa.percentual) === null) base.pendencias.push('comissão do Mercado Livre não obtida para este preço')
  else if (pf !== null) { base.comissao = r2(pf * num(tarifa.percentual) / 100); base.taxas = r2((num(tarifa.fixa) || 0) + (num(tarifa.adicional) || 0)) }
  base.liquido_receber = null; base.lucro = null; base.margem_pct = null; base.situacao = 'indisponivel'
  if (base.pendencias.length) return base
  return fecharResultado(base, margemMinimaPct)
}

module.exports = { calcularNoPreco, DESCONTO_MIN_ML, DESCONTO_MAX_ML, descontoNaFaixaML, MSG_FAIXA_DESCONTO, calcularItem, tarifaDaResposta, precoComDesconto, r2, avaliarBloqueio, recalcularComCustosAtuais, MSG_SEM_CUSTO, limitesPrejuizo, prejuizoTotal, avaliarLimiteLote }
