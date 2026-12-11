// Estoque Central — VARIAÇÕES (vínculo por variação do Mercado Livre) e KITS (composição) — 11/12/2026, migração 31.
//
// VARIAÇÃO: cada variação de um anúncio do ML pode ser ligada a um produto do TMP10 (o SKU dela no ML). Quando um anúncio tem
//   variações vinculadas, ele passa a ser "controlado por variação": o vínculo do anúncio INTEIRO (product_ml_links) deixa de
//   enviar — assim o zero do produto antigo nunca zera variações que têm estoque próprio.
// KIT: "kit X = N × produto Y (+ M × produto Z…)". O kit NÃO tem estoque próprio: a venda de 1 kit baixa N unidades de cada
//   componente e o anúncio do kit recebe o MENOR valor de (estoque do componente ÷ N), arredondado para baixo.
// Sem a migração 31 (tabelas ausentes) tudo funciona como antes: nenhum kit, nenhuma variação vinculada.

const tabelaFaltando = (e) => e && (['PGRST205', '42P01'].includes(e.code) || /(does not exist|Could not find)/i.test(String(e.message || '')))

function montar({ variacoes = [], kits = [], disponivel = true } = {}) {
  const varPorChave = new Map(), varPorAnuncio = new Map(), varPorSku = new Map()
  for (const v of variacoes) {
    varPorChave.set(`${v.anuncio_id}:${v.variacao_id}`, v)
    if (!varPorAnuncio.has(v.anuncio_id)) varPorAnuncio.set(v.anuncio_id, []); varPorAnuncio.get(v.anuncio_id).push(v)
    if (!varPorSku.has(v.sku)) varPorSku.set(v.sku, []); varPorSku.get(v.sku).push(v)
  }
  const porKit = new Map(), porComponente = new Map()
  for (const k of kits) {
    if (!porKit.has(k.kit_sku)) porKit.set(k.kit_sku, []); porKit.get(k.kit_sku).push({ componente: k.componente_sku, quantidade: Number(k.quantidade) })
    if (!porComponente.has(k.componente_sku)) porComponente.set(k.componente_sku, new Set()); porComponente.get(k.componente_sku).add(k.kit_sku)
  }
  return {
    disponivel, variacoes, kits,
    ehKit: (sku) => porKit.has(String(sku)),
    componentes: (sku) => porKit.get(String(sku)) || [],
    kitsDoComponente: (sku) => [...(porComponente.get(String(sku)) || [])],
    todosKits: () => [...porKit.keys()],
    variacao: (anuncio, variacao) => varPorChave.get(`${anuncio}:${variacao}`) || null,
    controladoPorVariacao: (anuncio) => varPorAnuncio.has(String(anuncio)),
    variacoesDoAnuncio: (anuncio) => varPorAnuncio.get(String(anuncio)) || [],
    variacoesDoSku: (sku) => varPorSku.get(String(sku)) || []
  }
}

function criarComposicao({ sb, log = console.log }) {
  let avisou = false
  async function lerTudo(tabela, campos, empresaId) {
    const r = []
    for (let de = 0; ; de += 1000) {
      const x = await sb.from(tabela).select(campos).eq('empresa_id', empresaId).eq('ativo', true).order('id').range(de, de + 999)
      if (x.error) { if (tabelaFaltando(x.error)) return null; throw new Error(`${tabela}: ${x.error.message || x.error}`) }
      r.push(...(x.data || []))
      if (!x.data || x.data.length < 1000) break
    }
    return r
  }
  async function carregar(empresaId) {
    const variacoes = await lerTudo('estoque_variacao_vinculo', 'id, conta_ref, conta_nome, anuncio_id, variacao_id, sku, criado_em', empresaId)
    const kits = await lerTudo('estoque_kit_componente', 'id, kit_sku, componente_sku, quantidade, criado_em', empresaId)
    if (variacoes === null || kits === null) {
      if (!avisou) { avisou = true; log('[ESTOQUE] migração 31 (variações e kits) ainda não aplicada — sem vínculo por variação e sem kits') }
      return montar({ disponivel: false })
    }
    return montar({ variacoes, kits })
  }
  return { carregar }
}

module.exports = { criarComposicao, montarComposicao: montar, tabelaFaltando }
