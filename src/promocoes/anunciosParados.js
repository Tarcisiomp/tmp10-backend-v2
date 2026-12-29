// CENTRAL DE PROMOÇÕES — ANÚNCIO PARADO (23/12/2026).
//
// Pedido do Tarcisio: anúncio há 30 dias sem vender deve BAIXAR de preço até sobrar 30% livre JÁ COM O ADS, mesmo que ele
// já esteja em campanha. O preço cheio NUNCA muda: o que entra é o desconto próprio por porcentagem (PRICE_DISCOUNT).
//
// Regras:
//   • parado = ativo, com estoque, criado há mais de 30 dias e sem nenhuma venda (fora as canceladas) nos últimos 30 dias.
//     As vendas vêm de ml_orders. Se a leitura falhar, ou se a conta não tiver NENHUM pedido nos últimos 5 dias (sinal de
//     pedidos sem atualizar), a conferência PARA: "sem dados" nunca vira "sem venda";
//   • desconto = maior número inteiro (5% a 50%) em que margem − Ads ≥ 30%. Mesma fórmula de custo da Central;
//   • só entra se ficar MAIS BARATO que o preço que o comprador vê hoje (a menor promoção valendo);
//   • passaria de 50% e ainda sobraria 30%? Vai para CONFERIR: em geral é custo errado no cadastro. O automático não envia;
//     o administrador pode marcar à mão;
//   • já tem desconto próprio: fica de fora (o Mercado Livre aceita só um por anúncio);
//   • envio: usa o de hoje do anúncio;
//   • o automático (todo dia às 2h) nasce DESLIGADO em cada conta. Só liga depois de uma conferência com o mesmo Ads;
//   • cada envio fica em promocoes_relampago_adesoes (calculo.regra = 'parado_30_dias'). Não precisa de SQL novo.
const { calcularItem, avaliarBloqueio } = require('./calculo')
const { classificarPromocoes } = require('./classificar')
const { emLotes } = require('./mercadoLivre')

const PADRAO_PARADOS = { dias: 30, livre: 30, minimo: 5, maximo: 50, tetoConferir: 79, pedidosRecentesDias: 5 }
// Degraus tentados em ordem; vale o primeiro em que o preço cai pelo menos 'queda'%.
//   normal  → 30% livre já com o Ads (o único usado pelo automático).
//   liberar → pedido do Tarcisio em 23/12/2026 ("libera, só não pode o que der prejuízo"), só à mão:
//     grupo 1: 10% livre já com o Ads; grupo 2: 10% livre FORA do Ads; grupo 3: 3% livre FORA do Ads (folga mínima para
//     centavos e diferença de envio não virarem prejuízo).
const DEGRAUS = { normal: [{ grupo: 0, livre: null, comAds: true, queda: 0 }],
  liberar: [{ grupo: 1, livre: 10, comAds: true, queda: 5 }, { grupo: 2, livre: 10, comAds: false, queda: 5 }, { grupo: 3, livre: 3, comAds: false, queda: 1 }] }
const DIA_MS = 864e5
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const r2 = (v) => Math.round(v * 100) / 100
function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }

// o que o comprador paga hoje: o menor preço entre o cheio e as promoções que já começaram
function precoDeHoje(vivo, cls) {
  const valendo = cls.ativas.filter((a) => ['started', 'active'].includes(a.status) && a.preco > 0 && !['VOLUME', 'SELLER_COUPON_CAMPAIGN'].includes(a.tipo_ml)).map((a) => a.preco)
  return Math.min(num(vivo.price), ...valendo)
}
const temDescontoProprio = (cls) => cls.ativas.some((a) => a.tipo === 'desconto_proprio')

const { margemComPiso } = require('./piso')
function criarAnunciosParados({ sb, ml, servico, descontoAuto, log = console.log, agora = () => Date.now(), execucaoReal = () => false, concorrencia = 3, pausaMs = 200, regras = {} }) {
  const R = { ...PADRAO_PARADOS, ...regras }
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = servico.apoio
  const emAndamento = new Set(), falhas = new Map()
  const iso = (ms = agora()) => new Date(ms).toISOString()

  async function lerConfig(empresaId, contaId) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('conta_id, pausado, limite_rodada, ultima_rodada').eq('empresa_id', empresaId).eq('conta_id', contaId).maybeSingle()
    if (error) throw erro('Não foi possível ler a configuração da conta agora.', 500)
    return data || null
  }
  // relê antes de gravar e troca só a parte 'parados' (o resto é da Relâmpago e do desconto automático)
  async function gravar(empresaId, contaId, parte) {
    const c = await lerConfig(empresaId, contaId)
    if (!c) throw erro('Salve primeiro a configuração da Oferta Relâmpago desta conta.', 409)
    const parados = { ...((c.ultima_rodada || {}).parados || {}), ...parte }
    const { error } = await sb.from('promocoes_relampago_config').update({ ultima_rodada: { ...(c.ultima_rodada || {}), parados } }).eq('empresa_id', empresaId).eq('conta_id', contaId)
    if (error) throw erro('Não foi possível salvar agora.', 500)
    return parados
  }
  const doBanco = (cfg) => (cfg && cfg.ultima_rodada && cfg.ultima_rodada.parados) || {}

  // anúncios que venderam no período. Qualquer dúvida na leitura = erro (nunca "ninguém vendeu")
  async function venderam(empresaId, conta) {
    const vendidos = new Set(); let ultimo = 0
    for (let p = 0; ; p++) {
      if (p >= 100) throw erro('Pedidos demais para conferir de uma vez. Nada foi enviado.', 500)
      const { data, error } = await sb.from('ml_orders').select('id, items, status, ml_status, created_at_ml').eq('empresa_id', empresaId).eq('account_nickname', conta.nickname)
        .gte('created_at_ml', iso(agora() - R.dias * DIA_MS)).order('id', { ascending: true }).range(p * 1000, p * 1000 + 999)
      if (error || !Array.isArray(data)) throw erro('Não foi possível ler as vendas agora. Nada foi enviado.', 500)
      for (const o of data) {
        ultimo = Math.max(ultimo, Date.parse(o.created_at_ml) || 0)
        if (/^cancel/i.test(String(o.status || '')) || /^cancel/i.test(String(o.ml_status || ''))) continue
        for (const i of o.items || []) if (i && i.ml_item_id) vendidos.add(String(i.ml_item_id))
      }

      if (data.length < 1000) break
    }
    if (!(ultimo > agora() - R.pedidosRecentesDias * DIA_MS)) throw erro(`Esta conta não tem nenhum pedido nos últimos ${R.pedidosRecentesDias} dias no TMP10. Confira se os pedidos estão atualizando. Nada foi enviado.`, 409)
    return vendidos
  }

  async function avaliar({ conta, imposto, ads, modo, vivo, produto }) {
    const r = { item_id: String(vivo.id), titulo: String(vivo.title || '').slice(0, 120), preco_cheio: num(vivo.price), situacao: 'bloqueado', motivo: null }
    const cls = classificarPromocoes(await ml.promocoesDoItem(conta, r.item_id))
    r.preco_hoje = precoDeHoje(vivo, cls)
    r.promocoes = cls.ativas.map((a) => a.nome || a.tipo_ml).slice(0, 5).join(', ')
    if (temDescontoProprio(cls)) return { ...r, situacao: 'ja_tem_desconto', motivo: 'já tem desconto próprio (o Mercado Livre aceita só um)' }
    const frete = await freteDaLoja(conta, { item_id: r.item_id, frete_gratis: !!(vivo.shipping && vivo.shipping.free_shipping) })
    const cache = new Map() // tarifa e conta de cada desconto: a mesma para todos os degraus
    const contaDe = async (d) => {
      if (cache.has(d)) return cache.get(d)
      const previa = calcularItem({ precoOriginal: vivo.price, descontoPct: d, produto, impostoPct: imposto, tarifa: null, frete })
      const t = await tarifa(conta, { preco: previa.preco_promocional, categoria: vivo.category_id, tipoAnuncio: vivo.listing_type_id })
      const k = calcularItem({ precoOriginal: vivo.price, descontoPct: d, produto, impostoPct: imposto, tarifa: t, frete })
      cache.set(d, k); return k
    }
    const degraus = DEGRAUS[modo] || DEGRAUS.normal
    let ultimo = null
    for (const g of degraus) {
      const pesoAds = g.comAds ? ads : 0, livre = g.livre === null ? R.livre : g.livre, minima = margemComPiso(livre + pesoAds, vivo, produto)
      const calcular = async (d) => { const k = await contaDe(d); return { k, av: avaliarBloqueio(k, { margemMinimaPct: minima, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } }) } }
      const maior = async (lo, hi, bom) => { // maior desconto aprovado em [lo, hi], sabendo que lo passa
        const topo = await calcular(hi); if (topo.av.aprovado) return topo
        while (hi - lo > 1) { const m = Math.floor((lo + hi) / 2), c = await calcular(m); if (c.av.aprovado) { bom = c; lo = m } else hi = m }
        return bom
      }
      const numeros = (k) => ({ grupo: g.grupo, fora_do_ads: !g.comAds, livre_pct: k.margem_pct === null ? null : r2(k.margem_pct - pesoAds), sobra: k.lucro === null ? null : r2(k.lucro - k.preco_promocional * pesoAds / 100) })
      const base = await calcular(R.minimo)
      if (!base.av.aprovado) {
        const semConta = base.av.bloqueio === 'sem_custo' || base.k.margem_pct === null
        if (!ultimo || ultimo.situacao === 'bloqueado') ultimo = { ...r, bloqueio: base.av.bloqueio, ...numeros(base.k), motivo: semConta ? base.av.motivo : (modo === 'liberar' ? 'qualquer desconto daria prejuízo ou quase nada de sobra' : `com o Ads não chega a ${livre}% livre nem com ${R.minimo}% de desconto`) }
        if (semConta) return ultimo
        continue
      }
      let melhor = await maior(R.minimo, R.maximo, base), situacao = 'aprovado', motivo = g.comAds ? null : 'só dá lucro FORA do Ads: tire do Ads antes'
      if (melhor.k.desconto_pct === R.maximo && (await calcular(R.maximo + 1)).av.aprovado) {
        melhor = await maior(R.maximo + 1, R.tetoConferir, await calcular(R.maximo + 1))
        situacao = 'conferir'; motivo = `daria mais de ${R.maximo}% de desconto: confira o custo deste produto antes${g.comAds ? '' : ' e tire do Ads'}`
      }
      const k = melhor.k, saida = { ...r, desconto_pct: k.desconto_pct, preco_novo: k.preco_promocional, ...numeros(k) }
      if (!(k.preco_promocional < r.preco_hoje) || k.preco_promocional > r.preco_hoje * (1 - g.queda / 100)) { ultimo = { ...saida, situacao: 'ja_mais_barato', motivo: 'o preço de hoje já é igual, menor ou quase o mesmo' }; continue }
      return { ...saida, situacao, motivo, calculo: { ...k, regra: modo === 'liberar' ? `parado_liberado_grupo_${g.grupo}` : 'parado_30_dias', ads_pct: ads, livre_final_pct: saida.livre_pct, fora_do_ads: !g.comAds } }
    }
    return ultimo
  }

  // enviar=false → só confere. itens = [{ item_id, preco_novo }] → envia SÓ esses (escolha do administrador)
  async function rodada(empresaId, contaId, { enviar = false, itens = null, ads: adsPedido = null, modo = 'normal', origem = 'manual', usuario = null, signal = null } = {}) {
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) throw erro('Já existe uma conferência de anúncios parados em andamento nesta conta.', 409)
    if (!DEGRAUS[modo] || (origem === 'automatico' && modo !== 'normal')) throw erro('Modo inválido.')
    if (enviar && modo === 'liberar' && !itens) throw erro('Este modo só envia os anúncios marcados.')
    emAndamento.add(conta.id); falhas.delete(conta.id)
    const t0 = agora()
    try {
      const cfg = await lerConfig(empresaId, conta.id), salvo = doBanco(cfg)
      const ads = validarAds(adsPedido === null ? salvo.ads_pct : adsPedido)
      if (enviar && cfg && cfg.pausado) throw erro('As promoções automáticas desta conta estão PAUSADAS.', 409)
      const real = enviar && execucaoReal()
      const escolha = itens ? new Map(itens.map((i) => [String(i.item_id), num(i.preco_novo)])) : null
      const vendidos = await venderam(empresaId, conta)
      const imposto = await impostoDaEmpresa(empresaId)
      const ids = escolha ? [...escolha.keys()] : await ml.idsDaConta(conta)
      const vivos = []; let falhaLeitura = 0
      for (let i = 0; i < ids.length; i += 20) {
        const bloco = ids.slice(i, i + 20)
        try { vivos.push(...await ml.detalhes(conta, bloco)) } catch (e) { falhaLeitura += bloco.length }
      }
      // escolha manual: o anúncio precisa ser desta conta
      const ativos = vivos.filter((v) => v.status === 'active' && num(v.available_quantity) > 0 && (!v.seller_id || !conta.ml_user_id || String(v.seller_id) === String(conta.ml_user_id)))
      const novo = (v) => Date.parse(v.date_created) > agora() - R.dias * DIA_MS
      const parados = ativos.filter((v) => !vendidos.has(String(v.id)) && !novo(v))
      const produtos = parados.length ? await produtosPorItem(empresaId, conta, parados.map((v) => String(v.id))) : new Map()
      await descontoAuto.apoio.completarPeloSku(empresaId, parados, produtos)
      const parou = () => !!(signal && signal.aborted)
      const res = await emLotes(parados, async (vivo) => (parou() ? { item_id: String(vivo.id), situacao: 'erro', motivo: 'conferência interrompida por tempo' } : avaliar({ conta, imposto, ads, modo, vivo, produto: produtos.get(String(vivo.id)) || null })), { concorrencia, pausaMs, esperar: ml.esperar })
      const lista = res.map((x, i) => (x.ok ? x.valor : { item_id: String(parados[i].id), titulo: String(parados[i].title || '').slice(0, 120), situacao: 'erro', motivo: `erro ao consultar o Mercado Livre (${String((x.erro && x.erro.message) || 'falha').slice(0, 120)})` }))
      if (enviar) {
        const vai = lista.filter((a) => a.situacao === 'aprovado' || (escolha && a.situacao === 'conferir'))
        let cota = escolha ? Infinity : (cfg && num(cfg.limite_rodada)) || 20
        for (const a of vai) {
          if (parou()) break
          if (escolha && !(a.preco_novo >= escolha.get(a.item_id))) { Object.assign(a, { situacao: 'mudou', motivo: 'a conta mudou e o preço ficaria menor que o que você viu: confira de novo' }); continue }
          if (cota <= 0) { a.motivo = 'aprovado, mas o limite da rodada foi atingido: entra na próxima'; continue }
          if (!real) { Object.assign(a, { situacao: 'simulado', motivo: 'envio real desligado no servidor' }); continue }
          const e = await descontoAuto.apoio.enviar({ empresaId, conta, origem, usuario,
            a: { item_id: a.item_id, preco_oferta: a.preco_novo, desconto_pct: a.desconto_pct, lucro: a.calculo.lucro, margem_pct: a.calculo.margem_pct, calculo: a.calculo },
            impede: (cls) => temDescontoProprio(cls) || !(a.preco_novo < precoDeHoje({ price: a.preco_cheio }, cls)) })
          Object.assign(a, e)
          if (a.situacao === 'ativado') cota--
        }
      }
      const n = (s) => lista.filter((a) => a.situacao === s).length
      const ordem = { ativado: 0, aprovado: 1, simulado: 1, conferir: 2, mudou: 3, recusado: 3, erro: 3 }
      const resumo = { em: iso(), origem, enviar, real, modo, grupos: Object.fromEntries([1, 2, 3].map((g) => [g, lista.filter((a) => a.grupo === g && a.situacao in { aprovado: 1, conferir: 1, ativado: 1, simulado: 1 }).length])), ads_pct: ads, dias: R.dias, livre: R.livre, escolhidos: escolha ? escolha.size : null, anuncios_ativos: ativos.length, parados: parados.length,
        aprovados: n('aprovado'), conferir: n('conferir'), ativados: n('ativado'), recusados: n('recusado'), erros: n('erro') + falhaLeitura, ja_mais_baratos: n('ja_mais_barato'), ja_tem_desconto: n('ja_tem_desconto') + n('tem_promocao'),
        sem_custo: lista.filter((a) => a.bloqueio === 'sem_custo').length, sem_margem: lista.filter((a) => a.situacao === 'bloqueado' && a.bloqueio !== 'sem_custo').length, duracao_s: Math.round((agora() - t0) / 1000),
        lista: lista.filter((a) => a.situacao in ordem).sort((x, y) => ordem[x.situacao] - ordem[y.situacao] || (x.grupo || 0) - (y.grupo || 0) || (x.preco_novo || 0) - (y.preco_novo || 0)).slice(0, 500).map(({ calculo, ...a }) => a) }
      try { await gravar(empresaId, conta.id, { resumo, ads_pct: ads, ...(escolha || modo !== 'normal' ? {} : { conferido_ads: ads, conferido_em: resumo.em }) }) } catch (e) { log(`[PARADOS] ${conta.nickname}: não foi possível guardar o resumo (${e.message})`) }
      const novos = lista.filter((a) => a.situacao === 'ativado').map((a) => a.item_id)
      if (novos.length && servico.atualizarEspelhoDosItens) { try { await servico.atualizarEspelhoDosItens(empresaId, conta, novos) } catch (e) { /* espelho é só cache */ } }
      log(`[PARADOS] ${conta.nickname} (${origem}${enviar ? (real ? ', REAL' : ', SIMULAÇÃO') : ', só conferência'}, modo ${modo}, Ads ${ads}%): ${parados.length} parado(s), ${resumo.ativados} baixado(s), ${resumo.aprovados} podem baixar, ${resumo.conferir} para conferir custo, ${resumo.erros} erro(s), ${resumo.duracao_s}s`)
      return resumo
    } catch (e) { falhas.set(conta.id, String(e.message || 'falha').slice(0, 300)); throw e } finally { emAndamento.delete(conta.id) }
  }

  function validarAds(v) {
    const n = num(v)
    if (n === null || n < 0 || n > 60) throw erro('Informe quanto o Ads pesa nesta conta (de 0% a 60%).')
    return n
  }
  async function salvar(empresaId, contaId, { ligado } = {}) {
    const conta = await contaML(empresaId, contaId)
    if (typeof ligado !== 'boolean') throw erro('Informe se é para ligar ou desligar.')
    const p = doBanco(await lerConfig(empresaId, conta.id))
    if (ligado && (num(p.conferido_ads) === null || num(p.conferido_ads) !== num(p.ads_pct))) throw erro('Antes de ligar, clique em "Conferir agora" e veja a lista.', 409)
    const g = await gravar(empresaId, conta.id, { ligado })
    return { ligado: !!g.ligado, ads_pct: num(g.ads_pct) }
  }
  async function rodadaAutomatica({ signal = null } = {}) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('empresa_id, conta_id, ultima_rodada').eq('pausado', false).limit(200)
    if (error) throw new Error('não foi possível listar as contas')
    const contas = (data || []).filter((c) => doBanco(c).ligado === true)
    for (const c of contas) {
      if (signal && signal.aborted) break
      try { await rodada(c.empresa_id, c.conta_id, { enviar: true, origem: 'automatico', signal }) } catch (e) { log(`[PARADOS] conta ${c.conta_id} falhou: ${e.message}`) }
    }
    return { contas: contas.length }
  }
  async function situacao(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId), cfg = await lerConfig(empresaId, conta.id), p = doBanco(cfg)
    return { ligado: p.ligado === true, pausado: !!(cfg && cfg.pausado), ads_pct: num(p.ads_pct), em_andamento: emAndamento.has(conta.id), falha: falhas.get(conta.id) || null, execucao_real: execucaoReal(), regras: R, resumo: p.resumo || null }
  }
  function iniciar(empresaId, contaId, opcoes) { const p = rodada(empresaId, contaId, opcoes); p.catch((e) => log(`[PARADOS] conta ${contaId} falhou: ${e.message}`)); return p }

  return { rodada, rodadaAutomatica, situacao, salvar, iniciar, validarAds }
}

module.exports = { criarAnunciosParados, PADRAO_PARADOS, DEGRAUS, precoDeHoje }
