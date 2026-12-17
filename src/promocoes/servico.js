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
//      a tela mostra o resumo. Prejuízo DENTRO do limite máximo (servidor) aparece num alerta com os valores; o usuário
//      CONFIRMA explicitamente (sem PIN e sem segunda pessoa). Só então o pedido é registrado na Central de Comandos
//      (auditoria) e, com PROMOCOES_EXECUCAO_REAL=1 e a ação em modo "ativo", ENVIADO ao Mercado Livre; senão, SIMULAÇÃO.
//      Acima do limite máximo de prejuízo (por anúncio ou somado no lote) nada é enviado, com ou sem confirmação.
//
// Isolamento: toda consulta filtra empresa_id (da sessão) + conta_id (conferida como da empresa). Token: nunca aqui.

const crypto = require('crypto')
const { calcularItem, tarifaDaResposta, precoComDesconto, r2, avaliarBloqueio, limitesPrejuizo, prejuizoTotal, avaliarLimiteLote, DESCONTO_MIN_ML, DESCONTO_MAX_ML } = require('./calculo')
const { classificarPromocoes, elegibilidade } = require('./classificar')
const { emLotes } = require('./mercadoLivre')
const { criarExecutor } = require('./execucao')

const FILTROS_ESTOQUE = ['todos', 'com_estoque', 'sem_estoque']
const FILTROS = ['todos', 'sem_promocao', 'em_promocao', 'com_campanhas', 'elegiveis', 'inelegiveis', 'encerradas']
const CAMPOS_ANUNCIO = 'item_id, titulo, sku, categoria_id, marca, preco, status_ml, tipo_anuncio, estoque, frete_gratis, situacao_promo, rotulo_promo, ativas, candidatas, qtd_candidatas, teve_encerrada, elegivel, motivo_inelegivel, produto_sku, comissao_pct, taxa_fixa, frete_loja, margem_atual, lucro_atual, atualizado_em'
const BLOCO = 500
const SITUACOES_SEM_CONFLITO = ['sem_promocao', 'desconto_proprio']
const SITUACOES_CONFLITO = ['campanha_marketplace', 'campanha_vendedor', 'financiada_marketplace', 'compartilhado', 'outra']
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
  if (n < DESCONTO_MIN_ML || n >= DESCONTO_MAX_ML) throw erro(`O Mercado Livre só aceita desconto de no mínimo ${DESCONTO_MIN_ML}% e menor que ${DESCONTO_MAX_ML}%.`)
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) throw erro('Desconto: no máximo 2 casas decimais.')
  return n
}

// Estoque disponível do anúncio no Mercado Livre: só available_quantity (nunca sold_quantity, initial_quantity, estoque
// reservado ou quantidade de catálogo). Valor ausente, não numérico, negativo ou fracionado = sem informação confiável (null).
function estoqueDisponivel(it) {
  const v = it ? it.available_quantity : undefined
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 ? n : null
}

function criarServicoPromocoes({ sb, ml, log = console.log, agora = () => Date.now(), concorrencia = 4, pausaMs = 150, execucao = {}, custoEnvioPiso = 0 }) {
  const executor = criarExecutor({ sb, ml, log, concorrencia: execucao.concorrencia || 3, pausaMs: execucao.pausaMs !== undefined ? execucao.pausaMs : 300 })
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

  async function tarifa(conta, { preco, categoria, tipoAnuncio, fresca = false }) {
    if (!categoria || !tipoAnuncio || !(preco > 0)) return null
    const k = `${categoria}|${tipoAnuncio}|${preco}`
    const c = tarifaCache.get(k)
    if (!fresca && c && agora() - c.em < 30 * 60e3) return c.t
    const t = tarifaDaResposta(await ml.tarifas(conta, { preco, categoria, tipoAnuncio }), tipoAnuncio)
    tarifaCache.set(k, { t, em: agora() })
    return t
  }

  // CUSTO DE ENVIO SEM FRETE GRÁTIS (correção de 17/12/2026). Desde mar/2026 o Mercado Livre cobra da loja um custo
  // de envio também nos anúncios abaixo de R$ 79 (que não têm "frete grátis" marcado); antes a Central contava ZERO.
  // Valor usado: a mediana do custo de envio REAL cobrado pelo ML nos pedidos recentes do PRÓPRIO anúncio
  // (ml_orders.shipping_cost_ml, últimos 60 dias, pedidos de 1 unidade e com custo > 0). Sem histórico: o piso
  // PROMOCOES_CUSTO_ENVIO_PISO (R$). Piso 0 e sem histórico = comportamento antigo (zero).
  const envioCache = new Map() // conta_id → { em, mapa: item_id → mediana }
  async function custosDeEnvioDaConta(conta) {
    const c = envioCache.get(conta.id)
    if (c && agora() - c.em < 30 * 60e3) return c.mapa
    const desde = new Date(agora() - 60 * 864e5).toISOString()
    const porItem = new Map()
    for (let pagina = 0; pagina < 20; pagina++) {
      const { data, error } = await sb.from('ml_orders').select('items, shipping_cost_ml').eq('empresa_id', conta.empresa_id).eq('account_nickname', conta.nickname)
        .eq('platform', 'mercadolivre').gte('created_at_ml', desde).order('created_at_ml', { ascending: false }).range(pagina * 1000, pagina * 1000 + 999)
      if (error) throw falhaBanco(error, 'ler o custo de envio dos pedidos')
      for (const o of data || []) {
        const its = Array.isArray(o.items) ? o.items : []
        const v = num(o.shipping_cost_ml)
        if (its.length !== 1 || Number(its[0].qty || its[0].quantity || 1) !== 1 || v === null || v <= 0) continue
        const k = String(its[0].ml_item_id || '')
        if (!k) continue
        if (!porItem.has(k)) porItem.set(k, [])
        porItem.get(k).push(v)
      }
      if (!data || data.length < 1000) break
    }
    const mapa = new Map()
    for (const [k, vs] of porItem) { vs.sort((a, b) => a - b); mapa.set(k, vs[Math.floor(vs.length / 2)]) }
    envioCache.set(conta.id, { em: agora(), mapa })
    return mapa
  }
  async function custoEnvioSemFreteGratis(conta, item) {
    const mediana = (await custosDeEnvioDaConta(conta)).get(String(item.item_id))
    if (mediana !== undefined) return { valor: r2(mediana), origem: 'pedidos' }
    return { valor: r2(num(custoEnvioPiso) || 0), origem: 'piso' }
  }

  async function freteDaLoja(conta, item) {
    if (!item.frete_gratis) return custoEnvioSemFreteGratis(conta, item)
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
            preco: num(it.price), status_ml: it.status || null, tipo_anuncio: it.listing_type_id || null, estoque: estoqueDisponivel(it),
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
    // elegível = ativo E sem campanha/benefício do marketplace ou do vendedor (a situação também é conferida, para o
    // espelho gravado antes desta correção não precisar de nova atualização)
    if (filtro === 'elegiveis') q = q.eq('elegivel', true).in('situacao_promo', SITUACOES_SEM_CONFLITO)
    if (filtro === 'inelegiveis') q = q.or(['elegivel.eq.false', ...SITUACOES_CONFLITO.map((x) => `situacao_promo.eq.${x}`)].join(','))
    if (filtro === 'encerradas') q = q.eq('teve_encerrada', true).eq('situacao_promo', 'sem_promocao')
    // estoque = quantidade DISPONÍVEL do anúncio no ML (available_quantity), gravada na atualização da conta.
    // Sem informação confiável (null) não conta como "com estoque" nem como "sem estoque".
    const estoque = FILTROS_ESTOQUE.includes(f.estoque) ? f.estoque : 'todos'
    if (estoque === 'com_estoque') q = q.gt('estoque', 0)
    if (estoque === 'sem_estoque') q = q.eq('estoque', 0)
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
  // SELEÇÃO. Regras:
  //   • seleção AUTOMÁTICA — por filtro ("todos do filtro", "sem promoção", "só elegíveis") e por página
  //     (modo 'pagina') — só acrescenta anúncios APROVADOS pela regra única, calculada aqui no servidor com o desconto
  //     que vale para cada um. Bloqueados são ignorados e contados por motivo;
  //   • seleção INDIVIDUAL (modo 'individual', padrão para lista de IDs) pode marcar um bloqueado — ele continua
  //     impedido de entrar no lote (validação definitiva no lote e antes da Central);
  //   • nada que já estava selecionado é removido por uma seleção automática (seleções manuais preservadas).
  async function selecionar(empresaId, usuario, contaId, { acao, ids, filtro, modo } = {}) {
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

    let ignorados = 0, ignoradosPorMotivo = {}, aviso = null
    const automatica = acao === 'adicionar' && (!Array.isArray(ids) || modo === 'pagina')
    if (automatica) {
      if (num(rasc.desconto_geral) === null) aviso = 'Defina o desconto geral antes de selecionar automaticamente: sem desconto não há como aprovar nenhum anúncio.'
      // o que já está selecionado fica como está (não é recalculado nem contado como ignorado)
      const jaSel = new Set()
      for (let i = 0; i < alvos.length; i += BLOCO) {
        const { data, error } = await sb.from('promocoes_selecao').select('item_id').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).in('item_id', alvos.slice(i, i + BLOCO))
        if (error) throw falhaBanco(error, 'ler a seleção')
        for (const x of data || []) jaSel.add(x.item_id)
      }
      alvos = alvos.filter((x) => !jaSel.has(x))
      const aprov = await aprovacaoDe(empresaId, usuario, conta, rasc, alvos)
      const aprovados = []
      for (const id of alvos) {
        const a = aprov.get(id)
        if (a && a.aprovado) aprovados.push(id)
        else { ignorados++; const m = a ? a.bloqueio : 'dados'; ignoradosPorMotivo[m] = (ignoradosPorMotivo[m] || 0) + 1 }
      }
      alvos = aprovados
    }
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
    const resumo = await resumoDaSelecao(empresaId, usuario, conta, rasc)
    return { afetados: alvos.length, ignorados, ignorados_por_motivo: ignoradosPorMotivo, aviso, selecionados: resumo.selecionados, resumo,
      validacao: await validacaoDaSelecao(empresaId, conta, rasc) }
  }

  // Aprovação (regra única do servidor) de uma lista de anúncios, com o desconto que vale para cada um.
  // Map item_id → { aprovado, bloqueio, motivo }. Sem desconto definido → bloqueio 'sem_desconto'.
  async function aprovacaoDe(empresaId, usuario, conta, rasc, ids) {
    const mapa = new Map()
    for (let i = 0; i < ids.length; i += 200) {
      const calcs = await calcular(empresaId, usuario, conta.id, ids.slice(i, i + 200), { contaCarregada: conta, rascunhoCarregado: rasc })
      for (const c of calcs) {
        if (!c.calculo && !c.erro) mapa.set(c.item_id, { aprovado: false, bloqueio: 'sem_desconto', motivo: 'Bloqueado: defina o desconto.' })
        else mapa.set(c.item_id, { aprovado: !!c.aprovado, bloqueio: c.aprovado ? null : (c.bloqueio || 'dados'), motivo: c.motivo_bloqueio || c.erro || null })
      }
    }
    return mapa
  }

  // Totais da seleção inteira desta conta: selecionados, aprovados e bloqueados (por motivo) — calculados no servidor.
  async function resumoDaSelecao(empresaId, usuario, conta, rasc) {
    const r = { selecionados: 0, aprovados: 0, bloqueados: 0, por_motivo: {} }
    for (let pagina = 0; ; pagina++) {
      const { data, error } = await sb.from('promocoes_selecao').select('item_id').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).order('item_id', { ascending: true }).range(pagina * 1000, pagina * 1000 + 999)
      if (error) throw falhaBanco(error, 'resumir a seleção')
      const ids = (data || []).map((x) => x.item_id)
      if (ids.length) {
        const aprov = await aprovacaoDe(empresaId, usuario, conta, rasc, ids)
        for (const id of ids) {
          r.selecionados++
          const a = aprov.get(id)
          if (a && a.aprovado) r.aprovados++
          else { r.bloqueados++; const m = a ? a.bloqueio : 'dados'; r.por_motivo[m] = (r.por_motivo[m] || 0) + 1 }
        }
      }
      if (!data || data.length < 1000) break
    }
    return r
  }

  async function resumoSelecao(empresaId, usuario, contaId) {
    const conta = await contaML(empresaId, contaId)
    return resumoDaSelecao(empresaId, usuario, conta, await rascunho(empresaId, conta, usuario))
  }

  // Já NA SELEÇÃO: quantos anúncios selecionados estão sem custo cadastrado (bloqueados de qualquer jeito).
  // A seleção não é apagada — a pessoa pode cadastrar o custo e tentar de novo. A margem depende do desconto e da
  // comissão no preço novo, então é conferida no cálculo da tela e, de novo, no lote e antes da Central.
  async function validacaoDaSelecao(empresaId, conta, rasc) {
    let semCusto = 0, total = 0
    for (let pagina = 0; ; pagina++) {
      const { data, error } = await sb.from('promocoes_selecao').select('item_id').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).order('item_id', { ascending: true }).range(pagina * 1000, pagina * 1000 + 999)
      if (error) throw falhaBanco(error, 'conferir a seleção')
      const ids = (data || []).map((x) => x.item_id)
      if (ids.length) {
        const prods = await produtosPorItem(empresaId, conta, ids)
        for (const id of ids) { total++; const p = prods.get(id); if (!p || !(num(p.custo_produto) > 0)) semCusto++ }
      }
      if (!data || data.length < 1000) break
    }
    return { selecionados: total, bloqueados_sem_custo: semCusto, aviso: semCusto ? `${semCusto} anúncio(s) selecionado(s) sem custo cadastrado: ficarão bloqueados (Bloqueado: custo do produto não cadastrado.)` : null }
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
  // revalidar=true (ATIVAR): confere no ML, AGORA, preço, status, tipo de anúncio, frete e promoções de cada anúncio.
  // vivos: Map item_id → anúncio lido do ML nesta revalidação (se um anúncio não veio, ele fica fora: não foi conferido).
  async function calcular(empresaId, usuario, contaId, itemIds, { revalidar = false, contaCarregada = null, rascunhoCarregado = null, vivos = null } = {}) {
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
      if (revalidar && vivos) { // ATIVAR: dados ATUAIS do anúncio no ML (preço, status, tipo, frete) em vez do espelho
        const v = vivos.get(a.item_id)
        if (!v) return { item_id: a.item_id, titulo: a.titulo, sku: a.sku, selecionado: !!s, calculo: null, erro: 'anúncio não conferido no Mercado Livre agora (não encontrado ou falha de consulta)' }
        anuncio = { ...a, preco: num(v.price), status_ml: v.status || null, tipo_anuncio: v.listing_type_id || a.tipo_anuncio, categoria_id: v.category_id || a.categoria_id,
          frete_gratis: !!(v.shipping && v.shipping.free_shipping), frete_loja: null }
      }
      if (revalidar) { // ATIVAR: confere de novo no ML as promoções e a elegibilidade
        cls = classificarPromocoes(await ml.promocoesDoItem(conta, a.item_id))
        const el = elegibilidade(anuncio, cls)
        anuncio = { ...anuncio, situacao_promo: cls.situacao, rotulo_promo: cls.rotulo, ativas: cls.ativas, candidatas: cls.candidatas, elegivel: el.elegivel, motivo_inelegivel: el.motivo }
      }
      const saida = { item_id: a.item_id, titulo: a.titulo, sku: a.sku, origem_desconto: individual !== null ? 'individual' : (geral !== null ? 'geral' : null),
        selecionado: !!s, prejuizo_autorizado: !!(s && s.prejuizo_autorizado), situacao_promo: anuncio.situacao_promo, rotulo_promo: anuncio.rotulo_promo,
        elegivel: anuncio.elegivel, motivo_inelegivel: anuncio.motivo_inelegivel, avisos: [] }
      if (desconto === null) return { ...saida, calculo: null, avisos: ['defina o desconto geral ou o desconto deste anúncio'] }
      const preco = precoComDesconto(num(anuncio.preco), desconto)
      let t = null, f = null
      try { t = await tarifa(conta, { preco, categoria: anuncio.categoria_id, tipoAnuncio: anuncio.tipo_anuncio }) } catch (e) { saida.avisos.push('comissão não obtida agora no Mercado Livre') }
      if (revalidar && vivos) { try { f = await freteDaLoja(conta, anuncio) } catch (e) { f = null } }
      else f = anuncio.frete_loja === null || anuncio.frete_loja === undefined ? (anuncio.frete_gratis ? null : { valor: 0 }) : { valor: num(anuncio.frete_loja) }
      if (anuncio.frete_gratis) saida.avisos.push('frete grátis: custo do frete estimado no preço atual do anúncio')
      const margemMinima = num(rasc.margem_minima)
      const calculo = calcularItem({ precoOriginal: num(anuncio.preco), descontoPct: desconto, produto: produtos.get(a.item_id) || null, impostoPct: imposto, tarifa: t, frete: f, margemMinimaPct: margemMinima })
      if (anuncio.situacao_promo && anuncio.situacao_promo !== 'sem_promocao') saida.avisos.push(`já tem promoção ativa: ${anuncio.rotulo_promo}`)
      // a MESMA regra do lote, aqui já na tela (o servidor decide; o navegador só mostra)
      const av = avaliarBloqueio(calculo, { margemMinimaPct: margemMinima, prejuizoAutorizado: saida.prejuizo_autorizado })
      // mesma ordem do lote: inelegível ou em campanha do marketplace fica fora antes da conta financeira
      if (anuncio.elegivel === false) return { ...saida, calculo, aprovado: false, bloqueio: 'inelegivel', motivo_bloqueio: `Bloqueado: ${anuncio.motivo_inelegivel || 'inelegível'}.` }
      if (anuncio.situacao_promo && anuncio.situacao_promo !== 'sem_promocao' && anuncio.situacao_promo !== 'desconto_proprio') return { ...saida, calculo, aprovado: false, bloqueio: 'inelegivel', motivo_bloqueio: `Bloqueado: já está em ${anuncio.rotulo_promo}.` }
      return { ...saida, calculo, aprovado: av.aprovado, bloqueio: av.bloqueio, motivo_bloqueio: av.motivo,
        ...(revalidar && vivos ? { conferencia: retratoML(anuncio, cls) } : {}) }
    }, { concorrencia, pausaMs: revalidar ? pausaMs : 0, esperar })
    return res.map((r, k) => (r.ok ? r.valor : { item_id: anuncios[k].item_id, calculo: null, erro: 'Não foi possível calcular agora.' }))
  }

  // Retrato do que o Mercado Livre disse sobre o anúncio no momento da preparação. Fica DENTRO do cálculo do item do
  // lote (campo json já existente) e é comparado com o ML de novo imediatamente antes de ir para a Central.
  function assinaturaPromos(cls) {
    return (cls ? cls.ativas : []).map((a) => `${a.tipo_ml}:${a.id || ''}:${a.preco === null ? '' : a.preco}`).sort().join('|')
  }
  function retratoML(anuncio, cls) {
    return { preco_ml: num(anuncio.preco), status_ml: anuncio.status_ml || null, categoria_id: anuncio.categoria_id || null, tipo_anuncio: anuncio.tipo_anuncio || null,
      frete_gratis: !!anuncio.frete_gratis, situacao_promo: cls ? cls.situacao : null, rotulo_promo: cls ? cls.rotulo : null, promocoes: assinaturaPromos(cls), conferido_em: agoraIso() }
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
    if ((ja || []).length) throw erro('Já existe um lote desta conta em preparação, aguardando confirmação ou em envio. Conclua ou cancele antes de ativar outro (evita promoção duplicada).', 409, { lote_id: ja[0].id })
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
    const limites = limitesPrejuizo()
    const totais = { selecionados: 0, incluidos: 0, fora_margem: 0, fora_custo: 0, fora_prejuizo: 0, fora_limite: 0, fora_dados: 0, inelegiveis: 0, prejuizo_autorizado: 0, prejuizo_total: 0, lucro_previsto: 0,
      limite_prejuizo_item_pct: limites.maxItemPct, limite_prejuizo_lote: limites.maxLote }
    for (let pagina = 0; ; pagina++) {
      const { data: sel, error } = await sb.from('promocoes_selecao').select('item_id').eq('rascunho_id', rasc.id).eq('empresa_id', empresaId).order('item_id', { ascending: true }).range(pagina * 100, pagina * 100 + 99)
      if (error) throw falhaBanco(error, 'ler a seleção')
      if (!sel || !sel.length) break
      const ids = sel.map((s) => s.item_id)
      const vivos = new Map()
      for (let i = 0; i < ids.length; i += 20) { // preço/status ATUAIS no ML (em blocos de 20, o limite da consulta)
        try { for (const it of await ml.detalhes(conta, ids.slice(i, i + 20))) vivos.set(String(it.id), it) } catch (e) { log(`[PROMOCOES] lote ${lote.id}: falha ao conferir anúncios no ML (${e.message})`) }
      }
      const calcs = await calcular(empresaId, usuario, conta.id, ids, { revalidar: true, contaCarregada: conta, rascunhoCarregado: rasc, vivos })
      const linhas = calcs.map((c) => {
        totais.selecionados++
        const k = c.calculo
        let estado = 'incluido', motivo = null, bloqueio = null
        if (!k || c.erro) { estado = 'fora_dados'; motivo = c.erro || (c.avisos || []).join('; ') || 'sem cálculo' }
        else if (c.elegivel === false) { estado = 'inelegivel'; motivo = c.motivo_inelegivel || 'inelegível' }
        else if (c.situacao_promo && c.situacao_promo !== 'sem_promocao' && c.situacao_promo !== 'desconto_proprio') { estado = 'inelegivel'; motivo = `conflito: já está em ${c.rotulo_promo}` }
        else {
          // REGRA ÚNICA (calculo.avaliarBloqueio): custo ausente, dados, margem mínima, LIMITE MÁXIMO de prejuízo por anúncio.
          // Prejuízo dentro do limite ENTRA no lote marcado — e o lote só segue com a confirmação explícita do prejuízo.
          const av = avaliarBloqueio(k, { margemMinimaPct: num(rasc.margem_minima), prejuizoAutorizado: true, limites })
          if (!av.aprovado) {
            bloqueio = av.bloqueio; motivo = av.motivo
            // estados do SQL 50: custo/dados → 'fora_dados'; margem mínima e prejuízo → 'fora_prejuizo' (fora por resultado
            // financeiro). O motivo e os totais separam cada caso.
            estado = av.bloqueio === 'sem_custo' || av.bloqueio === 'dados' ? 'fora_dados' : 'fora_prejuizo'
          }
        }
        if (estado === 'incluido') { totais.incluidos++; totais.lucro_previsto = r2(totais.lucro_previsto + k.lucro); if (k.lucro < 0) { totais.prejuizo_autorizado++; totais.prejuizo_total = r2(totais.prejuizo_total - k.lucro) } }
        else if (bloqueio === 'margem_minima') totais.fora_margem++
        else if (bloqueio === 'prejuizo_limite') totais.fora_limite++
        else if (bloqueio === 'sem_custo') totais.fora_custo++
        else if (estado === 'fora_prejuizo') totais.fora_prejuizo++
        else if (estado === 'fora_dados') totais.fora_dados++
        else totais.inelegiveis++
        return { lote_id: lote.id, empresa_id: empresaId, conta_id: conta.id, item_id: c.item_id, sku: c.sku || null, titulo: c.titulo || null,
          preco_original: k ? k.preco_original : null, desconto_pct: k ? k.desconto_pct : null, preco_promocional: k ? k.preco_promocional : null,
          calculo: k ? { ...k, conferencia: c.conferencia || null } : null, origem_desconto: c.origem_desconto || null,
          // incluído com prejuízo = dentro do limite máximo, sujeito à confirmação explícita do lote
          prejuizo_autorizado: estado === 'incluido' ? k.lucro < 0 : !!c.prejuizo_autorizado, estado, motivo, tentativas: 0, atualizado_em: agoraIso() }
      })
      const { error: e2 } = await sb.from('promocoes_lote_itens').insert(linhas)
      if (e2) throw falhaBanco(e2, 'gravar os itens do lote')
      await sb.from('promocoes_lotes').update({ totais, atualizado_em: agoraIso() }).eq('id', lote.id).eq('empresa_id', empresaId)
    }
    const hash = await hashDoLote(empresaId, lote.id)
    const lim = avaliarLimiteLote(totais.prejuizo_total, limites)
    totais.bloqueio_lote = lim.aprovado ? null : lim.motivo // pronto para ver, mas a confirmação é recusada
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
      totais: l.totais || {}, comando_id: l.comando_id || null, criado_por: l.usuario_id, criado_em: l.criado_em, atualizado_em: l.atualizado_em, erro: l.erro || null,
      itens_hash: l.itens_hash || null, pausado: !!(l.totais && l.totais.pausado) } : null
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
      const mapa = { simulado: 'simulado', recusado: 'recusado', cancelado: 'cancelado', expirado: 'cancelado', falhou: 'falhou' }
      if (c && mapa[c.estado] && ['aguardando_aprovacao', 'pronto'].includes(l.estado)) {
        const novo = mapa[c.estado]
        if (novo === 'simulado') await sb.from('promocoes_lote_itens').update({ estado: 'simulado', atualizado_em: agoraIso() }).eq('lote_id', l.id).eq('empresa_id', empresaId).eq('estado', 'incluido')
        const { data: up } = await sb.from('promocoes_lotes').update({ estado: novo, atualizado_em: agoraIso() }).eq('id', l.id).eq('empresa_id', empresaId).eq('estado', l.estado).select('*')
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

  async function itensDoLote(empresaId, loteId, { pagina = 1, estado = null, prejuizo = null } = {}) {
    const p = Math.max(parseInt(pagina, 10) || 1, 1)
    let q = sb.from('promocoes_lote_itens').select('item_id, sku, titulo, preco_original, desconto_pct, preco_promocional, calculo, origem_desconto, prejuizo_autorizado, estado, motivo, tentativas, erro, resposta', { count: 'exact' })
      .eq('lote_id', loteId).eq('empresa_id', empresaId)
    if (estado) q = q.eq('estado', String(estado))
    if (prejuizo === '1' || prejuizo === true) q = q.eq('estado', 'incluido').eq('prejuizo_autorizado', true)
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

  // REVALIDAÇÃO FINAL, no servidor, imediatamente antes de criar o pedido na Central de Comandos.
  // Não confia nos valores guardados: para cada item incluído consulta AGORA no Mercado Livre
  //   preço, status, categoria/tipo de anúncio, frete grátis e custo do frete, comissão no preço promocional e as
  //   promoções/campanhas ativas — e compara com o retrato da preparação;
  // recalcula lucro e margem (mesma fórmula) com esses dados e com os custos e o imposto de AGORA; confere a margem
  // mínima do rascunho. Resultado:
  //   • algum anúncio deixou de atender às regras → lote CANCELADO (seleção mantida) com o motivo;
  //   • algum dado mudou mas ainda atende → lote também CANCELADO: o lote é congelado e quem aprova com o PIN tem que
  //     ver os números reais — a pessoa prepara de novo e aprova os valores atuais;
  //   • não foi possível consultar o ML → nada é enviado e o lote NÃO é cancelado (tente de novo).
  async function conferirLoteParaEnvio(empresaId, loteId) {
    const lote = await lerLote(empresaId, loteId)
    if (!lote) throw erro('Lote não encontrado.', 404)
    if (lote.estado !== 'pronto') return { ok: true, conferidos: 0 }
    const conta = await contaML(empresaId, lote.conta_id)
    const minima = num(lote.margem_minima)
    const problemas = []
    const { data: rasc } = await sb.from('promocoes_rascunhos').select('margem_minima').eq('id', lote.rascunho_id).eq('empresa_id', empresaId).maybeSingle()
    if (rasc && num(rasc.margem_minima) !== minima) problemas.push(`a margem mínima mudou de ${minima === null ? 'nenhuma' : minima + '%'} para ${num(rasc.margem_minima) === null ? 'nenhuma' : num(rasc.margem_minima) + '%'} depois da preparação`)
    const imposto = await impostoDaEmpresa(empresaId)
    const semConsulta = erro('Não foi possível conferir os anúncios no Mercado Livre agora. Nada foi enviado à Central e o lote continua pronto: tente de novo em instantes.', 503)
    let conferidos = 0
    const excluir = []
    for (let pagina = 0; ; pagina++) {
      const { data: itens, error } = await sb.from('promocoes_lote_itens').select('item_id, calculo, prejuizo_autorizado, preco_original, desconto_pct, preco_promocional').eq('lote_id', lote.id).eq('empresa_id', empresaId).eq('estado', 'incluido').order('item_id', { ascending: true }).range(pagina * 200, pagina * 200 + 199)
      if (error) throw falhaBanco(error, 'reler o lote')
      if (!itens || !itens.length) break
      const prods = await produtosPorItem(empresaId, conta, itens.map((i) => i.item_id))
      const vivos = new Map()
      for (let k = 0; k < itens.length; k += 20) {
        let lidos
        try { lidos = await ml.detalhes(conta, itens.slice(k, k + 20).map((i) => i.item_id)) } catch (e) { log(`[PROMOCOES] conferência final do lote ${lote.id}: falha ao ler o ML (${e.message})`); throw semConsulta }
        for (const it of lidos) vivos.set(String(it.id), it)
      }
      const res = await emLotes(itens, async (i) => conferirItemNoML(conta, i, vivos.get(i.item_id), prods.get(i.item_id) || null, imposto, minima), { concorrencia, pausaMs, esperar })
      res.forEach((r, idx) => {
        if (!r.ok) {
          // erro do ML SÓ DESTE anúncio (ex.: 409, 400, 404) → o anúncio sai do lote e os outros seguem.
          // falha geral (sem resposta, 5xx, 429, conta sem autorização) → nada é enviado e o lote continua pronto.
          if (erroSoDoAnuncio(r.erro)) { excluir.push({ item_id: itens[idx].item_id, lucro: itens[idx].calculo && Number.isFinite(Number(itens[idx].calculo.lucro)) ? Number(itens[idx].calculo.lucro) : 0, motivo: `fora do lote: o Mercado Livre respondeu ${r.erro.status}${r.erro.message ? ' (' + String(r.erro.message).slice(0, 150) + ')' : ''} na conferência deste anúncio` }); return }
          log(`[PROMOCOES] conferência final do lote ${lote.id}: ${r.erro && r.erro.message}`); throw semConsulta
        }
        conferidos++
        if (r.valor) problemas.push(r.valor)
      })
      if (itens.length < 200) break
    }
    if (problemas.length) {
      const msg = `Lote desatualizado: ${problemas.length} problema(s). O lote foi cancelado (a seleção foi mantida); prepare de novo para ver os motivos atualizados.`
      await sb.from('promocoes_lotes').update({ estado: 'cancelado', erro: (msg + ' ' + problemas.slice(0, 20).join(' | ')).slice(0, 2000), atualizado_em: agoraIso() }).eq('id', lote.id).eq('empresa_id', empresaId).eq('estado', 'pronto')
      throw erro(msg, 409, { problemas: problemas.slice(0, 50), lote_id: lote.id })
    }
    if (excluir.length) {
      if (!conferidos) { log(`[PROMOCOES] conferência final do lote ${lote.id}: o ML recusou a consulta de todos os anúncios`); throw semConsulta }
      // tira SÓ os anúncios com erro do ML (nada é acrescentado); a impressão digital do lote é refeita com o que sobrou
      for (const x of excluir) {
        const { error } = await sb.from('promocoes_lote_itens').update({ estado: 'fora_dados', motivo: x.motivo.slice(0, 500), atualizado_em: agoraIso() }).eq('lote_id', lote.id).eq('empresa_id', empresaId).eq('item_id', x.item_id).eq('estado', 'incluido')
        if (error) throw falhaBanco(error, 'tirar do lote o anúncio com erro no ML')
        log(`[PROMOCOES] lote ${lote.id}: ${x.item_id} ${x.motivo}`)
      }
      const novoHash = await hashDoLote(empresaId, lote.id)
      const totais = { ...(lote.totais || {}), incluidos: conferidos, lucro_previsto: r2(num((lote.totais || {}).lucro_previsto) - excluir.reduce((t, x) => t + x.lucro, 0)), fora_erro_ml: excluir.length, excluidos_na_conferencia: excluir.map((x) => x.item_id) }
      const { error } = await sb.from('promocoes_lotes').update({ itens_hash: novoHash, totais, atualizado_em: agoraIso() }).eq('id', lote.id).eq('empresa_id', empresaId).eq('estado', 'pronto')
      if (error) throw falhaBanco(error, 'atualizar o lote')
    }
    return { ok: true, conferidos, excluidos: excluir }
  }
  function erroSoDoAnuncio(e) {
    const st = e && e.status
    return !!e && !e.semToken && Number.isInteger(st) && st >= 400 && st < 500 && st !== 401 && st !== 403 && st !== 429
  }

  // Confere UM item do lote no ML agora. Devolve null (tudo igual e aprovado) ou o texto do problema.
  // Erro de consulta ao ML é lançado (vira "não foi possível conferir", sem cancelar o lote).
  async function conferirItemNoML(conta, item, vivo, produto, imposto, minima) {
    const salvo = item.calculo || {}
    const antes = salvo.conferencia || null
    if (!vivo) return `${item.item_id}: deixou de atender — anúncio não encontrado no Mercado Livre`
    const anuncio = { item_id: item.item_id, preco: num(vivo.price), status_ml: vivo.status || null, categoria_id: vivo.category_id || null, tipo_anuncio: vivo.listing_type_id || null,
      frete_gratis: !!(vivo.shipping && vivo.shipping.free_shipping) }
    const cls = classificarPromocoes(await ml.promocoesDoItem(conta, item.item_id))
    const el = elegibilidade(anuncio, cls)
    // valores de AGORA no preço promocional CONGELADO do lote (é ele que vai para a Central e para o ML)
    const t = await tarifa(conta, { preco: num(item.preco_promocional), categoria: anuncio.categoria_id, tipoAnuncio: anuncio.tipo_anuncio, fresca: true })
    const f = await freteDaLoja(conta, anuncio)
    const novo = calcularItem({ precoOriginal: num(item.preco_original), descontoPct: num(item.desconto_pct), produto, impostoPct: imposto, tarifa: t, frete: f, margemMinimaPct: minima })
    // 1) deixou de atender às regras?
    if (cls.situacao !== 'sem_promocao' && cls.situacao !== 'desconto_proprio') return `${item.item_id}: deixou de atender — entrou em ${cls.rotulo} depois da preparação`
    if (el.elegivel === false) return `${item.item_id}: deixou de atender — ${el.motivo || 'inelegível'}`
    if (!(anuncio.preco > num(item.preco_promocional))) return `${item.item_id}: deixou de atender — o preço atual no ML (R$ ${anuncio.preco}) não é maior que o preço promocional do lote (R$ ${item.preco_promocional})`
    const av = avaliarBloqueio(novo, { margemMinimaPct: minima, prejuizoAutorizado: !!item.prejuizo_autorizado })
    if (!av.aprovado) return `${item.item_id}: deixou de atender — ${av.motivo}`
    // 2) ainda atende, mas algo mudou desde a preparação? (quem aprova tem que ver os números reais)
    const mudou = []
    if (!antes) mudou.push('lote preparado sem o retrato do Mercado Livre')
    else {
      if (num(antes.preco_ml) !== anuncio.preco) mudou.push(`preço no ML R$ ${antes.preco_ml} → R$ ${anuncio.preco}`)
      if (antes.status_ml !== anuncio.status_ml) mudou.push(`status ${antes.status_ml} → ${anuncio.status_ml}`)
      if (antes.frete_gratis !== anuncio.frete_gratis) mudou.push(`frete grátis ${antes.frete_gratis ? 'sim' : 'não'} → ${anuncio.frete_gratis ? 'sim' : 'não'}`)
      if (antes.categoria_id !== anuncio.categoria_id || antes.tipo_anuncio !== anuncio.tipo_anuncio) mudou.push('categoria ou tipo de anúncio mudou')
      if (antes.promocoes !== assinaturaPromos(cls)) mudou.push(`promoções no ML mudaram (agora: ${cls.rotulo})`)
    }
    if (salvo.frete !== undefined && salvo.frete !== null && novo.frete !== salvo.frete) mudou.push(`frete pago pela loja R$ ${salvo.frete} → R$ ${novo.frete}`)
    if ((salvo.comissao !== novo.comissao) || (salvo.taxas !== novo.taxas)) mudou.push(`comissão/taxas R$ ${salvo.comissao}+${salvo.taxas} → R$ ${novo.comissao}+${novo.taxas}`)
    if (salvo.lucro === undefined || salvo.lucro === null || Math.abs(novo.lucro - salvo.lucro) > 0.005) mudou.push(`lucro previsto R$ ${salvo.lucro} → R$ ${novo.lucro} (margem ${salvo.margem_pct}% → ${novo.margem_pct}%)`)
    if (mudou.length) return `${item.item_id}: dados mudaram desde a preparação (ainda atende às regras): ${mudou.join('; ')}`
    return null
  }

  // liga o lote ao pedido registrado na Central (auditoria). Execução real: o executor já cuida do lote (não mexe aqui).
  async function vincularComando(empresaId, loteId, comando) {
    const mapa = { aguardando_aprovacao: 'aguardando_aprovacao', recusado: 'recusado', simulado: 'simulado', cancelado: 'cancelado', expirado: 'cancelado', falhou: 'falhou' }
    const campos = { comando_id: comando.id, atualizado_em: agoraIso(), ...(mapa[comando.estado] ? { estado: mapa[comando.estado], erro: comando.erro || null } : {}) }
    const { error } = await sb.from('promocoes_lotes').update(campos).eq('id', loteId).eq('empresa_id', empresaId).eq('estado', 'pronto')
    if (error) throw falhaBanco(error, 'vincular o lote à Central')
    if (comando.estado === 'simulado') await sb.from('promocoes_lote_itens').update({ estado: 'simulado', atualizado_em: agoraIso() }).eq('lote_id', loteId).eq('empresa_id', empresaId).eq('estado', 'incluido')
  }

  // ── CONFIRMAÇÃO do envio (o usuário clicou em "Confirmar") — tudo conferido NO SERVIDOR ──────────────────────
  //   • o lote é o mesmo que a tela mostrou (impressão digital dos anúncios, preços e descontos);
  //   • prejuízo somado do lote dentro do limite máximo — senão BLOQUEADO (nenhuma confirmação libera);
  //   • há anúncio com prejuízo → exige a confirmação EXPLÍCITA do prejuízo (aceito_prejuizo = true), senão devolve
  //     o alerta com os valores e o motivo;
  //   • conferência ao vivo no Mercado Livre (preço, status, frete, campanhas, custos e imposto de agora).
  async function alertaPrejuizo(empresaId, loteId) {
    const itens = []
    for (let pagina = 0; ; pagina++) {
      const { data, error } = await sb.from('promocoes_lote_itens').select('item_id, titulo, preco_original, desconto_pct, preco_promocional, calculo, prejuizo_autorizado').eq('lote_id', loteId).eq('empresa_id', empresaId).eq('estado', 'incluido').order('item_id', { ascending: true }).range(pagina * 1000, pagina * 1000 + 999)
      if (error) throw falhaBanco(error, 'ler o lote')
      for (const i of data || []) if (i.calculo && i.calculo.lucro < 0) itens.push(i)
      if (!data || data.length < 1000) break
    }
    const total = prejuizoTotal(itens.map((i) => i.calculo))
    return { total, quantidade: itens.length,
      itens: itens.slice(0, 50).map((i) => ({ anuncio: i.item_id, titulo: i.titulo, preco: i.preco_original, desconto_pct: i.desconto_pct, preco_promocional: i.preco_promocional,
        custo: i.calculo.custo_produto, lucro: i.calculo.lucro, margem_pct: i.calculo.margem_pct,
        motivo: `com ${i.desconto_pct}% de desconto, o preço de R$ ${i.preco_promocional} não cobre custo, taxas, frete e impostos (resultado R$ ${i.calculo.lucro})` })) }
  }
  async function validarConfirmacao(empresaId, loteId, { itens_hash: hashTela, aceito_prejuizo: aceito } = {}) {
    const lote = await lerLote(empresaId, loteId)
    if (!lote) throw erro('Lote não encontrado.', 404)
    if (lote.estado !== 'pronto') throw erro(`Este lote não está pronto para confirmar (situação: ${lote.estado}).`, 409, { lote_id: lote.id })
    if (typeof hashTela !== 'string' || !hashTela || hashTela !== lote.itens_hash || hashTela !== await hashDoLote(empresaId, lote.id)) {
      throw erro('O lote mudou desde que a tela foi aberta. Atualize e confira os valores antes de confirmar.', 409, { lote_id: lote.id })
    }
    const alerta = await alertaPrejuizo(empresaId, lote.id)
    const lim = avaliarLimiteLote(alerta.total)
    if (!lim.aprovado) throw erro(lim.motivo, 409, { bloqueado: true, prejuizo: alerta, lote_id: lote.id })
    if (alerta.quantidade > 0 && aceito !== true) {
      throw erro(`Atenção: ${alerta.quantidade} anúncio(s) deste lote terão PREJUÍZO (total R$ ${alerta.total.toFixed(2).replace('.', ',')}). Confira os valores e confirme o prejuízo para continuar.`, 409, { pede_confirmacao_prejuizo: true, prejuizo: alerta, lote_id: lote.id })
    }
    const conf = await conferirLoteParaEnvio(empresaId, lote.id) // ao vivo no ML (cancela o lote se algo mudou)
    if (conf && conf.excluidos && conf.excluidos.length) {
      // anúncios com erro do ML saíram do lote: segue com o que sobrou (impressão digital nova, prejuízo reconferido)
      const atual = await lerLote(empresaId, lote.id)
      const alerta2 = await alertaPrejuizo(empresaId, lote.id)
      const lim2 = avaliarLimiteLote(alerta2.total)
      if (!lim2.aprovado) throw erro(lim2.motivo, 409, { bloqueado: true, prejuizo: alerta2, lote_id: lote.id })
      return { lote: atual, prejuizo: alerta2, excluidos: conf.excluidos }
    }
    return { lote, prejuizo: alerta, excluidos: [] }
  }

  // ── PAUSA do envio de um lote (sem SQL novo: marca dentro de totais) ────────────────────────────────────────
  async function marcarPausa(empresaId, loteId, usuario, pausar) {
    const lote = await lerLote(empresaId, loteId)
    if (!lote) throw erro('Lote não encontrado.', 404)
    if (lote.estado !== 'executando') throw erro('Este lote não está em envio.', 409)
    const totais = { ...(lote.totais || {}) }
    if (pausar) totais.pausado = { por: usuario.id, em: agoraIso() }
    else { if (totais.pausado) totais.pausa_anterior = { ...totais.pausado, retomado_por: usuario.id, retomado_em: agoraIso() }; delete totais.pausado }
    const { error } = await sb.from('promocoes_lotes').update({ totais, atualizado_em: agoraIso() }).eq('id', lote.id).eq('empresa_id', empresaId).eq('estado', 'executando')
    if (error) throw falhaBanco(error, pausar ? 'pausar o envio' : 'retirar a pausa')
    log(`[PROMOCOES][auditoria] lote ${lote.id}: envio ${pausar ? 'PAUSADO' : 'retomado'} por ${usuario.id}`)
    return { ...lote, totais }
  }
  // parar agora? (pausa do lote OU pausa geral da Central). Conferido no máximo a cada 1,5 s durante o envio.
  function criarVerificadorDePausa(empresaId, loteId) {
    let ate = 0, ultimo = false
    return async () => {
      if (Date.now() < ate) return ultimo
      const [{ data: l }, { data: emp }] = await Promise.all([
        sb.from('promocoes_lotes').select('totais').eq('id', loteId).eq('empresa_id', empresaId).maybeSingle(),
        sb.from('comandos_empresa').select('pausa_geral').eq('empresa_id', empresaId).maybeSingle()])
      ultimo = !!(l && l.totais && l.totais.pausado) || !!(emp && emp.pausa_geral === true)
      ate = Date.now() + 1500
      return ultimo
    }
  }

  async function lerLote(empresaId, loteId) {
    const { data, error } = await sb.from('promocoes_lotes').select('*').eq('id', loteId).eq('empresa_id', empresaId).maybeSingle()
    if (error) throw falhaBanco(error, 'ler o lote')
    return data || null
  }

  // ── EXECUÇÃO REAL do lote aprovado na Central (chamada pelo motor da Central, nunca pela tela) ─────────────────
  // aguardando_aprovacao → executando (itens incluido → pendente) → executor (desconto próprio no ML, anúncio a anúncio,
  // com reconferência no ML antes de enviar e retomada sem duplicar) → concluido | parcial | falhou.
  async function contarEstados(empresaId, loteId) {
    const c = {}
    for (const est of ['pendente', 'enviando', 'ativado', 'rejeitado', 'erro']) {
      const { count, error } = await sb.from('promocoes_lote_itens').select('item_id', { count: 'exact', head: true }).eq('lote_id', loteId).eq('empresa_id', empresaId).eq('estado', est)
      if (error) throw falhaBanco(error, 'contar os itens do lote')
      c[est] = count || 0
    }
    return c
  }
  async function executarLoteDoComando(empresaId, comando) {
    const loteId = comando.parametros && comando.parametros.lote_id
    const { data: l, error } = await sb.from('promocoes_lotes').select('*').eq('empresa_id', empresaId).eq('id', loteId).maybeSingle()
    if (error) throw falhaBanco(error, 'ler o lote do pedido')
    if (!l) throw erro('Lote do pedido não encontrado.', 404)
    if (l.comando_id && l.comando_id !== comando.id) throw erro('Este lote pertence a outro pedido: nada foi enviado.', 409)
    if (!['pronto', 'aguardando_aprovacao', 'executando'].includes(l.estado)) throw erro(`Lote em situação "${l.estado}": não é enviado.`, 409)
    const conta = await contaML(empresaId, l.conta_id)
    let lote = l
    if (l.estado !== 'executando') {
      // o lote enviado é EXATAMENTE o confirmado: impressão digital confirmada = itens do lote agora
      const hashConfirmado = (comando.parametros && comando.parametros.itens_hash) || (comando.previa && comando.previa.lote && comando.previa.lote.itens_hash)
      if (!hashConfirmado || hashConfirmado !== await hashDoLote(empresaId, l.id)) throw erro('O lote não confere com o que foi confirmado: nada foi enviado.', 409)
      const { data: up, error: e1 } = await sb.from('promocoes_lotes').update({ estado: 'executando', comando_id: comando.id, atualizado_em: agoraIso() }).eq('id', l.id).eq('empresa_id', empresaId).eq('estado', l.estado).select('*')
      if (e1) throw falhaBanco(e1, 'iniciar o envio do lote')
      lote = Array.isArray(up) ? up[0] : up
      if (!lote) throw erro('O lote mudou de situação ao iniciar o envio: nada foi enviado.', 409)
      const { error: e2 } = await sb.from('promocoes_lote_itens').update({ estado: 'pendente', atualizado_em: agoraIso() }).eq('lote_id', l.id).eq('empresa_id', empresaId).eq('estado', 'incluido')
      if (e2) throw falhaBanco(e2, 'marcar os anúncios para envio')
      log(`[PROMOCOES] lote ${l.id}: envio REAL ao Mercado Livre iniciado (pedido ${comando.id})`)
    } else {
      // retomada: o que estava "enviando" quando o servidor parou volta para "pendente" — o executor reconfere no ML
      // se o desconto já está lá antes de reenviar (não duplica)
      await sb.from('promocoes_lote_itens').update({ estado: 'pendente', atualizado_em: agoraIso() }).eq('lote_id', l.id).eq('empresa_id', empresaId).eq('estado', 'enviando')
      log(`[PROMOCOES] lote ${l.id}: retomando envio (pedido ${comando.id})`)
    }
    await executor.executar(lote, conta, { deveParar: criarVerificadorDePausa(empresaId, l.id) })
    // o espelho (tela) passa a mostrar as promoções REAIS destes anúncios agora — antes ficava com a foto da última
    // sincronização e um anúncio recém-descontado aparecia como "sem promoção" (origem das recusas de 16/12/2026)
    try {
      const { data: its } = await sb.from('promocoes_lote_itens').select('item_id').eq('lote_id', l.id).eq('empresa_id', empresaId).in('estado', ['ativado', 'rejeitado', 'erro'])
      await atualizarEspelhoDosItens(empresaId, conta, (its || []).map((x) => x.item_id))
    } catch (e) { log(`[PROMOCOES] lote ${l.id}: não foi possível atualizar a tela com as promoções atuais (${e.message})`) }
    const c = await contarEstados(empresaId, l.id)
    if (c.pendente || c.enviando) throw erro('Envio PAUSADO ou interrompido: os anúncios que faltam continuam pendentes (retome para terminar).', 503)
    const total = c.ativado + c.rejeitado + c.erro
    const final = total > 0 && c.ativado === total ? 'concluido' : c.ativado > 0 ? 'parcial' : 'falhou'
    const resultado = { total, ativados: c.ativado, rejeitados: c.rejeitado, erros: c.erro }
    await sb.from('promocoes_lotes').update({ estado: final, totais: { ...(l.totais || {}), resultado }, atualizado_em: agoraIso() }).eq('id', l.id).eq('empresa_id', empresaId).eq('estado', 'executando')
    log(`[PROMOCOES] lote ${l.id}: envio terminado — ${c.ativado} ativado(s), ${c.rejeitado} recusado(s) pelo ML, ${c.erro} com erro`)
    return { lote_id: l.id, ...resultado, mensagem: `Enviado ao Mercado Livre: ${c.ativado} de ${total} anúncio(s) com desconto ativado${c.rejeitado ? `; ${c.rejeitado} recusado(s) pelo ML` : ''}${c.erro ? `; ${c.erro} com erro` : ''}.` }
  }
  // Relê no ML as promoções de alguns anúncios e grava no espelho (situação, ativas, convites, elegibilidade).
  async function atualizarEspelhoDosItens(empresaId, conta, itemIds) {
    const ids = [...new Set((itemIds || []).map(String))]
    if (!ids.length) return 0
    const r = await emLotes(ids, async (itemId) => {
      const { data: base } = await sb.from('promocoes_anuncios').select('item_id, status_ml').eq('empresa_id', empresaId).eq('conta_id', conta.id).eq('item_id', itemId).maybeSingle()
      if (!base) return null
      const cls = classificarPromocoes(await ml.promocoesDoItem(conta, itemId))
      const el = elegibilidade(base, cls)
      await sb.from('promocoes_anuncios').update({ situacao_promo: cls.situacao, rotulo_promo: cls.rotulo, ativas: cls.ativas, candidatas: cls.candidatas, qtd_candidatas: cls.candidatas.length,
        teve_encerrada: cls.teve_encerrada, elegivel: el.elegivel, motivo_inelegivel: el.motivo, atualizado_em: agoraIso() }).eq('empresa_id', empresaId).eq('conta_id', conta.id).eq('item_id', itemId)
      return itemId
    }, { concorrencia, pausaMs, esperar })
    return r.filter((x) => x.ok && x.valor).length
  }

  async function lotesEmExecucao() {
    const { data, error } = await sb.from('promocoes_lotes').select('id, empresa_id, comando_id, totais').eq('estado', 'executando').limit(50)
    if (error) throw falhaBanco(error, 'listar os lotes em envio')
    return (data || []).filter((l) => l.comando_id && !(l.totais && l.totais.pausado)) // pausado só volta pela mão de alguém
  }

  async function cancelarLote(empresaId, loteId) {
    const l = await lerLote(empresaId, loteId)
    if (!l) throw erro('Lote não encontrado.', 404)
    if (!['pronto', 'sem_itens', 'falhou'].includes(l.estado)) throw erro('Este lote não pode ser cancelado aqui (se está aguardando aprovação, cancele o pedido na Central).', 409)
    await sb.from('promocoes_lotes').update({ estado: 'cancelado', atualizado_em: agoraIso() }).eq('id', l.id).eq('empresa_id', empresaId).eq('estado', l.estado)
    return { ok: true }
  }

  return { contas, contaML, iniciarSincronizacao, situacaoSincronizacao, pesquisar, selecionar, gravarRascunho, ajustarItem, calcular,
    prepararLote, situacaoLote, itensDoLote, historico, campanhas, vincularComando, lerLote, cancelarLote, hashDoLote, conferirLoteParaEnvio, resumoSelecao,
    executarLoteDoComando, lotesEmExecucao, validarConfirmacao, alertaPrejuizo, marcarPausa, FILTROS, atualizarEspelhoDosItens,
    // usados pela Oferta Relâmpago (src/promocoes/relampago.js): as MESMAS regras de custo, comissão e frete da Central
    apoio: { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } }
}

module.exports = { criarServicoPromocoes, textoBusca, validarDesconto, estoqueDisponivel, FILTROS, FILTROS_ESTOQUE, DIAS_MAX_DESCONTO_PROPRIO }
