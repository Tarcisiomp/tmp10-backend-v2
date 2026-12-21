// CENTRAL DE PROMOÇÕES — chamadas ao Mercado Livre, SÓ pelos recursos oficiais documentados:
//   GET  /users/{id}/items/search?search_type=scan[&scroll_id=]        anúncios da conta (mesmo uso da importação)
//   GET  /items/bulk?ids=                                              detalhes em lotes de 20 (helper já existente)
//   GET  /seller-promotions/items/{ITEM_ID}?app_version=v2             promoções e convites do anúncio
//   GET  /seller-promotions/users/{USER_ID}?app_version=v2             campanhas da conta
//   GET  /seller-promotions/promotions/{ID}/items?promotion_type=&status=&app_version=v2   itens de uma campanha
//   GET  /sites/MLB/listing_prices?price=&category_id=&listing_type_id=                 comissão e taxas num preço
//   GET  /users/{id}/shipping_options/free?item_id=                    custo do frete grátis para a loja
//   POST /seller-promotions/items/{ITEM_ID}?app_version=v2             desconto próprio (PRICE_DISCOUNT), adesão a campanha
//                                                                       ou Oferta Relâmpago (LIGHTNING: deal_price + stock)
//   DELETE /seller-promotions/items/{ITEM_ID}?promotion_type=&promotion_id=&offer_id=&app_version=v2   TIRAR o anúncio
//                                                                       de uma promoção (21/12/2026: promoções com prejuízo)
//
// O token vem do cofre pelo getToken JÁ EXISTENTE (injetado); ele nunca sai deste módulo nem vai para resposta ou log.
// Limites da API: concorrência limitada, pausa entre lotes, nova tentativa em 429/5xx com espera crescente.

const ML_API = 'https://api.mercadolibre.com'

function criarClienteML({ http, getToken, urlItensML, entradasItensML, esperar = (ms) => new Promise((r) => setTimeout(r, ms)), tentativas = 4, log = console.log }) {
  async function comToken(conta, fn) {
    const token = await getToken(conta)
    if (!token) throw Object.assign(new Error('Conta sem autorização válida no Mercado Livre. Reconecte a conta no TMP10.'), { status: 409, semToken: true })
    return fn({ Authorization: `Bearer ${token}` })
  }

  // Erro do ML → objeto seguro (sem cabeçalhos, sem token)
  function erroML(e) {
    const st = e && e.response ? e.response.status : null
    const d = e && e.response && e.response.data ? e.response.data : null
    const msg = d ? String(d.message || d.error || '').slice(0, 300) : String((e && e.message) || 'falha de rede').slice(0, 200)
    return Object.assign(new Error(msg || `erro ${st}`), { status: st, codigoML: d && (d.key || d.error || d.cause_id) ? String(d.key || d.error || d.cause_id) : null, respostaML: d })
  }

  async function chamar(conta, metodo, caminho, corpo) {
    let ultima
    for (let i = 0; i < tentativas; i++) {
      try {
        return await comToken(conta, async (headers) => {
          const url = caminho.startsWith('http') ? caminho : ML_API + caminho
          const r = metodo === 'POST' ? await http.post(url, corpo, { headers, timeout: 15000 })
            : metodo === 'DELETE' ? await http.delete(url, { headers, timeout: 15000 })
              : await http.get(url, { headers, timeout: 15000 })
          return r.data
        })
      } catch (e) {
        if (e && e.semToken) throw e
        ultima = erroML(e)
        // 409 em CONSULTA (GET): recusa passageira do ML quando chegam muitas consultas juntas (visto em 17/12/2026 nas
        // rodadas das 3 contas ao mesmo tempo: 11 anúncios com 409 numa rodada, 1 na seguinte) → tenta de novo com espera.
        const repetir = ultima.status === 429 || (ultima.status >= 500 && ultima.status < 600) || ultima.status === null || (ultima.status === 409 && metodo === 'GET')
        // POST só é repetido em 429 (o ML recusou antes de processar). Em 5xx/rede o resultado é incerto: quem chama
        // confere o estado real do anúncio antes de enviar de novo (evita promoção duplicada).
        if (!repetir || (metodo !== 'GET' && ultima.status !== 429) || i === tentativas - 1) throw ultima
        await esperar(500 * Math.pow(2, i))
      }
    }
    throw ultima
  }

  // Todos os IDs de anúncios da conta (sem o teto de 2.000 da importação; a API pagina por scroll_id)
  async function idsDaConta(conta, { maximo = 50000 } = {}) {
    let scroll = null, ids = []
    do {
      const q = scroll ? `search_type=scan&scroll_id=${encodeURIComponent(scroll)}` : 'search_type=scan'
      const d = await chamar(conta, 'GET', `/users/${encodeURIComponent(conta.ml_user_id)}/items/search?${q}`)
      const res = (d && d.results) || []
      ids = ids.concat(res.map(String))
      scroll = d && d.scroll_id
      if (!res.length) break
    } while (scroll && ids.length < maximo)
    return [...new Set(ids)]
  }

  async function detalhes(conta, ids) {
    const d = await chamar(conta, 'GET', urlItensML(ids))
    return entradasItensML(d).filter((e) => e.codigo === 200 && e.corpo && e.corpo.id).map((e) => e.corpo)
  }

  const promocoesDoItem = (conta, itemId) => chamar(conta, 'GET', `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`)
  // Tira o anúncio de UMA promoção (documentação oficial: Relâmpago só com o tipo; DEAL/campanhas com promotion_id;
  // pré-acordadas/estoque parado com promotion_id + offer_id). Liquidação (CLEARANCE) o ML não deixa tirar pela API.
  const sairDaPromocao = (conta, itemId, { tipo, promocaoId = null, ofertaId = null }) =>
    chamar(conta, 'DELETE', `/seller-promotions/items/${encodeURIComponent(itemId)}?promotion_type=${encodeURIComponent(tipo)}${promocaoId && tipo !== 'LIGHTNING' && tipo !== 'PRICE_DISCOUNT' ? `&promotion_id=${encodeURIComponent(promocaoId)}` : ''}${ofertaId ? `&offer_id=${encodeURIComponent(ofertaId)}` : ''}&app_version=v2`)
  const campanhasDaConta = (conta) => chamar(conta, 'GET', `/seller-promotions/users/${encodeURIComponent(conta.ml_user_id)}?app_version=v2`)
  const itensDaCampanha = (conta, promocaoId, tipo, { status = 'candidate', searchAfter = null } = {}) =>
    chamar(conta, 'GET', `/seller-promotions/promotions/${encodeURIComponent(promocaoId)}/items?promotion_type=${encodeURIComponent(tipo)}&status=${encodeURIComponent(status)}${searchAfter ? `&search_after=${encodeURIComponent(searchAfter)}` : ''}&app_version=v2`)
  const tarifas = (conta, { preco, categoria, tipoAnuncio }) =>
    chamar(conta, 'GET', `/sites/MLB/listing_prices?price=${encodeURIComponent(preco)}&category_id=${encodeURIComponent(categoria)}&listing_type_id=${encodeURIComponent(tipoAnuncio)}`)
  const freteGratis = (conta, itemId) => chamar(conta, 'GET', `/users/${encodeURIComponent(conta.ml_user_id)}/shipping_options/free?item_id=${encodeURIComponent(itemId)}`)

  // ESCRITA — só chamada pelo executor de lotes (execucao.js), que só roda com execução real LIBERADA.
  const enviarDescontoProprio = (conta, itemId, { preco, inicio, fim }) =>
    chamar(conta, 'POST', `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`, { deal_price: preco, start_date: inicio, finish_date: fim, promotion_type: 'PRICE_DISCOUNT' })
  // DEAL / SELLER_CAMPAIGN: promotion_id + deal_price; SMART / PRICE_MATCHING / UNHEALTHY_STOCK: promotion_id + offer_id;
  // SMART_LIGHTNING: + stock (unidades reservadas). Documentação oficial "Central de promoções" (campanhas, SMART).
  const participarCampanha = (conta, itemId, { promocaoId, tipo, preco, ofertaId, estoque }) =>
    chamar(conta, 'POST', `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`, { ...(promocaoId ? { promotion_id: promocaoId } : {}), promotion_type: tipo, ...(preco ? { deal_price: preco } : {}), ...(ofertaId ? { offer_id: ofertaId } : {}), ...(estoque ? { stock: estoque } : {}) })

  // OFERTA RELÂMPAGO (documentação oficial "Ofertas relâmpago"): POST com o preço da oferta, as unidades reservadas e o
  // tipo LIGHTNING. Depois de ativada, a oferta NÃO pode ser apagada (só pausando o anúncio) — por isso quem chama só
  // envia depois de aprovar o lucro. ESCRITA: só chamada por src/promocoes/relampago.js com a execução real liberada.
  const participarRelampago = (conta, itemId, { preco, estoque }) =>
    chamar(conta, 'POST', `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`, { deal_price: preco, stock: estoque, promotion_type: 'LIGHTNING' })

  return { idsDaConta, detalhes, promocoesDoItem, campanhasDaConta, itensDaCampanha, tarifas, freteGratis, enviarDescontoProprio, participarCampanha, participarRelampago, sairDaPromocao, esperar }
}

// Executa fn em cada item com concorrência limitada (respeita o limite de requisições do ML)
async function emLotes(itens, fn, { concorrencia = 4, pausaMs = 150, esperar = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const saida = new Array(itens.length)
  let i = 0
  async function trabalhador() {
    while (i < itens.length) {
      const k = i++
      try { saida[k] = { ok: true, valor: await fn(itens[k], k) } } catch (e) { saida[k] = { ok: false, erro: e } }
      if (pausaMs) await esperar(pausaMs)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concorrencia, itens.length) }, trabalhador))
  return saida
}

module.exports = { criarClienteML, emLotes, ML_API }
