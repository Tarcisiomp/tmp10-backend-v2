// CRIAR ANÚNCIO DO ZERO, COM VARIAÇÃO DE COR (28/12/2026) — produto que ainda não existe em nenhuma conta do Mercado Livre.
//
//   • mesma proteção do criar.js: conferir → mostrar → criar com confirmar=true e a MESMA impressão digital; histórico (SQL 59) ANTES;
//   • preço com prejuízo, SKU sem cadastro/custo, título repetido na empresa ou SKU que já está à venda na conta: recusado;
//   • conta com a tag user_product_seller (modelo novo do ML): cada cor é um anúncio com o MESMO family_name e o ML mostra as cores
//     juntas. Conta no modelo antigo: um anúncio só, com variations;
//   • resposta perdida NUNCA repete o envio: procura pelo SKU antes de dizer que falhou. Se uma cor for recusada, as outras continuam e
//     a resposta diz qual faltou; conferindo de novo, só as que faltam são criadas.
const crypto = require('crypto')
const { calcularItem, avaliarBloqueio, r2 } = require('../promocoes/calculo')

const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const erro = (m, status = 400, extra = {}) => Object.assign(new Error(m), { status, ...extra })
const TRAVADOS = /^(SELLER_SKU|COLOR|GTIN|EMPTY_GTIN_REASON|ITEM_CONDITION|LISTING_|CATALOG|SYI_|SELLER_PACKAGE_|PACKAGE_|SHIPMENT_)/
const TIPOS = ['gold_special', 'gold_pro']

function criarDoZero({ sb, ml, apoio, chaveTitulo, explicarErro, log = console.log, agora = () => Date.now(), esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const skuDe = (i) => String(((i.attributes || []).find((a) => a.id === 'SELLER_SKU') || {}).value_name || i.seller_custom_field || '').trim()
  const { contaML, impostoDaEmpresa, tarifa, freteDaLoja } = apoio, iso = () => new Date(agora()).toISOString(), ocupadas = new Set()

  async function categorias(empresaId, contaId, { titulo, categoria } = {}) {
    const conta = await contaML(empresaId, contaId), t = String(titulo || '').trim().slice(0, 120)
    if (!categoria && t.length < 5) throw erro('Escreva o nome do produto.')
    const l = categoria ? [{ category_id: String(categoria), category_name: null }] : (await ml.sugerirCategoria(conta, t)) || [], o = []
    for (const c of l.slice(0, 4)) { if (!/^MLB\d{1,10}$/.test(c.category_id)) throw erro('Categoria inválida.')
      o.push({ id: c.category_id, nome: c.category_name, dominio: c.domain_name || null, ficha: ((await ml.fichaDaCategoria(conta, c.category_id)) || []).filter((a) => !(a.tags || {}).read_only && !(a.tags || {}).hidden).map((a) => ({ id: a.id, nome: a.name, obrigatorio: !!(a.tags || {}).required, variacao: !!(a.tags || {}).allow_variations, valores: (a.values || []).slice(0, 40).map((v) => v.name) })) }) }
    return { categorias: o, por_familia: ehFamilia(await ml.vendedor(conta)) }
  }
  const ehFamilia = (v) => Array.isArray(v && v.tags) && v.tags.includes('user_product_seller')

  async function preparar(empresaId, contaId, pedido) {
    const p = pedido && typeof pedido === 'object' ? pedido : {}, conta = await contaML(empresaId, contaId)
    const titulo = String(p.titulo || '').replace(/\s+/g, ' ').trim(), descricao = String(p.descricao || '').replace(/\r\n?/g, '\n').trim(), preco = num(p.preco), cat = String(p.categoria || ''), tipo = String(p.tipo || 'gold_special')
    if (titulo.length < 15 || titulo.length > 60) throw erro(`O título precisa ter de 15 a 60 letras (tem ${titulo.length}).`)
    if (descricao.length < 50 || descricao.length > 50000 || /<[a-z][^>]*>/i.test(descricao)) throw erro('Escreva a descrição só com texto simples (mínimo de 50 letras).')
    if (!(preco > 0) || preco > 1e6) throw erro('Preço inválido.')
    if (!/^MLB\d{1,10}$/.test(cat)) throw erro('Escolha a categoria.'); if (!TIPOS.includes(tipo)) throw erro('Tipo de anúncio inválido.')
    const e = p.embalagem || {}, med = ['altura', 'largura', 'comprimento', 'peso'].map((k) => num(e[k])); if (med.some((v) => !Number.isInteger(v) || v < 1) || med.slice(0, 3).some((v) => v > 200) || med[3] > 100000) throw erro('Informe a embalagem: altura, largura e comprimento em cm e peso em gramas (números inteiros).')
    const foto = (l, min) => { const f = (Array.isArray(l) ? l : []).map(String); if (f.length < min || f.length > 12 || new Set(f).size !== f.length || f.some((x) => !/^[\w-]{5,80}$/.test(x))) throw erro('Fotos inválidas: use de 1 a 12, sem repetir.'); return f }
    const comuns = foto(p.fotos, 0), ops = (Array.isArray(p.opcoes) ? p.opcoes : []).map((o) => ({ cor: String((o || {}).cor || '').trim(), sku: String((o || {}).sku || '').trim(), estoque: num((o || {}).estoque), fotos: foto((o || {}).fotos, 1) }))
    if (!ops.length || ops.length > 30) throw erro('Informe de 1 a 30 cores.')
    for (const o of ops) { if (!o.cor || o.cor.length > 40) throw erro('Informe o nome de cada cor.'); if (!o.sku || o.sku.length > 100) throw erro(`Informe o SKU da cor ${o.cor}.`); if (!Number.isInteger(o.estoque) || o.estoque < 1 || o.estoque > 99999) throw erro(`Informe o estoque da cor ${o.cor}.`) }
    for (const k of ['cor', 'sku']) if (new Set(ops.map((o) => o[k].toLowerCase())).size !== ops.length) throw erro(`Há ${k === 'cor' ? 'cor' : 'SKU'} repetido.`)

    // o que já está à venda nesta conta: a mesma família (tentativa anterior) é pulada; em outro anúncio, recusa
    const chave = chaveTitulo(titulo), feitas = []
    for (const o of ops) for (const id of (await ml.anunciosDoSku(conta, o.sku)).slice(0, 20)) { const i = await ml.item(conta, id); if (!i || i.status === 'closed') continue
      if (chaveTitulo(i.family_name || i.title) !== chave) throw erro(`${conta.nickname} já vende o SKU ${o.sku} (${id}).`, 409, { ja_existe: id }); feitas.push({ cor: o.cor, item: id }) }
    const faltam = ops.filter((o) => !feitas.some((f) => f.cor === o.cor)); if (!faltam.length) throw erro('Todas as cores já estão nesta conta.', 409, { ja_existe: feitas })
    if (!feitas.length) for (let g = 0; ; g++) { const { data, error } = await sb.from('promocoes_anuncios').select('item_id, titulo').eq('empresa_id', empresaId).order('item_id', { ascending: true }).range(g * 1000, g * 1000 + 999)
      if (error || !Array.isArray(data)) throw erro('Não consegui conferir os títulos que já existem. Nada foi criado.', 500)
      const x = data.find((y) => chaveTitulo(y.titulo) === chave); if (x) throw erro(`Já existe um anúncio com este título (${x.item_id}). Mude as palavras.`, 409); if (data.length < 1000 || g >= 60) break }

    // conta do preço, cor por cor
    const { data: prods, error } = await sb.from('products').select('sku, name, custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros').eq('empresa_id', empresaId).in('sku', ops.map((o) => o.sku)); if (error) throw erro('Não consegui ler os custos agora.', 500)
    const t = await tarifa(conta, { preco: r2(preco), categoria: cat, tipoAnuncio: tipo }), gratis = preco >= 79, fake = 'MLB0' + (parseInt(crypto.createHash('sha256').update(conta.id + chave).digest('hex').slice(0, 10), 16) % 1e10).toString().padStart(10, '0')
    let f = null; if (gratis) { const d = await ml.freteEstimado(conta, { medidas: `${med[0]}x${med[1]}x${med[2]},${med[3]}`, preco: r2(preco), tipo }).catch(() => null), v = d && d.coverage && d.coverage.all_country ? num(d.coverage.all_country.list_cost) : null; if (v === null) throw erro('Não consegui calcular o frete grátis deste pacote agora. Nada foi criado.', 409); f = { valor: v } } else { try { f = await freteDaLoja(conta, { item_id: fake, frete_gratis: false }) } catch (x) { f = null } }
    const imposto = await impostoDaEmpresa(empresaId); let pior = null
    for (const o of ops) { const pr = (prods || []).filter((x) => x.sku === o.sku); if (pr.length !== 1) throw erro(`O SKU ${o.sku} não está cadastrado nos produtos do TMP10.`, 409)
      const k = calcularItem({ precoOriginal: r2(preco), descontoPct: 0, produto: pr[0], impostoPct: imposto, tarifa: t, frete: f }), av = avaliarBloqueio(k, { margemMinimaPct: null, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
      const c = { preco: r2(preco), lucro: k.lucro, margem_pct: k.margem_pct, custo: k.custo_produto, comissao: k.comissao, taxas: k.taxas, envio: k.frete, imposto: k.impostos }; if (!av.aprovado) throw erro(`Preço recusado na cor ${o.cor} — ${av.motivo}`, 409, { calculo: c }); if (!pior || c.lucro < pior.lucro) pior = c }

    // ficha técnica
    const fc = (await ml.fichaDaCategoria(conta, cat)) || [], porId = new Map(fc.map((a) => [a.id, a])), ficha = new Map(), avisos = []
    for (const [id, v0] of Object.entries(p.ficha || {})) { const v = String(v0 ?? '').trim(); if (!/^[A-Z0-9_]{2,80}$/.test(id) || TRAVADOS.test(id) || ((porId.get(id) || {}).tags || {}).read_only || v.length > 255) throw erro(`O item ${id} da ficha técnica não pode ser usado aqui.`); if (v) ficha.set(id, { id, value_name: v }) }
    const falta = fc.filter((a) => (a.tags || {}).required && !ficha.has(a.id) && !TRAVADOS.test(a.id)); if (falta.length) throw erro(`O Mercado Livre exige na ficha técnica: ${falta.map((a) => `${a.name} (${a.id})`).join(', ')}.`)
    if (!porId.has('COLOR')) throw erro('Esta categoria não tem variação de cor.', 409)
    const semCod = (((porId.get('EMPTY_GTIN_REASON') || {}).values) || []).find((v) => /n[ãa]o tem c[óo]digo/i.test(v.name || '')); if (semCod) ficha.set('EMPTY_GTIN_REASON', { id: 'EMPTY_GTIN_REASON', value_id: String(semCod.id), value_name: semCod.name })
    ;['HEIGHT', 'WIDTH', 'LENGTH', 'WEIGHT'].forEach((k, i) => ficha.set('SELLER_PACKAGE_' + k, { id: 'SELLER_PACKAGE_' + k, value_name: `${med[i]} ${i === 3 ? 'g' : 'cm'}` }))
    const familia = ehFamilia(await ml.vendedor(conta)), base = { category_id: cat, currency_id: 'BRL', buying_mode: 'buy_it_now', listing_type_id: tipo, condition: 'new', shipping: { mode: 'me2', local_pick_up: false, free_shipping: gratis } }
    const juntar = (o) => [...new Set([...o.fotos, ...comuns])].slice(0, 12), corpos = familia
      ? faltam.map((o) => ({ cores: [o.cor], skus: [o.sku], corpo: { ...base, family_name: titulo, price: r2(preco), available_quantity: o.estoque, pictures: juntar(o).map((id) => ({ id })), attributes: [...ficha.values(), { id: 'COLOR', value_name: o.cor }, { id: 'SELLER_SKU', value_name: o.sku }] } }))
      : [{ cores: ops.map((o) => o.cor), skus: ops.map((o) => o.sku), corpo: { ...base, title: titulo, price: r2(preco), pictures: [...new Set([...comuns, ...ops.flatMap((o) => o.fotos)])].map((id) => ({ id })), attributes: [...ficha.values()],
          variations: ops.map((o) => ({ attribute_combinations: [{ id: 'COLOR', value_name: o.cor }], price: r2(preco), available_quantity: o.estoque, picture_ids: juntar(o), attributes: [{ id: 'SELLER_SKU', value_name: o.sku }] })) } }]
    if (!familia && corpos[0].corpo.pictures.length > 12) throw erro('Nesta conta, a soma das fotos passa de 12.')
    if (feitas.length) avisos.push(`Já criadas antes: ${feitas.map((x) => `${x.cor} (${x.item})`).join(', ')}.`)
    return { conta, corpos, titulo, descricao, fake, publico: { digital: crypto.createHash('sha256').update(JSON.stringify([conta.id, corpos, descricao])).digest('hex'), modelo: familia ? 'um anúncio por cor, agrupados' : 'um anúncio com variações', resumo: { conta: conta.nickname, titulo, preco: r2(preco), cores: faltam.map((o) => ({ cor: o.cor, sku: o.sku, estoque: o.estoque })) }, calculo: pior, avisos } }
  }

  // liga o anúncio ao estoque do TMP10 (mesmo vínculo da importação de produtos): vendeu em uma conta, as outras acompanham
  async function ligar(empresaId, conta, itemId) {
    const i = await ml.item(conta, itemId); if (!i || String(i.seller_id || '') !== String(conta.ml_user_id || '')) throw erro(`${itemId} não é desta conta.`, 404)
    const pares = (i.variations || []).length ? i.variations.map((v) => skuDe(v)) : [skuDe(i)]; if ((i.variations || []).length > 1) throw erro(`${itemId} tem variações: ligue pela tela Estoque → Variações.`, 409)
    const sku = pares[0]; if (!sku) throw erro(`${itemId} está sem SKU.`, 409)
    const { data: p, error } = await sb.from('products').select('sku').eq('empresa_id', empresaId).in('sku', [sku]); if (error) throw erro('Não consegui ler os produtos agora.', 500); if (!p || p.length !== 1) throw erro(`O SKU ${sku} não está cadastrado no TMP10.`, 409)
    const r = await sb.from('product_ml_links').upsert({ empresa_id: empresaId, sku, account_nickname: conta.nickname, ml_item_id: String(i.id), ml_user_id: conta.ml_user_id, quantity: num(i.available_quantity) || 0, updated_at: iso() }, { onConflict: 'account_nickname,ml_item_id' }); if (r && r.error) throw erro('Não foi possível gravar a ligação com o estoque.', 500)
    return { item: String(i.id), sku }
  }
  async function ligarEstoque(empresaId, usuario, contaId, itens) {
    const conta = await contaML(empresaId, contaId), l = [...new Set((Array.isArray(itens) ? itens : []).map(String))]; if (!l.length || l.length > 50 || l.some((x) => !/^MLB\d{5,15}$/.test(x))) throw erro('Informe de 1 a 50 anúncios.')
    const ligados = [], fora = []; for (const id of l) try { ligados.push(await ligar(empresaId, conta, id)) } catch (e) { fora.push({ item: id, motivo: e.message }) }
    log(`[ANUNCIOS][auditoria] ${conta.nickname}: ${ligados.length} anúncio(s) ligado(s) ao estoque por ${usuario.id}`); return { ligados, fora }
  }

  async function criar(empresaId, usuario, contaId, { anuncio, digital, confirmar } = {}) {
    if (confirmar !== true) throw erro('Confirme clicando em "Criar anúncio".'); if (ocupadas.has(contaId)) throw erro('Já existe uma criação em andamento nesta conta.', 409)
    ocupadas.add(contaId)
    try {
      const p = await preparar(empresaId, contaId, anuncio), { conta, corpos, descricao } = p; if (!digital || digital !== p.publico.digital) throw erro('Algo mudou desde que você conferiu. Nada foi criado: confira de novo.', 409, { conferir_de_novo: true })
      const { data, error } = await sb.from('anuncios_alteracoes').insert({ empresa_id: empresaId, conta_id: conta.id, item_id: p.fake, titulo: p.titulo, campos: ['novo_anuncio'], antes: {}, depois: { corpos, descricao }, estado: 'enviando', usuario_id: usuario.id, criado_em: iso(), atualizado_em: iso() }).select('id')
      if (error) throw erro('Não foi possível gravar o histórico. Nada foi criado.', error.code === '23505' ? 409 : 503)
      const reg = Array.isArray(data) ? data[0].id : data.id, res = []
      for (const c of corpos) {
        const r = { cores: c.cores, item: null, problemas: [] }; res.push(r); let novo = null
        try { novo = await ml.criar(conta, c.corpo) } catch (e) {
          const incerto = !e.statusML || e.statusML >= 500
          for (let i = 0; incerto && i < 4 && !novo; i++) { await esperar(3000); try { for (const id of await ml.anunciosDoSku(conta, c.skus[0])) { const x = await ml.item(conta, id); if (x && x.status !== 'closed' && chaveTitulo(x.family_name || x.title) === chaveTitulo(p.titulo)) novo = x } } catch (x) { /* tenta de novo */ } }
          if (!novo) { r.erro = incerto ? 'O Mercado Livre não respondeu e não achei o anúncio. Confira na conta antes de tentar de novo.' : explicarErro(e); continue }
        }
        r.item = String(novo.id); try { await ml.alterarDescricao(conta, r.item, false, descricao) } catch (e) { r.problemas.push(`descrição: ${explicarErro(e)}`) }
        try { const v = await ml.item(conta, r.item); Object.assign(r, { titulo: v.title, situacao: v.status, motivo_situacao: v.sub_status || [], preco: num(v.price), fotos: (v.pictures || []).length, variacoes: (v.variations || []).length, link: v.permalink || null }) } catch (e) { r.problemas.push('não consegui reler o anúncio') }
        if (c.skus.length === 1) try { await ligar(empresaId, conta, r.item); r.estoque_ligado = true } catch (e) { r.problemas.push(`estoque não ligado: ${e.message}`) }
      }
      const ok = res.filter((r) => r.item).length; await sb.from('anuncios_alteracoes').update({ estado: !ok ? 'recusado' : ok < res.length || res.some((r) => r.problemas.length) ? 'parcial' : 'aplicado', resultado: { anuncios: res }, atualizado_em: iso() }).eq('id', reg)
      log(`[ANUNCIOS][auditoria] ${conta.nickname}: criado do zero "${p.titulo}" — ${ok} de ${res.length} por ${usuario.id}`)
      if (!ok) throw erro(`O Mercado Livre recusou: ${res[0].erro}`, 409, { anuncios: res }); return { anuncios: res }
    } finally { ocupadas.delete(contaId) }
  }
  return { categorias, preparar: async (...a) => (await preparar(...a)).publico, criar, ligarEstoque }
}
module.exports = { criarDoZero }
