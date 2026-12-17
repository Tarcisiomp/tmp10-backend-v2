// CENTRAL DE PROMOÇÕES — o que o Mercado Livre diz sobre as promoções de UM anúncio.
// Entrada: a resposta de GET /seller-promotions/items/{ITEM_ID}?app_version=v2 (lista de ofertas/convites do item).
// Só classifica o que a API devolveu; nada é presumido. Campanha só aparece como disponível se a API listar o
// anúncio como candidato ('candidate') daquela campanha, para aquela conta.

const ATIVOS = ['started', 'pending', 'active', 'programmed']
const ENCERRADOS = ['finished', 'expired', 'deleted', 'cancelled', 'canceled', 'inactive']
const CAMPANHA_ML = ['DEAL', 'MARKETPLACE_CAMPAIGN', 'SMART', 'SMART_LIGHTNING', 'PRICE_MATCHING', 'PRICE_MATCHING_MELI_ALL',
  'PRE_NEGOTIATED', 'UNHEALTHY_STOCK', 'LIGHTNING', 'DOD', 'VOLUME', 'SELLER_COUPON_CAMPAIGN']

const MOTIVO_DESCONTO_PROPRIO_ATIVO = 'já tem desconto próprio ativo no Mercado Livre (o ML aceita só um por anúncio: espere o atual terminar)'
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

// Participação do ML e do vendedor no desconto, quando a API informa (meli_percentage/seller_percentage no item,
// ou benefits.meli_percent/seller_percent na campanha).
function participacao(p) {
  const meli = num(p.meli_percentage) !== null ? num(p.meli_percentage) : (p.benefits ? num(p.benefits.meli_percent) : null)
  const vend = num(p.seller_percentage) !== null ? num(p.seller_percentage) : (p.benefits ? num(p.benefits.seller_percent) : null)
  return { meli_pct: meli, vendedor_pct: vend }
}

function tipoDaPromocao(p) {
  const tipo = String(p.type || p.promotion_type || '').toUpperCase()
  const { meli_pct: meli, vendedor_pct: vend } = participacao(p)
  if (tipo === 'PRICE_DISCOUNT') return 'desconto_proprio'
  if (tipo === 'PRICE_MATCHING_MELI_ALL' || (meli !== null && meli > 0 && (vend === 0))) return 'financiada_marketplace'
  if (meli !== null && meli > 0) return 'compartilhado'
  if (tipo === 'SELLER_CAMPAIGN') return 'campanha_vendedor'
  if (CAMPANHA_ML.includes(tipo)) return 'campanha_marketplace'
  return 'outra'
}

const ROTULO = {
  sem_promocao: 'Sem promoção', desconto_proprio: 'Desconto próprio', campanha_marketplace: 'Campanha do Mercado Livre',
  campanha_vendedor: 'Campanha do vendedor', financiada_marketplace: 'Benefício pago pelo Mercado Livre',
  compartilhado: 'Desconto compartilhado (loja + ML)', outra: 'Outra promoção'
}

// Devolve: situacao (a promoção ATIVA mais relevante ou 'sem_promocao'), ativas[], candidatas[] (campanhas em que o ML
// convidou o anúncio), teve_encerrada (alguma oferta encerrada/inativa), e o resumo para a tela.
function classificarPromocoes(resposta) {
  const lista = Array.isArray(resposta) ? resposta : (resposta && Array.isArray(resposta.results) ? resposta.results : [])
  const ativas = [], candidatas = []
  let teveEncerrada = false
  for (const p of lista) {
    if (!p || typeof p !== 'object') continue
    const st = String(p.status || '').toLowerCase()
    const base = { id: p.id || null, nome: p.name || null, tipo_ml: String(p.type || '').toUpperCase(), tipo: tipoDaPromocao(p), status: st,
      preco: num(p.price), preco_original: num(p.original_price), inicio: p.start_date || null, fim: p.finish_date || p.end_date || null,
      prazo_adesao: p.deadline_date || null, oferta_id: p.offer_id || p.ref_id || null, ...participacao(p),
      preco_min: num(p.min_discounted_price), preco_max: num(p.max_discounted_price), preco_sugerido: num(p.suggested_discounted_price),
      // Oferta Relâmpago: faixa de unidades que o ML aceita reservar (informativo na consulta; obrigatório na adesão)
      estoque_min: p.stock && typeof p.stock === 'object' ? num(p.stock.min) : null, estoque_max: p.stock && typeof p.stock === 'object' ? num(p.stock.max) : null }
    if (st === 'candidate') candidatas.push(base)
    else if (ATIVOS.includes(st)) ativas.push(base)
    else if (ENCERRADOS.includes(st)) teveEncerrada = true
  }
  // prioridade da situação: o que mais afeta o preço que o comprador vê
  const ordem = ['financiada_marketplace', 'compartilhado', 'campanha_marketplace', 'campanha_vendedor', 'desconto_proprio', 'outra']
  ativas.sort((a, b) => ordem.indexOf(a.tipo) - ordem.indexOf(b.tipo))
  const situacao = ativas.length ? ativas[0].tipo : 'sem_promocao'
  return { situacao, rotulo: ROTULO[situacao], ativas, candidatas, teve_encerrada: teveEncerrada }
}

// Elegibilidade conhecida ANTES do envio. O Mercado Livre só confirma o desconto próprio quando recebe o pedido
// (ex.: "preço não crível"); por isso a tela diz "elegível" e a confirmação final é a resposta da API no envio.
function elegibilidade(item, cls) {
  if (!item || item.status_ml !== 'active') return { elegivel: false, motivo: `anúncio ${item && item.status_ml ? item.status_ml : 'sem status'} no Mercado Livre` }
  // Já em campanha/benefício do marketplace (ou do vendedor) = conflito com o desconto próprio, MESMO que o ML tenha
  // convidado o anúncio para outra campanha. (Antes, um convite tornava o anúncio "elegível" — era o defeito.)
  const conflito = cls.ativas.find((a) => a.tipo !== 'desconto_proprio')
  if (conflito) return { elegivel: false, motivo: `já está em ${ROTULO[conflito.tipo] || 'outra promoção'}` }
  // Desconto próprio JÁ ATIVO: o Mercado Livre aceita só um desconto próprio por anúncio e recusa o segundo com
  // "No candidates found for item" (visto no envio de 16/12/2026: 61 recusas). Antes este caso passava como elegível.
  if (cls.ativas.some((a) => a.tipo === 'desconto_proprio')) return { elegivel: false, motivo: MOTIVO_DESCONTO_PROPRIO_ATIVO }
  return { elegivel: true, motivo: null }
}

module.exports = { classificarPromocoes, elegibilidade, tipoDaPromocao, ROTULO, MOTIVO_DESCONTO_PROPRIO_ATIVO }
