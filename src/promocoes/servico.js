// CENTRAL DE PROMOÇÕES — serviço (Mercado Livre).
//
// Como funciona com milhares de anúncios sem carregar tudo no navegador:
//   1) SINCRONIZAR: o backend lê TODOS os anúncios da conta no ML (em lotes, respeitando limites) e grava um espelho em
//      promocoes_anuncios (preço, status, SKU, categoria, marca, promoções atuais, convites de campanha, margem atual).
//   2) PESQUISAR: a tela pagina esse espelho no banco (rápido). O botão "Atualizar" sincroniza de novo pela API.
//   3) SELECIONAR: a seleção fica no SERVIDOR (promocoes_selecao), por conta e usuário. "Selecionar todos do filtro"
//      é feito no backend, em blocos — vale para 50, 5.000 ou todos, e não se perde ao trocar de página.
//   4) DESCONTOS: desconto geral no rascunho + desconto individual por anúncio (o individual tem prioridade).
//   5) ATIVAR: o backend congela um LOTE, revalida cada anúncio NA API (promoções atuais, elegibilidade, comissão no
//      preço novo), separa quem ficou fora (prejuízo não autorizado, dados insuficientes, conflito) e manda o lote para
//      a Central de Comandos (PIN + Testemunha). Nesta etapa a Central só SIMULA: nada é enviado ao Mercado Livre.
//
// Isolamento: toda consulta filtra empresa_id (da sessão) + conta_id (conferida como da empresa). Token: nunca aqui.

const crypto = require('crypto')
const { calcularItem, tarifaDaResposta, precoComDesconto, r2 } = require('./calculo')
const { classificarPromocoes, elegibilidade } = require('./classificar')
const { emLotes } = require('./mercadoLivre')

const FILTROS = ['todos', 'sem_promocao', 'em_promocao', 'com_campanhas', 'elegiveis', 'inelegiveis', 'encerradas']
const CAMPOS_ANUNCIO = 'item_id, titulo, sku, categoria_id, marca, preco, status_ml, tipo_anuncio, estoque, frete_gratis, situacao_promo, rotulo_promo, ativas, candidatas, qtd_candidatas, teve_encerrada, elegivel, motivo_inelegivel, produto_sku, comissao_pct, taxa_fixa, frete_loja, margem_atual, lucro_atual, atualizado_em'
const BLOCO = 500
const DIAS_MAX_DESCONTO_PROPRIO = 14 // limite do ML para PRICE_DISCOUNT (documentação oficial)

function erro(msg, status = 400, extra = {}) { return Object.assign(new Error(msg), { status, ...extra }) }
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const agoraIso = () => new Date().toISOString()
function falhaBanco(error, oQue) { return erro(`Não foi possível ${oQue} agora.`, 500, { interno: error && error.message }) }

// texto de pesquisa seguro para o filtro .or() (sem vírgula, parênteses, curingas ou barra)
function textoBusca(q) { return String(q || '').replace(/[,()%*\\:"']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) }

function validarDesconto(v, { permitirNulo = false } = {}) {
  if (v === null || v === undefined || v === '') { if (permitirNulo) return null; throw erro('Informe o desconto.') }
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0 || n >= 100) throw erro('Desconto deve ser maior que 0% e menor que 100%.')
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) throw erro('Desconto: no máximo 2 casas decimais.')
  return n
}

function criarServicoPromocoes({ sb, ml, log = console.log, agora = () => Date.now(), concorrencia = 4, pausaMs = 150 }) {
  const esperar = ml.esperar
  const tarifaCache = new Map() // categoria|tipo|preço → tarifa (vale 30 min)

  // ── contas ─────────────────────────────────────────────────────────────────────────────────────────
  async function contas(empresaId) {
    const { data, error } = await sb.from('ml_accounts').select('id, nickname, platform, active').eq('empresa_id', empresaId)
    if (error) throw falhaBanco(error, 'listar as contas')
    return (data || []).filter((c) => c.active !== false).map((c) => {
      const shopee = String(c.platform || '').toLowerCase() === 'shopee'
      return { id: c.id, apelido: c.nickname, plataforma: shopee ? 'shopee' : 'mercadolivre', suportada: !shopee,
        aviso: shopee ? 'Shopee: estrutura preparada, mas promoções ainda não funcionam — a autorização da loja e a integração de descontos da Shopee precisam estar funcionando e testadas.' : null }
    })
  }

  // conta da EMPRESA da sessão; para chamar o ML carrega a linha completa (o token é lido pelo getToken do cofre)
  async function contaML(empresaId, contaId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(contaId || ''))) throw erro('Conta inválida.')
    const { data, error } = await sb.from('ml_accounts').select('*').eq('id', contaId).eq('empresa_id', empresaId).maybeSingle()
    if (error) throw falhaBanco(error, 'conferir a conta')
    if (!data || data.active === false) throw erro('Conta não encontrada nesta empresa.', 404)
    if (String(data.platform || '').toLowerCase() === 'shopee') throw erro('Promoções da Shopee ainda não funcionam: a autorização da loja e a integração de descontos da Shopee precisam estar funcionando e testadas antes.', 501)
    return data
  }

  async function impostoDaEmpresa(empresaId) {
    const { data, error } = await sb.from('config_financeiro').select('imposto_global').eq('empresa_id', empresaId).limit(1).maybeSingle()
    if (error) throw falhaBanco(error, 'ler a configuração de imposto')
    return data ? num(data.imposto_global) : null
  }

  // produtos (custos) dos anúncios, pelo vínculo existente product_ml_links → products (mesma empresa)
  async function produtosPorItem(empresaId, conta, itemIds) {
    const mapa = new Map()
    for (let i = 0; i < itemIds.length; i += BLOCO) {
      const bloco = itemIds.slice(i, i + BLOCO)
      const { data: links, error } = await sb.from('product_ml_links').select('sku, ml_item_id').eq('empresa_id', empresaId).eq('account_nickname', conta.nickname).in('ml_item_id', bloco)
      if (error) throw falhaBanco(error, 'ler os vínculos de produtos')
      const skus = [...new Set((links || []).map((l) => l.sku).filter(Boolean))]
      const prods = new Map()
      for (let j = 0; j < skus.length; j += BLOCO) {
        const { data: ps, error: e2 } = await sb.from('products').select('sku, name, custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros').eq('empresa_id', empresaId).in('sku', skus.slice(j, j + BLOCO))
        if (e2) throw falhaBanco(e2, 'ler os custos dos produtos')
        for (const p of ps || []) prods.set(p.sku, p)
      }
      for (const l of links || []) if (prods.has(l.sku)) mapa.set(String(l.ml_item_id), prods.get(l.sku))
    }
    return mapa
  }

  async function tarifa(conta, { preco, categoria, tipoAnuncio }) {
    if (!categoria || !tipoAnuncio || !(preco > 0)) return null
    const k = `${categoria}|${tipoAnuncio}|${preco}`
    const c = tarifaCache.get(k)
    if (c && agora() - c.em < 30 * 60e3) return c.t
    const t = tarifaDaResposta(await ml.tarifas(conta, { preco, categoria, tipoAnuncio }), tipoAnuncio)
    tarifaCache.set(k, { t, em: agora() })
    return t
  }

  async function freteDaLoja(conta, item) {
    if (!item.frete_gratis) return { valor: 0 }
    const d = await ml.freteGratis(conta, item.item_id)
    const v = d && d.coverage && d.coverage.all_country ? num(d.coverage.all_country.list_cost) : null
    return v === null ? null : { valor: v }
  }

  // ── 1) SINCRONIZAR (em segundo plano, com andamento) ─────────────────────────────────────────────────
  const emAndamento = new Map() // conta_id → promise

  async function iniciarSincronizacao(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) {
      const { data } = await sb.from('promocoes_sincronizacoes').select('*').eq('conta_id', conta.id).eq('estado', 'em_andamento').order('iniciado_em', { ascending: false }).limit(1).maybeSingle()
      return { ja_em_andamento: true, sincronizacao: data || null }
    }
    const { data, error } = await sb.from('promocoes_sincronizacoes').insert({ empresa_id: empresaId, conta_id: conta.id, estado: 'em_andamento', total: 0, processados: 0, erros: 0, iniciado_em: agoraIso() }).select('*')
    if (error) throw falhaBanco(error, 'iniciar a atualização')
    const sinc = Array.isArray(data) ? data[0] : data
    const p = sincronizar(empresaId, conta, sinc).catch((e) => log(`[PROMOCOES] sincronização ${sinc.id} falhou: ${e.message}`)).finally(() => emAndamento.delete(conta.id))
    emAndamento.set(conta.id, p)
    return { ja_em_andamento: false, sincronizacao: sinc, _promessa: p }
  }

  async function sincronizar(empresaId, conta, sinc) {
    const progresso = async (campos) => { await sb.from('promocoes_sincronizacoes').update({ ...campos }).eq('id', sinc.id).eq('empresa_id', empresaId) }
    try {
      const imposto = await impostoDaEmpresa(empresaId)
      const ids = await ml.idsDaConta(conta)
      await progresso({ total: ids.length })
      let processados = 0, erros = 0
      for (let i = 0; i < ids.length; i += 20) {
        const bloco = ids.slice(i, i + 20)
        let itens = []
        try { itens = await ml.detalhes(conta, bloco) } catch (e) { erros += bloco.length; log(`[PROMOCOES] detalhes falharam (${conta.nickname}): ${e.message}`); continue }
        const produtos = await produtosPorItem(empresaId, conta, itens.map((x) => String(x.id)))
        const linhas = await emLotes(itens, async (it) => {
          const attr = (id) => { const a = (it.attributes || []).find((x) => x.id === id); return a ? (a.value_name || null) : null }
          const base = { empresa_id: empresaId, conta_id: conta.id, item_id: String(it.id), titulo: String(it.title || '').slice(0, 300),
            sku: attr('SELLER_SKU') || it.seller_custom_field || null, categoria_id: it.category_id || null, marca: attr('BRAND'),
            preco: num(it.price), status_ml: it.status || null, tipo_anuncio: it.listing_type_id || null, estoque: num(it.available_quantity),
            frete_gratis: !!(it.shipping && it.shipping.free_shipping), atualizado_em: agoraIso() }
          const cls = classificarPromocoes(await ml.promocoesDoItem(conta, base.item_id))
          const el = elegibilidade(base, cls)
          Object.assign(base, { situacao_promo: cls.situacao, rotulo_promo: cls.rotulo, ativas: cls.ativas, candidatas: cls.candidatas, qtd_candidatas: cls.candidatas.length,
            teve_encerrada: cls.teve_encerrada, elegivel: el.elegivel, motivo_inelegivel: el.motivo })
          const prod = produtos.get(base.item_id) || null
          base.produto_sku = prod ? prod.sku : null
          // margem no preço atual (sem desconto) — usada no filtro "por margem"
          let t = null, f = null
          try { t = await tarifa(conta, { preco: base.preco, categoria: base.categoria_id, tipoAnuncio: base.tipo_anuncio }) } catch (e) { t = null }
          try { f = await freteDaLoja(conta, base) } catch (e) { f = null }
          base.comissao_pct = t ? t.percentual : null
          base.taxa_fixa = t ? r2(t.fixa + t.adicional) : null
          base.frete_loja = f ? f.valor : null
          const c = calcularItem({ precoOriginal: base.preco, descontoPct: 0, produto: prod, impostoPct: imposto, tarifa: t, frete: f })
          base.margem_atual = c.margem_pct
          base.lucro_atual = c.lucro
          return base
        }, { concorrencia, pausaMs, esperar })
        const boas = linhas.filter((l) => l.ok).map((l) => l.valor)
        erros += linhas.filter((l) => !l.ok).length
        if (boas.length) {
          const { error } = await sb.from('promocoes_anuncios').upsert(boas, { onConflict: 'conta_id,item_id' })
          if (error) throw falhaBanco(error, 'gravar os anúncios')
        }
        processados += bloco.length
        await progresso({ processados, erros })
      }
      // anúncios que sumiram da conta: saem do espelho (a seleção deles cai junto na ativação: não existem mais)
      await progresso({ estado: 'concluida', processados, erros, concluido_em: agoraIso() })
    } catch (e) {
      await progresso({ estado: 'falhou', mensagem: String(e.message || 'falha').slice(0, 300), concluido_em: agoraIso() })
      throw e
    }
  }

  async function situacaoSincronizacao(empresaId, contaId) {
    await contaML(empresaId, contaId)
    const { data, error } = await sb.from('promocoes_sincronizacoes').select('id, estado, total, processados, erros, iniciado_em, concluido_em, mensagem').eq('empresa_id', empresaId).eq('conta_id', contaId).order('iniciado_em', { ascending: false }).limit(1).maybeSingle()
    if (error) throw falhaBanco(error, 'ler o andamento')
    return data || null
  }

  // ── 2) PESQUISAR (no espelho) ───────────────────────────────────────────────────────────────────────
  function aplicarFiltro(q, f = {}) {
    const filtro = FILTROS.includes(f.filtro) ? f.filtro : 'todos'
    if (filtro === 'sem_promocao') q = q.eq('situacao_promo', 'sem_promocao')
    if (filtro === 'em_promocao') q = q.neq('situacao_promo', 'sem_promocao')
    if (filtro === 'com_campanhas') q = q.gt('qtd_candidatas', 0)
    if (filtro === 'elegiveis') q = q.eq('elegivel', true)
    if (filtro === 'inelegiveis') q = q.eq('elegivel', false)
    if (filtro === 'encerradas') q = q.eq('teve_encerrada', true).eq('situacao_promo', 'sem_promocao')
    const t = textoBusca(f.q)
    if (t) q = q.or(['titulo', 'sku', 'item_id', 'categoria_id', 'marca'].map((c) => `${c}.ilike.%${t}%`).join(','))
    if (f.categoria) q = q.eq('categoria_id', String(f.categoria).slice(0, 40))
    if (f.marca) q = q.eq('marca', String(f.marca).slice(0, 80))
    if (f.sku) q = q.ilike('sku', `%${textoBusca(f.sku)}%`)
    for (const [campo, col] of [['preco', 'preco'], ['estoque', 'estoque'], ['margem', 'margem_atual']]) {
      const min = num(f[`${campo}_min`]), max = num(f[`${campo}_max`])
      if (min !== null) q = q.gte(col, min)
      if (max !== null) q = q.lte(col, max)
    }
    return q
  }

  async function rascunho(empresaId, conta, usuario, { criar = true } = {}) {
    const { data, error } = await sb.from('promocoes_rascunhos').select('*').eq('empresa_id', empresaId).eq('conta_id', conta.id).eq('usuario_id', usuario.id).maybeSingle()
    if (error) throw falhaBanco(error, 'ler o rascunho')
    if (data || !criar) return data || null
    const hoje = new Date(agora()).toISOString().slice(0, 10)
    const fim = new Date(agora() + 7 * 864e5).toISOString().slice(0, 10)
    const { data: novo, error: e2 } = await sb.from('promocoes_rascunhos').insert({ empresa_id: empresaId, conta_id: conta.id, usuario_id: usuario.id, desconto_geral: null, inicio: hoje, fim, margem_minima: null, atualizado_em: agoraIso() }).select('*')
    if (e2) throw falhaBanco(e2, 'criar o rascunho')
    return Array.isArray(novo) ? novo[0] : novo
  }

  async function totalSelecionados(rasc) {
    const { count, error } = await sb.from('promocoes_selecao').select('item_id', { count: 'exact', head: true }).eq('rascunho_id', rasc.id).eq('empresa_id', rasc.empresa_id)
    if (error) throw falhaBanco(error, 'contar a seleção')
    return count || 0
  }

  async function pesquisar(empresaId, usuario, contaId, f = {}) {
    const conta = await contaML(empresaId, contaId)
    const porPagina = Math.min(Math.max(parseInt(f.por_pagina, 10) || 50, 10), 200)
    const pagina = Math.max(parseInt(f.pagina, 10) || 1, 1)
    let q = sb.from('promocoes_anuncios').select(CAMPOS_ANUNCIO, { count: 'exact' }).eq('empresa_id', empresaId).eq('conta_id', conta.id)
    q = aplicarFiltro(q, f).order('titulo', { ascending: true }).range((pagina - 1) * porPagina, pagina * porPagina - 1)
    const { data, error, count } = await q
    if (error) throw falhaBanco(error, 'pesquisar os anúncios')
    const rasc = await rascunho(empresaId, conta, usuario)
    const ids = (data || []).map((a) => a.item_id)
    const sel = new Map()
    if (ids.length) {
      const { data: s, error: e2 } = await sb.from('promocoes_selecao').select('item_id, desconto_individual, prejuizo_autorizado').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).in('item_id', ids)
      if (e2) throw falhaBanco(e2, 'ler a seleção')
      for (const x of s || []) sel.set(x.item_id, x)
    }
    const anuncios = (data || []).map((a) => ({ ...a, selecionado: sel.has(a.item_id), desconto_individual: sel.has(a.item_id) ? num(sel.get(a.item_id).desconto_individual) : null,
      prejuizo_autorizado: sel.has(a.item_id) ? !!sel.get(a.item_id).prejuizo_autorizado : false }))
    return { anuncios, total: count || 0, pagina, por_pagina: porPagina, selecionados: await totalSelecionados(rasc), rascunho: publicoRascunho(rasc) }
  }

  function publicoRascunho(r) { return r ? { desconto_geral: num(r.desconto_geral), inicio: r.inicio, fim: r.fim, margem_minima: num(r.margem_minima) } : null }

  // ── 3) SELEÇÃO (no servidor) ────────────────────────────────────────────────────────────────────────
  async function selecionar(empresaId, usuario, contaId, { acao, ids, filtro } = {}) {
    const conta = await contaML(empresaId, contaId)
    const rasc = await rascunho(empresaId, conta, usuario)
    if (acao === 'limpar') {
      const { error } = await sb.from('promocoes_selecao').delete().eq('rascunho_id', rasc.id).eq('empresa_id', empresaId)
      if (error) throw falhaBanco(error, 'limpar a seleção')
      return { selecionados: 0 }
    }
    let alvos
    if (Array.isArray(ids)) {
      if (ids.length > 1000) throw erro('Envie no máximo 1.000 anúncios por vez (para mais, use "selecionar todos do filtro").')
      const pedidos = ids.map(String).filter((x) => /^MLB\d{5,15}$/.test(x))
      // só anúncios desta conta (o espelho é a referência — ID de outra conta é ignorado)
      alvos = []
      for (let i = 0; i < pedidos.length; i += BLOCO) {
        const { data, error } = await sb.from('promocoes_anuncios').select('item_id').eq('empresa_id', empresaId).eq('conta_id', conta.id).in('item_id', pedidos.slice(i, i + BLOCO))
        if (error) throw falhaBanco(error, 'conferir os anúncios')
        alvos.push(...(data || []).map((a) => a.item_id))
      }
    } else if (filtro && typeof filtro === 'object') {
      alvos = []
      for (let pagina = 0; ; pagina++) {
        let q = sb.from('promocoes_anuncios').select('item_id').eq('empresa_id', empresaId).eq('conta_id', conta.id)
        q = aplicarFiltro(q, filtro).order('item_id', { ascending: true }).range(pagina * 1000, pagina * 1000 + 999)
        const { data, error } = await q
        if (error) throw falhaBanco(error, 'selecionar pelo filtro')
        alvos.push(...(data || []).map((a) => a.item_id))
        if (!data || data.length < 1000) break
      }
    } else throw erro('Informe os anúncios ou o filtro.')

    if (acao === 'adicionar') {
      for (let i = 0; i < alvos.length; i += BLOCO) {
        const linhas = alvos.slice(i, i + BLOCO).map((item_id) => ({ rascunho_id: rasc.id, empresa_id: empresaId, conta_id: conta.id, item_id }))
        // ignoreDuplicates: quem já estava selecionado mantém o desconto individual e a autorização
        const { error } = await sb.from('promocoes_selecao').upsert(linhas, { onConflict: 'rascunho_id,item_id', ignoreDuplicates: true })
        if (error) throw falhaBanco(error, 'gravar a seleção')
      }
    } else if (acao === 'remover') {
      for (let i = 0; i < alvos.length; i += BLOCO) {
        const { error } = await sb.from('promocoes_selecao').delete().eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).in('item_id', alvos.slice(i, i + BLOCO))
        if (error) throw falhaBanco(error, 'remover da seleção')
      }
    } else throw erro('Ação de seleção inválida.')
    return { afetados: alvos.length, selecionados: await totalSelecionados(rasc) }
  }

  // ── 4) DESCONTOS ────────────────────────────────────────────────────────────────────────────────────
  async function gravarRascunho(empresaId, usuario, contaId, b = {}) {
    const conta = await contaML(empresaId, contaId)
    const rasc = await rascunho(empresaId, conta, usuario)
    const campos = {}
    if ('desconto_geral' in b) {
      campos.desconto_geral = validarDesconto(b.desconto_geral, { permitirNulo: true })
      const { count, error } = await sb.from('promocoes_selecao').select('item_id', { count: 'exact', head: true }).eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).not('desconto_individual', 'is', null)
      if (error) throw falhaBanco(error, 'conferir os ajustes individuais')
      // NUNCA substituir ajustes individuais em silêncio
      if (count > 0 && b.substituir_individuais === undefined) {
        throw erro(`${count} anúncio(s) têm desconto individual. Confirme se o novo desconto geral deve substituir esses ajustes.`, 409, { individuais: count, pede_confirmacao: true })
      }
      if (count > 0 && b.substituir_individuais === true) {
        const { error: e2 } = await sb.from('promocoes_selecao').update({ desconto_individual: null, prejuizo_autorizado: false, autorizado_por: null, autorizado_em: null }).eq('rascunho_id', rasc.id).eq('empresa_id', empresaId)
        if (e2) throw falhaBanco(e2, 'substituir os ajustes individuais')
      }
    }
    if ('inicio' in b || 'fim' in b) {
      const ini = String(b.inicio || rasc.inicio), fim = String(b.fim || rasc.fim)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ini) || !/^\d{4}-\d{2}-\d{2}$/.test(fim)) throw erro('Datas no formato AAAA-MM-DD.')
      const dias = (Date.parse(fim) - Date.parse(ini)) / 864e5
      if (dias < 0) throw erro('A data de término vem antes do início.')
      if (dias > DIAS_MAX_DESCONTO_PROPRIO) throw erro(`O Mercado Livre aceita desconto próprio de no máximo ${DIAS_MAX_DESCONTO_PROPRIO} dias.`)
      // início no passado só é recusado quando a pessoa MUDA a data (a já gravada é conferida ao ATIVAR)
      if (ini < new Date(agora()).toISOString().slice(0, 10) && ini !== String(rasc.inicio)) throw erro('O início não pode ser no passado.')
      campos.inicio = ini; campos.fim = fim
    }
    if ('margem_minima' in b) {
      const m = b.margem_minima === null || b.margem_minima === '' ? null : Number(b.margem_minima)
      if (m !== null && (!Number.isFinite(m) || m < -100 || m > 100)) throw erro('Margem mínima inválida.')
      campos.margem_minima = m
    }
    const { data, error } = await sb.from('promocoes_rascunhos').update({ ...campos, atualizado_em: agoraIso() }).eq('id', rasc.id).eq('empresa_id', empresaId).select('*')
    if (error) throw falhaBanco(error, 'gravar o rascunho')
    return publicoRascunho(Array.isArray(data) ? data[0] : data)
  }

  // desconto individual e/ou autorização consciente de prejuízo de UM anúncio (precisa estar selecionado)
  async function ajustarItem(empresaId, usuario, contaId, itemId, b = {}) {
    const conta = await contaML(empresaId, contaId)
    const rasc = await rascunho(empresaId, conta, usuario)
    const { data: linha, error } = await sb.from('promocoes_selecao').select('item_id, desconto_individual, prejuizo_autorizado').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).eq('item_id', String(itemId)).maybeSingle()
    if (error) throw falhaBanco(error, 'ler o anúncio selecionado')
    if (!linha) throw erro('Selecione o anúncio antes de ajustar o desconto.', 409)
    const campos = {}
    if ('desconto' in b) {
      campos.desconto_individual = validarDesconto(b.desconto, { permitirNulo: true })
      // mudou o desconto → a autorização de prejuízo anterior não vale mais (foi dada para outro número)
      if (num(linha.desconto_individual) !== campos.desconto_individual) { campos.prejuizo_autorizado = false; campos.autorizado_por = null; campos.autorizado_em = null }
    }
    if ('autorizar_prejuizo' in b) {
      if (b.autorizar_prejuizo === true) {
        if (b.confirmacao !== 'ASSUMO O PREJUIZO') throw erro('Para manter um anúncio com prejuízo, confirme digitando: ASSUMO O PREJUIZO', 400, { pede_confirmacao: true })
        Object.assign(campos, { prejuizo_autorizado: true, autorizado_por: usuario.id, autorizado_em: agoraIso() })
      } else Object.assign(campos, { prejuizo_autorizado: false, autorizado_por: null, autorizado_em: null })
    }
    const { error: e2 } = await sb.from('promocoes_selecao').update(campos).eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).eq('item_id', String(itemId))
    if (e2) throw falhaBanco(e2, 'gravar o ajuste')
    const [calc] = await calcular(empresaId, usuario, contaId, [String(itemId)])
    return calc
  }

  // Cálculo de lucro para os anúncios pedidos (a página da tela), com o desconto que vale para cada um.
  async function calcular(empresaId, usuario, contaId, itemIds, { revalidar = false, contaCarregada = null, rascunhoCarregado = null } = {}) {
    const conta = contaCarregada || await contaML(empresaId, contaId)
    const ids = [...new Set((itemIds || []).map(String))].slice(0, 200)
    if (!ids.length) return []
    const rasc = rascunhoCarregado || await rascunho(empresaId, conta, usuario)
    const { data: anuncios, error } = await sb.from('promocoes_anuncios').select(CAMPOS_ANUNCIO).eq('empresa_id', empresaId).eq('conta_id', conta.id).in('item_id', ids)
    if (error) throw falhaBanco(error, 'ler os anúncios')
    const { data: sel, error: e2 } = await sb.from('promocoes_selecao').select('item_id, desconto_individual, prejuizo_autorizado').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).in('item_id', ids)
    if (e2) throw falhaBanco(e2, 'ler a seleção')
    const selMap = new Map((sel || []).map((s) => [s.item_id, s]))
    const imposto = await impostoDaEmpresa(empresaId)
    const produtos = await produtosPorItem(empresaId, conta, ids)
    const geral = num(rasc.desconto_geral)
    const res = await emLotes(anuncios || [], async (a) => {
      const s = selMap.get(a.item_id)
      const individual = s ? num(s.desconto_individual) : null
      const desconto = individual !== null ? individual : geral
      let anuncio = a, cls = null
      if (revalidar) { // ATIVAR: confere de novo no ML as promoções e a elegibilidade
        cls = classificarPromocoes(await ml.promocoesDoItem(conta, a.item_id))
        const el = elegibilidade(a, cls)
        anuncio = { ...a, situacao_promo: cls.situacao, rotulo_promo: cls.rotulo, ativas: cls.ativas, candidatas: cls.candidatas, elegivel: el.elegivel, motivo_inelegivel: el.motivo }
      }
      const saida = { item_id: a.item_id, titulo: a.titulo, sku: a.sku, origem_desconto: individual !== null ? 'individual' : (geral !== null ? 'geral' : null),
        selecionado: !!s, prejuizo_autorizado: !!(s && s.prejuizo_autorizado), situacao_promo: anuncio.situacao_promo, rotulo_promo: anuncio.rotulo_promo,
        elegivel: anuncio.elegivel, motivo_inelegivel: anuncio.motivo_inelegivel, avisos: [] }
      if (desconto === null) return { ...saida, calculo: null, avisos: ['defina o desconto geral ou o desconto deste anúncio'] }
      const preco = precoComDesconto(num(a.preco), desconto)
      let t = null, f = null
      try { t = await tarifa(conta, { preco, categoria: a.categoria_id, tipoAnuncio: a.tipo_anuncio }) } catch (e) { saida.avisos.push('comissão não obtida agora no Mercado Livre') }
      f = a.frete_loja === null || a.frete_loja === undefined ? (a.frete_gratis ? null : { valor: 0 }) : { valor: num(a.frete_loja) }
      if (a.frete_gratis) saida.avisos.push('frete grátis: custo do frete estimado no preço atual do anúncio')
      const calculo = calcularItem({ precoOriginal: num(a.preco), descontoPct: desconto, produto: produtos.get(a.item_id) || null, impostoPct: imposto, tarifa: t, frete: f, margemMinimaPct: num(rasc.margem_minima) })
      if (anuncio.situacao_promo && anuncio.situacao_promo !== 'sem_promocao') saida.avisos.push(`já tem promoção ativa: ${anuncio.rotulo_promo}`)
      return { ...saida, calculo }
    }, { concorrencia, pausaMs: revalidar ? pausaMs : 0, esperar })
    return res.map((r, k) => (r.ok ? r.valor : { item_id: anuncios[k].item_id, calculo: null, erro: 'Não foi possível calcular agora.' }))
  }

  // ── 5) LOTE: congela, revalida e prepara para a Central ─────────────────────────────────────────────
  async function prepararLote(empresaId, usuario, contaId) {
    const conta = await contaML(empresaId, contaId)
    const rasc = await rascunho(empresaId, conta, usuario)
    const total = await totalSelecionados(rasc)
    if (!total) throw erro('Nenhum anúncio selecionado.', 409)
    if (String(rasc.inicio) < new Date(agora()).toISOString().slice(0, 10)) throw erro('A data de início já passou. Atualize o período da promoção antes de ativar.', 409)
    const geral = num(rasc.desconto_geral)
    const { data: ja, error: e0 } = await sb.from('promocoes_lotes').select('id, estado').eq('empresa_id', empresaId).eq('conta_id', conta.id).in('estado', ['preparando', 'pronto', 'aguardando_aprovacao', 'executando'])
    if (e0) throw falhaBanco(e0, 'conferir lotes em andamento')
    if ((ja || []).length) throw erro('Já existe um lote desta conta em preparação ou aguardando aprovação. Conclua ou cancele antes de ativar outro (evita promoção duplicada).', 409, { lote_id: ja[0].id })
    const { data, error } = await sb.from('promocoes_lotes').insert({ empresa_id: empresaId, conta_id: conta.id, usuario_id: usuario.id, rascunho_id: rasc.id, estado: 'preparando',
      modalidade: 'PRICE_DISCOUNT', desconto_geral: geral, inicio: rasc.inicio, fim: rasc.fim, margem_minima: num(rasc.margem_minima), totais: { selecionados: total }, criado_em: agoraIso(), atualizado_em: agoraIso() }).select('*')
    if (error) throw falhaBanco(error, 'criar o lote')
    const lote = Array.isArray(data) ? data[0] : data
    const p = montarLote(empresaId, usuario, conta, rasc, lote).catch(async (e) => {
      log(`[PROMOCOES] lote ${lote.id} falhou na preparação: ${e.message}`)
      await sb.from('promocoes_lotes').update({ estado: 'falhou', erro: String(e.message || '').slice(0, 300), atualizado_em: agoraIso() }).eq('id', lote.id).eq('empresa_id', empresaId)
    })
    return { lote: publicoLote(lote), _promessa: p }
  }

  async function montarLote(empresaId, usuario, conta, rasc, lote) {
    const totais = { selecionados: 0, incluidos: 0, fora_prejuizo: 0, fora_dados: 0, inelegiveis: 0, prejuizo_autorizado: 0, lucro_previsto: 0 }
    for (let pagina = 0; ; pagina++) {
      const { data: sel, error } = await sb.from('promocoes_selecao').select('item_id').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).order('item_id', { ascending: true }).range(pagina * 100, pagina * 100 + 99)
      if (error) throw falhaBanco(error, 'ler a seleção')
      if (!sel || !sel.length) break
      const calcs = await calcular(empresaId, usuario, conta.id, sel.map((s) => s.item_id), { revalidar: true, contaCarregada: conta, rascunhoCarregado: rasc })
      const linhas = calcs.map((c) => {
        totais.selecionados++
        const k = c.calculo
        let estado = 'incluido', motivo = null
        if (!k || c.erro) { estado = 'fora_dados'; motivo = c.erro || (c.avisos || []).join('; ') || 'sem cálculo' }
        else if (c.elegivel === false) { estado = 'inelegivel'; motivo = c.motivo_inelegivel || 'inelegível' }
        else if (c.situacao_promo && c.situacao_promo !== 'sem_promocao' && c.situacao_promo !== 'desconto_proprio') { estado = 'inelegivel'; motivo = `conflito: já está em ${c.rotulo_promo}` }
        else if (k.situacao === 'indisponivel') { estado = 'fora_dados'; motivo = k.pendencias.join('; ') }
        else if (k.situacao === 'prejuizo' && !c.prejuizo_autorizado) { estado = 'fora_prejuizo'; motivo = `prejuízo de R$ ${k.lucro.toFixed(2)} sem autorização` }
        if (estado === 'incluido') { totais.incluidos++; totais.lucro_previsto = r2(totais.lucro_previsto + k.lucro); if (k.situacao === 'prejuizo') totais.prejuizo_autorizado++ }
        else if (estado === 'fora_prejuizo') totais.fora_prejuizo++
        else if (estado === 'fora_dados') totais.fora_dados++
        else totais.inelegiveis++
        return { lote_id: lote.id, empresa_id: empresaId, conta_id: conta.id, item_id: c.item_id, sku: c.sku || null, titulo: c.titulo || null,
          preco_original: k ? k.preco_original : null, desconto_pct: k ? k.desconto_pct : null, preco_promocional: k ? k.preco_promocional : null,
          calculo: k, origem_desconto: c.origem_desconto || null, prejuizo_autorizado: !!c.prejuizo_autorizado, estado, motivo, tentativas: 0, atualizado_em: agoraIso() }
      })
      const { error: e2 } = await sb.from('promocoes_lote_itens').insert(linhas)
      if (e2) throw falhaBanco(e2, 'gravar os itens do lote')
      await sb.from('promocoes_lotes').update({ totais, atualizado_em: agoraIso() }).eq('id', lote.id).eq('empresa_id', empresaId)
    }
    const hash = await hashDoLote(empresaId, lote.id)
    const estado = totais.incluidos > 0 ? 'pronto' : 'sem_itens'
    await sb.from('promocoes_lotes').update({ estado, totais, itens_hash: hash, atualizado_em: agoraIso() }).eq('id', lote.id).eq('empresa_id', empresaId)
    return { estado, totais }
  }

  // impressão digital do que será enviado (anúncio, preço, desconto) — vai na prévia da Central
  async function hashDoLote(empresaId, loteId) {
    const h = crypto.createHash('sha256')
    for (let pagina = 0; ; pagina++) {
      const { data, error } = await sb.from('promocoes_lote_itens').select('item_id, preco_promocional, desconto_pct, estado').eq('lote_id', loteId).eq('empresa_id', empresaId).eq('estado', 'incluido').order('item_id', { ascending: true }).range(pagina * 1000, pagina * 1000 + 999)
      if (error) throw falhaBanco(error, 'conferir o lote')
      for (const i of data || []) h.update(`${i.item_id}|${i.preco_promocional}|${i.desconto_pct};`)
      if (!data || data.length < 1000) break
    }
    return h.digest('hex')
  }

  function publicoLote(l) {
    return l ? { id: l.id, conta_id: l.conta_id, estado: l.estado, modalidade: l.modalidade, desconto_geral: num(l.desconto_geral), inicio: l.inicio, fim: l.fim,
      totais: l.totais || {}, comando_id: l.comando_id || null, criado_por: l.usuario_id, criado_em: l.criado_em, atualizado_em: l.atualizado_em, erro: l.erro || null } : null
  }

  // lote + contagem por estado (painel de andamento). Se a Central já simulou/recusou, o lote acompanha.
  async function situacaoLote(empresaId, loteId) {
    const { data: l, error } = await sb.from('promocoes_lotes').select('*').eq('id', loteId).eq('empresa_id', empresaId).maybeSingle()
    if (error) throw falhaBanco(error, 'ler o lote')
    if (!l) throw erro('Lote não encontrado.', 404)
    let lote = l, comando = null
    if (l.comando_id) {
      const { data: c } = await sb.from('comandos').select('id, estado, aprovado_por, aprovado_em, concluido_em, erro').eq('id', l.comando_id).eq('empresa_id', empresaId).maybeSingle()
      comando = c || null
      const mapa = { simulado: 'simulado', recusado: 'recusado', cancelado: 'cancelado', expirado: 'cancelado' }
      if (c && mapa[c.estado] && l.estado === 'aguardando_aprovacao') {
        const novo = mapa[c.estado]
        if (novo === 'simulado') await sb.from('promocoes_lote_itens').update({ estado: 'simulado', atualizado_em: agoraIso() }).eq('lote_id', l.id).eq('empresa_id', empresaId).eq('estado', 'incluido')
        const { data: up } = await sb.from('promocoes_lotes').update({ estado: novo, atualizado_em: agoraIso() }).eq('id', l.id).eq('empresa_id', empresaId).eq('estado', 'aguardando_aprovacao').select('*')
        lote = (Array.isArray(up) ? up[0] : up) || { ...l, estado: novo }
      }
    }
    const contagem = {}
    for (const est of ['incluido', 'fora_prejuizo', 'fora_dados', 'inelegivel', 'pendente', 'enviando', 'ativado', 'rejeitado', 'erro', 'simulado']) {
      const { count } = await sb.from('promocoes_lote_itens').select('item_id', { count: 'exact', head: true }).eq('lote_id', l.id).eq('empresa_id', empresaId).eq('estado', est)
      contagem[est] = count || 0
    }
    const total = Object.values(contagem).reduce((a, b) => a + b, 0)
    const finalizados = total - contagem.pendente - contagem.enviando - (lote.estado === 'executando' ? contagem.incluido : 0)
    return { lote: publicoLote(lote), comando, contagem, total, percentual: total ? Math.round(finalizados / total * 100) : 0 }
  }

  async function itensDoLote(empresaId, loteId, { pagina = 1, estado = null } = {}) {
    const p = Math.max(parseInt(pagina, 10) || 1, 1)
    let q = sb.from('promocoes_lote_itens').select('item_id, sku, titulo, preco_original, desconto_pct, preco_promocional, calculo, origem_desconto, prejuizo_autorizado, estado, motivo, tentativas, erro, resposta', { count: 'exact' })
      .eq('lote_id', loteId).eq('empresa_id', empresaId)
    if (estado) q = q.eq('estado', String(estado))
    const { data, error, count } = await q.order('item_id', { ascending: true }).range((p - 1) * 100, p * 100 - 1)
    if (error) throw falhaBanco(error, 'ler os itens do lote')
    return { itens: data || [], total: count || 0, pagina: p }
  }

  async function historico(empresaId, contaId) {
    await contaML(empresaId, contaId)
    const { data, error } = await sb.from('promocoes_lotes').select('*').eq('empresa_id', empresaId).eq('conta_id', contaId).order('criado_em', { ascending: false }).limit(50)
    if (error) throw falhaBanco(error, 'ler o histórico')
    const lotes = (data || []).map(publicoLote)
    const cmdIds = lotes.map((l) => l.comando_id).filter(Boolean)
    if (cmdIds.length) {
      const { data: cs } = await sb.from('comandos').select('id, estado, aprovado_por, aprovado_em').eq('empresa_id', empresaId).in('id', cmdIds)
      const m = new Map((cs || []).map((c) => [c.id, c]))
      for (const l of lotes) l.comando = l.comando_id ? m.get(l.comando_id) || null : null
    }
    return lotes
  }

  async function campanhas(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId)
    const d = await ml.campanhasDaConta(conta)
    const lista = Array.isArray(d) ? d : (d && Array.isArray(d.results) ? d.results : [])
    // quantos anúncios DESTA conta o ML listou como candidatos em cada campanha (do espelho)
    const { data: comConvite } = await sb.from('promocoes_anuncios').select('item_id, candidatas').eq('empresa_id', empresaId).eq('conta_id', conta.id).gt('qtd_candidatas', 0)
    const cont = new Map()
    for (const a of comConvite || []) for (const c of a.candidatas || []) cont.set(c.id, (cont.get(c.id) || 0) + 1)
    return lista.map((p) => ({ id: p.id, nome: p.name || null, tipo: p.type || null, status: p.status || null, inicio: p.start_date || null, fim: p.finish_date || null,
      prazo_adesao: p.deadline_date || null, beneficios: p.benefits || null, candidatos_na_conta: cont.get(p.id) || 0 }))
  }

  // marca o lote como enviado para aprovação (chamado depois que a Central criou o pedido)
  async function vincularComando(empresaId, loteId, comando) {
    const novo = comando.estado === 'aguardando_aprovacao' ? 'aguardando_aprovacao' : (comando.estado === 'recusado' ? 'recusado' : comando.estado)
    const { error } = await sb.from('promocoes_lotes').update({ comando_id: comando.id, estado: novo, erro: comando.erro || null, atualizado_em: agoraIso() }).eq('id', loteId).eq('empresa_id', empresaId).eq('estado', 'pronto')
    if (error) throw falhaBanco(error, 'vincular o lote à Central')
  }

  async function lerLote(empresaId, loteId) {
    const { data, error } = await sb.from('promocoes_lotes').select('*').eq('id', loteId).eq('empresa_id', empresaId).maybeSingle()
    if (error) throw falhaBanco(error, 'ler o lote')
    return data || null
  }

  async function cancelarLote(empresaId, loteId) {
    const l = await lerLote(empresaId, loteId)
    if (!l) throw erro('Lote não encontrado.', 404)
    if (!['pronto', 'sem_itens', 'falhou'].includes(l.estado)) throw erro('Este lote não pode ser cancelado aqui (se está aguardando aprovação, cancele o pedido na Central).', 409)
    await sb.from('promocoes_lotes').update({ estado: 'cancelado', atualizado_em: agoraIso() }).eq('id', l.id).eq('empresa_id', empresaId).eq('estado', l.estado)
    return { ok: true }
  }

  return { contas, contaML, iniciarSincronizacao, situacaoSincronizacao, pesquisar, selecionar, gravarRascunho, ajustarItem, calcular,
    prepararLote, situacaoLote, itensDoLote, historico, campanhas, vincularComando, lerLote, cancelarLote, hashDoLote, FILTROS }
}

module.exports = { criarServicoPromocoes, textoBusca, validarDesconto, FILTROS, DIAS_MAX_DESCONTO_PROPRIO }
