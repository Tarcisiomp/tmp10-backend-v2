// CRIAR ANÚNCIO A PARTIR DE OUTRO (24/12/2026) — pedido do Tarcisio: fazer mais anúncios de um produto que já tem anúncio,
// com título, descrição e palavras-chave diferentes, aproveitando as fotos. Só pela API oficial e só pelo backend.
//
// Como protege:
//   • TÍTULO REPETIDO é recusado: compara com todos os anúncios das contas da empresa (espelho) e, AO VIVO, com os anúncios da
//     conta que têm o mesmo SKU. Maiúscula, acento, pontuação e ORDEM das palavras não contam como diferença;
//   • preço com prejuízo, ou produto sem custo no TMP10, é recusado (mesma conta da Central de Promoções);
//   • confere → mostra → só cria com confirmar=true e a MESMA impressão digital;
//   • grava no histórico (anuncios_alteracoes, SQL 59) ANTES de criar. Uma criação por vez para cada anúncio modelo;
//   • resposta perdida do ML NUNCA repete o envio: procura o anúncio pelo SKU e pelo título para não criar dois.
// Não copia: vendas, avaliações, promoções nem Ads. Modelo de catálogo ou com variações não é aceito.
const crypto = require('crypto')
const { calcularItem, avaliarBloqueio, r2 } = require('../promocoes/calculo')

const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const erro = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, ...extra })
const NAO_COPIAR = /^(SELLER_SKU|ITEM_CONDITION|LISTING_|CATALOG|SYI_|PRODUCT_FEATURES|SHIPMENT_|PACKAGE_)/
const SO_LEITURA_PEDIDO = /^(SELLER_SKU|GTIN|EMPTY_GTIN_REASON|SELLER_PACKAGE_)/ // copiados do modelo, não alterados pela tela
// "Kit 5 Tela, Ralo" e "tela RALO kit 5" são o mesmo título
const chaveTitulo = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').sort().join(' ')

function criarNovoAnuncio({ sb, ml, apoio, log = console.log, agora = () => Date.now(), explicarErro, esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const { contaML, impostoDaEmpresa, tarifa, freteDaLoja } = apoio
  const iso = () => new Date(agora()).toISOString()

  async function titulosDaEmpresa(empresaId) {
    const m = new Map()
    for (let p = 0; ; p++) {
      const { data, error } = await sb.from('promocoes_anuncios').select('item_id, titulo').eq('empresa_id', empresaId).order('item_id', { ascending: true }).range(p * 1000, p * 1000 + 999)
      if (error || !Array.isArray(data)) throw erro('Não consegui conferir os títulos que já existem. Nada foi criado.', 500)
      for (const x of data) m.set(chaveTitulo(x.titulo), x.item_id)
      if (data.length < 1000) return m
      if (p >= 60) throw erro('Anúncios demais para conferir os títulos.', 500)
    }
  }
  async function doMesmoSku(conta, sku) {
    const ids = await ml.anunciosDoSku(conta, sku), l = []
    for (const id of ids.slice(0, 60)) l.push(await ml.item(conta, id))
    return l.filter((i) => i && i.id)
  }
  const tituloDe = (i) => i.family_name || i.title || ''

  async function preparar(empresaId, contaId, modeloId, pedido) {
    const p = pedido && typeof pedido === 'object' ? pedido : {}, conta = await contaML(empresaId, contaId)
    const m = await ml.item(conta, modeloId)
    if (!m || String(m.id) !== modeloId || String(m.seller_id || '') !== String(conta.ml_user_id || '')) throw erro('Este anúncio não é desta conta.', 404)
    if (m.catalog_listing) throw erro('Anúncio de catálogo não serve de modelo. Escolha outro.', 409)
    if ((m.variations || []).length) throw erro('Este anúncio tem variações. Use como modelo um anúncio sem variações.', 409)
    const titulo = String(p.titulo || '').replace(/\s+/g, ' ').trim()
    if (titulo.length < 15 || titulo.length > 60) throw erro(`O título precisa ter de 15 a 60 letras (tem ${titulo.length}).`)
    const descricao = String(p.descricao || '').replace(/\r\n?/g, '\n').trim()
    if (descricao.length < 50 || descricao.length > 50000 || /<[a-z][^>]*>/i.test(descricao)) throw erro('Escreva a descrição só com texto simples (mínimo de 50 letras).')
    const estoque = num(p.estoque); if (!Number.isInteger(estoque) || estoque < 1 || estoque > 99999) throw erro('Informe o estoque (de 1 a 99.999).')
    const preco = num(p.preco); if (preco === null || preco <= 0 || preco > 1e6) throw erro('Preço inválido.')
    const atr = m.attributes || [], skuModelo = (atr.find((a) => a.id === 'SELLER_SKU') || {}).value_name || m.seller_custom_field || ''
    const sku = String(p.sku || skuModelo).trim(); if (!sku || sku.length > 100) throw erro('Informe o SKU do produto.')
    const fotos = Array.isArray(p.fotos) ? p.fotos.map(String) : []
    if (!fotos.length || fotos.length > 12 || new Set(fotos).size !== fotos.length || fotos.some((f) => !/^[\w-]{5,80}$/.test(f))) throw erro('Escolha de 1 a 12 fotos, sem repetir.')

    // título diferente de tudo o que já existe
    const chave = chaveTitulo(titulo), daSku = await doMesmoSku(conta, sku)
    const igual = (await titulosDaEmpresa(empresaId)).get(chave) || (chaveTitulo(tituloDe(m)) === chave ? modeloId : null) || (daSku.find((i) => chaveTitulo(tituloDe(i)) === chave) || {}).id
    if (igual) throw erro(`Já existe um anúncio com este título (${igual}). Mude as palavras: trocar só a ordem não conta.`, 409)

    // conta do preço pelo SKU
    const { data: prods, error } = await sb.from('products').select('sku, name, custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros').eq('empresa_id', empresaId).eq('sku', sku).limit(2)
    if (error) throw erro('Não consegui ler o custo do produto agora.', 500)
    if (!prods || prods.length !== 1) throw erro(`O SKU ${sku} não está cadastrado nos produtos do TMP10.`, 409)
    const t = await tarifa(conta, { preco: r2(preco), categoria: m.category_id, tipoAnuncio: m.listing_type_id })
    let f = null; try { f = await freteDaLoja(conta, { item_id: modeloId, frete_gratis: !!(m.shipping && m.shipping.free_shipping) }) } catch (e) { f = null }
    const k = calcularItem({ precoOriginal: r2(preco), descontoPct: 0, produto: prods[0], impostoPct: await impostoDaEmpresa(empresaId), tarifa: t, frete: f })
    const av = avaliarBloqueio(k, { margemMinimaPct: null, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
    const calculo = { preco: r2(preco), lucro: k.lucro, margem_pct: k.margem_pct, custo: k.custo_produto, embalagem: k.embalagem, comissao: k.comissao, taxas: k.taxas, envio: k.frete, imposto: k.impostos, outros: k.outros }
    if (!av.aprovado) throw erro(`Preço recusado — ${av.motivo}`, 409, { calculo })

    // ficha: a do modelo, com o que foi mudado na tela
    const cat = await ml.fichaDaCategoria(conta, m.category_id), trava = new Set((cat || []).filter((a) => a.tags && (a.tags.read_only || a.tags.fixed)).map((a) => a.id))
    const ficha = new Map(atr.filter((a) => a && a.id && a.value_name && !NAO_COPIAR.test(a.id) && !trava.has(a.id)).map((a) => [a.id, { id: a.id, ...(a.value_id ? { value_id: a.value_id } : {}), value_name: String(a.value_name) }]))
    for (const [id, v0] of Object.entries(p.ficha || {})) {
      if (!/^[A-Z0-9_]{2,80}$/.test(id) || NAO_COPIAR.test(id) || SO_LEITURA_PEDIDO.test(id) || trava.has(id)) throw erro(`O item ${id} da ficha técnica não pode ser alterado aqui.`)
      const v = String(v0 === null || v0 === undefined ? '' : v0).trim(); if (v.length > 255) throw erro(`O item ${id} da ficha técnica está grande demais.`)
      if (!v) ficha.delete(id); else if (!ficha.has(id) || ficha.get(id).value_name !== v) ficha.set(id, { id, value_name: v })
    }
    const corpo = { ...(m.family_name ? { family_name: titulo } : { title: titulo }), category_id: m.category_id, price: r2(preco), currency_id: m.currency_id || 'BRL', available_quantity: estoque, buying_mode: 'buy_it_now', listing_type_id: m.listing_type_id, condition: m.condition || 'new',
      pictures: fotos.map((id) => ({ id })), attributes: [...ficha.values(), { id: 'SELLER_SKU', value_name: sku }],
      sale_terms: (m.sale_terms || []).filter((x) => /^WARRANTY_/.test(x.id) && x.value_name).map((x) => ({ id: x.id, ...(x.value_id ? { value_id: x.value_id } : {}), value_name: x.value_name })),
      shipping: { mode: (m.shipping || {}).mode || 'me2', local_pick_up: !!(m.shipping || {}).local_pick_up, free_shipping: !!(m.shipping || {}).free_shipping && preco >= 79 } }
    const avisos = []
    if (daSku.length) avisos.push(`Esta conta já tem ${daSku.length} anúncio(s) com o SKU ${sku}. O Mercado Livre pode tratar anúncios do mesmo produto como repetidos, mesmo com título diferente.`)
    return { conta, m, corpo, descricao, publico: { modelo: modeloId, digital: crypto.createHash('sha256').update(JSON.stringify([conta.id, corpo, descricao])).digest('hex'), resumo: { titulo, sku, produto: prods[0].name || null, preco: r2(preco), estoque, fotos, descricao, ficha: Object.fromEntries([...ficha.values()].filter((a) => !SO_LEITURA_PEDIDO.test(a.id)).map((a) => [a.id, a.value_name])) }, calculo, avisos } }
  }

  async function achar(conta, sku, titulo, desde) { // depois de resposta perdida: o anúncio nasceu?
    for (let i = 0; i < 4; i++) {
      await esperar(3000)
      try { const x = (await doMesmoSku(conta, sku)).find((y) => chaveTitulo(tituloDe(y)) === chaveTitulo(titulo) && !(Date.parse(y.date_created) < desde - 6e4)); if (x) return x } catch (e) { /* tenta de novo */ }
    }
    return null
  }

  async function criar(empresaId, usuario, contaId, modeloId, { anuncio, digital, confirmar } = {}) {
    if (confirmar !== true) throw erro('Confirme clicando em "Criar anúncio".')
    const p = await preparar(empresaId, contaId, modeloId, anuncio), { conta, corpo, descricao } = p, r = p.publico.resumo
    if (!digital || digital !== p.publico.digital) throw erro('Algo mudou desde que você conferiu. Nada foi criado: confira de novo.', 409, { conferir_de_novo: true })
    const { data, error } = await sb.from('anuncios_alteracoes').insert({ empresa_id: empresaId, conta_id: conta.id, item_id: modeloId, titulo: r.titulo, campos: ['novo_anuncio'], antes: {}, depois: { corpo, descricao }, estado: 'enviando', usuario_id: usuario.id, criado_em: iso(), atualizado_em: iso() }).select('id')
    if (error) throw erro(error.code === '23505' ? 'Já existe uma alteração em andamento neste anúncio. Espere terminar.' : 'Não foi possível gravar o histórico. Nada foi criado.', error.code === '23505' ? 409 : 503)
    const reg = Array.isArray(data) ? data[0].id : data.id, t0 = agora()
    const fechar = (estado, resultado) => sb.from('anuncios_alteracoes').update({ estado, resultado, atualizado_em: iso() }).eq('id', reg)
    let novo = null
    try { novo = await ml.criar(conta, corpo) } catch (e) {
      const incerto = !e.statusML || e.statusML >= 500
      if (incerto) novo = await achar(conta, r.sku, r.titulo, t0)
      if (!novo) {
        const msg = incerto ? 'O Mercado Livre não respondeu e não achei o anúncio novo. Confira na conta antes de tentar de novo, para não criar dois.' : explicarErro(e)
        await fechar(incerto ? 'erro' : 'recusado', { mensagem: msg.slice(0, 500) }); throw erro(msg, 409)
      }
    }
    const id = String(novo.id), problemas = []
    try { await ml.alterarDescricao(conta, id, false, descricao) } catch (e) { problemas.push(`descrição: ${explicarErro(e)}`) }
    let vivo = novo; try { vivo = await ml.item(conta, id) } catch (e) { problemas.push('não consegui reler o anúncio') }
    if (!problemas.length) { try { if ((await ml.descricao(conta, id)).texto.trim() !== descricao) problemas.push('a descrição ainda não aparece igual') } catch (e) { problemas.push('não consegui reler a descrição') } }
    const resultado = { novo_item: id, titulo: vivo.title || r.titulo, situacao: vivo.status || null, motivo_situacao: vivo.sub_status || [], link: vivo.permalink || null, fotos: (vivo.pictures || []).length, preco: num(vivo.price), problemas }
    await fechar(problemas.length ? 'parcial' : 'aplicado', resultado)
    log(`[ANUNCIOS][auditoria] ${conta.nickname}: CRIADO ${id} a partir de ${modeloId} (SKU ${r.sku}, R$ ${r.preco}, ${resultado.situacao}) por ${usuario.id}`)
    return resultado
  }
  return { preparar: async (...a) => (await preparar(...a)).publico, criar }
}

module.exports = { criarNovoAnuncio, chaveTitulo }
