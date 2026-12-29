// CENTRAL DE PROMOÇÕES — PROMOÇÕES AUTOMÁTICAS DO MERCADO LIVRE (Oferta Relâmpago + campanhas).
//
// O que faz: procura os convites de promoção de cada conta (Oferta Relâmpago, campanhas tradicionais DEAL, campanhas
// cofinanciadas SMART/SMART_LIGHTNING, PRICE_MATCHING, UNHEALTHY_STOCK e as campanhas criadas pela própria loja
// SELLER_CAMPAIGN), calcula o lucro de cada anúncio NO PREÇO DE CADA PROMOÇÃO (mesmas regras de custo, comissão, frete
// e imposto da Central; a parte do desconto paga pelo ML entra como receita) e entra SÓ onde sobra a margem mínima.
// Prejuízo NUNCA entra. Quando uma promoção acaba, a rodada seguinte avalia de novo e entra no próximo convite.
//
// Regras de negócio (decididas pelo Tarcisio em 17/12/2026):
//   • margem mínima padrão 10% (o alvo é 15%; de 10% para cima também entra) — configurável por conta;
//   • ORDEM DE LUCRO (23/12/2026): promoção com margem no ALVO ou acima (15%) entra sempre. Entre a mínima e o alvo é
//     RESERVA: só para o anúncio que não tem nenhuma promoção ativa/programada e não entrou em nada melhor nesta rodada,
//     e só na opção que dá mais lucro (o ML mostra o MENOR preço: entrar também na pior jogaria o lucro para baixo);
//   • todos os anúncios da conta que o ML convidar, em TODOS os tipos de promoção acima ("deu lucro, entra");
//   • estoque reservado (só Relâmpago): até 100 unidades; com menos estoque, o que tiver — respeitando o mínimo do ML;
//   • rodada automática 3 vezes por dia: 1h, 13h e 17h (horário de Brasília) — mudado pelo Tarcisio em 17/12/2026
//     (antes era a cada 30 min, 7h–23h). Os horários ficam no agendador (rotas.js, PROMOCOES_RELAMPAGO_HORARIOS).
//   • desconto próprio (PRICE_DISCOUNT) NÃO é automático aqui: ele continua pela Central (não é convite do ML).
//
// Segurança:
//   • só pela API oficial, só pelo backend; o token fica no cofre (getToken), nunca aqui;
//   • preço com faixa (Relâmpago, DEAL, campanha da loja) = o MAIOR preço que o ML aceita (o menor desconto possível);
//     preço fixo (SMART, PRICE_MATCHING, UNHEALTHY_STOCK, SMART_LIGHTNING) = o que o ML propõe, com o aporte do ML;
//   • antes de enviar, o anúncio é consultado AO VIVO no ML: o convite tem que continuar aberto ('candidate');
//     o preço da promoção tem que ser MENOR que o preço de venda atual (senão o comprador não vê diferença);
//   • envio real só com PROMOCOES_RELAMPAGO_EXECUCAO_REAL=1; sem isso tudo é SIMULADO (registrado, nada enviado);
//   • automático só com PROMOCOES_RELAMPAGO_AUTOMATICO=1 no servidor E a chave da conta ligada na tela;
//   • tipos liberados: PROMOCOES_CAMPANHAS_TIPOS (padrão: todos os de TIPOS abaixo);
//   • limites por rodada e por dia; botão de pausa; cada tentativa fica registrada (promocoes_relampago_adesoes,
//     com o tipo da promoção dentro de "calculo.tipo").

const { calcularNoPreco, avaliarBloqueio, r2 } = require('./calculo')
const { classificarPromocoes } = require('./classificar')
const { emLotes } = require('./mercadoLivre')

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const agoraIsoDe = (ms) => new Date(ms).toISOString()
function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }
function falhaBanco(error, oQue) { return Object.assign(new Error(`Não foi possível ${oQue} agora.`), { status: 500, interno: error && error.message }) }

const { margemComPiso } = require('./piso')
const PADRAO = { ligado: false, pausado: false, margem_minima: 10, margem_alvo: 15, estoque_max: 100, limite_rodada: 20, limite_dia: 100 }
const LIMITES_CONFIG = { margem_minima: [0, 90], margem_alvo: [0, 90], estoque_max: [1, 10000], limite_rodada: [1, 200], limite_dia: [1, 5000] }
const MAX_CONVITES_POR_CONTA = 2000
// Como o ML pede a adesão de cada tipo (documentação oficial "Central de promoções"):
//   preco 'faixa' → o vendedor escolhe o preço (deal_price) dentro da faixa; 'fixo' → o ML define o preço (offer_id)
//   estoque → o ML pede as unidades reservadas (stock)
const TIPOS = {
  LIGHTNING: { nome: 'Oferta Relâmpago', preco: 'faixa', estoque: true },
  SMART_LIGHTNING: { nome: 'Relâmpago cofinanciada', preco: 'fixo', estoque: true },
  DEAL: { nome: 'Campanha do ML', preco: 'faixa', estoque: false },
  SELLER_CAMPAIGN: { nome: 'Campanha da loja', preco: 'faixa', estoque: false },
  SMART: { nome: 'Campanha cofinanciada', preco: 'fixo', estoque: false },
  PRICE_MATCHING: { nome: 'Preço competitivo', preco: 'fixo', estoque: false },
  UNHEALTHY_STOCK: { nome: 'Estoque parado (Full)', preco: 'fixo', estoque: false }
}
const TIPOS_PADRAO = Object.keys(TIPOS)
function tiposValidos(lista) {
  const l = (Array.isArray(lista) ? lista : String(lista || '').split(',')).map((x) => String(x).trim().toUpperCase()).filter((x) => TIPOS[x])
  return l.length ? [...new Set(l)] : TIPOS_PADRAO.slice()
}
// preço: centavos inteiros, para baixo (nunca acima do maior preço aceito pela oferta)
const centavosParaBaixo = (v) => Math.floor(Math.round(Number(v) * 1000) / 10) / 100

function estoqueDoAnuncio(vivo) {
  const v = vivo ? vivo.available_quantity : undefined
  const n = Number(v)
  return v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isInteger(n) || n < 0 ? null : n
}

// Faixa de preço da oferta. A documentação do ML descreve min/max de forma ambígua; aqui vale a faixa entre os
// dois números informados, e o preço escolhido é o MAIOR deles (o que dá mais lucro).
function precoDaOferta(convite) {
  const faixa = [num(convite.preco_min), num(convite.preco_max)].filter((x) => x !== null && x > 0)
  if (faixa.length) return { preco: centavosParaBaixo(Math.max(...faixa)), faixa: [Math.min(...faixa), Math.max(...faixa)] }
  const sugerido = num(convite.preco_sugerido) !== null ? num(convite.preco_sugerido) : num(convite.preco)
  return sugerido && sugerido > 0 ? { preco: centavosParaBaixo(sugerido), faixa: null } : { preco: null, faixa: null }
}

// Estoque a reservar: até o limite da conta, nunca mais que o anúncio tem nem que o máximo da oferta.
function estoqueAReservar({ disponivel, estoqueMax, ofertaMin, ofertaMax }) {
  if (disponivel === null) return { estoque: null, motivo: 'estoque do anúncio não informado pelo Mercado Livre' }
  let q = Math.min(estoqueMax, disponivel)
  if (ofertaMax !== null && ofertaMax !== undefined && ofertaMax > 0) q = Math.min(q, ofertaMax)
  if (q < 1) return { estoque: null, motivo: 'anúncio sem estoque' }
  if (ofertaMin !== null && ofertaMin !== undefined && q < ofertaMin) return { estoque: null, motivo: `estoque disponível (${q}) abaixo do mínimo que o ML pede para a oferta (${ofertaMin})` }
  return { estoque: q, motivo: null }
}

// Hora de Brasília (sem depender do fuso do servidor)
function horaBrasilia(ms) {
  const p = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))
  const h = Number(p.find((x) => x.type === 'hour').value), m = Number(p.find((x) => x.type === 'minute').value)
  return { h, m }
}
function dentroDaJanela(ms, { inicio = 7, fim = 23 } = {}) {
  const { h, m } = horaBrasilia(ms)
  return h >= inicio && (h < fim || (h === fim && m === 0))
}
// início do dia (00:00 de Brasília) em ISO — para o limite diário
function inicioDoDiaBrasilia(ms) {
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
  return new Date(`${d}T00:00:00-03:00`).toISOString()
}

// CHAVE DA ADESÃO (23/12/2026). O Mercado Livre usa o MESMO código para todas as Ofertas Relâmpago (LGH-MLB1000), e a
// Relâmpago cofinanciada também repete o código. Como "já entrou" era guardado só por anúncio + código, quem participava
// de UMA relâmpago nunca mais entrava na seguinte. Agora, nesses tipos, a chave leva o dia de Brasília: no máximo uma
// adesão por anúncio por dia, e no dia seguinte o anúncio volta a concorrer. Quem ainda está com a oferta ativa ou
// programada continua barrado pela consulta ao vivo ('já está numa Oferta Relâmpago').
const SEP_DIA = '@'
const diaBrasilia = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
const chaveOferta = (tipo, id, ms) => (TIPOS[tipo] && TIPOS[tipo].estoque ? `${id || tipo}${SEP_DIA}${diaBrasilia(ms)}` : (id || ''))
const ofertaSemDia = (id) => (id ? String(id).split(SEP_DIA)[0] : id)

// margem alvo da conta (nunca menor que a mínima)
const alvoDe = (cfg) => Math.max(num(cfg.margem_alvo) !== null ? num(cfg.margem_alvo) : PADRAO.margem_alvo, num(cfg.margem_minima) || 0)

function criarRelampago({ sb, ml, servico, log = console.log, agora = () => Date.now(), execucaoReal = () => false, concorrencia = 3, pausaMs = 200, tipos = TIPOS_PADRAO }) {
  const tiposLigados = new Set(tiposValidos(tipos))
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = servico.apoio
  const emAndamento = new Set() // conta_id
  const agoraIso = () => agoraIsoDe(agora())

  // ── configuração por conta ─────────────────────────────────────────────────────────────────────────
  async function lerConfig(empresaId, contaId) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('*').eq('empresa_id', empresaId).eq('conta_id', contaId).maybeSingle()
    if (error) throw falhaBanco(error, 'ler a configuração da Oferta Relâmpago')
    return data ? { ...PADRAO, ...data } : { ...PADRAO, conta_id: contaId, empresa_id: empresaId, existe: false }
  }
  function publicoConfig(c) {
    return { ligado: !!c.ligado, pausado: !!c.pausado, margem_minima: num(c.margem_minima), margem_alvo: num(c.margem_alvo), estoque_max: num(c.estoque_max),
      limite_rodada: num(c.limite_rodada), limite_dia: num(c.limite_dia), atualizado_em: c.atualizado_em || null, atualizado_por: c.atualizado_por || null }
  }
  async function situacao(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId)
    const c = await lerConfig(empresaId, conta.id)
    return { config: publicoConfig(c), tipos: [...tiposLigados].map((t) => ({ tipo: t, nome: TIPOS[t].nome })), execucao_real: execucaoReal(), em_andamento: emAndamento.has(conta.id), ultima_rodada: c.ultima_rodada || null, ultima_avaliacao: c.ultima_avaliacao || null }
  }
  async function salvarConfig(empresaId, usuario, contaId, b = {}) {
    const conta = await contaML(empresaId, contaId)
    const atual = await lerConfig(empresaId, conta.id)
    const novo = { empresa_id: empresaId, conta_id: conta.id, atualizado_por: usuario.id, atualizado_em: agoraIso() }
    for (const k of ['ligado', 'pausado']) if (k in b) { if (typeof b[k] !== 'boolean') throw erro(`"${k}" precisa ser verdadeiro ou falso.`); novo[k] = b[k] }
    for (const [k, [min, max]] of Object.entries(LIMITES_CONFIG)) {
      if (!(k in b)) continue
      const v = num(b[k])
      if (v === null || v < min || v > max) throw erro(`Valor inválido para ${k.replace('_', ' ')} (de ${min} a ${max}).`)
      novo[k] = ['estoque_max', 'limite_rodada', 'limite_dia'].includes(k) ? Math.floor(v) : r2(v)
    }
    const final = { ...PADRAO, ...atual, ...novo }
    if (num(final.margem_minima) < 0) throw erro('A margem mínima não pode ser negativa: prejuízo nunca entra.')
    const linha = { empresa_id: empresaId, conta_id: conta.id }
    for (const k of Object.keys(PADRAO)) linha[k] = final[k]
    Object.assign(linha, { atualizado_por: usuario.id, atualizado_em: agoraIso() })
    const { error } = await sb.from('promocoes_relampago_config').upsert(linha, { onConflict: 'conta_id' })
    if (error) throw falhaBanco(error, 'gravar a configuração da Oferta Relâmpago')
    log(`[RELAMPAGO][auditoria] conta ${conta.nickname}: configuração alterada por ${usuario.id} → ligado=${linha.ligado} pausado=${linha.pausado} margem_minima=${linha.margem_minima}% estoque_max=${linha.estoque_max} limites=${linha.limite_rodada}/rodada ${linha.limite_dia}/dia`)
    return publicoConfig(linha)
  }

  // ── anúncios convidados da conta ───────────────────────────────────────────────────────────────────
  // 1) campanhas da conta (GET /seller-promotions/users/{id}) dos tipos ligados → candidatos de cada uma;
  // 2) sem nenhuma campanha listada: os convites guardados no espelho (atualizado pela Central).
  // Os dois são só para ACHAR os anúncios: o que vale é a consulta ao vivo do anúncio, logo antes de decidir.
  // Devolve { itens: [item_id], pares: nº de pares anúncio+campanha encontrados }
  async function convitesDaConta(empresaId, conta) {
    const itens = new Set(); let pares = 0
    let campanhas = []
    try {
      const d = await ml.campanhasDaConta(conta)
      campanhas = (Array.isArray(d) ? d : (d && Array.isArray(d.results) ? d.results : [])).filter((p) => tiposLigados.has(String(p.type || '').toUpperCase()) && !['finished', 'expired', 'deleted', 'cancelled', 'canceled', 'inactive'].includes(String(p.status || '').toLowerCase()))
    } catch (e) { log(`[RELAMPAGO] ${conta.nickname}: não foi possível listar as campanhas (${e.message}) — usando o espelho`) }
    for (const camp of campanhas) {
      let depois = null
      const tipo = String(camp.type).toUpperCase()
      try {
        for (let pagina = 0; pagina < 100 && itens.size < MAX_CONVITES_POR_CONTA; pagina++) {
          const d = await ml.itensDaCampanha(conta, camp.id, tipo, { status: 'candidate', searchAfter: depois })
          const res = (d && Array.isArray(d.results)) ? d.results : []
          for (const it of res) {
            const itemId = String(it.id || it.item_id || '')
            if (!/^MLB\d+$/.test(itemId)) continue
            pares++; if (itens.size < MAX_CONVITES_POR_CONTA) itens.add(itemId)
          }
          depois = d && d.paging ? (d.paging.searchAfter || d.paging.search_after || null) : null
          if (!res.length || !depois) break
        }
      } catch (e) { log(`[RELAMPAGO] ${conta.nickname}: não foi possível ler os convidados da campanha ${camp.id} (${tipo}): ${e.message}`) }
    }
    if (!campanhas.length) {
      const { data, error } = await sb.from('promocoes_anuncios').select('item_id, candidatas').eq('empresa_id', empresaId).eq('conta_id', conta.id).gt('qtd_candidatas', 0).limit(5000)
      if (error) throw falhaBanco(error, 'ler os convites guardados')
      for (const a of data || []) {
        const n = (a.candidatas || []).filter((x) => x && tiposLigados.has(x.tipo_ml)).length
        if (n && itens.size < MAX_CONVITES_POR_CONTA) { itens.add(a.item_id); pares += n }
      }
    }
    return { itens: [...itens], pares }
  }

  // ── decisão de UM convite de UM anúncio (sem enviar nada) ─────────────────────────────────────────────
  // Devolve { item_id, titulo, tipo, tipo_nome, campanha, situacao: 'aprovado'|'bloqueado'|'ja_na_oferta'|'sem_convite',
  //           motivo, preco_atual, preco_oferta, desconto_pct, estoque, lucro, margem_pct, calculo, oferta_id, offer_id, inicio, fim }
  async function avaliarConvite({ conta, cfg: cfg0, imposto, vivo, produto, item_id, cand, cls }) {
    const cfg = cfg0.sem_piso ? cfg0 : { ...cfg0, margem_minima: margemComPiso(cfg0.margem_minima, vivo, produto) }
    const tipo = cand.tipo_ml, def = TIPOS[tipo]
    const r = { item_id, titulo: vivo ? String(vivo.title || '').slice(0, 120) : null, tipo, tipo_nome: def.nome, campanha: cand.nome || null,
      oferta_id: cand.id || null, offer_id: cand.oferta_id || null, inicio: cand.inicio || null, fim: cand.fim || null,
      preco_atual: vivo ? num(vivo.price) : null, preco_oferta: null, desconto_pct: null, estoque: null, lucro: null, margem_pct: null, calculo: null, situacao: 'bloqueado', motivo: null }
    // Relâmpago: um anúncio só fica em uma por vez
    if (def.estoque && cls.ativas.some((a) => a.tipo_ml === tipo)) { r.situacao = 'ja_na_oferta'; r.motivo = `já está numa ${def.nome}`; return r }
    if (cand.id && cls.ativas.some((a) => a.id === cand.id)) { r.situacao = 'ja_na_oferta'; r.motivo = `já está nesta ${def.nome}`; return r }
    // preço da promoção
    let preco = null, faixa = null
    if (def.preco === 'faixa') { const p = precoDaOferta(cand); preco = p.preco; faixa = p.faixa } else { preco = num(cand.preco) !== null && num(cand.preco) > 0 ? centavosParaBaixo(num(cand.preco)) : null }
    if (preco === null) { r.motivo = 'o Mercado Livre não informou o preço da promoção'; return r }
    if (def.preco === 'fixo' && !r.offer_id) { r.motivo = 'o Mercado Livre não informou o código da oferta (offer_id)'; return r }
    r.preco_oferta = preco
    const precoBase = num(cand.preco_original) || num(vivo.original_price) || num(vivo.price)
    if (!(precoBase > preco)) { r.motivo = `o preço da promoção (R$ ${preco}) não é menor que o preço do anúncio (R$ ${precoBase})`; return r }
    // o comprador tem que ver um preço MENOR que o de agora: anúncio já com outro desconto ativo pode estar vendendo
    // abaixo do preço da promoção (visto em 17/12/2026: vendendo a R$ 206,99 e oferta calculada a R$ 207,00)
    const precoVenda = num(vivo.price)
    if (precoVenda !== null && !(preco < precoVenda)) { r.motivo = `o preço da promoção (R$ ${preco}) não é menor que o preço de venda atual (R$ ${precoVenda}) — o anúncio já está com outro desconto`; return r }
    r.desconto_pct = r2((1 - preco / precoBase) * 100)
    if (def.estoque) {
      const est = estoqueAReservar({ disponivel: estoqueDoAnuncio(vivo), estoqueMax: num(cfg.estoque_max) || PADRAO.estoque_max, ofertaMin: cand.estoque_min, ofertaMax: cand.estoque_max })
      if (est.estoque === null) { r.motivo = est.motivo; return r }
      r.estoque = est.estoque
    } else if (!(estoqueDoAnuncio(vivo) > 0)) { r.motivo = 'anúncio sem estoque'; return r }
    // parte do desconto paga pelo ML (cofinanciadas): % sobre o preço original, entra como receita da loja
    const meli = num(cand.meli_pct)
    const aporte = def.preco === 'fixo' && meli !== null && meli > 0 ? r2(precoBase * meli / 100) : 0
    // lucro no preço da promoção: comissão do ML NESTE preço, frete pago pela loja, imposto, custos do produto
    let t = null, f = null
    try { t = await tarifa(conta, { preco, categoria: vivo.category_id, tipoAnuncio: vivo.listing_type_id, fresca: true }) } catch (e) { t = null }
    try { f = await freteDaLoja(conta, { item_id, frete_gratis: !!(vivo.shipping && vivo.shipping.free_shipping) }) } catch (e) { f = null }
    const k = calcularNoPreco({ precoOriginal: precoBase, precoFinal: preco, produto, impostoPct: imposto, tarifa: t, frete: f, aporteMarketplace: aporte, margemMinimaPct: num(cfg.margem_minima) })
    r.calculo = { ...k, tipo, frete_origem: f && f.origem ? f.origem : null, oferta: { faixa, estoque_min: cand.estoque_min, estoque_max: cand.estoque_max, meli_pct: meli, offer_id: r.offer_id } }
    // Plano B para "preço não confiável" (ERROR_CREDIBILITY_DISCOUNTED_PRICE, visto em 17–18/12/2026): o ML recusa o
    // MAIOR preço da faixa quando o anúncio vendeu mais barato há pouco; o preço SUGERIDO por ele costuma passar.
    // Alternativas: o sugerido e degraus de 5% abaixo, nunca abaixo do mínimo da faixa; cada uma é recalculada antes
    // de enviar e para assim que a margem ficaria abaixo da mínima (nunca prejuízo). No máximo 3 tentativas extras.
    if (def.preco === 'faixa') {
      const piso = faixa ? faixa[0] : 0
      const alt = [num(cand.preco_sugerido), precoBase * 0.85, precoBase * 0.80, precoBase * 0.75]
        .filter((x) => x !== null && x > 0).map(centavosParaBaixo).filter((x) => x < preco && x >= piso)
      r.alternativas = [...new Set(alt)].sort((a, b) => b - a).slice(0, 3)
      // plano B: anúncio que já tem promoção não desce abaixo do alvo; sem promoção, 10% (ou a mínima da conta se a
      // própria opção já está entre a mínima e 10%)
      const minima = num(cfg.margem_minima) || 0
      r.margemRetry = cls.ativas.length ? Math.max(minima, alvoDe(cfg)) : (k.margem_pct !== null && k.margem_pct < PADRAO.margem_minima ? minima : Math.max(minima, PADRAO.margem_minima))
      r.recalcular = async (novo) => {
        let t2 = null
        try { t2 = await tarifa(conta, { preco: novo, categoria: vivo.category_id, tipoAnuncio: vivo.listing_type_id, fresca: true }) } catch (e) { t2 = null }
        const k2 = calcularNoPreco({ precoOriginal: precoBase, precoFinal: novo, produto, impostoPct: imposto, tarifa: t2, frete: f, aporteMarketplace: 0, margemMinimaPct: r.margemRetry })
        return { k: k2, calculo: { ...k2, tipo, frete_origem: f && f.origem ? f.origem : null, oferta: { ...r.calculo.oferta, plano_b: true } } }
      }
    }
    r.lucro = k.lucro; r.margem_pct = k.margem_pct; r.tem_promocao = cls.ativas.length > 0
    // REGRA: nenhum prejuízo, margem ≥ mínima da conta, custo e dados completos
    const av = avaliarBloqueio(k, { margemMinimaPct: num(cfg.margem_minima), prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
    if (!av.aprovado) { r.motivo = av.motivo; return r }
    r.situacao = 'aprovado'
    return r
  }

  // ── decisão de UM anúncio: avalia cada convite aberto (ao vivo) dos tipos ligados ─────────────────────────
  async function avaliarItem({ conta, cfg, imposto, item_id, vivo, produto, jaFeita }) {
    const base = { item_id, titulo: vivo ? String(vivo.title || '').slice(0, 120) : null, tipo: null, tipo_nome: null, campanha: null, oferta_id: null, inicio: null, fim: null,
      preco_atual: vivo ? num(vivo.price) : null, preco_oferta: null, desconto_pct: null, estoque: null, lucro: null, margem_pct: null, calculo: null, situacao: 'bloqueado', motivo: null }
    if (!vivo) return [{ ...base, motivo: 'anúncio não encontrado no Mercado Livre' }]
    if (vivo.status !== 'active') return [{ ...base, motivo: `anúncio ${vivo.status || 'sem status'} no Mercado Livre` }]
    const cls = classificarPromocoes(await ml.promocoesDoItem(conta, item_id))
    const abertas = cls.candidatas.filter((c) => tiposLigados.has(c.tipo_ml))
    if (!abertas.length) {
      const ativa = cls.ativas.find((a) => tiposLigados.has(a.tipo_ml))
      if (ativa) return [{ ...base, tipo: ativa.tipo_ml, tipo_nome: TIPOS[ativa.tipo_ml].nome, campanha: ativa.nome || null, situacao: 'ja_na_oferta', motivo: `já está em ${TIPOS[ativa.tipo_ml].nome}${ativa.nome ? ` (${ativa.nome})` : ''}` }]
      return [{ ...base, situacao: 'sem_convite', motivo: 'nenhum convite de promoção aberto para este anúncio agora' }]
    }
    const out = []
    for (const cand of abertas) {
      if (jaFeita && jaFeita.has(`${item_id}|${chaveOferta(cand.tipo_ml, cand.id, agora())}`)) continue
      out.push(await avaliarConvite({ conta, cfg, imposto, vivo, produto, item_id, cand, cls }))
    }
    return out
  }

  // ── ADESÃO MANUAL: o usuário escolhe a campanha e os anúncios (tela "Campanhas do Mercado Livre") ─────────
  // Lista: vem da última avaliação guardada (rápido; mesma conta de lucro) + o histórico de adesões da campanha.
  // Para a Oferta Relâmpago (o ML usa um código diferente por anúncio) o filtro é pelo tipo.
  const mesmaCampanha = (campanhaId, tipo) => (x) => (tipo === 'LIGHTNING' ? x.tipo === 'LIGHTNING' : (x.oferta_id && x.oferta_id === campanhaId))
  async function convidadosDaCampanha(empresaId, contaId, { campanhaId, tipo }) {
    const conta = await contaML(empresaId, contaId)
    tipo = String(tipo || '').toUpperCase()
    if (!TIPOS[tipo]) throw erro(`Este tipo de promoção (${tipo || '—'}) não pode ser escolhido aqui.`, 400)
    const cfg = await lerConfig(empresaId, conta.id)
    const filtro = mesmaCampanha(String(campanhaId || ''), tipo)
    const linhas = (Array.isArray(cfg.ultima_avaliacao) ? cfg.ultima_avaliacao : []).filter(filtro)
    const { data, error } = await sb.from('promocoes_relampago_adesoes').select('item_id, oferta_id, preco_oferta, lucro_previsto, margem_prevista, estado, erro, origem, criado_em, tipo:calculo->>tipo')
      .eq('empresa_id', empresaId).eq('conta_id', conta.id).in('estado', ['enviando', 'ativado', 'recusado']).order('criado_em', { ascending: false }).limit(5000)
    if (error) throw falhaBanco(error, 'ler o histórico da campanha')
    const ultimas = new Map()
    for (const x of (data || []).map((y) => ({ ...y, oferta_id: ofertaSemDia(y.oferta_id), tipo: y.tipo || 'LIGHTNING' })).filter(filtro)) if (!ultimas.has(x.item_id)) ultimas.set(x.item_id, x)
    const porItem = new Map()
    for (const l of linhas) porItem.set(l.item_id, { ...l })
    for (const [item, a] of ultimas) {
      const l = porItem.get(item) || { item_id: item, titulo: null, tipo, tipo_nome: TIPOS[tipo].nome, oferta_id: a.oferta_id }
      if (a.estado === 'ativado' || a.estado === 'enviando') Object.assign(l, { situacao: 'ativado', motivo: `entrou ${a.origem === 'manual' ? 'pela escolha manual' : 'pelo automático'} em ${new Date(a.criado_em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`, preco_oferta: num(a.preco_oferta), lucro: num(a.lucro_previsto), margem_pct: num(a.margem_prevista) })
      else if (!['aprovado'].includes(l.situacao)) Object.assign(l, { situacao: 'recusado', motivo: `o Mercado Livre recusou: ${String(a.erro || '').slice(0, 160)}` })
      porItem.set(item, l)
    }
    const ordem = { aprovado: 0, bloqueado: 1, recusado: 2, ativado: 3, ja_na_oferta: 4 }
    const itens = [...porItem.values()].sort((a, b) => (ordem[a.situacao] ?? 9) - (ordem[b.situacao] ?? 9) || (num(b.lucro) || -1e9) - (num(a.lucro) || -1e9))
    return { avaliado_em: cfg.ultima_rodada && cfg.ultima_rodada.em ? cfg.ultima_rodada.em : null, margem_minima_automatico: num(cfg.margem_minima), itens }
  }

  // Entrar nos anúncios ESCOLHIDOS de uma campanha. Cada um é conferido AO VIVO de novo antes de enviar.
  // Regra da escolha manual: prejuízo nunca entra (lucro >= 0 e todos os custos conhecidos); a margem mínima do
  // automático NÃO se aplica (quem escolhe à mão vê a margem na tela antes).
  const MAX_MANUAL = 50
  async function entrarManual(empresaId, usuario, contaId, { campanhaId, tipo, itens }) {
    const conta = await contaML(empresaId, contaId)
    tipo = String(tipo || '').toUpperCase()
    if (!TIPOS[tipo]) throw erro(`Este tipo de promoção (${tipo || '—'}) não pode ser escolhido aqui.`, 400)
    if (!tiposLigados.has(tipo)) throw erro(`O tipo ${TIPOS[tipo].nome} está desligado no servidor (PROMOCOES_CAMPANHAS_TIPOS).`, 409)
    const lista = [...new Set((Array.isArray(itens) ? itens : []).map(String).filter((i) => /^MLB\d{5,15}$/.test(i)))]
    if (!lista.length) throw erro('Escolha pelo menos um anúncio.', 400)
    if (lista.length > MAX_MANUAL) throw erro(`No máximo ${MAX_MANUAL} anúncios por vez.`, 400)
    if (emAndamento.has(conta.id)) throw erro('Há uma rodada de promoções em andamento nesta conta. Espere terminar e tente de novo.', 409)
    emAndamento.add(conta.id)
    try {
      const cfg = await lerConfig(empresaId, conta.id)
      const cfgManual = { ...cfg, margem_minima: 0, sem_piso: true }
      const imposto = await impostoDaEmpresa(empresaId)
      const real = execucaoReal()
      const { data: feitas, error: e0 } = await sb.from('promocoes_relampago_adesoes').select('item_id, oferta_id, estado').eq('empresa_id', empresaId).eq('conta_id', conta.id).in('estado', ['enviando', 'ativado'])
      if (e0) throw falhaBanco(e0, 'ler as adesões anteriores')
      const jaFeita = new Set((feitas || []).map((x) => `${x.item_id}|${x.oferta_id || ''}`))
      const vivos = new Map()
      for (let i = 0; i < lista.length; i += 20) for (const it of await ml.detalhes(conta, lista.slice(i, i + 20))) vivos.set(String(it.id), it)
      const produtos = await produtosPorItem(empresaId, conta, lista)
      const filtro = mesmaCampanha(String(campanhaId || ''), tipo)
      const resultado = []
      for (const item_id of lista) {
        if (tipo !== 'LIGHTNING' && jaFeita.has(`${item_id}|${chaveOferta(tipo, campanhaId, agora())}`)) { resultado.push({ item_id, estado: 'ja_na_oferta', mensagem: 'já está nesta promoção' }); continue }
        let linha
        try {
          const avs = await avaliarItem({ conta, cfg: cfgManual, imposto, item_id, vivo: vivos.get(item_id), produto: produtos.get(item_id) || null, jaFeita })
          linha = avs.find(filtro) || avs.find((x) => x.situacao === 'ja_na_oferta') || { item_id, situacao: 'bloqueado', motivo: 'este anúncio não tem mais convite aberto nesta promoção' }
        } catch (e) { linha = { item_id, situacao: 'bloqueado', motivo: `erro ao consultar o Mercado Livre (${String(e.message || 'falha').slice(0, 120)})` } }
        if (linha.situacao !== 'aprovado') { resultado.push({ item_id, estado: linha.situacao === 'ja_na_oferta' ? 'ja_na_oferta' : 'bloqueado', mensagem: linha.motivo, preco_oferta: linha.preco_oferta || null, lucro: linha.lucro, margem_pct: linha.margem_pct }); continue }
        const r = await aderir({ empresaId, conta, a: linha, real, origem: 'manual', usuario })
        resultado.push({ item_id, estado: r.estado, mensagem: r.mensagem, preco_oferta: r.preco_oferta || linha.preco_oferta, lucro: r.lucro !== undefined ? r.lucro : linha.lucro, margem_pct: r.margem_pct !== undefined ? r.margem_pct : linha.margem_pct })
      }
      const ativados = resultado.filter((x) => x.estado === 'ativado').map((x) => x.item_id)
      if (ativados.length && servico && servico.atualizarEspelhoDosItens) { try { await servico.atualizarEspelhoDosItens(empresaId, conta, ativados) } catch (e) { /* espelho é só cache */ } }
      log(`[RELAMPAGO][auditoria] ${conta.nickname}: escolha manual em ${TIPOS[tipo].nome} ${campanhaId || ''} — ${lista.length} escolhido(s), ${ativados.length} ativado(s)${real ? '' : ' (SIMULAÇÃO)'}`)
      return { real, resultado }
    } finally { emAndamento.delete(conta.id) }
  }

  // ── rodada de UMA conta ──────────────────────────────────────────────────────────────────────────────
  // enviar=false → só avalia (nada vai ao ML). enviar=true → entra nos aprovados (real ou simulado, pela flag).
  async function rodada(empresaId, contaId, { enviar = false, origem = 'manual', usuario = null } = {}) {
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) throw erro('Já existe uma rodada de promoções automáticas em andamento nesta conta.', 409)
    emAndamento.add(conta.id)
    const inicioMs = agora()
    try {
      const cfg = await lerConfig(empresaId, conta.id)
      if (enviar && cfg.pausado) throw erro('A Oferta Relâmpago desta conta está PAUSADA.', 409)
      const imposto = await impostoDaEmpresa(empresaId)
      const { itens, pares } = await convitesDaConta(empresaId, conta)
      const real = enviar && execucaoReal()
      // já entrou (ou está entrando) nesta mesma oferta? não avalia de novo
      const { data: feitas, error: e0 } = await sb.from('promocoes_relampago_adesoes').select('item_id, oferta_id, estado, criado_em').eq('empresa_id', empresaId).eq('conta_id', conta.id).in('estado', ['enviando', 'ativado', 'simulado', 'recusado']).gte('criado_em', agoraIsoDe(inicioMs - 30 * 864e5))
      if (e0) throw falhaBanco(e0, 'ler as adesões anteriores')
      const jaFeita = new Set((feitas || []).filter((x) => x.estado === 'enviando' || x.estado === 'ativado').map((x) => `${x.item_id}|${x.oferta_id || ''}`))
      // recusado pelo ML nesta mesma oferta nas últimas 24 h: não tenta de novo a cada 30 min (o ML recusaria igual)
      const recusadaHoje = new Set((feitas || []).filter((x) => x.estado === 'recusado' && x.criado_em >= agoraIsoDe(inicioMs - 864e5)).map((x) => `${x.item_id}|${ofertaSemDia(x.oferta_id) || ''}`))
      // simulação: registra cada anúncio+oferta UMA vez (a rodada de 30 em 30 min não enche o histórico)
      const jaSimulada = new Set((feitas || []).filter((x) => x.estado === 'simulado').map((x) => `${x.item_id}|${ofertaSemDia(x.oferta_id) || ''}`))
      const avaliar = itens
      // detalhes ao vivo em blocos de 20 + produtos (custos)
      const vivos = new Map()
      for (let i = 0; i < avaliar.length; i += 20) {
        const bloco = avaliar.slice(i, i + 20)
        try { for (const it of await ml.detalhes(conta, bloco)) vivos.set(String(it.id), it) } catch (e) { log(`[RELAMPAGO] ${conta.nickname}: falha ao ler anúncios no ML (${e.message})`) }
      }
      const produtos = avaliar.length ? await produtosPorItem(empresaId, conta, avaliar) : new Map()
      const res = await emLotes(avaliar, (item_id) => avaliarItem({ conta, cfg, imposto, item_id, vivo: vivos.get(item_id), produto: produtos.get(item_id) || null, jaFeita }), { concorrencia, pausaMs, esperar: ml.esperar })
      const avaliados = []
      res.forEach((x, i) => { if (x.ok) avaliados.push(...x.valor); else avaliados.push({ item_id: avaliar[i], situacao: 'bloqueado', motivo: `erro ao consultar o Mercado Livre (${String((x.erro && x.erro.message) || 'falha').slice(0, 120)})` }) })
      const jaFeitos = (feitas || []).filter((x) => x.estado === 'enviando' || x.estado === 'ativado').length
      // envio: aprovados com maior lucro primeiro, dentro dos limites da rodada e do dia
      // RESERVA (margem entre a mínima e o alvo) só vale para anúncio sem nenhuma promoção
      const alvo = alvoDe(cfg)
      const reserva = (a) => !(num(a.margem_pct) >= alvo)
      const barrar = (a, porque) => { a.situacao = 'bloqueado'; a.motivo = `margem de ${a.margem_pct}% é só para anúncio sem opção melhor (alvo ${alvo}%): ${porque}` }
      for (const a of avaliados) if (a.situacao === 'aprovado' && reserva(a) && a.tem_promocao) barrar(a, 'este já está em outra promoção')
      const comPromocao = new Set() // anúncios que entraram em alguma promoção nesta rodada
      const resultado = { enviados: 0, ativados: 0, recusados: 0, erros: 0, simulados: 0, fora_limite: 0 }
      if (enviar) {
        const { data: hoje, error: e1 } = await sb.from('promocoes_relampago_adesoes').select('id').eq('empresa_id', empresaId).eq('conta_id', conta.id).in('estado', ['enviando', 'ativado']).gte('criado_em', inicioDoDiaBrasilia(inicioMs))
        if (e1) throw falhaBanco(e1, 'contar as adesões de hoje')
        let cotaDia = Math.max(0, num(cfg.limite_dia) - (hoje || []).length)
        let cotaRodada = num(cfg.limite_rodada)
        const aprovados = avaliados.filter((a) => a.situacao === 'aprovado').sort((a, b) => (reserva(a) - reserva(b)) || b.lucro - a.lucro)
        for (const a of aprovados) {
          if (reserva(a) && comPromocao.has(a.item_id)) { barrar(a, 'entrou em uma promoção com lucro maior'); continue }
          if (cotaRodada <= 0 || cotaDia <= 0) { a.situacao = 'aprovado_fora_limite'; a.motivo = 'aprovado, mas o limite de adesões da rodada/dia foi atingido'; resultado.fora_limite++; continue }
          if (recusadaHoje.has(`${a.item_id}|${a.oferta_id || ''}`)) { a.situacao = 'recusado'; a.motivo = 'o Mercado Livre recusou este anúncio nesta oferta nas últimas 24 h: não foi enviado de novo'; continue }
          if (!real && jaSimulada.has(`${a.item_id}|${a.oferta_id || ''}`)) { a.situacao = 'simulado'; a.motivo = 'SIMULAÇÃO: aprovado (já registrado antes), nada enviado'; resultado.simulados++; cotaRodada--; comPromocao.add(a.item_id); continue }
          const r = await aderir({ empresaId, conta, a, real, origem, usuario })
          a.situacao = r.estado; a.motivo = r.mensagem
          if (r.estado !== 'recusado') comPromocao.add(a.item_id) // recusado pelo ML: a próxima melhor opção pode entrar
          if (r.margem_pct !== undefined) { a.margem_pct = r.margem_pct; a.lucro = r.lucro; a.preco_oferta = r.preco_oferta }
          if (r.estado === 'ja_na_oferta') continue // outra rodada já cuidou dele: não conta nem gasta cota
          resultado.enviados++; if (r.estado === 'ativado') resultado.ativados++; else if (r.estado === 'recusado') resultado.recusados++; else if (r.estado === 'simulado') resultado.simulados++; else resultado.erros++
          if (r.estado !== 'recusado') { cotaRodada--; if (r.estado !== 'simulado') cotaDia-- }
        }
        if (real && resultado.enviados) {
          try { await servico.atualizarEspelhoDosItens(empresaId, conta, [...new Set(aprovados.map((a) => a.item_id))]) } catch (e) { log(`[RELAMPAGO] ${conta.nickname}: não foi possível atualizar a tela (${e.message})`) }
        }
      }
      const cont = (s) => avaliados.filter((a) => a.situacao === s).length
      const porTipo = {}
      for (const a of avaliados) { if (!a.tipo) continue; const o = porTipo[a.tipo] || (porTipo[a.tipo] = { avaliados: 0, com_lucro: 0, ativados: 0 }); o.avaliados++; if (['aprovado', 'aprovado_fora_limite', 'ativado', 'simulado', 'enviando'].includes(a.situacao)) o.com_lucro++; if (a.situacao === 'ativado') o.ativados++ }
      const resumo = { em: agoraIso(), origem, enviar, real, anuncios: itens.length, convites: avaliados.filter((a) => a.tipo).length, pares_encontrados: pares, avaliados: avaliados.length, ja_feitos: jaFeitos, por_tipo: porTipo,
        aprovados: cont('aprovado') + resultado.enviados + resultado.fora_limite, bloqueados: cont('bloqueado'), ja_na_oferta: cont('ja_na_oferta'), sem_convite: cont('sem_convite'), ...resultado,
        duracao_s: Math.round((agora() - inicioMs) / 1000) }
      // guarda a última avaliação para a tela (lista enxuta, sem o cálculo completo)
      const ordemSit = { ativado: 0, aprovado: 1, simulado: 1, aprovado_fora_limite: 2, recusado: 3, erro: 3, ja_na_oferta: 4, bloqueado: 5, sem_convite: 6 }
      avaliados.sort((a, b) => (ordemSit[a.situacao] ?? 9) - (ordemSit[b.situacao] ?? 9) || (num(b.lucro) || -1e9) - (num(a.lucro) || -1e9))
      const lista = avaliados.slice(0, 2500).map((a) => ({ item_id: a.item_id, titulo: a.titulo, tipo: a.tipo || null, tipo_nome: a.tipo_nome || null, campanha: a.campanha || null, oferta_id: a.oferta_id || null, situacao: a.situacao, motivo: a.motivo, preco_atual: a.preco_atual, preco_oferta: a.preco_oferta,
        desconto_pct: a.desconto_pct, estoque: a.estoque, lucro: a.lucro, margem_pct: a.margem_pct, inicio: a.inicio, fim: a.fim }))
      // relê antes de gravar: preserva o que o desconto automático e a regra dos parados guardaram durante esta rodada
      const { data: atual } = await sb.from('promocoes_relampago_config').select('*').eq('empresa_id', empresaId).eq('conta_id', conta.id).maybeSingle()
      const guardado = (atual && atual.ultima_rodada) || cfg.ultima_rodada || {}, preservar = {}
      for (const k of ['desconto_proprio', 'parados', 'fim_de_semana']) if (guardado[k]) preservar[k] = guardado[k]
      const { error: e2 } = await sb.from('promocoes_relampago_config').upsert({ empresa_id: empresaId, conta_id: conta.id, ...pegarPadrao(cfg), ultima_rodada: { ...resumo, ...preservar }, ultima_avaliacao: lista }, { onConflict: 'conta_id' })
      if (e2) log(`[RELAMPAGO] ${conta.nickname}: não foi possível guardar a avaliação (${e2.message})`)
      log(`[RELAMPAGO] ${conta.nickname} (${origem}${enviar ? (real ? ', REAL' : ', SIMULAÇÃO') : ', só avaliação'}): ${itens.length} anúncio(s), ${resumo.convites} convite(s), ${resumo.aprovados} com lucro, ${resultado.ativados} ativado(s), ${resultado.recusados} recusado(s), ${resultado.erros} erro(s), ${resultado.simulados} simulado(s)`)
      return { resumo, avaliados: lista }
    } finally { emAndamento.delete(conta.id) }
  }
  function pegarPadrao(cfg) { const o = {}; for (const k of Object.keys(PADRAO)) o[k] = cfg[k]; return o }

  // ── adesão de UM anúncio ─────────────────────────────────────────────────────────────────────────────
  async function aderir({ empresaId, conta, a, real, origem, usuario }) {
    const linha = { empresa_id: empresaId, conta_id: conta.id, item_id: a.item_id, oferta_id: chaveOferta(a.tipo || 'LIGHTNING', a.oferta_id, agora()) || null, inicio: a.inicio, fim: a.fim, preco_original: a.calculo ? a.calculo.preco_original : null,
      preco_oferta: a.preco_oferta, estoque_reservado: a.estoque, lucro_previsto: a.lucro, margem_prevista: a.margem_pct, calculo: a.calculo, origem, usuario_id: usuario ? usuario.id : null,
      estado: real ? 'enviando' : 'simulado', criado_em: agoraIso(), atualizado_em: agoraIso() }
    if (linha.calculo && !linha.calculo.tipo) linha.calculo = { ...linha.calculo, tipo: a.tipo || 'LIGHTNING' }
    const { data, error } = await sb.from('promocoes_relampago_adesoes').insert(linha).select('id')
    if (error) {
      // índice único: outra rodada já está enviando/enviou este anúncio nesta oferta → não envia de novo
      if (error.code === '23505') return { estado: 'ja_na_oferta', mensagem: 'outra rodada já tratou este anúncio nesta oferta' }
      // não registrou → NADA foi enviado ao ML; o anúncio fica como erro e a rodada segue com os outros
      // (antes a rodada inteira parava sem guardar o resumo — visto em 17/12/2026 com as campanhas sem estoque)
      log(`[RELAMPAGO] ${conta.nickname} ${a.item_id}: não foi possível registrar a adesão (${error.message}) — nada enviado`)
      return { estado: 'erro', mensagem: `não foi possível registrar no banco (nada enviado ao ML): ${String(error.message || '').slice(0, 150)}` }
    }
    const id = Array.isArray(data) ? data[0] && data[0].id : data && data.id
    if (!real) return { estado: 'simulado', mensagem: 'SIMULAÇÃO: aprovado, nada enviado (envio real desligado no servidor)' }
    const fechar = async (campos) => { await sb.from('promocoes_relampago_adesoes').update({ ...campos, atualizado_em: agoraIso() }).eq('id', id).eq('empresa_id', empresaId).eq('estado', 'enviando') }
    try {
      const tipo = a.tipo || 'LIGHTNING', def = TIPOS[tipo]
      const r = tipo === 'LIGHTNING'
        ? await ml.participarRelampago(conta, a.item_id, { preco: a.preco_oferta, estoque: a.estoque })
        : await ml.participarCampanha(conta, a.item_id, { promocaoId: a.oferta_id, tipo, preco: def.preco === 'faixa' ? a.preco_oferta : null, ofertaId: def.preco === 'fixo' ? a.offer_id : null, estoque: def.estoque ? a.estoque : null })
      await fechar({ estado: 'ativado', resposta: { price: r && r.price, original_price: r && r.original_price } })
      log(`[RELAMPAGO][auditoria] ${conta.nickname} ${a.item_id}: ENTROU em ${def.nome} (${tipo}) ${a.oferta_id || ''} a R$ ${a.preco_oferta}${a.estoque ? ` (${a.estoque} un.)` : ''}, lucro previsto R$ ${a.lucro}, margem ${a.margem_pct}% — ${origem}`)
      return { estado: 'ativado', mensagem: `entrou em ${def.nome} a R$ ${a.preco_oferta}${a.estoque ? ` com ${a.estoque} un.` : ''}` }
    } catch (e0) {
      let e = e0
      const tipo = a.tipo || 'LIGHTNING', def = TIPOS[tipo]
      const naoConfiavel = (x) => /CREDIBILITY/i.test(String((x && x.message) || ''))
      if (naoConfiavel(e) && Array.isArray(a.alternativas) && a.alternativas.length && typeof a.recalcular === 'function') {
        for (const novo of a.alternativas) {
          let rc
          try { rc = await a.recalcular(novo) } catch (er) { break }
          const av = avaliarBloqueio(rc.k, { margemMinimaPct: a.margemRetry, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
          if (!av.aprovado) { log(`[RELAMPAGO] ${conta.nickname} ${a.item_id}: plano B parou em R$ ${novo} (${av.motivo})`); break }
          try {
            const r2 = tipo === 'LIGHTNING'
              ? await ml.participarRelampago(conta, a.item_id, { preco: novo, estoque: a.estoque })
              : await ml.participarCampanha(conta, a.item_id, { promocaoId: a.oferta_id, tipo, preco: novo, ofertaId: null, estoque: def.estoque ? a.estoque : null })
            await fechar({ estado: 'ativado', preco_oferta: novo, lucro_previsto: rc.k.lucro, margem_prevista: rc.k.margem_pct, calculo: rc.calculo, resposta: { price: r2 && r2.price, original_price: r2 && r2.original_price, plano_b: { recusado: a.preco_oferta, aceito: novo } } })
            log(`[RELAMPAGO][auditoria] ${conta.nickname} ${a.item_id}: ENTROU em ${def.nome} no plano B a R$ ${novo} (o ML recusou R$ ${a.preco_oferta} como não confiável), lucro R$ ${rc.k.lucro}, margem ${rc.k.margem_pct}% — ${origem}`)
            return { estado: 'ativado', mensagem: `entrou em ${def.nome} a R$ ${novo} (o ML recusou R$ ${a.preco_oferta}); margem ${rc.k.margem_pct}%`, preco_oferta: novo, lucro: rc.k.lucro, margem_pct: rc.k.margem_pct }
          } catch (e2) { e = e2; if (!naoConfiavel(e2)) break }
        }
      }
      const incerto = e.status === null || e.status === undefined || e.status >= 500
      const msg = String(e.message || 'falha').slice(0, 300)
      // 5xx/rede: resultado incerto — a próxima rodada consulta o anúncio ao vivo e não reenvia se ele já estiver na oferta
      await fechar({ estado: incerto ? 'erro' : 'recusado', erro: msg, resposta: e.respostaML ? { codigo: e.codigoML, mensagem: msg } : null })
      return { estado: incerto ? 'erro' : 'recusado', mensagem: `${incerto ? 'erro incerto (confere na próxima rodada)' : 'recusado pelo Mercado Livre'}: ${msg}` }
    }
  }

  async function historico(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId)
    const { data, error } = await sb.from('promocoes_relampago_adesoes').select('id, item_id, oferta_id, inicio, fim, preco_original, preco_oferta, estoque_reservado, lucro_previsto, margem_prevista, origem, estado, erro, criado_em, tipo:calculo->>tipo')
      .eq('empresa_id', empresaId).eq('conta_id', conta.id).order('criado_em', { ascending: false }).limit(300)
    if (error) throw falhaBanco(error, 'ler o histórico da Oferta Relâmpago')
    return (data || []).map((x) => { const t = x.tipo || (x.calculo && x.calculo.tipo) || 'LIGHTNING'; const { calculo, ...resto } = x; return { ...resto, oferta_id: ofertaSemDia(resto.oferta_id), tipo: t, tipo_nome: TIPOS[t] ? TIPOS[t].nome : (t === 'PRICE_DISCOUNT' ? 'Desconto próprio automático' : t) } })
  }

  // ── automático (chamado pelo agendador do servidor) ───────────────────────────────────────────────────
  // os horários são definidos pelo agendador; a janela só é conferida se for passada (uso em testes / futuro)
  async function rodadaAutomatica({ janela = null } = {}) {
    if (janela && !dentroDaJanela(agora(), janela)) return { fora_do_horario: true }
    const { data, error } = await sb.from('promocoes_relampago_config').select('empresa_id, conta_id').eq('ligado', true).eq('pausado', false).limit(200)
    if (error) throw falhaBanco(error, 'listar as contas com Oferta Relâmpago ligada')
    const feitos = []
    for (const c of data || []) {
      try { feitos.push({ conta_id: c.conta_id, ...(await rodada(c.empresa_id, c.conta_id, { enviar: true, origem: 'automatico' })).resumo }) } catch (e) { log(`[RELAMPAGO] rodada automática da conta ${c.conta_id} falhou: ${e.message}`) }
    }
    return { contas: feitos.length }
  }

  // dispara em segundo plano (a tela acompanha pela situação)
  function iniciarRodada(empresaId, contaId, opcoes) {
    const p = rodada(empresaId, contaId, opcoes)
    p.catch((e) => log(`[RELAMPAGO] rodada (${opcoes.origem}) da conta ${contaId} falhou: ${e.message}`))
    return p
  }

  return { situacao, salvarConfig, rodada, iniciarRodada, historico, rodadaAutomatica, avaliarItem, emAndamento, tipos: () => [...tiposLigados], convidadosDaCampanha, entrarManual }
}

module.exports = { criarRelampago, precoDaOferta, estoqueAReservar, dentroDaJanela, inicioDoDiaBrasilia, PADRAO, TIPOS, tiposValidos }
