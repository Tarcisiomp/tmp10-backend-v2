// CENTRAL SHOPEE — chamadas à API v2 (documentação oficial da Shopee). Só transporte e leitura: nenhuma regra de negócio.
'use strict'
const { r2, num } = require('./calculo')
const lotes = (l, n) => { const o = []; for (let i = 0; i < l.length; i += n) o.push(l.slice(i, i + n)); return o }
const mil = (v) => (v ? new Date(Number(v) * 1000).toISOString() : null)

function criarApi(shopee) {
  const P = '/api/v2/', get = async (c, p, params) => ((await shopee.chamar(c, 'get', P + p, { params }, `Shopee ${p.split('/').pop()}`)) || {}).response || {}
  const post = async (c, p, corpo) => ((await shopee.chamar(c, 'post', P + p, { corpo }, `Shopee ${p.split('/').pop()}`)) || {}).response || {}

  async function idsDaLoja(conta, situacao) {
    const ids = []
    for (let offset = 0; offset < 20000;) {
      const r = await get(conta, 'product/get_item_list', { offset, page_size: 100, item_status: situacao })
      for (const i of r.item || []) ids.push(String(i.item_id))
      if (!r.has_next_page) break
      offset = Number(r.next_offset) > offset ? Number(r.next_offset) : offset + 100
    }
    return ids
  }
  const preco = (x) => { const p = Array.isArray(x && x.price_info) ? x.price_info[0] : x && x.price_info; return p ? { cheio: r2(p.original_price), atual: r2(p.current_price ?? p.original_price) } : { cheio: null, atual: null } }
  const estoque = (x) => { const s = (x && x.stock_info_v2) || {}, t = s.summary_info || {}; return { estoque: num(t.total_available_stock), reservado: num(t.total_reserved_stock) || 0, fbs: (s.shopee_stock || []).reduce((a, b) => a + (num(b.stock) || 0), 0) } }

  async function brutos(conta, ids) {
    const o = new Map()
    for (const l of lotes([...new Set(ids.map(String))], 50)) for (const i of (await get(conta, 'product/get_item_base_info', { item_id_list: l.join(','), need_tax_info: true })).item_list || []) o.set(String(i.item_id), i)
    return o
  }
  const modelos = (conta, id) => get(conta, 'product/get_model_list', { item_id: Number(id) })
  function nomeDoModelo(m, tiers) { return (m.tier_index || []).map((ix, i) => ((tiers[i] || {}).option_list || [])[ix]).filter(Boolean).map((o) => o.option).join(' / ') || m.model_name || '' }

  // a Shopee devolve as variações em ordem diferente a cada leitura: aqui ficam sempre na ordem do anúncio (senão a conferência "muda" sozinha)
  const naOrdem = (l) => [...l].sort((a, z) => { const x = a.tier_index || [], y = z.tier_index || []; for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return Number(a.model_id) - Number(z.model_id) })

  // item + variações no formato da tela. Produto simples = uma "variação" de model_id '0'.
  function montar(bruto, det) {
    const img = bruto.image || {}, base = { item_id: String(bruto.item_id), titulo: String(bruto.item_name || ''), situacao: bruto.item_status || null, sku: String(bruto.item_sku || '').trim(), imagem: (img.image_url_list || [])[0] || null, categoria: bruto.category_id || null, tem_variacao: bruto.has_model === true, criado: mil(bruto.create_time) }
    if (!base.tem_variacao) return { ...base, modelos: [{ model_id: '0', nome: '', sku: base.sku, ...prec(bruto), ...estoque(bruto) }] }
    const tiers = (det && det.tier_variation) || []
    return { ...base, modelos: naOrdem((det && det.model) || []).map((m) => ({ model_id: String(m.model_id), nome: nomeDoModelo(m, tiers), sku: String(m.model_sku || '').trim(), ...prec(m), ...estoque(m) })) }
  }
  const prec = (x) => { const p = preco(x); return { preco: p.cheio, preco_atual: p.atual } }

  async function descontos(conta, situacao) {
    const l = []
    for (let page_no = 1; page_no <= 20; page_no++) { const r = await get(conta, 'discount/get_discount_list', { discount_status: situacao, page_no, page_size: 100 }); l.push(...(r.discount_list || [])); if (!r.more) break }
    return l.map((d) => ({ id: String(d.discount_id), nome: d.discount_name, situacao: d.status || situacao, inicio: mil(d.start_time), fim: mil(d.end_time), origem: d.source }))
  }
  async function itensDoDesconto(conta, id) {
    const l = []
    for (let page_no = 1; page_no <= 60; page_no++) {
      const r = await get(conta, 'discount/get_discount', { discount_id: Number(id), page_no, page_size: 50 })
      for (const i of r.item_list || []) {
        const ms = i.model_list && i.model_list.length ? i.model_list : null
        if (ms) for (const m of ms) l.push({ item_id: String(i.item_id), model_id: String(m.model_id), titulo: i.item_name, nome: m.model_name || '', cheio: num(m.model_original_price), preco: num(m.model_promotion_price) })
        else l.push({ item_id: String(i.item_id), model_id: '0', titulo: i.item_name, nome: '', cheio: num(i.item_original_price), preco: num(i.item_promotion_price) })
      }
      if (!r.more) break
    }
    return l
  }
  // TODAS as promoções em que o anúncio está (desconto, relâmpago da loja, campanha da Shopee, combo…), só leitura.
  // Usado para achar a promoção que segura o preço quando o anúncio já saiu do desconto comum.
  async function promocoesDoItem(conta, ids) {
    const l = []
    for (const g of lotes([...new Set(ids.map(String))], 50)) {
      const r = await get(conta, 'product/get_item_promotion', { item_id_list: g.join(',') })
      for (const i of r.success_list || []) for (const p of i.promotion || []) {
        const pr = Array.isArray(p.promotion_price_info) ? p.promotion_price_info[0] : p.promotion_price_info
        l.push({ item_id: String(i.item_id), model_id: p.model_id ? String(p.model_id) : '0', tipo: p.promotion_type || null, id: p.promotion_id ? String(p.promotion_id) : null, fase: p.promotion_staging || null, preco: num(pr && pr.promotion_price), inicio: mil(p.start_time), fim: mil(p.end_time) })
      }
      for (const f of r.failure_list || []) l.push({ item_id: String(f.item_id), erro: f.failed_reason || 'não lido' })
    }
    return l
  }
  // linhas [{item_id, model_id, preco}] → item_list da Shopee
  function itemList(linhas) {
    const m = new Map()
    for (const x of linhas) { const i = m.get(x.item_id) || { item_id: Number(x.item_id), purchase_limit: 0 }; if (x.model_id === '0') i.item_promotion_price = x.preco; else (i.model_list = i.model_list || []).push({ model_id: Number(x.model_id), model_promotion_price: x.preco }); m.set(x.item_id, i) }
    return [...m.values()]
  }
  const falhas = (r) => (r.error_list || r.failure_list || []).map((f) => ({ item_id: f.item_id ? String(f.item_id) : null, model_id: f.model_id ? String(f.model_id) : null, motivo: f.fail_message || f.failed_reason || f.fail_error || 'recusado' }))
  async function porEmDesconto(conta, id, linhas) { const f = []; for (const l of lotes(itemList(linhas), 20)) f.push(...falhas(await post(conta, 'discount/add_discount_item', { discount_id: Number(id), item_list: l }))); return f }
  async function mudarDesconto(conta, id, linhas) { const f = []; for (const l of lotes(itemList(linhas), 20)) f.push(...falhas(await post(conta, 'discount/update_discount_item', { discount_id: Number(id), item_list: l }))); return f }

  return { idsDaLoja, brutos, modelos, montar, nomeDoModelo, descontos, itensDoDesconto, promocoesDoItem, porEmDesconto, mudarDesconto, lotes, falhas,
    criarDesconto: async (c, nome, ini, fim) => String((await post(c, 'discount/add_discount', { discount_name: nome, start_time: ini, end_time: fim })).discount_id || ''),
    apagarDesconto: (c, id) => post(c, 'discount/delete_discount', { discount_id: Number(id) }),
    encerrarDesconto: (c, id) => post(c, 'discount/end_discount', { discount_id: Number(id) }),
    tirarDoDesconto: async (c, id, x) => falhas(await post(c, 'discount/delete_discount_item', { discount_id: Number(id), item_id: Number(x.item_id), ...(x.model_id !== '0' ? { model_id: Number(x.model_id) } : {}) })),
    mudarPrecos: async (c, item, l) => { const f = []; for (const x of lotes(l, 50)) f.push(...falhas(await post(c, 'product/update_price', { item_id: Number(item), price_list: x.map((m) => ({ ...(m.model_id !== '0' ? { model_id: Number(m.model_id) } : { model_id: 0 }), original_price: m.preco })) }))); return f },
    mudarItem: (c, item, corpo) => post(c, 'product/update_item', { item_id: Number(item), ...corpo }),
    // muda só o SKU das opções (preço, estoque, fotos e model_id ficam como estão)
    mudarSkus: (c, item, l) => post(c, 'product/update_model', { item_id: Number(item), model: l.map((m) => ({ model_id: Number(m.model_id), model_sku: m.sku })) }),
    listar: async (c, item, ativo) => falhas(await post(c, 'product/unlist_item', { item_list: [{ item_id: Number(item), unlist: !ativo }] })),
    criarItem: (c, corpo) => post(c, 'product/add_item', corpo),
    criarVariacoes: (c, corpo) => post(c, 'product/init_tier_variation', corpo),
    // troca só as fotos das opções: as mesmas opções e os mesmos model_id (preço, SKU e estoque ficam como estão)
    mudarVariacoes: (c, corpo) => post(c, 'product/update_tier_variation', corpo),
    apagarItem: (c, item) => post(c, 'product/delete_item', { item_id: Number(item) }),
    canais: async (c) => (await get(c, 'logistics/get_channel_list', {})).logistics_channel_list || [],
    // criar do zero: categoria sugerida pela própria Shopee, campos obrigatórios e limites da categoria
    categoriasSugeridas: async (c, nome, foto) => (await get(c, 'product/category_recommend', { item_name: nome, ...(foto ? { product_cover_image: foto } : {}) })).category_id || [],
    categorias: async (c) => (await get(c, 'product/get_category', { language: 'pt-br' })).category_list || [],
    atributos: async (c, id) => (((await get(c, 'product/get_attribute_tree', { category_id_list: String(id), language: 'pt-br' })).list || [])[0] || {}).attribute_tree || [],
    limites: (c, id) => get(c, 'product/get_item_limit', { category_id: Number(id) }),
    foto: (c, bytes, tipo) => shopee.enviarImagem(c, bytes, tipo) }
}
module.exports = { criarApi, lotes }
