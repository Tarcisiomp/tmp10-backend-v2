// CENTRAL DE PROMOÇÕES — PROMOÇÃO DE FIM DE SEMANA DAS TELAS DE RALO (23/12/2026).
//
// Pedido do Tarcisio: toda sexta, sábado e domingo, TODOS os anúncios de tela de ralo anti insetos (só na conta em que for
// ligada: ADAO), sobrando 10% livre descontando tudo, inclusive o Ads. Relatório antes de ligar. Nunca com prejuízo.
//
// Como funciona (desconto próprio por porcentagem, PRICE_DISCOUNT; o preço cheio nunca muda):
//   • sexta 0h05 entra; termina domingo 23h59 pelo próprio Mercado Livre. Repete às 6h05 e no sábado/domingo só para quem
//     faltou (anúncio novo ou falha);
//   • o ML aceita UM desconto próprio por anúncio. Quem já tem: o preço e o prazo dele são guardados no banco ANTES, ele sai,
//     entra o do fim de semana, e na segunda 0h05 o anterior volta (com o prazo que restar). Se o do fim de semana não entrar,
//     o anterior volta na hora. Volta também se a promoção for desligada ou a conta pausada;
//   • só entra se ficar mais barato que o preço de hoje; sem custo ou com prejuízo fica de fora;
//   • nasce DESLIGADA; só liga depois da conferência com o mesmo Ads. Anúncio desmarcado na lista fica de fora sempre;
//   • registro em promocoes_relampago_adesoes (calculo.regra = 'fim_de_semana'). Não precisa de SQL novo.
const { calcularItem, avaliarBloqueio } = require('./calculo')
const { classificarPromocoes } = require('./classificar')
const { emLotes } = require('./mercadoLivre')
const { precoDeHoje } = require('./anunciosParados')

const PADRAO_FDS = { livre: 10, minimo: 5, maximo: 79, esperaMs: 3000, tentativas: 4 }
const DIA_MS = 864e5
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const r2 = (v) => Math.round(v * 100) / 100
const diaBrasilia = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }

// sexta e domingo do fim de semana que está valendo agora ou do próximo
function fimDeSemana(ms) {
  const hoje = diaBrasilia(ms), dow = new Date(hoje + 'T12:00:00Z').getUTCDay(), base = Date.parse(hoje + 'T12:00:00Z')
  const valendo = dow === 5 || dow === 6 || dow === 0
  const ateSexta = dow === 6 ? -1 : dow === 0 ? -2 : 5 - dow
  const dia = (n) => new Date(base + n * DIA_MS).toISOString().slice(0, 10)
  return { hoje, valendo, sexta: dia(ateSexta), domingo: dia(ateSexta + 2) }
}
const INSETO = /insetos?|escorpi|barata|dengue|mosquito/i
function ehTelaDeRalo(titulo) {
  const t = String(titulo || '')
  if (/\btel(a|as|inha|inhas)\b/i.test(t)) return /ralo/i.test(t) || INSETO.test(t) || /grelha/i.test(t)
  // sem a palavra tela: ralo de inox, rotativo, tampa e anti mau cheiro são outro produto (com grelha inox é o kit da tela)
  if (/tampa|mau cheiro|rotativo/i.test(t) || (/inox/i.test(t) && !/grelha/i.test(t))) return false
  return /ralo/i.test(t) && INSETO.test(t) && /prote|anti/i.test(t)
}

function criarFimDeSemana({ sb, ml, servico, descontoAuto, log = console.log, agora = () => Date.now(), execucaoReal = () => false, concorrencia = 3, pausaMs = 200, regras = {} }) {
  const R = { ...PADRAO_FDS, ...regras }
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = servico.apoio
  const emAndamento = new Set(), falhas = new Map()
  const iso = () => new Date(agora()).toISOString()
  const esperar = ml.esperar || ((ms) => new Promise((ok) => setTimeout(ok, ms)))
  const T = 'promocoes_relampago_adesoes'

  async function lerConfig(empresaId, contaId) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('conta_id, pausado, ultima_rodada').eq('empresa_id', empresaId).eq('conta_id', contaId).maybeSingle()
    if (error) throw erro('Não foi possível ler a configuração da conta agora.', 500)
    return data || null
  }
  const doBanco = (c) => (c && c.ultima_rodada && c.ultima_rodada.fim_de_semana) || {}
  async function gravar(empresaId, contaId, parte) {
    const c = await lerConfig(empresaId, contaId)
    if (!c) throw erro('Salve primeiro a configuração da Oferta Relâmpago desta conta.', 409)
    const novo = { ...doBanco(c), ...parte }
    const { error } = await sb.from('promocoes_relampago_config').update({ ultima_rodada: { ...(c.ultima_rodada || {}), fim_de_semana: novo } }).eq('empresa_id', empresaId).eq('conta_id', contaId)
    if (error) throw erro('Não foi possível salvar agora.', 500)
    return novo
  }
  function validarAds(v) { const n = num(v); if (n === null || n < 0 || n > 60) throw erro('Informe quanto o Ads pesa nesta conta (de 0% a 60%).'); return n }

  const promos = async (conta, id) => classificarPromocoes(await ml.promocoesDoItem(conta, id))
  const mesmo = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01
  const proprio = (cls) => cls.ativas.find((a) => a.tipo === 'desconto_proprio') || null

  async function avaliar({ conta, imposto, ads, vivo, produto }) {
    const r = { item_id: String(vivo.id), titulo: String(vivo.title || '').slice(0, 120), preco_cheio: num(vivo.price), situacao: 'bloqueado', motivo: null }
    const cls = await promos(conta, r.item_id), dp = proprio(cls)
    r.preco_hoje = precoDeHoje(vivo, cls)
    r.troca = !!dp // tem desconto próprio: sai na sexta e volta na segunda
    const frete = await freteDaLoja(conta, { item_id: r.item_id, frete_gratis: !!(vivo.shipping && vivo.shipping.free_shipping) })
    const minima = R.livre + ads
    const calcular = async (d) => {
      const previa = calcularItem({ precoOriginal: vivo.price, descontoPct: d, produto, impostoPct: imposto, tarifa: null, frete })
      const t = await tarifa(conta, { preco: previa.preco_promocional, categoria: vivo.category_id, tipoAnuncio: vivo.listing_type_id })
      const k = calcularItem({ precoOriginal: vivo.price, descontoPct: d, produto, impostoPct: imposto, tarifa: t, frete })
      return { k, ok: avaliarBloqueio(k, { margemMinimaPct: minima, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } }) }
    }
    const sobra = (k) => (k.lucro === null ? null : r2(k.lucro - k.preco_promocional * ads / 100))
    let bom = await calcular(R.minimo)
    if (bom.k.margem_pct !== null) { // quanto sobra no preço de hoje (aproximado pelos mesmos custos)
      const k = bom.k, pct = (k.comissao + k.impostos) / k.preco_promocional
      r.sobra_hoje = r2(r.preco_hoje * (1 - pct - ads / 100) - k.taxas - k.frete - k.custo_produto - k.embalagem - k.frete_produto - k.outros)
    }
    if (!bom.ok.aprovado) return { ...r, bloqueio: bom.ok.bloqueio, motivo: bom.ok.bloqueio === 'sem_custo' || bom.k.margem_pct === null ? bom.ok.motivo : `com o Ads não chega a ${R.livre}% livre` }
    const topo = await calcular(R.maximo)
    if (topo.ok.aprovado) bom = topo
    else for (let lo = R.minimo, hi = R.maximo; hi - lo > 1;) { const m = Math.floor((lo + hi) / 2), c = await calcular(m); if (c.ok.aprovado) { bom = c; lo = m } else hi = m }
    const k = bom.k, s = { ...r, desconto_pct: k.desconto_pct, preco_novo: k.preco_promocional, livre_pct: r2(k.margem_pct - ads), sobra: sobra(k) }
    if (!(k.preco_promocional < r.preco_hoje)) return { ...s, situacao: 'ja_mais_barato', motivo: 'o preço de hoje já é igual ou menor' }
    return { ...s, situacao: 'aprovado', calculo: { ...k, tipo: 'PRICE_DISCOUNT', regra: 'fim_de_semana', ads_pct: ads, livre_final_pct: s.livre_pct } }
  }

  // o ML leva alguns segundos para soltar o desconto antigo: recusa logo depois de tirar = espera e tenta de novo
  async function colocar(conta, id, { preco, inicio, fim }, insistir) {
    for (let t = 1; ; t++) {
      try { return await ml.enviarDescontoProprio(conta, id, { preco, inicio: `${inicio}T00:00:00`, fim: `${fim}T23:59:59` }) } catch (e) {
        if (!insistir || t >= R.tentativas || /credibility/i.test(`${e.message} ${e.codigoML || ''}`)) throw e
        await esperar(R.esperaMs * t)
      }
    }
  }
  const atualizar = (empresaId, id, campos) => sb.from(T).update({ ...campos, atualizado_em: iso() }).eq('id', id).eq('empresa_id', empresaId)

  async function voltarAnterior({ empresaId, conta, linha, hoje }) {
    const ant = linha.calculo.anterior, marcar = (texto) => atualizar(empresaId, linha.id, { calculo: { ...linha.calculo, restaurado: iso(), restaurado_como: texto } })
    if (!ant || ant.fim < hoje) { await marcar('o prazo do desconto anterior já terminou'); return 'terminado' }
    const dp = proprio(await promos(conta, linha.item_id))
    if (dp && mesmo(dp.preco, linha.preco_oferta) && !mesmo(ant.preco, linha.preco_oferta)) throw erro('o Mercado Livre ainda mostra o desconto do fim de semana', 409) // tenta de novo na próxima
    if (dp) { await marcar('já estava com desconto próprio'); return 'ja_tem' }
    await colocar(conta, linha.item_id, { preco: ant.preco, inicio: hoje, fim: ant.fim }, true)
    await marcar('voltou'); log(`[FIM-DE-SEMANA][auditoria] ${conta.nickname} ${linha.item_id}: voltou o desconto anterior, R$ ${ant.preco} até ${ant.fim}`)
    return 'voltou'
  }

  async function enviar({ empresaId, conta, a, fds, origem, usuario }) {
    const cls = await promos(conta, a.item_id), dp = proprio(cls)
    if (!(a.preco_novo < precoDeHoje({ price: a.preco_cheio }, cls))) return { situacao: 'ja_mais_barato', motivo: 'ficou mais barato antes do envio' }
    const anterior = dp ? { preco: dp.preco, inicio: String(dp.inicio || '').slice(0, 10), fim: String(dp.fim || '').slice(0, 10) } : null
    if (anterior && (!(anterior.preco > 0) || !/^\d{4}-\d\d-\d\d$/.test(anterior.fim))) return { situacao: 'erro', motivo: 'não consegui ler o desconto que ele já tem: não mexi' }
    const linha = { empresa_id: empresaId, conta_id: conta.id, item_id: a.item_id, oferta_id: `FDS@${fds.sexta}`, inicio: fds.hoje, fim: fds.domingo, preco_original: a.calculo.preco_original, preco_oferta: a.preco_novo, estoque_reservado: null,
      lucro_previsto: a.calculo.lucro, margem_prevista: a.calculo.margem_pct, calculo: { ...a.calculo, anterior }, origem, usuario_id: usuario ? usuario.id : null, estado: 'enviando', criado_em: iso(), atualizado_em: iso() }
    const { data, error } = await sb.from(T).insert(linha).select('id') // grava ANTES de tirar o desconto antigo
    if (error) return error.code === '23505' ? { situacao: 'ja_entrou', motivo: 'já entrou neste fim de semana' } : { situacao: 'erro', motivo: 'não foi possível registrar no banco (nada enviado)' }
    linha.id = Array.isArray(data) ? data[0].id : data.id
    let tirou = false
    try {
      if (dp) { await ml.sairDaPromocao(conta, a.item_id, { tipo: 'PRICE_DISCOUNT' }); tirou = true }
      await colocar(conta, a.item_id, { preco: a.preco_novo, inicio: fds.hoje, fim: fds.domingo }, tirou)
      await atualizar(empresaId, linha.id, { estado: 'ativado' })
      log(`[FIM-DE-SEMANA][auditoria] ${conta.nickname} ${a.item_id}: R$ ${a.preco_novo} até ${fds.domingo}, ${a.livre_pct}% livre com Ads${dp ? `, no lugar de R$ ${anterior.preco}` : ''} — ${origem}`)
      return { situacao: 'ativado', motivo: dp ? `segunda volta para R$ ${anterior.preco}` : null }
    } catch (e) {
      const incerto = !(e.status >= 400 && e.status < 500), msg = String(e.message || 'falha').slice(0, 300)
      await atualizar(empresaId, linha.id, { estado: incerto ? 'erro' : 'recusado', erro: msg })
      let volta = ''
      if (tirou && !incerto) { try { await voltarAnterior({ empresaId, conta, linha, hoje: fds.hoje }); volta = ' (o desconto anterior voltou)' } catch (e2) { volta = ' (o desconto anterior NÃO voltou ainda: tento de novo sozinho)' } }
      return { situacao: incerto ? 'erro' : 'recusado', motivo: msg + volta }
    }
  }

  async function rodada(empresaId, contaId, { enviar: querEnviar = false, ads: adsPedido = null, origem = 'manual', usuario = null, signal = null } = {}) {
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) throw erro('Já existe uma conferência em andamento nesta conta.', 409)
    emAndamento.add(conta.id); falhas.delete(conta.id)
    const t0 = agora()
    try {
      const cfg = await lerConfig(empresaId, conta.id), salvo = doBanco(cfg), fds = fimDeSemana(agora())
      const ads = validarAds(adsPedido === null ? salvo.ads_pct : adsPedido), excluidos = new Set(salvo.excluidos || [])
      if (querEnviar && cfg && cfg.pausado) throw erro('As promoções automáticas desta conta estão PAUSADAS.', 409)
      if (querEnviar && !fds.valendo) throw erro('A promoção só entra na sexta, no sábado ou no domingo.', 409)
      const real = querEnviar && execucaoReal(), imposto = await impostoDaEmpresa(empresaId)
      const ids = await ml.idsDaConta(conta), vivos = []; let falhaLeitura = 0
      for (let i = 0; i < ids.length; i += 20) { const bloco = ids.slice(i, i + 20); try { vivos.push(...await ml.detalhes(conta, bloco)) } catch (e) { falhaLeitura += bloco.length } }
      const telas = vivos.filter((v) => v.status === 'active' && num(v.available_quantity) > 0 && ehTelaDeRalo(v.title))
      const alvos = querEnviar ? telas.filter((v) => !excluidos.has(String(v.id))) : telas
      const produtos = alvos.length ? await produtosPorItem(empresaId, conta, alvos.map((v) => String(v.id))) : new Map()
      await descontoAuto.apoio.completarPeloSku(empresaId, alvos, produtos)
      const parou = () => !!(signal && signal.aborted)
      const res = await emLotes(alvos, async (vivo) => (parou() ? { item_id: String(vivo.id), situacao: 'erro', motivo: 'interrompido por tempo' } : avaliar({ conta, imposto, ads, vivo, produto: produtos.get(String(vivo.id)) || null })), { concorrencia, pausaMs, esperar })
      const lista = res.map((x, i) => (x.ok ? x.valor : { item_id: String(alvos[i].id), titulo: String(alvos[i].title || '').slice(0, 120), situacao: 'erro', motivo: `erro ao consultar o Mercado Livre (${String((x.erro && x.erro.message) || 'falha').slice(0, 120)})` }))
      if (querEnviar) for (const a of lista.filter((x) => x.situacao === 'aprovado')) {
        if (parou()) break
        if (!real) { Object.assign(a, { situacao: 'simulado', motivo: 'envio real desligado no servidor' }); continue }
        try { Object.assign(a, await enviar({ empresaId, conta, a, fds, origem, usuario })) } catch (e) { Object.assign(a, { situacao: 'erro', motivo: String(e.message || 'falha').slice(0, 200) }) }
      }
      const n = (s) => lista.filter((a) => a.situacao === s).length
      const ordem = { ativado: 0, aprovado: 1, simulado: 1, recusado: 2, erro: 2, bloqueado: 3, ja_mais_barato: 4, ja_entrou: 5 }
      const resumo = { em: iso(), origem, enviar: querEnviar, real, ads_pct: ads, livre: R.livre, sexta: fds.sexta, domingo: fds.domingo, telas: telas.length, desmarcados: telas.filter((v) => excluidos.has(String(v.id))).length,
        aprovados: n('aprovado'), ativados: n('ativado'), recusados: n('recusado'), erros: n('erro') + falhaLeitura, ja_mais_baratos: n('ja_mais_barato'), ja_entraram: n('ja_entrou'), sem_custo: lista.filter((a) => a.bloqueio === 'sem_custo').length,
        sem_margem: lista.filter((a) => a.situacao === 'bloqueado' && a.bloqueio !== 'sem_custo').length, duracao_s: Math.round((agora() - t0) / 1000),
        lista: lista.sort((x, y) => ordem[x.situacao] - ordem[y.situacao] || (x.preco_novo || 0) - (y.preco_novo || 0)).slice(0, 500).map(({ calculo, ...a }) => a) }
      try { await gravar(empresaId, conta.id, querEnviar ? { resumo_envio: resumo } : { resumo, ads_pct: ads, conferido_ads: ads }) } catch (e) { log(`[FIM-DE-SEMANA] ${conta.nickname}: não foi possível guardar o resumo (${e.message})`) }
      const novos = lista.filter((a) => a.situacao === 'ativado').map((a) => a.item_id)
      if (novos.length && servico.atualizarEspelhoDosItens) { try { await servico.atualizarEspelhoDosItens(empresaId, conta, novos) } catch (e) { /* espelho é só cache */ } }
      log(`[FIM-DE-SEMANA] ${conta.nickname} (${origem}${querEnviar ? (real ? ', REAL' : ', SIMULAÇÃO') : ', só conferência'}): ${telas.length} tela(s), ${resumo.ativados} colocada(s), ${resumo.aprovados} podem entrar, ${resumo.recusados} recusada(s), ${resumo.erros} erro(s)`)
      return resumo
    } catch (e) { falhas.set(conta.id, String(e.message || 'falha').slice(0, 300)); throw e } finally { emAndamento.delete(conta.id) }
  }

  // Volta os descontos anteriores. encerrar=true (botão): tira agora o do fim de semana que ainda estiver valendo.
  async function restaurar(empresaId, contaId, { encerrar = false } = {}) {
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) throw erro('Já existe uma conferência em andamento nesta conta.', 409)
    if (!execucaoReal()) return { voltaram: 0, encerrados: 0, erros: 0, simulado: true }
    emAndamento.add(conta.id)
    try {
      const hoje = diaBrasilia(agora()), r = { voltaram: 0, encerrados: 0, erros: 0 }
      const { data, error } = await sb.from(T).select('id, item_id, fim, preco_oferta, estado, calculo').eq('empresa_id', empresaId).eq('conta_id', conta.id).like('oferta_id', 'FDS@%').gte('criado_em', new Date(agora() - 45 * DIA_MS).toISOString()).order('criado_em', { ascending: false }).limit(1000)
      if (error) throw erro('Não foi possível ler as promoções do fim de semana agora.', 500)
      for (const l of data || []) {
        if (!l.calculo || l.calculo.restaurado) continue
        const valendo = l.fim >= hoje
        // falhou no meio (tirou o antigo e não entrou o novo): volta já, sem esperar segunda
        const caiu = valendo && l.calculo.anterior && ['recusado', 'erro', 'enviando'].includes(l.estado)
        if (valendo && !encerrar && !caiu) continue
        try {
          if (caiu && !encerrar) {
            const dp = proprio(await promos(conta, l.item_id))
            if (dp && mesmo(dp.preco, l.preco_oferta)) { await atualizar(empresaId, l.id, { estado: 'ativado' }); continue } // entrou, só a resposta se perdeu
            if (l.estado === 'enviando') await atualizar(empresaId, l.id, { estado: 'erro', erro: 'envio interrompido' })
          }
          if (valendo && encerrar) {
            const dp = proprio(await promos(conta, l.item_id))
            if (dp && mesmo(dp.preco, l.preco_oferta)) { await ml.sairDaPromocao(conta, l.item_id, { tipo: 'PRICE_DISCOUNT' }); r.encerrados++; await esperar(R.esperaMs) }
          }
          if (l.calculo.anterior) { if ((await voltarAnterior({ empresaId, conta, linha: l, hoje })) === 'voltou') r.voltaram++ } else await atualizar(empresaId, l.id, { calculo: { ...l.calculo, restaurado: iso(), restaurado_como: 'não tinha desconto antes' } })
        } catch (e) { r.erros++; log(`[FIM-DE-SEMANA] ${conta.nickname} ${l.item_id}: não voltou ainda (${String(e.message || '').slice(0, 160)})`) }
      }
      log(`[FIM-DE-SEMANA] ${conta.nickname}: ${r.voltaram} desconto(s) anterior(es) voltaram, ${r.encerrados} encerrado(s), ${r.erros} erro(s)`)
      if (r.voltaram || r.encerrados || r.erros) { try { await gravar(empresaId, conta.id, { volta: { em: iso(), ...r } }) } catch (e) { /* só informativo */ } }
      return r
    } finally { emAndamento.delete(conta.id) }
  }

  async function salvar(empresaId, contaId, { ligado, excluidos } = {}) {
    const conta = await contaML(empresaId, contaId), p = doBanco(await lerConfig(empresaId, conta.id)), parte = {}
    if (typeof ligado !== 'boolean') throw erro('Informe se é para ligar ou desligar.')
    if (excluidos !== undefined) {
      if (!Array.isArray(excluidos) || excluidos.length > 1000 || excluidos.some((x) => !/^MLB\d{5,15}$/.test(String(x)))) throw erro('Lista de anúncios inválida.')
      parte.excluidos = [...new Set(excluidos.map(String))]
    }
    if (ligado && num(p.conferido_ads) === null) throw erro('Antes de ligar, clique em "Conferir agora" e veja a lista.', 409)
    const g = await gravar(empresaId, conta.id, { ...parte, ligado })
    return { ligado: !!g.ligado, excluidos: g.excluidos || [], ads_pct: num(g.ads_pct) }
  }
  // chamado pelo agendador todo dia: sexta a domingo coloca nas contas ligadas; sempre devolve o que ficou para trás
  async function rodadaAutomatica({ signal = null } = {}) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('empresa_id, conta_id, pausado, ultima_rodada').limit(500)
    if (error) throw new Error('não foi possível listar as contas')
    const usam = (data || []).filter((c) => num(doBanco(c).conferido_ads) !== null), fds = fimDeSemana(agora()); let colocadas = 0
    for (const c of usam) {
      if (signal && signal.aborted) break
      try { await restaurar(c.empresa_id, c.conta_id) } catch (e) { log(`[FIM-DE-SEMANA] volta da conta ${c.conta_id} falhou: ${e.message}`) }
      if (!fds.valendo || c.pausado || doBanco(c).ligado !== true) continue
      try { await rodada(c.empresa_id, c.conta_id, { enviar: true, origem: 'automatico', signal }); colocadas++ } catch (e) { log(`[FIM-DE-SEMANA] conta ${c.conta_id} falhou: ${e.message}`) }
    }
    return { contas: usam.length, colocadas }
  }
  async function situacao(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId), cfg = await lerConfig(empresaId, conta.id), p = doBanco(cfg)
    return { ligado: p.ligado === true, pausado: !!(cfg && cfg.pausado), ads_pct: num(p.ads_pct), excluidos: p.excluidos || [], em_andamento: emAndamento.has(conta.id), falha: falhas.get(conta.id) || null, execucao_real: execucaoReal(), livre: R.livre, fim_de_semana: fimDeSemana(agora()), resumo: p.resumo || null,
      envio: p.resumo_envio ? { ...p.resumo_envio, lista: p.resumo_envio.lista.filter((a) => ['recusado', 'erro'].includes(a.situacao)).slice(0, 100) } : null, volta: p.volta || null }
  }
  function iniciar(empresaId, contaId, opcoes) { const p = rodada(empresaId, contaId, opcoes); p.catch((e) => log(`[FIM-DE-SEMANA] conta ${contaId} falhou: ${e.message}`)); return p }

  return { rodada, restaurar, rodadaAutomatica, situacao, salvar, iniciar, validarAds }
}

module.exports = { criarFimDeSemana, fimDeSemana, ehTelaDeRalo, PADRAO_FDS }
