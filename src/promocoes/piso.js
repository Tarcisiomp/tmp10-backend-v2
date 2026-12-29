// PISO DE MARGEM POR PRODUTO (28/12/2026) — pedido do Tarcisio: nos kits novos de tela BRANCA, sobrar 50% livre.
// 29/12/2026: "tela branca e cinza tem que dar 50% livre": vale para TODAS as telas de ralo brancas e cinza (antigas, novas, avulsas,
// kits e mistos). Grelha, ralo oculto, Paramax e tela preta seguem a margem normal do robô. Maiúscula ou minúscula no SKU não importa.
// Os robôs (campanhas/relâmpago, desconto próprio e parados do Mercado Livre) usam a margem de cada conta; nos SKUs desta lista
// vale o MAIOR entre a margem do robô e o piso daqui. A escolha manual do administrador não passa por aqui.
// A promoção de fim de semana (sexta a domingo) NÃO usa este piso: pedido dele em 28/12/2026, para girar mais.
// PROMOCOES_PISO_SKU no servidor troca a lista: "expressão=margem", separadas por ";". Vazio ("0") desliga.
const PADRAO = '^(kit)?\\d+(un)?tela(1[05]cm)?(cor)?(branc[oa]|cinza)(1[05]cm)?$=50;^(1Tela10cm1|[2-4]Tela10cmE[1-4])Tela15cm(branc[oa]|cinza)$=50'
function lerPisos(texto) {
  const v = texto === undefined || texto === null || String(texto).trim() === '' ? PADRAO : String(texto).trim()
  if (v === '0') return []
  return v.split(';').map((p) => { const i = p.lastIndexOf('='), m = Number(p.slice(i + 1)); try { return i > 0 && m > 0 && m <= 90 ? { re: new RegExp(p.slice(0, i), 'i'), margem: m } : null } catch (e) { return null } }).filter(Boolean)
}
const PISOS = lerPisos(process.env.PROMOCOES_PISO_SKU)
function skuDe(vivo, produto) {
  const a = ((vivo && vivo.attributes) || []).find((x) => x && x.id === 'SELLER_SKU')
  return String((a && a.value_name) || (vivo && vivo.seller_custom_field) || (produto && produto.sku) || '').trim()
}
// margem que vale para este anúncio: nunca menor que a do robô
function margemComPiso(margem, vivo, produto, pisos = PISOS) {
  const s = skuDe(vivo, produto), base = Number(margem) || 0
  return s ? pisos.filter((p) => p.re.test(s)).reduce((m, p) => Math.max(m, p.margem), base) : base
}
module.exports = { margemComPiso, lerPisos }
