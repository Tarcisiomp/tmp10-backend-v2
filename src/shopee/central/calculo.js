// CENTRAL SHOPEE — conta do lucro. Tabela da Shopee Brasil (CNPJ) em vigor desde 01/10/2026, conferida com as vendas reais.
// "extra" = % a mais que a loja paga em campanhas/programas; é medido nas próprias vendas da loja (ver medirExtra).
'use strict'
const FAIXAS = [{ ate: 79.99, pct: 20, fixo: 4.5 }, { ate: 99.99, pct: 14, fixo: 16 }, { ate: 199.99, pct: 14, fixo: 20 }, { ate: Infinity, pct: 14, fixo: 26 }]
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100
const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))

function comissao(preco, extra = 0) {
  const f = FAIXAS.find((x) => preco <= x.ate + 0.001)
  const fixo = preco < 9 ? preco / 2 : f.fixo // abaixo de R$ 9 a parte fixa é metade do preço
  return r2(preco * (f.pct + extra) / 100 + fixo)
}
// custo null = sem custo cadastrado → não calcula (nunca trata como zero)
function calcular({ preco, custo, imposto = 0, extra = 0, frete = 0 }) {
  if (!(preco > 0)) return null
  const taxa = comissao(preco, extra), imp = r2(preco * imposto / 100)
  if (custo === null || custo === undefined) return { preco: r2(preco), taxa, imposto: imp, frete, custo: null, lucro: null, margem: null }
  const lucro = r2(preco - taxa - imp - frete - custo)
  return { preco: r2(preco), taxa, imposto: imp, frete, custo: r2(custo), lucro, margem: r2(lucro / preco * 100) }
}
// menor preço terminado em ,99 (ou ,49 abaixo de R$ 30) que deixa a margem pedida; null quando não existe
function precoParaMargem({ margem, ...c }) {
  if (c.custo === null || c.custo === undefined) return null
  const passo = 0.5
  for (let p = 1.49; p < 20000; p = r2(p + (p < 200 ? passo : 1))) { const k = calcular({ ...c, preco: p }); if (k.margem >= margem) return p }
  return null
}
// maior desconto INTEIRO entre min e max que ainda deixa a margem; null quando nem o mínimo deixa
function descontoParaMargem({ preco, margem, min = 5, max = 20, ...c }) {
  if (c.custo === null || c.custo === undefined) return null
  for (let d = max; d >= min; d--) { const p = precoComDesconto(preco, d), k = calcular({ ...c, preco: p }); if (k.margem >= margem) return { desconto: d, preco: p, calculo: k } }
  return null
}
const precoComDesconto = (preco, d) => r2(preco * (100 - d) / 100)

// % extra da loja: mediana de (taxa cobrada − tabela) ÷ preço, nas vendas de 1 item e 1 unidade
function medirExtra(vendas) {
  const v = vendas.filter((x) => x.preco >= 9 && x.taxa > 0).map((x) => (x.taxa - comissao(x.preco, 0)) / x.preco * 100).filter((x) => x > -3 && x < 25).sort((a, b) => a - b)
  if (v.length < 15) return { extra: null, amostra: v.length }
  return { extra: Math.max(0, Math.round(v[Math.floor(v.length / 2)] * 10) / 10), amostra: v.length }
}
module.exports = { FAIXAS, comissao, calcular, precoParaMargem, descontoParaMargem, precoComDesconto, medirExtra, r2, num }
