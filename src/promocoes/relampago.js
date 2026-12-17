// CENTRAL DE PROMOÇÕES — OFERTA RELÂMPAGO AUTOMÁTICA (Mercado Livre, promotion_type LIGHTNING).
//
// O que faz: procura os convites de Oferta Relâmpago de cada conta, calcula o lucro de cada anúncio NO PREÇO DA
// OFERTA (mesmas regras de custo, comissão, frete e imposto da Central) e entra SÓ onde sobra a margem mínima da conta.
// Prejuízo NUNCA entra (não existe "aceitar prejuízo" aqui). Quando a oferta acaba (data final ou estoque reservado
// esgotado), a rodada seguinte avalia o anúncio de novo e entra no próximo convite, se der lucro.
//
// Regras de negócio (decididas pelo Tarcisio em 17/12/2026):
//   • margem mínima padrão 10% (o alvo é 15%; de 10% para cima também entra) — configurável por conta;
//   • todos os anúncios da conta que o ML convidar;
//   • estoque reservado: até 100 unidades; com menos estoque, o que tiver — respeitando o mínimo que o ML pede;
//   • rodada automática 3 vezes por dia: 1h, 13h e 17h (horário de Brasília) — mudado pelo Tarcisio em 17/12/2026
//     (antes era a cada 30 min, 7h–23h). Os horários ficam no agendador (rotas.js, PROMOCOES_RELAMPAGO_HORARIOS).
//
// Segurança:
//   • só pela API oficial, só pelo backend; o token fica no cofre (getToken), nunca aqui;
//   • preço da oferta = o MAIOR preço que o ML aceita na faixa da oferta (o menor desconto possível);
//   • antes de enviar, o anúncio é consultado AO VIVO no ML: o convite tem que continuar aberto ('candidate');
//     se o anúncio já está na oferta, nada é enviado (não duplica);
//   • envio real só com PROMOCOES_RELAMPAGO_EXECUCAO_REAL=1; sem isso tudo é SIMULADO (registrado, nada enviado);
//   • automático só com PROMOCOES_RELAMPAGO_AUTOMATICO=1 no servidor E a chave da conta ligada na tela;
//   • limites por rodada e por dia; botão de pausa; cada tentativa fica registrada (promocoes_relampago_adesoes).

const { calcularNoPreco, avaliarBloqueio, r2 } = require('./calculo')
const { classificarPromocoes } = require('./classificar')
const { emLotes } = require('./mercadoLivre')

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const agoraIsoDe = (ms) => new Date(ms).toISOString()
function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }
function falhaBanco(error, oQue) { return Object.assign(new Error(`Não foi possível ${oQue} agora.`), { status: 500, interno: error && error.message }) }

const PADRAO = { ligado: false, pausado: false, margem_minima: 10, margem_alvo: 15, estoque_max: 100, limite_rodada: 20, limite_dia: 100 }
const LIMITES_CONFIG = { margem_minima: [0, 90], margem_alvo: [0, 90], estoque_max: [1, 10000], limite_rodada: [1, 200], limite_dia: [1, 5000] }
const MAX_CONVITES_POR_CONTA = 2000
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

function criarRelampago({ sb, ml, servico, log = console.log, agora = () => Date.now(), execucaoReal = () => false, concorrencia = 3, pausaMs = 200 }) {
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
    return { config: publicoConfig(c), execucao_real: execucaoReal(), em_andamento: emAndamento.has(conta.id), ultima_rodada: c.ultima_rodada || null, ultima_avaliacao: c.ultima_avaliacao || null }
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

  // ── convites de Oferta Relâmpago da conta ────────────────────────────────────────────────────────────
  // 1) campanhas da conta (GET /seller-promotions/users/{id}) do tipo LIGHTNING → candidatos de cada uma;
  // 2) sem nenhuma campanha LIGHTNING listada: os convites LIGHTNING guardados no espelho (atualizado pela Central).
  // Os dois são só para ACHAR os anúncios: o que vale é a consulta ao vivo do anúncio, logo antes de decidir.
  async function convitesDaConta(empresaId, conta) {
    const convites = new Map() // item_id → convite
    let campanhas = []
    try {
      const d = await ml.campanhasDaConta(conta)
      campanhas = (Array.isArray(d) ? d : (d && Array.isArray(d.results) ? d.results : [])).filter((p) => String(p.type || '').toUpperCase() === 'LIGHTNING')
    } catch (e) { log(`[RELAMPAGO] ${conta.nickname}: não foi possível listar as campanhas (${e.message}) — usando o espelho`) }
    for (const camp of campanhas) {
      let depois = null
      for (let pagina = 0; pagina < 50 && convites.size < MAX_CONVITES_POR_CONTA; pagina++) {
        const d = await ml.itensDaCampanha(conta, camp.id, 'LIGHTNING', { status: 'candidate', searchAfter: depois })
        const res = (d && Array.isArray(d.results)) ? d.results : []
        for (const it of res) {
          const itemId = String(it.id || it.item_id || '')
          if (!/^MLB\d+$/.test(itemId) || convites.has(itemId)) continue
          convites.set(itemId, { item_id: itemId, oferta_id: camp.id, inicio: it.start_date || camp.start_date || null, fim: it.finish_date || camp.finish_date || null })
        }
        depois = d && d.paging ? (d.paging.searchAfter || d.paging.search_after || null) : null
        if (!res.length || !depois) break
      }
    }
    if (!campanhas.length) {
      const { data, error } = await sb.from('promocoes_anuncios').select('item_id, candidatas').eq('empresa_id', empresaId).eq('conta_id', conta.id).gt('qtd_candidatas', 0).limit(5000)
      if (error) throw falhaBanco(error, 'ler os convites guardados')
      for (const a of data || []) {
        const c = (a.candidatas || []).find((x) => x && x.tipo_ml === 'LIGHTNING')
        if (c && !convites.has(a.item_id) && convites.size < MAX_CONVITES_POR_CONTA) convites.set(a.item_id, { item_id: a.item_id, oferta_id: c.id || null, inicio: c.inicio || null, fim: c.fim || null })
      }
    }
    return [...convites.values()]
  }

  // ── decisão de UM anúncio (sem enviar nada) ──────────────────────────────────────────────────────────
  // Devolve { item_id, titulo, situacao: 'aprovado'|'bloqueado'|'ja_na_oferta'|'sem_convite', motivo, preco_atual,
  //           preco_oferta, desconto_pct, estoque, lucro, margem_pct, calculo, oferta_id, inicio, fim }
  async function avaliarItem({ conta, cfg, imposto, convite, vivo, produto }) {
    const r = { item_id: convite.item_id, titulo: vivo ? String(vivo.title || '').slice(0, 120) : null, oferta_id: convite.oferta_id || null, inicio: convite.inicio, fim: convite.fim,
      preco_atual: vivo ? num(vivo.price) : null, preco_oferta: null, desconto_pct: null, estoque: null, lucro: null, margem_pct: null, calculo: null, situacao: 'bloqueado', motivo: null }
    if (!vivo) { r.motivo = 'anúncio não encontrado no Mercado Livre'; return r }
    if (vivo.status !== 'active') { r.motivo = `anúncio ${vivo.status || 'sem status'} no Mercado Livre`; return r }
    // AO VIVO: o convite LIGHTNING ainda está aberto? o anúncio já está numa oferta relâmpago?
    const cls = classificarPromocoes(await ml.promocoesDoItem(conta, convite.item_id))
    if (cls.ativas.some((a) => a.tipo_ml === 'LIGHTNING')) { r.situacao = 'ja_na_oferta'; r.motivo = 'já está numa Oferta Relâmpago'; return r }
    const aberto = cls.candidatas.find((c) => c.tipo_ml === 'LIGHTNING' && (!convite.oferta_id || !c.id || c.id === convite.oferta_id)) || cls.candidatas.find((c) => c.tipo_ml === 'LIGHTNING')
    if (!aberto) { r.situacao = 'sem_convite'; r.motivo = 'o convite de Oferta Relâmpago não está mais aberto para este anúncio'; return r }
    r.oferta_id = aberto.id || r.oferta_id; r.inicio = aberto.inicio || r.inicio; r.fim = aberto.fim || r.fim
    const p = precoDaOferta({ ...convite, ...aberto })
    if (p.preco === null) { r.motivo = 'o Mercado Livre não informou o preço da oferta'; return r }
    r.preco_oferta = p.preco
    const precoBase = num(aberto.preco_original) || num(vivo.original_price) || num(vivo.price)
    if (!(precoBase > p.preco)) { r.motivo = `o preço da oferta (R$ ${p.preco}) não é menor que o preço do anúncio (R$ ${precoBase})`; return r }
    // o comprador tem que ver um preço MENOR que o de agora: anúncio já com outro desconto ativo pode estar vendendo
    // abaixo do preço da oferta (visto em 17/12/2026: vendendo a R$ 206,99 e oferta calculada a R$ 207,00)
    const precoVenda = num(vivo.price)
    if (precoVenda !== null && !(p.preco < precoVenda)) { r.motivo = `o preço da oferta (R$ ${p.preco}) não é menor que o preço de venda atual (R$ ${precoVenda}) — o anúncio já está com outro desconto`; return r }
    r.desconto_pct = r2((1 - p.preco / precoBase) * 100)
    const est = estoqueAReservar({ disponivel: estoqueDoAnuncio(vivo), estoqueMax: num(cfg.estoque_max) || PADRAO.estoque_max, ofertaMin: aberto.estoque_min, ofertaMax: aberto.estoque_max })
    if (est.estoque === null) { r.motivo = est.motivo; return r }
    r.estoque = est.estoque
    // lucro no preço da oferta: comissão do ML NESTE preço, frete pago pela loja, imposto, custos do produto
    let t = null, f = null
    try { t = await tarifa(conta, { preco: p.preco, categoria: vivo.category_id, tipoAnuncio: vivo.listing_type_id, fresca: true }) } catch (e) { t = null }
    try { f = await freteDaLoja(conta, { item_id: convite.item_id, frete_gratis: !!(vivo.shipping && vivo.shipping.free_shipping) }) } catch (e) { f = null }
    const k = calcularNoPreco({ precoOriginal: precoBase, precoFinal: p.preco, produto, impostoPct: imposto, tarifa: t, frete: f, margemMinimaPct: num(cfg.margem_minima) })
    r.calculo = { ...k, frete_origem: f && f.origem ? f.origem : null, oferta: { faixa: p.faixa, estoque_min: aberto.estoque_min, estoque_max: aberto.estoque_max } }
    r.lucro = k.lucro; r.margem_pct = k.margem_pct
    // REGRA: nenhum prejuízo, margem ≥ mínima da conta, custo e dados completos
    const av = avaliarBloqueio(k, { margemMinimaPct: num(cfg.margem_minima), prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } })
    if (!av.aprovado) { r.motivo = av.motivo; return r }
    r.situacao = 'aprovado'
    return r
  }

  // ── rodada de UMA conta ──────────────────────────────────────────────────────────────────────────────
  // enviar=false → só avalia (nada vai ao ML). enviar=true → entra nos aprovados (real ou simulado, pela flag).
  async function rodada(empresaId, contaId, { enviar = false, origem = 'manual', usuario = null } = {}) {
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) throw erro('Já existe uma rodada da Oferta Relâmpago em andamento nesta conta.', 409)
    emAndamento.add(conta.id)
    const inicioMs = agora()
    try {
      const cfg = await lerConfig(empresaId, conta.id)
      if (enviar && cfg.pausado) throw erro('A Oferta Relâmpago desta conta está PAUSADA.', 409)
      const imposto = await impostoDaEmpresa(empresaId)
      const convites = await convitesDaConta(empresaId, conta)
      const real = enviar && execucaoReal()
      // já entrou (ou está entrando) nesta mesma oferta? não avalia de novo
      const { data: feitas, error: e0 } = await sb.from('promocoes_relampago_adesoes').select('item_id, oferta_id, estado, criado_em').eq('empresa_id', empresaId).eq('conta_id', conta.id).in('estado', ['enviando', 'ativado', 'simulado', 'recusado']).gte('criado_em', agoraIsoDe(inicioMs - 30 * 864e5))
      if (e0) throw falhaBanco(e0, 'ler as adesões anteriores')
      const jaFeita = new Set((feitas || []).filter((x) => x.estado === 'enviando' || x.estado === 'ativado').map((x) => `${x.item_id}|${x.oferta_id || ''}`))
      // recusado pelo ML nesta mesma oferta nas últimas 24 h: não tenta de novo a cada 30 min (o ML recusaria igual)
      const recusadaHoje = new Set((feitas || []).filter((x) => x.estado === 'recusado' && x.criado_em >= agoraIsoDe(inicioMs - 864e5)).map((x) => `${x.item_id}|${x.oferta_id || ''}`))
      // simulação: registra cada anúncio+oferta UMA vez (a rodada de 30 em 30 min não enche o histórico)
      const jaSimulada = new Set((feitas || []).filter((x) => x.estado === 'simulado').map((x) => `${x.item_id}|${x.oferta_id || ''}`))
      const avaliar = convites.filter((c) => !jaFeita.has(`${c.item_id}|${c.oferta_id || ''}`))
      // detalhes ao vivo em blocos de 20 + produtos (custos)
      const vivos = new Map()
      for (let i = 0; i < avaliar.length; i += 20) {
        const bloco = avaliar.slice(i, i + 20).map((c) => c.item_id)
        try { for (const it of await ml.detalhes(conta, bloco)) vivos.set(String(it.id), it) } catch (e) { log(`[RELAMPAGO] ${conta.nickname}: falha ao ler anúncios no ML (${e.message})`) }
      }
      const produtos = avaliar.length ? await produtosPorItem(empresaId, conta, avaliar.map((c) => c.item_id)) : new Map()
      const res = await emLotes(avaliar, (convite) => avaliarItem({ conta, cfg, imposto, convite, vivo: vivos.get(convite.item_id), produto: produtos.get(convite.item_id) || null }), { concorrencia, pausaMs, esperar: ml.esperar })
      const avaliados = res.map((x, i) => (x.ok ? x.valor : { item_id: avaliar[i].item_id, situacao: 'bloqueado', motivo: `erro ao consultar o Mercado Livre (${String((x.erro && x.erro.message) || 'falha').slice(0, 120)})` }))
      // envio: aprovados com maior lucro primeiro, dentro dos limites da rodada e do dia
      const resultado = { enviados: 0, ativados: 0, recusados: 0, erros: 0, simulados: 0, fora_limite: 0 }
      if (enviar) {
        const { data: hoje, error: e1 } = await sb.from('promocoes_relampago_adesoes').select('id').eq('empresa_id', empresaId).eq('conta_id', conta.id).in('estado', ['enviando', 'ativado']).gte('criado_em', inicioDoDiaBrasilia(inicioMs))
        if (e1) throw falhaBanco(e1, 'contar as adesões de hoje')
        let cotaDia = Math.max(0, num(cfg.limite_dia) - (hoje || []).length)
        let cotaRodada = num(cfg.limite_rodada)
        const aprovados = avaliados.filter((a) => a.situacao === 'aprovado').sort((a, b) => b.lucro - a.lucro)
        for (const a of aprovados) {
          if (cotaRodada <= 0 || cotaDia <= 0) { a.situacao = 'aprovado_fora_limite'; a.motivo = 'aprovado, mas o limite de adesões da rodada/dia foi atingido'; resultado.fora_limite++; continue }
          if (recusadaHoje.has(`${a.item_id}|${a.oferta_id || ''}`)) { a.situacao = 'recusado'; a.motivo = 'o Mercado Livre recusou este anúncio nesta oferta nas últimas 24 h: não foi enviado de novo'; continue }
          if (!real && jaSimulada.has(`${a.item_id}|${a.oferta_id || ''}`)) { a.situacao = 'simulado'; a.motivo = 'SIMULAÇÃO: aprovado (já registrado antes), nada enviado'; resultado.simulados++; cotaRodada--; continue }
          const r = await aderir({ empresaId, conta, a, real, origem, usuario })
          a.situacao = r.estado; a.motivo = r.mensagem
          if (r.estado === 'ja_na_oferta') continue // outra rodada já cuidou dele: não conta nem gasta cota
          resultado.enviados++; if (r.estado === 'ativado') resultado.ativados++; else if (r.estado === 'recusado') resultado.recusados++; else if (r.estado === 'simulado') resultado.simulados++; else resultado.erros++
          if (r.estado !== 'recusado') { cotaRodada--; if (r.estado !== 'simulado') cotaDia-- }
        }
        if (real && resultado.enviados) {
          try { await servico.atualizarEspelhoDosItens(empresaId, conta, aprovados.map((a) => a.item_id)) } catch (e) { log(`[RELAMPAGO] ${conta.nickname}: não foi possível atualizar a tela (${e.message})`) }
        }
      }
      const cont = (s) => avaliados.filter((a) => a.situacao === s).length
      const resumo = { em: agoraIso(), origem, enviar, real, convites: convites.length, avaliados: avaliados.length, ja_feitos: convites.length - avaliar.length,
        aprovados: cont('aprovado') + resultado.enviados + resultado.fora_limite, bloqueados: cont('bloqueado'), ja_na_oferta: cont('ja_na_oferta'), sem_convite: cont('sem_convite'), ...resultado,
        duracao_s: Math.round((agora() - inicioMs) / 1000) }
      // guarda a última avaliação para a tela (lista enxuta, sem o cálculo completo)
      const lista = avaliados.slice(0, 1000).map((a) => ({ item_id: a.item_id, titulo: a.titulo, situacao: a.situacao, motivo: a.motivo, preco_atual: a.preco_atual, preco_oferta: a.preco_oferta,
        desconto_pct: a.desconto_pct, estoque: a.estoque, lucro: a.lucro, margem_pct: a.margem_pct, inicio: a.inicio, fim: a.fim }))
      const { error: e2 } = await sb.from('promocoes_relampago_config').upsert({ empresa_id: empresaId, conta_id: conta.id, ...pegarPadrao(cfg), ultima_rodada: resumo, ultima_avaliacao: lista }, { onConflict: 'conta_id' })
      if (e2) log(`[RELAMPAGO] ${conta.nickname}: não foi possível guardar a avaliação (${e2.message})`)
      log(`[RELAMPAGO] ${conta.nickname} (${origem}${enviar ? (real ? ', REAL' : ', SIMULAÇÃO') : ', só avaliação'}): ${convites.length} convite(s), ${resumo.aprovados} com lucro, ${resultado.ativados} ativado(s), ${resultado.recusados} recusado(s), ${resultado.erros} erro(s), ${resultado.simulados} simulado(s)`)
      return { resumo, avaliados: lista }
    } finally { emAndamento.delete(conta.id) }
  }
  function pegarPadrao(cfg) { const o = {}; for (const k of Object.keys(PADRAO)) o[k] = cfg[k]; return o }

  // ── adesão de UM anúncio ─────────────────────────────────────────────────────────────────────────────
  async function aderir({ empresaId, conta, a, real, origem, usuario }) {
    const linha = { empresa_id: empresaId, conta_id: conta.id, item_id: a.item_id, oferta_id: a.oferta_id, inicio: a.inicio, fim: a.fim, preco_original: a.calculo ? a.calculo.preco_original : null,
      preco_oferta: a.preco_oferta, estoque_reservado: a.estoque, lucro_previsto: a.lucro, margem_prevista: a.margem_pct, calculo: a.calculo, origem, usuario_id: usuario ? usuario.id : null,
      estado: real ? 'enviando' : 'simulado', criado_em: agoraIso(), atualizado_em: agoraIso() }
    const { data, error } = await sb.from('promocoes_relampago_adesoes').insert(linha).select('id')
    if (error) {
      // índice único: outra rodada já está enviando/enviou este anúncio nesta oferta → não envia de novo
      if (error.code === '23505') return { estado: 'ja_na_oferta', mensagem: 'outra rodada já tratou este anúncio nesta oferta' }
      throw falhaBanco(error, 'registrar a adesão')
    }
    const id = Array.isArray(data) ? data[0] && data[0].id : data && data.id
    if (!real) return { estado: 'simulado', mensagem: 'SIMULAÇÃO: aprovado, nada enviado (envio real desligado no servidor)' }
    const fechar = async (campos) => { await sb.from('promocoes_relampago_adesoes').update({ ...campos, atualizado_em: agoraIso() }).eq('id', id).eq('empresa_id', empresaId).eq('estado', 'enviando') }
    try {
      const r = await ml.participarRelampago(conta, a.item_id, { preco: a.preco_oferta, estoque: a.estoque })
      await fechar({ estado: 'ativado', resposta: { price: r && r.price, original_price: r && r.original_price } })
      log(`[RELAMPAGO][auditoria] ${conta.nickname} ${a.item_id}: ENTROU na Oferta Relâmpago ${a.oferta_id || ''} a R$ ${a.preco_oferta} (${a.estoque} un., lucro previsto R$ ${a.lucro}, margem ${a.margem_pct}%) — ${origem}`)
      return { estado: 'ativado', mensagem: `entrou na oferta a R$ ${a.preco_oferta} com ${a.estoque} un.` }
    } catch (e) {
      const incerto = e.status === null || e.status === undefined || e.status >= 500
      const msg = String(e.message || 'falha').slice(0, 300)
      // 5xx/rede: resultado incerto — a próxima rodada consulta o anúncio ao vivo e não reenvia se ele já estiver na oferta
      await fechar({ estado: incerto ? 'erro' : 'recusado', erro: msg, resposta: e.respostaML ? { codigo: e.codigoML, mensagem: msg } : null })
      return { estado: incerto ? 'erro' : 'recusado', mensagem: `${incerto ? 'erro incerto (confere na próxima rodada)' : 'recusado pelo Mercado Livre'}: ${msg}` }
    }
  }

  async function historico(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId)
    const { data, error } = await sb.from('promocoes_relampago_adesoes').select('id, item_id, oferta_id, inicio, fim, preco_original, preco_oferta, estoque_reservado, lucro_previsto, margem_prevista, origem, estado, erro, criado_em')
      .eq('empresa_id', empresaId).eq('conta_id', conta.id).order('criado_em', { ascending: false }).limit(300)
    if (error) throw falhaBanco(error, 'ler o histórico da Oferta Relâmpago')
    return data || []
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

  return { situacao, salvarConfig, rodada, iniciarRodada, historico, rodadaAutomatica, avaliarItem, emAndamento }
}

module.exports = { criarRelampago, precoDaOferta, estoqueAReservar, dentroDaJanela, inicioDoDiaBrasilia, PADRAO }
