// EDITAR ANÚNCIO (23/12/2026) — ver e alterar UM anúncio do Mercado Livre por vez, só pela API oficial e só pelo backend.
//
// O que altera: preço cheio, título (quando o ML deixa), descrição, ficha técnica, fotos, pausar/reativar.
// O que NÃO faz: não encerra nem apaga anúncio, não cria anúncio (isso é do criar.js), não mexe em estoque (é do módulo de estoque) nem em promoção.
//
// Como protege:
//   • ANTES de enviar: lê o anúncio AO VIVO, monta o "antes → depois" e devolve uma impressão digital. Só envia com
//     confirmar=true e a MESMA impressão digital: se alguém mudou o anúncio no meio, recusa e pede para conferir de novo;
//   • preço com prejuízo, ou sem custo/dado para calcular, é recusado (mesma fórmula da Central de Promoções);
//   • grava o ANTES completo no banco (SQL 59) antes de enviar: sem gravar, nada é enviado. Dá para desfazer;
//   • DEPOIS de enviar: lê o anúncio de novo e confere campo por campo. Etapa com erro para as seguintes;
//   • anúncio com variações: a lista de variações vai SEMPRE completa (a que faltasse seria apagada pelo ML).
const crypto = require('crypto')
const { calcularItem, avaliarBloqueio, r2 } = require('../promocoes/calculo')
const { classificarPromocoes } = require('../promocoes/classificar')

const ML_API = 'https://api.mercadolibre.com'
const ITEM = /^MLB\d{5,15}$/
const CAMPOS = ['titulo', 'ficha', 'fotos', 'descricao', 'preco', 'situacao'] // ordem do envio
const NOME = { titulo: 'Título', ficha: 'Ficha técnica', fotos: 'Fotos', descricao: 'Descrição', preco: 'Preço', situacao: 'Situação' }
const MAX_FOTOS = 12
// atributos que não se mexe por aqui: identificação, estoque/envio e os que o ML calcula
const FICHA_BLOQUEADA = /^(SELLER_SKU|GTIN|EMPTY_GTIN_REASON|ITEM_CONDITION|LISTING_|SELLER_PACKAGE_|PACKAGE_|SHIPMENT_|CATALOG|SYI_|PRODUCT_FEATURES)/
// "não se aplica" da ficha: para o Mercado Livre é value_id -1 sem valor; aqui aparece e é pedido como texto
const NAO_SE_APLICA = 'N/A'
const naoSeAplica = (a) => String(a.value_id) === '-1' && (a.value_name === null || a.value_name === undefined || /^n\/a$/i.test(a.value_name))
const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const texto = (v) => String(v === null || v === undefined ? '' : v).replace(/\r\n?/g, '\n')
function erro(msg, status = 400, extra = {}) { return Object.assign(new Error(msg), { status, ...extra }) }
const digital = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex')
const faixa = (p) => (p < 19 ? 0 : p < 49 ? 1 : p < 79 ? 2 : 3)

function criarClienteAnuncios({ http, getToken, esperar = (ms) => new Promise((r) => setTimeout(r, ms)), timeout = 20000 }) {
  async function chamar(conta, metodo, caminho, corpo, cabecalhos = {}) {
    for (let i = 0; ; i++) {
      const token = await getToken(conta)
      if (!token) throw erro('Conta sem autorização válida no Mercado Livre. Reconecte a conta no TMP10.', 409)
      const op = { headers: { Authorization: `Bearer ${token}`, ...cabecalhos }, timeout }
      try {
        const r = metodo === 'GET' ? await http.get(ML_API + caminho, op) : metodo === 'PUT' ? await http.put(ML_API + caminho, corpo, op) : await http.post(ML_API + caminho, corpo, op)
        return r.data
      } catch (e) {
        const st = e && e.response ? e.response.status : null, d = (e && e.response && e.response.data) || null
        // consulta repete em limite/queda; alteração só repete em 429 (o ML recusou antes de processar)
        if (i < 3 && (st === 429 || (metodo === 'GET' && (st === null || st >= 500 || st === 409)))) { await esperar(500 * 2 ** i); continue }
        const causas = d && Array.isArray(d.cause) ? d.cause.map((c) => (c && (c.message || c.code)) || '').filter(Boolean).join(' · ') : ''
        throw Object.assign(new Error([d && (d.message || d.error), causas].filter(Boolean).join(' — ').slice(0, 500) || (st ? `erro ${st}` : 'falha de rede')), { statusML: st, doML: true })
      }
    }
  }
  const c = encodeURIComponent
  return {
    item: (conta, id) => chamar(conta, 'GET', `/items/${c(id)}?include_attributes=all`),
    descricao: async (conta, id) => { try { const d = await chamar(conta, 'GET', `/items/${c(id)}/description`); return { existe: true, texto: texto(d && d.plain_text) } } catch (e) { if (e.statusML === 404) return { existe: false, texto: '' }; throw e } },
    visitas: (conta, id) => chamar(conta, 'GET', `/items/${c(id)}/visits/time_window?last=30&unit=day`),
    fichaDaCategoria: (conta, cat) => chamar(conta, 'GET', `/categories/${c(cat)}/attributes`),
    mudarTipo: (conta, id, tipo) => chamar(conta, 'POST', `/items/${c(id)}/listing_type`, { id: tipo }),
    criar: (conta, corpo) => chamar(conta, 'POST', '/items', corpo),
    sugerirCategoria: (conta, t) => chamar(conta, 'GET', `/sites/MLB/domain_discovery/search?limit=4&q=${c(t)}`),
    freteEstimado: (conta, { medidas, preco, tipo }) => chamar(conta, 'GET', `/users/${c(conta.ml_user_id)}/shipping_options/free?dimensions=${c(medidas)}&item_price=${c(preco)}&listing_type_id=${c(tipo)}&mode=me2&condition=new&free_shipping=true&verbose=true`),
    moderacao: (conta, id) => chamar(conta, 'GET', `/moderations/last_moderation/${c(id)}-ITM`),
    vendedor: (conta) => chamar(conta, 'GET', `/users/${c(conta.ml_user_id)}`),
    anunciosDoSku: async (conta, sku) => ((await chamar(conta, 'GET', `/users/${c(conta.ml_user_id)}/items/search?seller_sku=${c(sku)}&limit=100`)).results || []).map(String),
    alterar: (conta, id, corpo) => chamar(conta, 'PUT', `/items/${c(id)}`, corpo),
    // atacado (preço por quantidade) e objetivos do anúncio — atacado.js
    precos: (conta, id) => chamar(conta, 'GET', `/items/${c(id)}/prices?display_version=true`, null, { 'show-all-prices': 'true' }),
    gravarAtacado: (conta, id, versao, faixas, tirarAntigo) => chamar(conta, 'POST', `/items/${c(id)}/prices/price-per-quantity${tirarAntigo ? '?remove-absolute-pxq=true' : ''}`, { price_per_quantity: faixas }, { 'X-Version': String(versao) }),
    recomendacaoAtacado: (conta, id, minimo, preco) => chamar(conta, 'POST', '/prices-per-quantity/v1/recommendations', { item_id: id, range_item_quantities: [minimo], price: { standard_amount: preco, currency: 'BRL' } }),
    objetivos: (conta, id) => chamar(conta, 'GET', `/item/${c(id)}/performance`),
    alterarDescricao: (conta, id, existe, t) => chamar(conta, existe ? 'PUT' : 'POST', `/items/${c(id)}/description${existe ? '?api_version=2' : ''}`, { plain_text: t }),
    enviarFoto: async (conta, bytes, tipo) => {
      const f = new FormData(); f.append('file', new Blob([bytes], { type: tipo }), tipo === 'image/png' ? 'foto.png' : 'foto.jpg')
      return chamar(conta, 'POST', '/pictures/items/upload', f)
    }
  }
}

// motivo e solução que o próprio Mercado Livre escreve quando põe um anúncio em revisão
function lerModeracao(d) {
  return (Array.isArray(d) ? d : d ? [d] : []).slice(0, 5).map((m) => {
    const t = (tipo) => (m.wordings || []).filter((w) => w && w.type === tipo && w.value).map((w) => String(w.value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600)).join(' ')
    return { codigo: m.name || null, motivo: t('REASON') || null, solucao: t('REMEDY') || null, data: m.date_created || null }
  })
}

function explicarErro(e) {
  const m = String(e.message || 'falha')
  if (/automat/i.test(m) && /pric/i.test(m)) return `O Mercado Livre recusou: este anúncio está com a automatização de preços LIGADA. Desligue-a no Mercado Livre e tente de novo. [ML: ${m}]`
  if (/title/i.test(m) && /(sold|sale|bids|not.*(modif|updat))/i.test(m)) return `O Mercado Livre não deixa trocar o título deste anúncio (já teve vendas). [ML: ${m}]`
  if (e.statusML === 403) return `O Mercado Livre não autorizou esta alteração para o aplicativo do TMP10. [ML: ${m}]`
  return e.doML ? `O Mercado Livre recusou: ${m}` : m
}

function criarServicoAnuncios({ sb, ml, mlPromo, apoio, log = console.log, agora = () => Date.now() }) {
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = apoio
  const iso = () => new Date(agora()).toISOString()
  const fichaCache = new Map()

  // estado editável do anúncio, sempre no mesmo formato (é o que entra na impressão digital e no histórico)
  function normalizar(it, desc) {
    const vars = Array.isArray(it.variations) ? it.variations : []
    return {
      titulo: it.family_name || it.title || '', preco: num(it.price), situacao: it.status || null, descricao: desc.texto,
      ficha: Object.fromEntries((it.attributes || []).filter((a) => a && a.id && (naoSeAplica(a) || (a.value_name !== null && a.value_name !== undefined)) && !FICHA_BLOQUEADA.test(a.id)).map((a) => [a.id, naoSeAplica(a) ? NAO_SE_APLICA : String(a.value_name)]).sort((a, b) => (a[0] < b[0] ? -1 : 1))),
      fotos: (it.pictures || []).map((p) => String(p.id)),
      variacoes: vars.map((v) => ({ id: v.id, preco: num(v.price), fotos: (v.picture_ids || []).map(String) }))
    }
  }
  function permissoes(it) {
    const p = {}, vendeu = num(it.sold_quantity) > 0, catalogo = !!it.catalog_listing
    // 31/12/2026: em revisão "esperando correção", o Mercado Livre pede justamente para trocar título, fotos ou descrição
    const corrigir = it.status === 'under_review' && (it.sub_status || []).includes('waiting_for_patch')
    if (!['active', 'paused'].includes(it.status)) for (const c of CAMPOS) if (!(corrigir && ['titulo', 'fotos', 'descricao'].includes(c))) p[c] = `o anúncio está "${it.status}" no Mercado Livre`
    if (vendeu) p.titulo = p.titulo || 'o Mercado Livre trava o título depois da primeira venda'
    if (catalogo) for (const c of ['titulo', 'ficha', 'fotos']) p[c] = p[c] || 'anúncio de catálogo: quem define isto é o Mercado Livre'
    const precos = new Set((it.variations || []).map((v) => num(v.price)))
    if (precos.size > 1) p.preco = p.preco || 'as variações têm preços diferentes entre si: altere pelo Mercado Livre'
    return p // campo ausente = pode alterar
  }

  async function ler(conta, id) {
    const it = await ml.item(conta, id)
    if (!it || String(it.id) !== id) throw erro('Anúncio não encontrado no Mercado Livre.', 404)
    if (String(it.seller_id || '') !== String(conta.ml_user_id || '')) throw erro('Este anúncio não é desta conta.', 404)
    const desc = await ml.descricao(conta, id)
    return { it, desc, estado: normalizar(it, desc) }
  }
  function conferirId(id) { if (!ITEM.test(String(id))) throw erro('Código de anúncio inválido.') ; return String(id) }

  async function calcularPreco(empresaId, conta, it, preco) {
    const id = String(it.id), produto = (await produtosPorItem(empresaId, conta, [id])).get(id) || null
    const imposto = await impostoDaEmpresa(empresaId)
    let t = null, f = null
    try { t = await tarifa(conta, { preco, categoria: it.category_id, tipoAnuncio: it.listing_type_id }) } catch (e) { t = null }
    try { f = await freteDaLoja(conta, { item_id: id, frete_gratis: !!(it.shipping && it.shipping.free_shipping) }) } catch (e) { f = null }
    const k = calcularItem({ precoOriginal: preco, descontoPct: 0, produto, impostoPct: imposto, tarifa: t, frete: f })
    const av = avaliarBloqueio(k, { margemMinimaPct: null, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
    return { preco, lucro: k.lucro, margem_pct: k.margem_pct, custo: k.custo_produto, embalagem: k.embalagem, comissao: k.comissao, taxas: k.taxas, envio: k.frete, imposto: k.impostos, outros: k.outros, aprovado: av.aprovado, motivo: av.motivo }
  }

  async function vendas(empresaId, conta, id) {
    const desde = new Date(agora() - 365 * 864e5).toISOString(), l = []
    for (let p = 0; p < 10; p++) {
      const { data, error } = await sb.from('ml_orders').select('items, total_amount, status, created_at_ml').eq('empresa_id', empresaId).eq('account_nickname', conta.nickname).gte('created_at_ml', desde)
        .contains('items', JSON.stringify([{ ml_item_id: id }])).order('created_at_ml', { ascending: false }).range(p * 1000, p * 1000 + 999)
      if (error) return null
      l.push(...(data || [])); if (!data || data.length < 1000) break
    }
    const validas = l.filter((o) => o.status !== 'cancelado'), meses = {}
    let un30 = 0
    for (const o of validas) {
      const itens = o.items || [], un = itens.filter((i) => String(i.ml_item_id) === id).reduce((s, i) => s + (num(i.qty) || num(i.quantity) || 1), 0)
      const m = new Date(Date.parse(o.created_at_ml) - 3 * 36e5).toISOString().slice(0, 7), x = meses[m] || (meses[m] = { mes: m, pedidos: 0, unidades: 0, valor: 0, un_valor: 0 })
      x.pedidos++; x.unidades += un
      if (itens.every((i) => String(i.ml_item_id) === id) && num(o.total_amount) > 0) { x.valor += num(o.total_amount); x.un_valor += un }
      if (Date.parse(o.created_at_ml) >= agora() - 30 * 864e5) un30 += un
    }
    const ultima = validas.length ? validas[0].created_at_ml : null
    return { ultima, dias_sem_vender: ultima ? Math.floor((agora() - Date.parse(ultima)) / 864e5) : null, unidades_30d: un30,
      meses: Object.values(meses).map(({ un_valor, valor, ...m }) => ({ ...m, preco_medio: un_valor ? r2(valor / un_valor) : null })).slice(0, 12) }
  }

  async function fichaDaCategoria(conta, cat) {
    const c = fichaCache.get(cat); if (c && agora() - c.em < 6 * 36e5) return c.v
    let v = []
    try { v = ((await ml.fichaDaCategoria(conta, cat)) || []).filter((a) => a && a.id && !FICHA_BLOQUEADA.test(a.id) && !(a.tags && (a.tags.hidden || a.tags.read_only || a.tags.fixed || a.tags.allow_variations || a.tags.variation_attribute)))
      .map((a) => ({ id: a.id, nome: a.name, obrigatorio: !!(a.tags && a.tags.required), importancia: num(a.relevance), limite: num(a.value_max_length), opcoes: (a.values || []).slice(0, 60).map((x) => x.name) }))
      fichaCache.set(cat, { em: agora(), v }) } catch (e) { /* sem a lista: a tela mostra só o que já está preenchido */ }
    return v
  }

  async function abrir(empresaId, contaId, itemId) {
    const id = conferirId(itemId), conta = await contaML(empresaId, contaId)
    const { it, estado } = await ler(conta, id)
    const tentar = async (f) => { try { return await f() } catch (e) { return null } }
    const revisao = it.status === 'under_review' || (it.sub_status || []).length ? { detalhe: it.sub_status || [], avisos: lerModeracao(await tentar(() => ml.moderacao(conta, id))) } : null
    const [visitas, vend, categoria, promos, calculo] = await Promise.all([tentar(() => ml.visitas(conta, id)), tentar(() => vendas(empresaId, conta, id)), fichaDaCategoria(conta, it.category_id),
      tentar(async () => classificarPromocoes(await mlPromo.promocoesDoItem(conta, id)).ativas.map((a) => ({ nome: a.nome || a.tipo_ml, tipo: a.tipo_ml, preco: a.preco, status: a.status, fim: a.fim }))),
      tentar(() => calcularPreco(empresaId, conta, it, estado.preco))])
    const nomes = new Map((it.attributes || []).map((a) => [a.id, a.name]))
    const porCat = new Map(categoria.map((a) => [a.id, a])), deVariacao = new Set((it.variations || []).flatMap((v) => (v.attribute_combinations || []).map((a) => a.id)))
    const ids = [...new Set([...Object.keys(estado.ficha), ...categoria.map((a) => a.id)])].filter((a) => !deVariacao.has(a))
    return { item_id: id, conta: conta.nickname, digital: digital(estado), estado, bloqueios: permissoes(it), revisao,
      limite_titulo: 60, vendidos: num(it.sold_quantity), estoque: num(it.available_quantity), catalogo: !!it.catalog_listing, produto_compartilhado: !!it.user_product_id, link: it.permalink || null, saude: num(it.health),
      fotos: (it.pictures || []).map((p) => ({ id: String(p.id), url: p.secure_url || p.url || null, tamanho: p.max_size || p.size || null })),
      ficha: ids.map((a) => ({ id: a, nome: nomes.get(a) || (porCat.get(a) || {}).nome || a, valor: estado.ficha[a] || '', obrigatorio: !!(porCat.get(a) || {}).obrigatorio, opcoes: (porCat.get(a) || {}).opcoes || [] }))
        .sort((a, b) => (b.valor !== '') - (a.valor !== '') || b.obrigatorio - a.obrigatorio),
      visitas_30d: visitas && num(visitas.total_visits), vendas: vend, promocoes: promos, calculo }
  }

  // pedido da tela → só o que MUDA de verdade, já validado
  function mudancas(estado, bloq, pedido) {
    const p = pedido && typeof pedido === 'object' ? pedido : {}, d = {}
    for (const k of Object.keys(p)) if (!CAMPOS.includes(k)) throw erro(`Campo desconhecido: ${k}.`)
    if ('titulo' in p) { const t = String(p.titulo || '').replace(/\s+/g, ' ').trim(); if (t !== estado.titulo) { if (!t) throw erro('O título não pode ficar vazio.'); if (t.length > 60) throw erro(`O título tem ${t.length} letras; o limite é 60.`); d.titulo = t } }
    if ('preco' in p) { const v = num(p.preco); if (v === null || v <= 0 || v > 1e6 || Math.abs(Math.round(v * 100) - v * 100) > 1e-6) throw erro('Preço inválido.'); if (v !== estado.preco) d.preco = r2(v) }
    if ('situacao' in p && p.situacao !== estado.situacao) { if (!['active', 'paused'].includes(p.situacao)) throw erro('Situação inválida: só dá para pausar ou reativar.'); d.situacao = p.situacao }
    if ('descricao' in p) { const t = texto(p.descricao).trim(); if (t !== estado.descricao.trim()) { if (!t) throw erro('A descrição não pode ficar vazia.'); if (t.length > 50000) throw erro('A descrição passou de 50.000 letras.'); if (/<[a-z][^>]*>/i.test(t)) throw erro('A descrição aceita só texto simples, sem código HTML.'); d.descricao = t } }
    if ('ficha' in p) {
      const f = {}
      for (const [k, v0] of Object.entries(p.ficha || {})) {
        if (!/^[A-Z0-9_]{2,80}$/.test(k) || FICHA_BLOQUEADA.test(k)) throw erro(`O item ${k} da ficha técnica não pode ser alterado aqui.`)
        const v = String(v0 === null || v0 === undefined ? '' : v0).trim(); if (v === (estado.ficha[k] || '')) continue
        if (v.length > 255) throw erro(`O item ${k} da ficha técnica está grande demais.`); f[k] = v || null
      }
      if (Object.keys(f).length) d.ficha = f
    }
    if ('fotos' in p) {
      const l = Array.isArray(p.fotos) ? p.fotos.map(String) : []
      if (!l.length) throw erro('O anúncio precisa ter pelo menos uma foto.')
      if (l.length > MAX_FOTOS) throw erro(`No máximo ${MAX_FOTOS} fotos.`)
      if (new Set(l).size !== l.length || l.some((x) => !/^[\w-]{5,80}$/.test(x))) throw erro('Lista de fotos inválida.')
      if (JSON.stringify(l) !== JSON.stringify(estado.fotos)) {
        for (const v of estado.variacoes) if (v.fotos.length && !v.fotos.some((x) => l.includes(x)) && !l.some((x) => !estado.fotos.includes(x))) throw erro('Uma das variações ficaria sem nenhuma foto. Mantenha pelo menos uma foto de cada variação.')
        d.fotos = l
      }
    }
    for (const k of Object.keys(d)) if (bloq[k]) throw erro(`${NOME[k]}: não dá para alterar — ${bloq[k]}.`, 409)
    return d
  }

  async function preparar(empresaId, contaId, itemId, pedido) {
    const id = conferirId(itemId), conta = await contaML(empresaId, contaId)
    const { it, desc, estado } = await ler(conta, id), d = mudancas(estado, permissoes(it), pedido)
    if (!Object.keys(d).length) throw erro('Nada mudou: os dados são iguais aos que já estão no anúncio.')
    const avisos = [], resumo = CAMPOS.filter((c) => c in d).map((c) => (c === 'ficha' ? { campo: c, nome: NOME[c], antes: Object.fromEntries(Object.keys(d.ficha).map((k) => [k, estado.ficha[k] || null])), depois: d.ficha } : { campo: c, nome: NOME[c], antes: estado[c], depois: d[c] }))
    let calculo = null
    if ('preco' in d) {
      calculo = { antes: await calcularPreco(empresaId, conta, it, estado.preco), depois: await calcularPreco(empresaId, conta, it, d.preco) }
      if (!calculo.depois.aprovado) throw erro(`Preço recusado — ${calculo.depois.motivo}`, 409, { calculo })
      if (faixa(d.preco) !== faixa(estado.preco)) avisos.push('O preço novo muda de faixa (R$ 19, R$ 49 ou R$ 79): o Mercado Livre cobra outro valor de envio. O lucro mostrado usa o envio das vendas antigas.')
      let ativas = null
      try { ativas = classificarPromocoes(await mlPromo.promocoesDoItem(conta, id)).ativas } catch (e) { avisos.push('Não consegui conferir as promoções deste anúncio agora.') }
      if (ativas && ativas.length) avisos.push(`O anúncio está em ${ativas.length} promoção(ões): ${ativas.map((a) => a.nome || a.tipo_ml).join(', ')}. Mudar o preço cheio pode tirá-lo delas ou mudar o preço com desconto.`)
    }
    if (it.user_product_id && ['titulo', 'ficha', 'fotos'].some((c) => c in d)) avisos.push('Este produto pode ter outros anúncios ligados a ele no Mercado Livre: título, ficha e fotos mudam também neles.')
    if (d.situacao === 'paused') avisos.push('Pausado, o anúncio some da busca e para de vender até ser reativado.')
    return { conta, it, desc, estado, d, publico: { item_id: id, digital: digital({ estado, d }), resumo, avisos, calculo } }
  }

  // corpo de cada etapa
  function etapa(campo, { it, estado, d }) {
    const vs = estado.variacoes
    if (campo === 'titulo') return it.family_name ? { family_name: d.titulo } : { title: d.titulo }
    if (campo === 'preco') return vs.length ? { variations: vs.map((v) => ({ id: v.id, price: d.preco })) } : { price: d.preco }
    if (campo === 'situacao') return { status: d.situacao }
    if (campo === 'ficha') return { attributes: Object.entries(d.ficha).map(([id, v]) => (v === null ? { id, value_id: null, value_name: null } : v === NAO_SE_APLICA ? { id, value_id: '-1', value_name: null } : { id, value_name: v })) }
    const novas = d.fotos.filter((x) => !estado.fotos.includes(x)), corpo = { pictures: d.fotos.map((id) => ({ id })) }
    if (vs.length) corpo.variations = vs.map((v) => ({ id: v.id, picture_ids: d.fotos.filter((x) => v.fotos.includes(x) || novas.includes(x)).slice(0, 10) }))
    return corpo
  }
  function conferir(campo, d, depois) {
    if (campo === 'ficha') return Object.entries(d.ficha).every(([k, v]) => (depois.ficha[k] || null) === v)
    if (campo === 'fotos') return JSON.stringify(depois.fotos) === JSON.stringify(d.fotos)
    if (campo === 'descricao') return depois.descricao.trim() === d.descricao
    if (campo === 'preco') return depois.preco === d.preco && depois.variacoes.every((v) => v.preco === null || v.preco === d.preco)
    return depois[campo] === d[campo]
  }

  async function aplicar(empresaId, usuario, contaId, itemId, { alteracoes, digital: vista, confirmar } = {}) {
    if (confirmar !== true) throw erro('Confirme a alteração clicando no botão "Confirmar".')
    const p = await preparar(empresaId, contaId, itemId, alteracoes), { conta, desc, estado, d } = p, id = p.publico.item_id
    if (!vista || vista !== p.publico.digital) throw erro('O anúncio mudou desde que você conferiu. Nada foi enviado: confira de novo.', 409, { conferir_de_novo: true })
    // tentativa presa por queda do servidor: libera depois de 10 min
    await sb.from('anuncios_alteracoes').update({ estado: 'erro', resultado: { mensagem: 'interrompida (o servidor reiniciou no meio)' }, atualizado_em: iso() }).eq('item_id', id).eq('estado', 'enviando').lt('criado_em', new Date(agora() - 10 * 6e4).toISOString())
    const { data, error } = await sb.from('anuncios_alteracoes').insert({ empresa_id: empresaId, conta_id: conta.id, item_id: id, titulo: estado.titulo.slice(0, 200), campos: CAMPOS.filter((c) => c in d), antes: estado, depois: d, estado: 'enviando', usuario_id: usuario.id, criado_em: iso(), atualizado_em: iso() }).select('id')
    if (error) {
      if (error.code === '23505') throw erro('Já existe uma alteração em andamento neste anúncio. Espere terminar.', 409)
      log(`[ANUNCIOS] ${id}: histórico não gravado (${error.message})`)
      throw erro(/anuncios_alteracoes/.test(String(error.message)) && /exist|find|schema/i.test(String(error.message)) ? 'Falta rodar o SQL 59 no Supabase: sem o histórico, nada é enviado ao Mercado Livre.' : 'Não foi possível gravar o histórico agora. Nada foi enviado ao Mercado Livre.', 503)
    }
    const reg = Array.isArray(data) ? data[0].id : data.id, etapas = []
    for (const campo of CAMPOS.filter((c) => c in d)) {
      if (etapas.some((e) => !e.ok)) { etapas.push({ campo, nome: NOME[campo], ok: false, nao_enviado: true, mensagem: 'não enviado: a etapa anterior falhou' }); continue }
      try {
        if (campo === 'descricao') await ml.alterarDescricao(conta, id, desc.existe, d.descricao); else await ml.alterar(conta, id, etapa(campo, p))
        etapas.push({ campo, nome: NOME[campo], ok: true })
      } catch (e) { etapas.push({ campo, nome: NOME[campo], ok: false, incerto: !e.statusML || e.statusML >= 500, mensagem: explicarErro(e).slice(0, 500) }) }
    }
    // conferência: o que vale é o que o Mercado Livre mostra agora
    let perdidos = [], leu = false
    try {
      const depois = (await ler(conta, id)).estado; leu = true
      for (const e of etapas) { if (e.nao_enviado) continue; e.conferido = conferir(e.campo, d, depois); if (e.incerto && e.conferido) { e.ok = true; e.mensagem = 'o Mercado Livre demorou, mas a alteração foi aplicada' } }
      perdidos = Object.keys(estado.ficha).filter((k) => !(k in depois.ficha) && !(d.ficha && k in d.ficha))
    } catch (e) { /* sem leitura: fica "não conferido" */ }
    const okN = etapas.filter((e) => e.ok).length, final = okN === etapas.length ? 'aplicado' : okN ? 'parcial' : etapas.some((e) => e.incerto) ? 'erro' : 'recusado'
    const resultado = { etapas, conferido: leu, ficha_perdida: perdidos }
    const { error: e2 } = await sb.from('anuncios_alteracoes').update({ estado: final, resultado, atualizado_em: iso() }).eq('id', reg)
    if (e2) log(`[ANUNCIOS] ${id}: resultado não gravado (${e2.message})`)
    log(`[ANUNCIOS][auditoria] ${conta.nickname} ${id}: ${CAMPOS.filter((c) => c in d).join(', ')} → ${final}, por ${usuario.id}`)
    return { id: reg, estado: final, ...resultado }
  }

  async function historico(empresaId, contaId, itemId) {
    const id = conferirId(itemId), conta = await contaML(empresaId, contaId)
    const { data, error } = await sb.from('anuncios_alteracoes').select('id, campos, antes, depois, estado, resultado, criado_em').eq('empresa_id', empresaId).eq('conta_id', conta.id).eq('item_id', id).order('criado_em', { ascending: false }).limit(30)
    if (error) return { falta_sql: true, alteracoes: [] }
    return { alteracoes: (data || []).map((x) => {
      if ((x.campos || []).includes('novo_anuncio')) return { id: x.id, campos: [`Anúncio novo criado a partir deste${x.resultado && x.resultado.novo_item ? `: ${x.resultado.novo_item}` : ''}`], estado: x.estado, resultado: x.resultado, criado_em: x.criado_em, voltar: null }
      if ((x.campos || []).includes('tipo')) return { id: x.id, campos: [x.depois.tipo === 'gold_special' ? 'Premium → Clássico' : 'Clássico → Premium'], estado: x.estado, resultado: x.resultado, criado_em: x.criado_em, voltar: null }
      if ((x.campos || []).includes('sku')) return { id: x.id, campos: [`SKU: ${x.antes.sku} → ${x.depois.sku}`], estado: x.estado, resultado: x.resultado, criado_em: x.criado_em, voltar: null }
      const voltar = {} // o que reenviar para desfazer
      for (const c of x.campos || []) voltar[c] = c === 'ficha' ? Object.fromEntries(Object.keys(x.depois.ficha || {}).map((k) => [k, (x.antes.ficha || {})[k] || ''])) : x.antes[c]
      return { id: x.id, campos: (x.campos || []).map((c) => NOME[c]), estado: x.estado, resultado: x.resultado, criado_em: x.criado_em, voltar }
    }) }
  }

  async function enviarFoto(empresaId, contaId, bytes, tipo) {
    const conta = await contaML(empresaId, contaId)
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw erro('Escolha uma foto.')
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8, png = bytes.slice(0, 4).toString('hex') === '89504e47'
    if (!jpg && !png) throw erro('A foto precisa ser JPG ou PNG.')
    let r
    try { r = await ml.enviarFoto(conta, bytes, png ? 'image/png' : 'image/jpeg') } catch (e) { throw erro(explicarErro(e), 409) }
    if (!r || !r.id) throw erro('O Mercado Livre não aceitou a foto.', 409)
    const v = (r.variations || [])[0] || {}
    return { foto: { id: String(r.id), url: v.secure_url || v.url || null, tamanho: r.max_size || v.size || null } }
  }

  async function calcular(empresaId, contaId, itemId, preco) {
    const id = conferirId(itemId), conta = await contaML(empresaId, contaId), v = num(preco)
    if (v === null || v <= 0 || v > 1e6) throw erro('Preço inválido.')
    return { calculo: await calcularPreco(empresaId, conta, await ml.item(conta, id), r2(v)) }
  }
  return { abrir, preparar: async (...a) => (await preparar(...a)).publico, aplicar, historico, enviarFoto, calcular }
}

module.exports = { criarServicoAnuncios, criarClienteAnuncios, CAMPOS, explicarErro }
