// Estoque Central — chamadas às plataformas (Mercado Livre e Shopee).
//
// Só usa endpoints e campos que o TMP10 JÁ usa hoje (server.js), sem inventar contrato:
//   Mercado Livre: GET /items/bulk?ids=<até 20>  (campo available_quantity). 09/12/2026: o multiget antigo GET /items?ids=
//                  foi DESCONTINUADO pelo ML (HTTP 403 "ResourceDeprecated — client no longer allowed to consume this
//                  resource"; doc "Itens e buscas": migrar para /items/bulk?ids= até 25/10/2026). Formato novo de cada
//                  elemento: { id, status_code, body } (o antigo era { code, body }); não encontrado: { id, status_code, error }.
//                  PUT /items/{id} com { available_quantity }  (era o envio de pushEstoqueParaML)
//   Shopee:        GET /api/v2/product/get_item_base_info   (stock_info_v2.summary_info.total_available_stock — usado na importação)
//                  GET /api/v2/product/get_model_list       (model[].stock_info_v2.summary_info.total_available_stock — idem)
//                  POST /api/v2/product/update_stock        (mesmo corpo de pushEstoqueParaShopee)
//                  GET /api/v2/product/get_item_promotion   (só no DIAGNÓSTICO; item_id_list) — novo, ver abaixo
//
// Documentação da Shopee (texto da doc oficial reproduzido no SDK @congminh1254/shopee-sdk 2.9.0, gerado a partir dela):
//   • update_stock: "Whenever there is a promotion ongoing or upcoming, the total stock must be larger than or equal to
//     real-time reserved_stock promotion stock (Please check v2.get_item_promotion API for more details)".
//   • get_model_list / get_item_base_info: stock_info_v2.summary_info.total_reserved_stock = "Stock reserved for promotion";
//     summary_info.total_available_stock = "Stock can be sold currently"; seller_stock[] = {location_id, stock, if_saleable}.
//   • get_item_promotion: success_list[].promotion[] = {promotion_type, promotion_id, model_id, start_time, end_time,
//     promotion_staging (ongoing/upcoming), promotion_stock_info_v2 (reserva da promoção)}; failure_list[] = {item_id, failed_reason}.
//
// PRECISA CONFIRMAR (marcado no código onde é usado):
//   • ML: campo "variations" do anúncio — usado SÓ para BLOQUEAR o envio em anúncio com variação (nunca para enviar).
//   • Shopee: "response.failure_list" do update_stock — se vier preenchido, o envio é tratado como erro.
//   • Shopee: total_available_stock é o número certo para comparar com o estoque enviado (seller_stock)?

const ML_API = 'https://api.mercadolibre.com'

// ── Consulta múltipla de anúncios do ML (substituto oficial do multiget descontinuado) ─────────────────────────────
// Sem o parâmetro attributes (com ele o ML muda o formato da resposta). No máximo 20 IDs por chamada (mesmo lote de antes).
const urlItensML = (ids) => `${ML_API}/items/bulk?ids=${ids.map((i) => encodeURIComponent(String(i))).join(',')}`
// Normaliza a resposta: [{ id, codigo, corpo }]. Aceita o formato novo ({ id, status_code, body }) e, por segurança, o
// antigo ({ code, body }) — o código decide pelo status de CADA elemento; elemento sem corpo/ID nunca vira anúncio.
function entradasItensML(data) {
  return (Array.isArray(data) ? data : []).map((e) => {
    const corpo = e && e.body && typeof e.body === 'object' ? e.body : null
    const st = e ? (e.status_code !== undefined && e.status_code !== null ? e.status_code : e.code) : null
    const id = e && e.id !== undefined && e.id !== null ? String(e.id) : (corpo && corpo.id ? String(corpo.id) : null)
    return { id, codigo: st === undefined || st === null ? null : Number(st), corpo, erro: corpo ? null : (e && (e.error || e.message)) || null }
  })
}
// 403 do PolicyAgent do ML ("At least one policy returned UNAUTHORIZED"). Doc "Permissões funcionais": o app não tem a
// permissão funcional/escopo para o recurso (ex.: "Publicação e sincronização" ou leitura e escrita), ou o token é inválido.
// O TMP10 NÃO contorna: renova o token UMA vez (token inválido é causa documentada); se continuar, erro PERMANENTE e claro.
const recusaPoliticaML = (corpo) => !!corpo && typeof corpo === 'object' && (corpo.code === 'PA_UNAUTHORIZED_RESULT_FROM_POLICIES' || corpo.blocked_by === 'PolicyAgent')
const endpointDescontinuado = (corpo) => /deprecat/i.test(typeof corpo === 'string' ? corpo : JSON.stringify(corpo || {}))

class ErroPlataforma extends Error {
  // tipo: 'temporario' (tenta de novo depois) | 'permanente' (precisa de atenção) | 'token' (renovar e tentar 1 vez)
  //       | 'reserva' (Shopee: estoque reservado maior que o número enviado — não adianta repetir)
  // categoria (para diagnóstico; não muda a regra de nova tentativa): 'comunicacao' (rede/tempo/429/5xx) | 'autenticacao'
  //   (token/permissão) | 'negocio' (a plataforma respondeu e recusou) | 'reserva_promocao' (Shopee: estoque reservado para promoção)
  // dados: o corpo da resposta da plataforma (objeto), quando houver — sem credenciais (a Shopee não devolve token no corpo)
  constructor(mensagem, { tipo = 'permanente', http = null, resposta = null, requisicao = null, reserva = null, categoria = null, dados = null } = {}) {
    super(mensagem); this.tipo = tipo; this.http = http; this.resposta = resposta; this.requisicao = requisicao; this.reserva = reserva; this.dados = dados
    this.categoria = categoria || ({ temporario: 'comunicacao', token: 'autenticacao', reserva: 'reserva_promocao' })[tipo] || 'negocio'
  }
}

// Recusa da Shopee por ESTOQUE RESERVADO. Texto exato devolvido em produção (08/10 e 09/10/2026):
//   "Stock should be larger than 13 (reserve stock number) for model 01 UN BRANCO"
// Só reconhece esse formato; qualquer outro texto continua como recusa comum ('permanente').
const reservaDoTexto = (texto) => {
  const m = /larger than\s+(\d+)\s*\(reserve stock number\)/i.exec(String(texto || ''))
  return m ? Number(m[1]) : null
}

const resumir = (x, max = 1000) => { try { return (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, max) } catch { return String(x).slice(0, max) } }
// Motivos que a Shopee devolve em response.failure_list (um por variação). Mostra os campos que vierem, sem supor nomes.
const motivosFalha = (lista) => (Array.isArray(lista) ? lista : []).map((f) => {
  if (!f || typeof f !== 'object') return String(f)
  const motivo = f.failed_reason || f.fail_reason || f.reason || f.message
  return `${f.model_id !== undefined ? 'variação ' + f.model_id + ': ' : ''}${motivo || JSON.stringify(f)}`
}).join(' | ')

// Erro do axios → tipo. Sem resposta (rede/tempo) ou 429/5xx = temporário; 401 = token; resto = permanente.
// categoria: sem resposta/429/5xx = comunicação; 401/403 = autenticação; outro HTTP de erro = negócio.
function classificarErroHttp(e, contexto) {
  const st = e && e.response ? e.response.status : null
  const corpo = e && e.response ? e.response.data : null
  const msg = `${contexto}: ${st ? 'HTTP ' + st : (e && e.code) || 'sem resposta'}${corpo ? ' ' + resumir(corpo) : (e && e.message ? ' ' + e.message : '')}`
  const dados = corpo && typeof corpo === 'object' ? corpo : null
  if (!st) return new ErroPlataforma(msg, { tipo: 'temporario', http: null, resposta: resumir(e && e.message), categoria: 'comunicacao' })
  if (st === 401) return new ErroPlataforma(msg, { tipo: 'token', http: st, resposta: resumir(corpo), categoria: 'autenticacao', dados })
  if (st === 403 && recusaPoliticaML(corpo)) return new ErroPlataforma(`MERCADO LIVRE RECUSOU POR AUTORIZAÇÃO/POLÍTICA (PA_UNAUTHORIZED_RESULT_FROM_POLICIES) — ${msg}`, { tipo: 'token', http: st, resposta: resumir(corpo), categoria: 'autorizacao_ml', dados })
  // 403 "ResourceDeprecated": o ENDPOINT foi descontinuado pelo ML (não é token nem permissão). Permanente: não repete sozinho.
  if (st === 403 && endpointDescontinuado(corpo)) return new ErroPlataforma(`ENDPOINT DESCONTINUADO PELO MERCADO LIVRE — ${msg}`, { tipo: 'permanente', http: st, resposta: resumir(corpo), categoria: 'endpoint_descontinuado', dados })
  if (st === 429 || st >= 500) return new ErroPlataforma(msg, { tipo: 'temporario', http: st, resposta: resumir(corpo), categoria: 'comunicacao', dados })
  return new ErroPlataforma(msg, { tipo: 'permanente', http: st, resposta: resumir(corpo), categoria: st === 403 ? 'autenticacao' : 'negocio', dados })
}

// SKU que o anúncio do ML declara — mesma regra da importação de produtos (server.js): SELLER_SKU → seller_custom_field
const skuDeclaradoML = (corpo) => {
  const attr = Array.isArray(corpo && corpo.attributes) ? corpo.attributes.find((a) => a && a.id === 'SELLER_SKU') : null
  const v = (attr && attr.value_name) || (corpo && corpo.seller_custom_field) || null
  return v ? String(v).trim() : null
}

// variações do anúncio no formato do TMP10 (id, quantidade, inventory_id, SKU da variação, nome "Cor | Tamanho")
const variacoesML = (corpo) => Array.isArray(corpo && corpo.variations) ? corpo.variations.map((v) => ({ id: v && v.id !== undefined && v.id !== null ? String(v.id) : null,
  quantidade: v && Number.isFinite(Number(v.available_quantity)) && v.available_quantity !== null ? Number(v.available_quantity) : null,
  inventory_id: v && v.inventory_id ? String(v.inventory_id) : null, sku: skuDeclaradoML(v),
  nome: v && Array.isArray(v.attribute_combinations) ? v.attribute_combinations.map((x) => x && x.value_name).filter(Boolean).join(' | ') || null : null })) : []

function criarMercadoLivre({ axios, getToken, refreshToken, timeout = 8000, agora = () => Date.now() }) {
  // conta cuja recusa por política CONTINUOU depois de renovar o token: nos próximos 10 min não renova de novo (falha direto)
  const politicaRecusada = new Map()
  const chaveConta = (c) => String((c && (c.ml_user_id || c.nickname)) || '')
  // Executa com o token da conta; se o ML responder 401 (ou 403 do PolicyAgent), renova o token UMA vez e tenta de novo.
  async function comToken(conta, fn, contexto) {
    let token = await getToken(conta)
    if (!token) throw new ErroPlataforma(`${contexto}: conta ${conta.nickname} sem token`, { tipo: 'permanente' })
    try {
      return await fn(token)
    } catch (e) {
      const erro = e instanceof ErroPlataforma ? e : classificarErroHttp(e, contexto)
      if (erro.tipo !== 'token') throw erro
      if (erro.categoria === 'autorizacao_ml' && agora() - (politicaRecusada.get(chaveConta(conta)) || 0) < 10 * 60 * 1000) { erro.tipo = 'permanente'; throw erro }
      token = await refreshToken(conta)
      if (token) conta.access_token = token // as próximas chamadas deste envio já usam o token novo
      try { return await fn(token) } catch (e2) {
        const erro2 = e2 instanceof ErroPlataforma ? e2 : classificarErroHttp(e2, contexto)
        if (erro2.tipo === 'token' && erro2.categoria === 'autorizacao_ml') { erro2.tipo = 'permanente'; politicaRecusada.set(chaveConta(conta), agora()) }
        else if (erro2.tipo === 'token') erro2.tipo = 'temporario'
        throw erro2
      }
    }
  }

  // Lê até 20 anúncios: Map(id → { quantidade, variacoes, codigo })
  async function lerAnuncios(conta, ids) {
    if (!ids.length) return new Map()
    if (ids.length > 20) throw new Error('lerAnuncios: no máximo 20 por vez')
    return comToken(conta, async (token) => {
      const { data } = await axios.get(urlItensML(ids), { headers: { Authorization: `Bearer ${token}` }, timeout })
      const mapa = new Map(); const recusas = []
      for (const entrada of entradasItensML(data)) {
        const corpo = entrada.corpo
        const id = corpo && corpo.id ? String(corpo.id) : null
        if (entrada.codigo !== 200 || !id || (entrada.id && entrada.id !== id)) { recusas.push(`${entrada.codigo}: ${resumir(corpo || entrada.erro)}`); continue }
        mapa.set(id, {
          quantidade: Number.isFinite(Number(corpo.available_quantity)) && corpo.available_quantity !== null ? Number(corpo.available_quantity) : null,
          // PRECISA CONFIRMAR: "variations" — só usado para BLOQUEAR envio em anúncio com variação
          variacoes: Array.isArray(corpo.variations) ? corpo.variations.length : 0,
          codigo: 200,
          // título e SKU declarado no anúncio: MESMOS campos que a importação de produtos do server.js já usa
          // (title; atributo SELLER_SKU → seller_custom_field). Só leitura/diagnóstico.
          titulo: corpo.title ?? null,
          sku_declarado: skuDeclaradoML(corpo),
          // imagem do anúncio (campos do recurso /items: secure_thumbnail / thumbnail) — só para exibir na tela de agrupamento
          imagem: corpo.secure_thumbnail || corpo.thumbnail || null,
          // inventory_id: identificador do estoque Full do anúncio (doc oficial ML "Envios Fulfillment": GET /items/{id} → inventory_id;
          // anúncio com variações tem um inventory_id por variação). Só LEITURA: usado para separar o Full e para NUNCA enviar a ele.
          inventory_id: corpo.inventory_id ? String(corpo.inventory_id) : null,
          // logística ATUAL do anúncio (recurso /items: shipping.logistic_type — 'fulfillment' = Full). Só LEITURA: usada na
          // prévia do agrupamento para reconhecer o anúncio que SAIU do Full mas manteve o inventory_id antigo (2026-11-16).
          logistica: corpo.shipping && corpo.shipping.logistic_type ? String(corpo.shipping.logistic_type).toLowerCase() : null,
          // user_product_id (modelo "user products" do ML): identifica o estoque POR ORIGEM do anúncio (2026-11-26, só leitura)
          user_product_id: corpo.user_product_id ? String(corpo.user_product_id) : null,
          // 11/12/2026 — variações (doc "Variações": variations[].id, available_quantity, inventory_id; SKU da variação no atributo
          // SELLER_SKU dela ou em seller_custom_field). Usado no envio do ZERO para todas as variações e no anúncio de variação única.
          variacoes_detalhe: variacoesML(corpo)
        })
      }
      // anúncio que o ML não devolveu para esta conta (de outra conta, apagado, sem permissão)
      for (const id of ids) if (!mapa.has(String(id))) mapa.set(String(id), { erro: `ML não devolveu o anúncio ${id} para a conta ${conta.nickname}${recusas.length ? ' (' + recusas.join(' | ').slice(0, 400) + ')' : ''}` })
      return mapa
    }, `ML GET /items/bulk (${conta.nickname})`)
  }

  // 11/12/2026 — UM anúncio com os atributos de CADA variação (SÓ LEITURA). Doc "Variações": para ver os atributos dentro de cada
  // variação (onde fica o SELLER_SKU dela) a consulta precisa de include_attributes=all. Usado para ligar cada variação ao seu
  // produto e para conferir o SKU da variação antes de enviar.
  async function lerVariacoes(conta, itemId) {
    return comToken(conta, async (token) => {
      const { data } = await axios.get(`${ML_API}/items/${encodeURIComponent(itemId)}?include_attributes=all`, { headers: { Authorization: `Bearer ${token}` }, timeout })
      if (!data || String(data.id) !== String(itemId)) throw new ErroPlataforma(`ML GET /items/${itemId}: resposta sem o anúncio pedido`, { tipo: 'permanente', categoria: 'negocio', dados: data })
      return { id: String(data.id), titulo: data.title ?? null, status: data.status ?? null, sku_declarado: skuDeclaradoML(data),
        quantidade: Number.isFinite(Number(data.available_quantity)) && data.available_quantity !== null ? Number(data.available_quantity) : null,
        logistica: data.shipping && data.shipping.logistic_type ? String(data.shipping.logistic_type).toLowerCase() : null,
        inventory_id: data.inventory_id ? String(data.inventory_id) : null, imagem: data.secure_thumbnail || data.thumbnail || null,
        variacoes: Array.isArray(data.variations) ? data.variations.length : 0, variacoes_detalhe: variacoesML(data) }
    }, `ML GET /items/${itemId} (${conta.nickname})`)
  }

  // Envia o número absoluto para um anúncio SEM variação (contrato já usado pelo TMP10)
  async function enviar(conta, itemId, quantidade) {
    return comToken(conta, async (token) => {
      const r = await axios.put(`${ML_API}/items/${encodeURIComponent(itemId)}`, { available_quantity: quantidade },
        { headers: { Authorization: `Bearer ${token}` }, timeout })
      return { http: r && r.status ? r.status : 200 }
    }, `ML PUT /items/${itemId} (${conta.nickname})`)
  }

  // 11/12/2026 — estoque de anúncio COM VARIAÇÕES (doc "Variações": PUT /items/{id} com "variations", cada uma com o seu id e o
  // available_quantity novo). Vai SEMPRE a lista completa das variações lidas agora: a que não muda vai só com o id (nunca
  // é omitida — assim nenhuma variação some). Só id + available_quantity: preço, atributos e fotos NÃO são enviados.
  async function enviarVariacoes(conta, itemId, variacoes) {
    const corpo = { variations: variacoes.map((v) => (v.available_quantity === undefined ? { id: Number(v.id) || v.id } : { id: Number(v.id) || v.id, available_quantity: v.available_quantity })) }
    return comToken(conta, async (token) => {
      const r = await axios.put(`${ML_API}/items/${encodeURIComponent(itemId)}`, corpo, { headers: { Authorization: `Bearer ${token}` }, timeout })
      return { http: r && r.status ? r.status : 200, corpo }
    }, `ML PUT /items/${itemId} variações (${conta.nickname})`)
  }

  // Pedidos do vendedor por status, desde uma data (SÓ LEITURA). Mesma URL e parâmetros do syncMLOrders (server.js):
  //   /orders/search?seller=…&order.status=…&order.date_created.from=…&sort=date_desc&limit=50&offset=…
  // Devolve [{ id, status, criado, itens: [{ anuncio, sku, qtd }] }]. Acima de maxPaginas, recusa (não dá para conferir tudo).
  async function buscarPedidos(conta, status, desde, { maxPaginas = 200 } = {}) {
    const dataStr = new Date(desde).toISOString().slice(0, 19) + '.000-00:00'
    return comToken(conta, async (token) => {
      const pedidos = []
      for (let pagina = 0, offset = 0; ; pagina++, offset += 50) {
        if (pagina >= maxPaginas) throw new ErroPlataforma(`ML pedidos ${status} (${conta.nickname}): mais de ${maxPaginas * 50} pedidos em 30 dias — não foi possível conferir todos`, { tipo: 'permanente', categoria: 'negocio' })
        const { data } = await axios.get(`${ML_API}/orders/search?seller=${encodeURIComponent(conta.ml_user_id)}&order.status=${encodeURIComponent(status)}&order.date_created.from=${encodeURIComponent(dataStr)}&sort=date_desc&limit=50&offset=${offset}`,
          { headers: { Authorization: `Bearer ${token}` }, timeout })
        const resultados = (data && Array.isArray(data.results)) ? data.results : []
        const total = data && data.paging && Number.isFinite(Number(data.paging.total)) ? Number(data.paging.total) : 0
        for (const o of resultados) {
          pedidos.push({ id: String(o.id), status: o.status || status, criado: o.date_created || null,
            // tipo de envio — MESMOS campos que o server.js usa (detectOrderType): tags 'meli_fulfillment', shipping.logistic_type, shipping.id
            tags: Array.isArray(o.tags) ? o.tags.map(String) : [], logistica: o.shipping && o.shipping.logistic_type ? String(o.shipping.logistic_type).toLowerCase() : null,
            envio_id: o.shipping && o.shipping.id ? String(o.shipping.id) : null,
            itens: (o.order_items || []).map((it) => ({ anuncio: it && it.item && it.item.id ? String(it.item.id) : null,
              sku: it && it.item && it.item.seller_sku ? String(it.item.seller_sku).trim() : null, qtd: Number(it && it.quantity) || 1 })) })
        }
        if (!resultados.length || offset + 50 >= total) break
      }
      return pedidos
    }, `ML GET /orders/search ${status} (${conta.nickname})`)
  }

  // Um pedido (SÓ LEITURA) — mesmo endpoint do webhook orders_v2 do server.js: GET /orders/{id}
  async function lerPedido(conta, id) {
    return comToken(conta, async (token) => {
      const { data } = await axios.get(`${ML_API}/orders/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` }, timeout })
      return { id: String(id), status: data && data.status ? String(data.status) : null }
    }, `ML GET /orders/${id} (${conta.nickname})`)
  }

  // Envio de um pedido (SÓ LEITURA) — mesmo endpoint e mesma regra do server.js (isFulfillment): GET /shipments/{id};
  // Full = logistic_type 'fulfillment' ou tag 'meli_fulfillment'
  async function lerEnvio(conta, id) {
    return comToken(conta, async (token) => {
      const { data } = await axios.get(`${ML_API}/shipments/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` }, timeout })
      const logistica = data && data.logistic_type ? String(data.logistic_type).toLowerCase() : null
      const tags = data && Array.isArray(data.tags) ? data.tags.map(String) : []
      return { id: String(id), logistica, tags, full: logistica === 'fulfillment' || tags.includes('meli_fulfillment') }
    }, `ML GET /shipments/${id} (${conta.nickname})`)
  }

  // Saldo FULL de um anúncio (SÓ LEITURA). Doc oficial ML "Envios Fulfillment" (developers.mercadolibre — fulfillment):
  //   GET /inventories/{inventory_id}/stock/fulfillment → { inventory_id, total, available_quantity, not_available_quantity,
  //   not_available_detail: [{ status, quantity }], external_references: [{ type: 'item', id, variation_id }] }
  //   Erros documentados: 400, 401, 403, 404 (seller_product_not_found), 429, 500.
  // Número ausente/ inválido na resposta → ERRO (nunca vira zero). Não existe envio de estoque Full por API (a doc só permite consultar).
  async function lerEstoqueFull(conta, inventoryId) {
    if (!inventoryId) throw new ErroPlataforma('lerEstoqueFull: inventory_id vazio', { tipo: 'permanente' })
    return comToken(conta, async (token) => {
      const { data } = await axios.get(`${ML_API}/inventories/${encodeURIComponent(inventoryId)}/stock/fulfillment`, { headers: { Authorization: `Bearer ${token}` }, timeout })
      const n = (v) => (v === null || v === undefined || v === '' || !Number.isInteger(Number(v)) || Number(v) < 0 ? null : Number(v))
      const r = { inventory_id: data && data.inventory_id ? String(data.inventory_id) : String(inventoryId),
        disponivel: n(data && data.available_quantity), nao_disponivel: n(data && data.not_available_quantity), total: n(data && data.total),
        detalhe: data && Array.isArray(data.not_available_detail) ? data.not_available_detail : null,
        referencias: data && Array.isArray(data.external_references) ? data.external_references : null }
      if (r.disponivel === null || r.total === null) throw new ErroPlataforma(`ML /inventories/${inventoryId}/stock/fulfillment sem available_quantity/total válidos: ${resumir(data, 300)}`, { tipo: 'permanente', categoria: 'negocio', dados: data })
      return r
    }, `ML GET /inventories/${inventoryId}/stock/fulfillment (${conta.nickname})`)
  }

  // Estoque POR ORIGEM de um "user product" (SÓ LEITURA) — usado quando o ML responde 403 ResourceDeprecated na consulta
  // antiga do Full. GET /user-products/{id}/stock → { locations: [{ type, quantity }] } (type 'meli_facility' = armazém do ML
  // = Full; 'selling_address' / 'seller_warehouse' = depósito do vendedor). PRECISA CONFIRMAR com a documentação oficial do ML:
  // se a resposta não vier EXATAMENTE nesse formato, é erro de consulta (nunca vira Full nem zero por suposição).
  async function lerEstoqueUserProduct(conta, userProductId) {
    if (!userProductId) throw new ErroPlataforma('lerEstoqueUserProduct: user_product_id vazio', { tipo: 'permanente' })
    return comToken(conta, async (token) => {
      const { data } = await axios.get(`${ML_API}/user-products/${encodeURIComponent(userProductId)}/stock`, { headers: { Authorization: `Bearer ${token}` }, timeout })
      const locs = data && Array.isArray(data.locations) ? data.locations : null
      if (!locs || !locs.every((l) => l && typeof l.type === 'string' && Number.isInteger(Number(l.quantity)) && Number(l.quantity) >= 0))
        throw new ErroPlataforma(`ML /user-products/${userProductId}/stock em formato inesperado: ${resumir(data, 300)}`, { tipo: 'permanente', categoria: 'negocio', dados: data })
      return { user_product_id: String(userProductId), locais: locs.map((l) => ({ tipo: String(l.type), quantidade: Number(l.quantity) })) }
    }, `ML GET /user-products/${userProductId}/stock (${conta.nickname})`)
  }

  return { lerAnuncios, lerVariacoes, enviar, enviarVariacoes, buscarPedidos, lerPedido, lerEnvio, lerEstoqueFull, lerEstoqueUserProduct }
}

// appDaConta (opcional): (conta) → { host, partnerId, assinar } do APLICATIVO que autorizou aquela loja (src/shopee/apps.js).
// Sem ele (testes antigos), vale o app único (host/partnerId/assinar) — exatamente como antes.
function criarShopee({ axios, host, partnerId, assinar, getToken, refreshToken, timeout = 10000, appDaConta = null }) {
  const appDe = (conta) => (appDaConta && conta ? appDaConta(conta) : { host, partnerId, assinar })
  // sandbox: da loja informada; sem loja, o app principal (como antes)
  const ehSandbox = (conta) => { let h = host; try { if (conta && appDaConta) h = appDaConta(conta).host } catch (e) { h = host } return /test-stable/i.test(String(h || '')) }
  const shopIdDe = (conta) => Number(conta.ml_user_id)

  async function chamar(conta, metodo, path, { params = {}, corpo = null } = {}, contexto) {
    const tentar = async (token) => {
      let app
      try { app = appDe(conta) } catch (e) { throw new ErroPlataforma(`${contexto}: ${e.message}`, { tipo: 'permanente', categoria: 'autenticacao' }) }
      const shopId = shopIdDe(conta)
      const timestamp = Math.floor(Date.now() / 1000)
      const sign = app.assinar(path, timestamp, token, shopId)
      const base = { partner_id: Number(app.partnerId), timestamp, sign, shop_id: shopId, access_token: token }
      let r
      try {
        r = metodo === 'get'
          ? await axios.get(`${app.host}${path}`, { params: { ...base, ...params }, timeout })
          : await axios.post(`${app.host}${path}`, { partner_id: Number(app.partnerId), shop_id: shopId, timestamp, access_token: token, ...corpo }, { params: base, timeout })
      } catch (e) { throw classificarErroHttp(e, contexto) }
      const data = r && r.data
      if (data && data.error) {
        // a Shopee responde HTTP 200 com "error" preenchido (mesma checagem que o TMP10 já faz nos pedidos).
        // Quando o erro diz "check failure_list", o motivo real vem em response.failure_list: ele entra na mensagem.
        const motivos = motivosFalha(data.response && data.response.failure_list)
        const texto = `${contexto}: ${data.error}${data.message ? ' — ' + data.message : ''}${motivos ? ' · motivo da Shopee: ' + motivos : ''}`
        const ehToken = /token|auth/i.test(String(data.error)) // PRECISA CONFIRMAR os códigos exatos de token vencido
        const reserva = reservaDoTexto(motivos) ?? reservaDoTexto(data.message)
        // requisição SEM credenciais (sem access_token, sign, partner_id) — para o diagnóstico
        const requisicao = { metodo: metodo.toUpperCase(), path, shop_id: shopId, ...(metodo === 'get' ? params : corpo) }
        // HTTP 200 NÃO é sucesso: "error" preenchido no corpo é erro de NEGÓCIO (ou de token / reserva de promoção)
        throw new ErroPlataforma(texto, { tipo: reserva !== null ? 'reserva' : (ehToken ? 'token' : 'permanente'), http: r.status || 200, resposta: resumir(data, 4000), requisicao, reserva, dados: data,
          categoria: reserva !== null ? 'reserva_promocao' : (ehToken ? 'autenticacao' : 'negocio') })
      }
      return data
    }
    let token = await getToken(conta)
    if (!token) throw new ErroPlataforma(`${contexto}: loja ${conta.nickname} sem token`, { tipo: 'permanente' })
    try { return await tentar(token) } catch (e) {
      if (!(e instanceof ErroPlataforma) || e.tipo !== 'token') throw e
      token = await refreshToken(conta)
      if (token) conta.access_token = token
      try { return await tentar(token) } catch (e2) { if (e2.tipo === 'token') e2.tipo = 'temporario'; throw e2 } // categoria continua 'autenticacao'
    }
  }

  // "Stock reserved for promotion" (doc da Shopee). null quando não vier — aí NADA é decidido por ele.
  const reservaDe = (x) => {
    const v = x && x.stock_info_v2 && x.stock_info_v2.summary_info ? x.stock_info_v2.summary_info.total_reserved_stock : null
    return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null
  }
  // Estoque no ARMAZÉM DA SHOPEE (FBS): soma de stock_info_v2.shopee_stock[].stock (doc). null quando a Shopee não informa.
  const fbsDe = (x) => {
    const l = x && x.stock_info_v2 && Array.isArray(x.stock_info_v2.shopee_stock) ? x.stock_info_v2.shopee_stock : null
    return l ? l.reduce((t, s) => t + (Number(s && s.stock) || 0), 0) : null
  }
  const estoqueDe = (x) => {
    const v = x && x.stock_info_v2 && x.stock_info_v2.summary_info ? x.stock_info_v2.summary_info.total_available_stock : null
    return Number.isFinite(Number(v)) && v !== null ? Number(v) : null
  }

  // Itens sem variação, até 20: Map(item_id → { quantidade })
  async function lerItens(conta, itemIds) {
    if (!itemIds.length) return new Map()
    if (itemIds.length > 20) throw new Error('lerItens: no máximo 20 por vez')
    const data = await chamar(conta, 'get', '/api/v2/product/get_item_base_info', { params: { item_id_list: itemIds.join(',') } }, `Shopee get_item_base_info (${conta.nickname})`)
    const mapa = new Map()
    // PRECISA CONFIRMAR: "has_model" — usado SÓ para bloquear envio sem model_id a item que tem variações
    // "bruto" = o objeto como a Shopee devolveu (só para a consulta de diagnóstico; não entra em nenhuma decisão)
    for (const item of ((data && data.response && data.response.item_list) || [])) mapa.set(String(item.item_id), { quantidade: estoqueDe(item), reservada: reservaDe(item), fbs: fbsDe(item), tem_variacao: item.has_model === true, bruto: item })
    return mapa
  }

  // Variações de um item: Map(model_id → { quantidade })
  async function lerModelos(conta, itemId) {
    const data = await chamar(conta, 'get', '/api/v2/product/get_model_list', { params: { item_id: Number(itemId) } }, `Shopee get_model_list ${itemId} (${conta.nickname})`)
    const mapa = new Map()
    // nome/imagem da variação: tier_variation[i].option_list[tier_index[i]] (campos da doc) — só para exibir
    const tiers = (data && data.response && Array.isArray(data.response.tier_variation)) ? data.response.tier_variation : []
    for (const m of ((data && data.response && data.response.model) || [])) {
      const ops = Array.isArray(m.tier_index) ? m.tier_index.map((ix, i) => (tiers[i] && Array.isArray(tiers[i].option_list) ? tiers[i].option_list[ix] : null)) : []
      const nome = ops.filter((o) => o && o.option).map((o) => o.option).join(' / ') || null
      const comImagem = ops.find((o) => o && o.image && o.image.image_url)
      mapa.set(String(m.model_id), { quantidade: estoqueDe(m), reservada: reservaDe(m), fbs: fbsDe(m), bruto: m, nome, imagem: comImagem ? comImagem.image.image_url : null })
    }
    return mapa
  }

  // Envia o número absoluto: com model_id (variação) ou sem (produto simples) — mesmo corpo já usado pelo TMP10
  async function enviar(conta, itemId, modelId, quantidade) {
    const stock_list = modelId
      ? [{ model_id: Number(modelId), seller_stock: [{ stock: quantidade }] }]
      : [{ seller_stock: [{ stock: quantidade }] }]
    const data = await chamar(conta, 'post', '/api/v2/product/update_stock', { corpo: { item_id: Number(itemId), stock_list } }, `Shopee update_stock ${itemId}${modelId ? '/' + modelId : ''} (${conta.nickname})`)
    // PRECISA CONFIRMAR: "failure_list" — se a Shopee devolver falhas por variação, o envio NÃO é dado como certo
    const falhas = data && data.response && Array.isArray(data.response.failure_list) ? data.response.failure_list : []
    const reserva = falhas.length ? reservaDoTexto(motivosFalha(falhas)) : null
    if (falhas.length) throw new ErroPlataforma(`Shopee update_stock ${itemId}${modelId ? '/' + modelId : ''}: recusado · motivo da Shopee: ${motivosFalha(falhas)}`,
      { tipo: reserva !== null ? 'reserva' : 'permanente', reserva, http: 200, dados: data, categoria: reserva !== null ? 'reserva_promocao' : 'negocio', resposta: resumir(data, 4000), requisicao: { metodo: 'POST', path: '/api/v2/product/update_stock', shop_id: shopIdDe(conta), item_id: Number(itemId), stock_list } })
    return { http: 200, resposta: resumir(data), dados: data, requisicao: { metodo: 'POST', path: '/api/v2/product/update_stock', shop_id: shopIdDe(conta), item_id: Number(itemId), stock_list } }
  }

  // Promoções do item (SÓ LEITURA, usado no diagnóstico): Map(item_id → [promoção]); falhas = [{ item_id, failed_reason }].
  // A reserva da promoção vem em promotion_stock_info_v2 — lida nos dois formatos que aparecem na doc; o objeto vai inteiro no "bruto".
  async function lerPromocoes(conta, itemIds) {
    const data = await chamar(conta, 'get', '/api/v2/product/get_item_promotion', { params: { item_id_list: itemIds.join(',') } }, `Shopee get_item_promotion (${conta.nickname})`)
    const r = (data && data.response) || {}
    const mapa = new Map()
    for (const it of (r.success_list || [])) {
      mapa.set(String(it.item_id), (it.promotion || []).map((p) => {
        const v2 = p.promotion_stock_info_v2 || {}
        const res = v2.summary_info && v2.summary_info.total_reserved_stock !== undefined ? v2.summary_info.total_reserved_stock : v2.total_reserved_stock
        return { promotion_type: p.promotion_type ?? null, promotion_id: p.promotion_id ?? null, model_id: p.model_id !== undefined && p.model_id !== null ? String(p.model_id) : null,
          promotion_staging: p.promotion_staging ?? null, start_time: p.start_time ?? null, end_time: p.end_time ?? null,
          reserva: res !== undefined && res !== null && Number.isFinite(Number(res)) ? Number(res) : null, bruto: p }
      }))
    }
    return { mapa, falhas: r.failure_list || [] }
  }

  // Pedidos da loja criados desde uma data (SÓ LEITURA) — mesma chamada do syncShopeeOrders (server.js):
  //   GET /api/v2/order/get_order_list · time_range_field=create_time · janelas de até 15 dias · page_size 50 · cursor
  // Devolve [order_sn]. Acima de maxPaginas, recusa (não dá para conferir tudo).
  async function buscarPedidos(conta, desde, ate = Date.now(), { maxPaginas = 400 } = {}) {
    const sns = []; let paginas = 0
    const fim = Math.floor(ate / 1000)
    for (let ini = Math.floor(new Date(desde).getTime() / 1000); ini < fim; ini += 15 * 86400) {
      const to = Math.min(ini + 15 * 86400, fim)
      let cursor = ''
      for (;;) {
        if (++paginas > maxPaginas) throw new ErroPlataforma(`Shopee pedidos (${conta.nickname}): mais de ${maxPaginas * 50} pedidos no período — não foi possível conferir todos`, { tipo: 'permanente', categoria: 'negocio' })
        const data = await chamar(conta, 'get', '/api/v2/order/get_order_list', { params: { time_range_field: 'create_time', time_from: ini, time_to: to, page_size: 50, cursor } }, `Shopee get_order_list (${conta.nickname})`)
        const r = (data && data.response) || {}
        for (const o of (r.order_list || [])) if (o && o.order_sn) sns.push(String(o.order_sn))
        cursor = r.next_cursor || ''
        if (!(r.more === true && cursor)) break
      }
    }
    return [...new Set(sns)]
  }

  // Detalhe de até 50 pedidos (SÓ LEITURA) — mesma chamada do syncShopeeOrders: get_order_detail com item_list,
  // order_status e fulfillment_flag (subconjunto dos response_optional_fields que o server.js já pede).
  async function detalharPedidos(conta, sns) {
    if (!sns.length) return []
    if (sns.length > 50) throw new Error('detalharPedidos: no máximo 50 por vez')
    const data = await chamar(conta, 'get', '/api/v2/order/get_order_detail', { params: { order_sn_list: sns.join(','), response_optional_fields: 'item_list,order_status,fulfillment_flag,create_time' } }, `Shopee get_order_detail (${conta.nickname})`)
    return ((data && data.response && data.response.order_list) || []).map((o) => ({ sn: String(o.order_sn), status: o.order_status || null,
      fbs: o.fulfillment_flag === 'fulfilled_by_shopee', criado: o.create_time || null,
      // SKU do item: MESMA regra da importação de pedidos (model_sku || item_sku || item_id)
      itens: (o.item_list || []).map((i) => ({ item_id: String(i.item_id), sku: String(i.model_sku || i.item_sku || i.item_id).trim(), qtd: Number(i.model_quantity_purchased) || 1 })) }))
  }

  // Foto para a Shopee (multipart). A media_space/upload_image é assinada só com o aplicativo (sem loja e sem token).
  async function enviarImagem(conta, bytes, tipo = 'image/jpeg') {
    const path = '/api/v2/media_space/upload_image', app = appDe(conta), timestamp = Math.floor(Date.now() / 1000)
    const form = new FormData(); form.append('image', new Blob([bytes], { type: tipo }), tipo === 'image/png' ? 'foto.png' : 'foto.jpg')
    let r
    try { r = await axios.post(`${app.host}${path}`, form, { params: { partner_id: Number(app.partnerId), timestamp, sign: app.assinar(path, timestamp, '', '') }, timeout: 60000, maxBodyLength: 12 * 1024 * 1024 }) } catch (e) { throw classificarErroHttp(e, 'Shopee upload_image') }
    const d = (r && r.data) || {}, x = d.response || {}, info = x.image_info || (x.image_info_list && x.image_info_list[0] && x.image_info_list[0].image_info) || {}
    if (d.error || !info.image_id) throw new ErroPlataforma(`Shopee não aceitou a foto: ${d.message || d.error || 'sem código da imagem'}`, { tipo: 'permanente', categoria: 'negocio' })
    return { id: String(info.image_id), url: (info.image_url_list && info.image_url_list[0] && info.image_url_list[0].image_url) || info.image_url || null }
  }

  // chamar + enviarImagem: usados pela Central Shopee (src/shopee/central) — mesma assinatura, renovação de token e leitura de erro
  return { lerItens, lerModelos, enviar, lerPromocoes, ehSandbox, buscarPedidos, detalharPedidos, chamar, enviarImagem }
}

module.exports = { criarMercadoLivre, criarShopee, ErroPlataforma, classificarErroHttp, resumir, motivosFalha, reservaDoTexto, skuDeclaradoML, urlItensML, entradasItensML, recusaPoliticaML }
