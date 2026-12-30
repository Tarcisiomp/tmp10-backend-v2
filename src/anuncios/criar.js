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
// ENTRE CONTAS (24/12/2026): anuncio.conta_origem = conta onde está o modelo; a conta da rota é onde o anúncio NASCE.
//   • só quando o produto ainda NÃO existe na conta de destino: mesmo SKU ou SKU equivalente (equivalencia.js) é recusado;
//   • texto próprio: descrição igual ou quase igual à do modelo é recusada, além do título repetido;
//   • fotos: só as do modelo, enviadas pelo endereço (cada conta guarda a sua cópia). Preço e estoque são os da tela, nunca copiados;
//   • as duas contas precisam ser da empresa da sessão. O anúncio modelo nunca é alterado.
// Não copia: vendas, avaliações, promoções nem Ads. Modelo de catálogo ou com variações não é aceito.
const crypto = require('crypto')
const { calcularItem, avaliarBloqueio, r2 } = require('../promocoes/calculo')
const { chaveProduto, quantidadeDoTitulo, ehTela, tituloDeTela } = require('./equivalencia')

const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const erro = (msg, status = 400, extra = {}) => Object.assign(new Error(msg), { status, ...extra })
const NAO_COPIAR = /^(SELLER_SKU|ITEM_CONDITION|LISTING_|CATALOG|SYI_|PRODUCT_FEATURES|SHIPMENT_|PACKAGE_)/
const SO_LEITURA_PEDIDO = /^(SELLER_SKU|GTIN|EMPTY_GTIN_REASON|SELLER_PACKAGE_)/ // copiados do modelo, não alterados pela tela
// "Kit 5 Tela, Ralo" e "tela RALO kit 5" são o mesmo título
const chaveTitulo = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').sort().join(' ')

// quanto da descrição nova é cópia da antiga: parte das sequências de 4 palavras que já estavam no modelo (0 a 1)
const pedacos = (t) => { const w = String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' '), s = new Set(); for (let i = 0; i + 4 <= w.length; i++) s.add(w.slice(i, i + 4).join(' ')); return s }
const copiaDe = (novo, antigo) => { const a = pedacos(novo), b = pedacos(antigo); return a.size && b.size ? [...a].filter((x) => b.has(x)).length / a.size : 0 }
const MAX_COPIA = 0.5
// PACOTE DO MESMO PRODUTO (29/12/2026): em algumas categorias o Mercado Livre exige o código de barras mesmo em kit. A regra dele
// (ajuda/Codigo-universal-de-produto_3430): pacote com vários produtos IGUAIS leva o código de 1 unidade. codigo_barras: 'unidade' usa
// o código do anúncio modelo, e só vale se o SKU for "kit<n>" + SKU do modelo (ou o mesmo SKU, entre contas) e a ficha disser Pack de n.
function pacoteDaUnidade(sku, skuModelo, ficha) {
  const m = /^kit(\d{1,3})(.+)$/i.exec(String(sku || '')), igual = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(), v = (id) => String((ficha.get(id) || {}).value_name || '').trim()
  return !!m && Number(m[1]) >= 2 && (igual(m[2], skuModelo) || igual(sku, skuModelo)) && /^pack$/i.test(v('SALE_FORMAT')) && Number(v('UNITS_PER_PACK')) === Number(m[1])
}

// EAN/GTIN com o último dígito certo (evita código digitado errado)
const gtinValido = (g) => /^(\d{8}|\d{12,14})$/.test(g) && [...g].reverse().reduce((t, d, i) => t + Number(d) * (i % 2 ? 3 : 1), 0) % 10 === 0

const { criarCompletar, medidasDigitadas, MEDIDAS } = require('./completar')

function criarNovoAnuncio({ sb, ml, apoio, log = console.log, agora = () => Date.now(), explicarErro, esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const { contaML, impostoDaEmpresa, tarifa, freteDaLoja } = apoio
  const iso = () => new Date(agora()).toISOString()
  const dados = criarCompletar({ sb, ml, contaML })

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
  // anúncios da conta de destino que já vendem este produto (espelho; encerrado não conta)
  async function jaNaConta(empresaId, conta, sku) {
    const chave = chaveProduto(sku), iguais = [], semSku = []; let lidos = 0
    for (let p = 0; ; p++) {
      const { data, error } = await sb.from('promocoes_anuncios').select('item_id, titulo, sku, status_ml').eq('empresa_id', empresaId).eq('conta_id', conta.id).order('item_id', { ascending: true }).range(p * 1000, p * 1000 + 999)
      if (error || !Array.isArray(data)) throw erro('Não consegui conferir os produtos que já existem na conta de destino. Nada foi criado.', 500)
      lidos += data.length
      for (const x of data) {
        if (x.status_ml === 'closed') continue
        if (chaveProduto(x.sku) === chave) iguais.push(x.item_id)
        else if (!x.sku && ehTela(chave) && tituloDeTela(x.titulo) && quantidadeDoTitulo(x.titulo) === quantidadeDe(chave)) semSku.push(x.item_id)
      }
      if (data.length < 1000) break
      if (p >= 60) throw erro('Anúncios demais para conferir a conta de destino.', 500)
    }
    if (!lidos) throw erro('A conta de destino ainda não tem a lista de anúncios no TMP10. Clique em "Atualizar anúncios do Mercado Livre" nela antes.', 409)
    return { iguais, semSku }
  }
  const quantidadeDe = (chave) => { const m = String(chave).match(/^tela:(\d+)x/) || []; if (m[1]) return Number(m[1]); const k = String(chave).match(/^tela:misto:(\d+)x10\+(\d+)x15/); return k ? Number(k[1]) + Number(k[2]) : null }
  async function doMesmoSku(conta, sku) {
    const ids = await ml.anunciosDoSku(conta, sku), l = []
    for (const id of ids.slice(0, 60)) l.push(await ml.item(conta, id))
    return l.filter((i) => i && i.id)
  }
  const tituloDe = (i) => i.family_name || i.title || ''

  async function preparar(empresaId, contaId, modeloId, pedido) {
    const p = pedido && typeof pedido === 'object' ? pedido : {}, conta = await contaML(empresaId, contaId)
    const entreContas = !!p.conta_origem && String(p.conta_origem) !== String(contaId)
    const origem = entreContas ? await contaML(empresaId, String(p.conta_origem)) : conta
    const m = await ml.item(origem, modeloId)
    if (!m || String(m.id) !== modeloId || String(m.seller_id || '') !== String(origem.ml_user_id || '')) throw erro(entreContas ? 'O anúncio modelo não é da conta de origem.' : 'Este anúncio não é desta conta.', 404)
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
    const enderecos = new Map((m.pictures || []).map((f) => [String(f.id), f.secure_url || f.url || null]))
    if (entreContas && fotos.some((f) => !/^https?:\/\//.test(enderecos.get(f) || ''))) throw erro('Entre contas, use só as fotos do anúncio modelo.')

    // entre contas: o produto não pode existir no destino e o texto precisa ser próprio
    let parecidos = []
    if (entreContas) {
      const ja = await jaNaConta(empresaId, conta, sku)
      if (ja.iguais.length) throw erro(`${conta.nickname} já tem este produto (${ja.iguais.slice(0, 3).join(', ')}). Melhore o anúncio que já existe em vez de criar outro.`, 409, { ja_existe: ja.iguais })
      parecidos = ja.semSku
      if (copiaDe(descricao, (await ml.descricao(origem, modeloId)).texto) > MAX_COPIA) throw erro('A descrição está quase igual à do anúncio modelo. Escreva um texto próprio para esta conta.', 409)
    }

    // título diferente de tudo o que já existe
    const chave = chaveTitulo(titulo), daSku = await doMesmoSku(conta, sku)
    const igual = (await titulosDaEmpresa(empresaId)).get(chave) || (chaveTitulo(tituloDe(m)) === chave ? modeloId : null) || (daSku.find((i) => chaveTitulo(tituloDe(i)) === chave) || {}).id
    if (igual) throw erro(`Já existe um anúncio com este título (${igual}). Mude as palavras: trocar só a ordem não conta.`, 409)

    const noDestino = daSku.filter((i) => i.status !== 'closed')
    if (entreContas && noDestino.length) throw erro(`${conta.nickname} já tem este produto (${noDestino.slice(0, 3).map((i) => i.id).join(', ')}). Melhore o anúncio que já existe em vez de criar outro.`, 409, { ja_existe: noDestino.map((i) => i.id) })

    // conta do preço pelo SKU
    const { data: prods, error } = await sb.from('products').select('sku, name, custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros').eq('empresa_id', empresaId).eq('sku', sku).limit(2)
    if (error) throw erro('Não consegui ler o custo do produto agora.', 500)
    if (!prods || prods.length !== 1) throw erro(`O SKU ${sku} não está cadastrado nos produtos do TMP10.`, 409)
    const t = await tarifa(conta, { preco: r2(preco), categoria: m.category_id, tipoAnuncio: m.listing_type_id })
    // o modelo de 1 unidade costuma custar menos de R$ 79 (sem frete grátis); o pacote acima disso tem frete grátis obrigatório
    const pacote = String(p.codigo_barras || '').trim() === 'unidade', gratis = preco >= 79 && (pacote || !!(m.shipping && m.shipping.free_shipping))
    let f = null; try { f = await freteDaLoja(origem, { item_id: modeloId, frete_gratis: !!(m.shipping && m.shipping.free_shipping) }) } catch (e) { f = null }
    if (pacote && gratis) {
      const g = medidasDigitadas(p.embalagem), n = (id) => parseInt(g[id], 10); if (!g) throw erro('Informe a embalagem do pacote.')
      const d = await ml.freteEstimado(conta, { medidas: `${n(MEDIDAS[0])}x${n(MEDIDAS[1])}x${n(MEDIDAS[2])},${n(MEDIDAS[3])}`, preco: r2(preco), tipo: m.listing_type_id }).catch(() => null), v = d && d.coverage && d.coverage.all_country ? num(d.coverage.all_country.list_cost) : null
      if (v === null) throw erro('Não consegui calcular o frete grátis deste pacote agora. Nada foi criado.', 409); f = { valor: v }
    }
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
    // embalagem e código de barras: o que falta vem de anúncios do MESMO produto nas contas da empresa
    const completados = [], digitada = medidasDigitadas(p.embalagem), falta = !digitada && !MEDIDAS.every((id) => ficha.has(id)), cod = String(p.codigo_barras || '').trim()
    if (cod && !['kit', 'unidade'].includes(cod) && !/^\d{8,14}$/.test(cod)) throw erro('Código de barras inválido.')
    const iguaisDados = falta || (cod && !['kit', 'unidade'].includes(cod)) ? await dados.procurar(empresaId, sku) : []
    if (digitada) { for (const id of MEDIDAS) ficha.set(id, { id, value_name: digitada[id] }); completados.push(`Embalagem digitada: ${MEDIDAS.map((id) => digitada[id]).join(' x ')}.`) }
    if (falta) {
      const e = dados.escolherMedidas(iguaisDados)
      if (e) { for (const id of MEDIDAS) ficha.set(id, { id, value_name: e.medidas[id] }); completados.push(`Embalagem (${MEDIDAS.map((id) => e.medidas[id]).join(' x ')}) copiada do anúncio ${e.item}, em ${e.conta}.${e.divergentes ? ' Há anúncios com outra medida: confira.' : ''}`) }
    }
    if (cod === 'kit') {
      const o = (((cat || []).find((a) => a.id === 'EMPTY_GTIN_REASON') || {}).values || []).find((v) => /\bkit\b/i.test(v.name || ''))
      if (!o) throw erro('Esta categoria não aceita "kit" como motivo para ficar sem código de barras.', 409)
      ficha.delete('GTIN'); ficha.set('EMPTY_GTIN_REASON', { id: 'EMPTY_GTIN_REASON', ...(o.id ? { value_id: String(o.id) } : {}), value_name: o.name }); completados.push(`Sem código de barras. Motivo informado: ${o.name}.`)
    } else if (cod === 'unidade') {
      let g = String((atr.find((a) => a.id === 'GTIN') || {}).value_name || '').split(',')[0].trim(), doCadastro = false
      if (!pacoteDaUnidade(sku, skuModelo, ficha)) throw erro('O código da unidade só vale para pacote do mesmo produto do anúncio modelo: SKU "kit" + quantidade + SKU do modelo, e ficha com Formato de venda "Pack" e a mesma quantidade.', 409)
      // 30/12/2026: o anúncio modelo não tem código? Usa o que está no cadastro do produto (de 1 unidade) no TMP10
      if (!g) {
        const { data: cad, error: eCad } = await sb.from('products').select('sku, barcode').eq('empresa_id', empresaId).eq('sku', skuModelo).limit(2)
        if (eCad) throw erro('Não consegui ler o código de barras do produto agora.', 500)
        g = cad && cad.length === 1 ? String(cad[0].barcode || '').trim() : ''
        if (g && !gtinValido(g)) throw erro(`O código de barras ${g}, do cadastro de ${skuModelo}, está errado. Confira na embalagem.`, 409)
        doCadastro = !!g
      }
      if (!/^\d{8,14}$/.test(g)) throw erro('O anúncio modelo não tem código de barras, nem o cadastro do produto.', 409)
      ficha.delete('EMPTY_GTIN_REASON'); ficha.set('GTIN', { id: 'GTIN', value_name: g }); completados.push(`Código de barras da unidade (${g}${doCadastro ? ', do cadastro do produto' : ''}), como o Mercado Livre pede para pacote de produtos iguais.`)
    } else if (cod) {
      const x = iguaisDados.find((a) => a.gtin.split(',').map((g) => g.trim()).includes(cod)); if (!x) throw erro('Este código de barras não está em nenhum anúncio deste produto. Nada foi criado.', 409)
      ficha.delete('EMPTY_GTIN_REASON'); ficha.set('GTIN', { id: 'GTIN', value_name: cod }); completados.push(`Código de barras ${cod} copiado do anúncio ${x.item}, em ${x.conta}.`)
    }
    // título ou "família": quem manda é o cadastro da conta onde o anúncio nasce
    let porFamilia = !!m.family_name
    if (entreContas) { const v = await ml.vendedor(conta); porFamilia = Array.isArray(v && v.tags) && v.tags.includes('user_product_seller') }
    const corpo = { ...(porFamilia ? { family_name: titulo } : { title: titulo }), category_id: m.category_id, price: r2(preco), currency_id: m.currency_id || 'BRL', available_quantity: estoque, buying_mode: 'buy_it_now', listing_type_id: m.listing_type_id, condition: m.condition || 'new',
      pictures: fotos.map((id) => (entreContas ? { source: enderecos.get(id) } : { id })), attributes: [...ficha.values(), { id: 'SELLER_SKU', value_name: sku }],
      sale_terms: (m.sale_terms || []).filter((x) => /^WARRANTY_/.test(x.id) && x.value_name).map((x) => ({ id: x.id, ...(x.value_id ? { value_id: x.value_id } : {}), value_name: x.value_name })),
      shipping: { mode: (m.shipping || {}).mode || 'me2', local_pick_up: !!(m.shipping || {}).local_pick_up, free_shipping: gratis } }
    const avisos = [...completados]
    if (daSku.length) avisos.push(`Esta conta já tem ${daSku.length} anúncio(s) com o SKU ${sku}. O Mercado Livre pode tratar anúncios do mesmo produto como repetidos, mesmo com título diferente.`)
    if (entreContas) avisos.push(`O envio usado na conta é o do anúncio modelo, em ${origem.nickname}. Confira na primeira venda em ${conta.nickname}.`)
    if (parecidos.length) avisos.push(`${conta.nickname} tem ${parecidos.length} anúncio(s) SEM SKU de tela com a mesma quantidade (${parecidos.slice(0, 3).join(', ')}). Confira se não é o mesmo produto.`)
    return { conta, origem, entreContas, m, corpo, descricao, publico: { modelo: modeloId, digital: crypto.createHash('sha256').update(JSON.stringify([conta.id, corpo, descricao])).digest('hex'), resumo: { conta: conta.nickname, conta_origem: entreContas ? origem.nickname : null, titulo, sku, produto: prods[0].name || null, preco: r2(preco), estoque, fotos, descricao, ficha: Object.fromEntries([...ficha.values()].filter((a) => !SO_LEITURA_PEDIDO.test(a.id)).map((a) => [a.id, a.value_name])) }, calculo, avisos } }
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
    log(`[ANUNCIOS][auditoria] ${conta.nickname}: CRIADO ${id} a partir de ${modeloId}${p.entreContas ? ` da conta ${p.origem.nickname}` : ''} (SKU ${r.sku}, R$ ${r.preco}, ${resultado.situacao}) por ${usuario.id}`)
    return resultado
  }
  // só leitura: o que cada anúncio do mesmo produto tem de embalagem e código de barras
  async function dadosDoProduto(empresaId, contaId, itemId) {
    const conta = await contaML(empresaId, contaId), m = await ml.item(conta, itemId)
    if (!m || String(m.seller_id || '') !== String(conta.ml_user_id || '')) throw erro('Este anúncio não é desta conta.', 404)
    const sku = ((m.attributes || []).find((a) => a.id === 'SELLER_SKU') || {}).value_name || m.seller_custom_field || ''
    if (!sku) throw erro('Este anúncio está sem SKU.', 409)
    const cat = await ml.fichaDaCategoria(conta, m.category_id), motivos = (((cat || []).find((a) => a.id === 'EMPTY_GTIN_REASON') || {}).values || []).map((v) => v.name), anuncios = await dados.procurar(empresaId, sku)
    return { sku, categoria: m.category_id, motivos_sem_codigo: motivos, embalagem: dados.escolherMedidas(anuncios), anuncios }
  }
  return { preparar: async (...a) => (await preparar(...a)).publico, criar, dadosDoProduto }
}

module.exports = { criarNovoAnuncio, chaveTitulo }
