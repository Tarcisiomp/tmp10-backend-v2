// CENTRAL DE PROMOÇÕES — DESCONTO PRÓPRIO AUTOMÁTICO (23/12/2026).
//
// Pedido do Tarcisio: todo dia olhar TODOS os anúncios das contas (inclusive os novos) e, se algum estiver sem promoção,
// já colocar o desconto por porcentagem ("3 pontinhos" do painel do ML = PRICE_DISCOUNT), sobrando 30% livre.
//
// Regras:
//   • só anúncio ATIVO, com estoque e SEM promoção valendo (nem começando nas próximas 24 h). A lista de anúncios vem AO
//     VIVO do Mercado Livre, não do espelho da tela: anúncio novo entra na conferência seguinte;
//   • desconto: o maior número inteiro entre 5% (mínimo do ML) e 20% que ainda deixa 30% livre, com TODOS os custos
//     (mesma fórmula da Central). Nem com 5% sobra 30%? Fica de fora. Sem custo cadastrado? Fica de fora e aparece na lista;
//   • prazo de 30 dias. Se o ML recusar, tenta uma vez com 14 dias (prazo da documentação da API). A conferência é diária:
//     quando o desconto acabar, a próxima coloca outro;
//   • anúncio novo ainda sem vínculo: usa o produto do TMP10 com o SKU EXATAMENTE igual ao do anúncio (só para o cálculo);
//   • vale para as contas com o automático LIGADO e sem PAUSA (os mesmos botões da Oferta Relâmpago);
//   • cada envio é registrado em promocoes_relampago_adesoes (calculo.tipo = PRICE_DISCOUNT). Não precisa de SQL novo.
const { calcularItem, avaliarBloqueio } = require('./calculo')
const { classificarPromocoes } = require('./classificar')
const { emLotes } = require('./mercadoLivre')

const PADRAO_DESCONTO = { margem: 30, maximo: 20, minimo: 5, dias: 30, diasReserva: 14 }
const DIA_MS = 864e5
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const diaBrasilia = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }
const { margemComPiso } = require('./piso')
function skuDoAnuncio(it) {
  const a = ((it && it.attributes) || []).find((x) => x && x.id === 'SELLER_SKU')
  return String((a && a.value_name) || (it && it.seller_custom_field) || '').trim() || null
}
// promoção que conta: valendo agora, desconto próprio já criado, ou que começa em até 24 h (sem data = conta)
function temPromocao(cls, ms) {
  return cls.ativas.some((a) => ['started', 'active'].includes(a.status) || a.tipo_ml === 'PRICE_DISCOUNT' || !a.inicio || !(Date.parse(a.inicio) > ms + DIA_MS))
}

function criarDescontoAutomatico({ sb, ml, servico, log = console.log, agora = () => Date.now(), execucaoReal = () => false, concorrencia = 3, pausaMs = 200, regras = {} }) {
  const R = { ...PADRAO_DESCONTO, ...regras }
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = servico.apoio
  const emAndamento = new Set()
  const iso = () => new Date(agora()).toISOString()

  async function lerConfig(empresaId, contaId) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('conta_id, ligado, pausado, limite_rodada, ultima_rodada').eq('empresa_id', empresaId).eq('conta_id', contaId).maybeSingle()
    if (error) throw erro('Não foi possível ler a configuração da conta agora.', 500)
    return data || null
  }

  // anúncios sem vínculo: produto com o SKU exatamente igual (mesma empresa)
  async function completarPeloSku(empresaId, vivos, produtos) {
    const falta = vivos.filter((v) => !produtos.has(String(v.id)) && skuDoAnuncio(v))
    const skus = [...new Set(falta.map(skuDoAnuncio))]
    const achados = new Map()
    for (let i = 0; i < skus.length; i += 200) {
      const { data, error } = await sb.from('products').select('sku, name, custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros').eq('empresa_id', empresaId).in('sku', skus.slice(i, i + 200))
      if (error) throw erro('Não foi possível ler os custos dos produtos agora.', 500)
      for (const p of data || []) achados.set(p.sku, achados.has(p.sku) ? null : p) // SKU repetido = dúvida = não usa
    }
    for (const v of falta) { const p = achados.get(skuDoAnuncio(v)); if (p) produtos.set(String(v.id), p) }
  }

  async function melhorDesconto({ conta, imposto, vivo, produto }) {
    const margem = margemComPiso(R.margem, vivo, produto)
    const f = await freteDaLoja(conta, { item_id: String(vivo.id), frete_gratis: !!(vivo.shipping && vivo.shipping.free_shipping) })
    const calcular = async (d) => {
      const previa = calcularItem({ precoOriginal: vivo.price, descontoPct: d, produto, impostoPct: imposto, tarifa: null, frete: f })
      const t = await tarifa(conta, { preco: previa.preco_promocional, categoria: vivo.category_id, tipoAnuncio: vivo.listing_type_id })
      const k = calcularItem({ precoOriginal: vivo.price, descontoPct: d, produto, impostoPct: imposto, tarifa: t, frete: f, margemMinimaPct: margem })
      return { k, av: avaliarBloqueio(k, { margemMinimaPct: margem, prejuizoAutorizado: false, limites: { maxItemPct: 0, maxLote: 0 } }) }
    }
    let bom = await calcular(R.minimo)
    if (!bom.av.aprovado) return { motivo: bom.av.motivo, bloqueio: bom.av.bloqueio, k: bom.k }
    const topo = await calcular(R.maximo)
    if (topo.av.aprovado) return { k: topo.k }
    for (let lo = R.minimo, hi = R.maximo; hi - lo > 1;) { const m = Math.floor((lo + hi) / 2), c = await calcular(m); if (c.av.aprovado) { bom = c; lo = m } else hi = m }
    return { k: bom.k }
  }

  async function avaliar({ conta, imposto, vivo, produto }) {
    const r = { item_id: String(vivo.id), titulo: String(vivo.title || '').slice(0, 120), preco_atual: num(vivo.price), situacao: 'bloqueado', motivo: null }
    if (temPromocao(classificarPromocoes(await ml.promocoesDoItem(conta, r.item_id)), agora())) return { ...r, situacao: 'tem_promocao' }
    const m = await melhorDesconto({ conta, imposto, vivo, produto })
    if (m.motivo) return { ...r, motivo: m.motivo, bloqueio: m.bloqueio, margem_pct: m.k.margem_pct }
    return { ...r, situacao: 'aprovado', desconto_pct: m.k.desconto_pct, preco_oferta: m.k.preco_promocional, lucro: m.k.lucro, margem_pct: m.k.margem_pct, calculo: m.k }
  }

  // impede: quando desistir na última conferência (a regra do anúncio parado usa a dela: ver anunciosParados.js)
  async function enviar({ empresaId, conta, a, origem, usuario, impede = (cls) => temPromocao(cls, agora()) }) {
    // confere de novo, na hora: o robô das campanhas ou o próprio vendedor pode ter colocado promoção
    if (impede(classificarPromocoes(await ml.promocoesDoItem(conta, a.item_id)))) return { situacao: 'tem_promocao', motivo: 'entrou em outra promoção antes do envio' }
    const hoje = diaBrasilia(agora())
    const ate = (dias) => diaBrasilia(agora() + (dias - 1) * DIA_MS)
    const linha = { empresa_id: empresaId, conta_id: conta.id, item_id: a.item_id, oferta_id: `PRICE_DISCOUNT@${hoje}`, inicio: hoje, fim: ate(R.dias), preco_original: a.calculo.preco_original, preco_oferta: a.preco_oferta, estoque_reservado: null,
      lucro_previsto: a.lucro, margem_prevista: a.margem_pct, calculo: { ...a.calculo, tipo: 'PRICE_DISCOUNT' }, origem, usuario_id: usuario ? usuario.id : null, estado: 'enviando', criado_em: iso(), atualizado_em: iso() }
    const { data, error } = await sb.from('promocoes_relampago_adesoes').insert(linha).select('id')
    if (error) return error.code === '23505' ? { situacao: 'tem_promocao', motivo: 'já tratado hoje' } : { situacao: 'erro', motivo: `não foi possível registrar no banco (nada enviado ao ML): ${String(error.message || '').slice(0, 150)}` }
    const id = Array.isArray(data) ? data[0] && data[0].id : data && data.id
    const fechar = (campos) => sb.from('promocoes_relampago_adesoes').update({ ...campos, atualizado_em: iso() }).eq('id', id).eq('empresa_id', empresaId).eq('estado', 'enviando')
    const mandar = (dias) => ml.enviarDescontoProprio(conta, a.item_id, { preco: a.preco_oferta, inicio: `${hoje}T00:00:00`, fim: `${ate(dias)}T23:59:59` })
    let dias = R.dias
    try {
      let resp
      try { resp = await mandar(dias) } catch (e) {
        // recusa definitiva (400/422) que não seja de preço: tenta UMA vez com o prazo menor
        if (![400, 422].includes(e.status) || /credibility/i.test(`${e.message} ${e.codigoML || ''}`) || !(R.diasReserva < dias)) throw e
        dias = R.diasReserva; resp = await mandar(dias)
      }
      await fechar({ estado: 'ativado', fim: ate(dias), resposta: { price: resp && resp.price, original_price: resp && resp.original_price, dias } })
      log(`[DESCONTO-AUTO][auditoria] ${conta.nickname} ${a.item_id}: ${a.desconto_pct}% por ${dias} dias, R$ ${a.preco_oferta}, lucro R$ ${a.lucro}, margem ${a.margem_pct}% — ${origem}`)
      return { situacao: 'ativado', motivo: `${a.desconto_pct}% por ${dias} dias`, dias }
    } catch (e) {
      const incerto = !(e.status >= 400 && e.status < 500)
      const msg = String(e.message || 'falha').slice(0, 300)
      await fechar({ estado: incerto ? 'erro' : 'recusado', erro: msg, resposta: e.respostaML ? { codigo: e.codigoML, mensagem: msg } : null })
      return { situacao: incerto ? 'erro' : 'recusado', motivo: msg }
    }
  }

  // enviar=false → só avalia (nada vai ao ML)
  async function rodada(empresaId, contaId, { enviar: querEnviar = false, origem = 'manual', usuario = null, signal = null } = {}) {
    const conta = await contaML(empresaId, contaId)
    if (emAndamento.has(conta.id)) throw erro('Já existe uma conferência de desconto em andamento nesta conta.', 409)
    emAndamento.add(conta.id)
    const t0 = agora()
    try {
      const cfg = await lerConfig(empresaId, conta.id)
      if (querEnviar && cfg && cfg.pausado) throw erro('As promoções automáticas desta conta estão PAUSADAS.', 409)
      const real = querEnviar && execucaoReal()
      const imposto = await impostoDaEmpresa(empresaId)
      const ids = await ml.idsDaConta(conta)
      const vivos = []; let falhaLeitura = 0
      for (let i = 0; i < ids.length; i += 20) {
        const bloco = ids.slice(i, i + 20)
        try { vivos.push(...await ml.detalhes(conta, bloco)) } catch (e) { falhaLeitura += bloco.length }
      }
      const ativos = vivos.filter((v) => v.status === 'active' && num(v.available_quantity) > 0)
      const produtos = ativos.length ? await produtosPorItem(empresaId, conta, ativos.map((v) => String(v.id))) : new Map()
      await completarPeloSku(empresaId, ativos, produtos)
      const parou = () => !!(signal && signal.aborted)
      const res = await emLotes(ativos, async (vivo) => (parou() ? { item_id: String(vivo.id), situacao: 'erro', motivo: 'conferência interrompida por tempo' } : avaliar({ conta, imposto, vivo, produto: produtos.get(String(vivo.id)) || null })), { concorrencia, pausaMs, esperar: ml.esperar })
      const lista = res.map((x, i) => (x.ok ? x.valor : { item_id: String(ativos[i].id), titulo: String(ativos[i].title || '').slice(0, 120), situacao: 'erro', motivo: `erro ao consultar o Mercado Livre (${String((x.erro && x.erro.message) || 'falha').slice(0, 120)})` }))
      const aprovados = lista.filter((a) => a.situacao === 'aprovado').sort((a, b) => b.lucro - a.lucro)
      let cota = (cfg && num(cfg.limite_rodada)) || 20
      if (real) for (const a of aprovados) {
        if (parou()) break
        if (cota <= 0) { a.motivo = 'aprovado, mas o limite da rodada foi atingido: entra na próxima'; continue }
        Object.assign(a, await enviar({ empresaId, conta, a, origem, usuario }))
        if (a.situacao === 'ativado') cota--
      }
      const n = (s) => lista.filter((a) => a.situacao === s).length
      const semPromo = lista.filter((a) => a.situacao !== 'tem_promocao')
      const resumo = { em: iso(), origem, real, anuncios_ativos: ativos.length, com_promocao: n('tem_promocao'), ativados: n('ativado'), aprovados: n('aprovado'), recusados: n('recusado'), erros: n('erro') + falhaLeitura,
        sem_custo: lista.filter((a) => a.bloqueio === 'sem_custo').length, sem_margem: lista.filter((a) => a.situacao === 'bloqueado' && a.bloqueio !== 'sem_custo').length,
        margem: R.margem, maximo: R.maximo, dias: R.dias, duracao_s: Math.round((agora() - t0) / 1000),
        lista: semPromo.slice(0, 500).map(({ calculo, ...a }) => a) }
      // guarda junto da última rodada da conta (relê antes, para não apagar o resumo das campanhas)
      const atual = await lerConfig(empresaId, conta.id)
      if (atual) {
        const { error } = await sb.from('promocoes_relampago_config').update({ ultima_rodada: { ...(atual.ultima_rodada || {}), desconto_proprio: resumo } }).eq('empresa_id', empresaId).eq('conta_id', conta.id)
        if (error) log(`[DESCONTO-AUTO] ${conta.nickname}: não foi possível guardar o resumo (${error.message})`)
      }
      const novos = lista.filter((a) => a.situacao === 'ativado').map((a) => a.item_id)
      if (novos.length && servico.atualizarEspelhoDosItens) { try { await servico.atualizarEspelhoDosItens(empresaId, conta, novos) } catch (e) { /* espelho é só cache */ } }
      log(`[DESCONTO-AUTO] ${conta.nickname} (${origem}${querEnviar ? (real ? ', REAL' : ', SIMULAÇÃO') : ', só avaliação'}): ${ativos.length} ativo(s), ${resumo.com_promocao} com promoção, ${resumo.ativados} colocado(s), ${resumo.aprovados} aprovado(s) sem envio, ${resumo.recusados} recusado(s), ${resumo.sem_custo} sem custo, ${resumo.sem_margem} sem margem, ${resumo.erros} erro(s)`)
      return resumo
    } finally { emAndamento.delete(conta.id) }
  }

  async function rodadaAutomatica({ signal = null } = {}) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('empresa_id, conta_id').eq('ligado', true).eq('pausado', false).limit(200)
    if (error) throw new Error('não foi possível listar as contas com o automático ligado')
    for (const c of data || []) {
      if (signal && signal.aborted) break
      try { await rodada(c.empresa_id, c.conta_id, { enviar: true, origem: 'automatico', signal }) } catch (e) { log(`[DESCONTO-AUTO] conta ${c.conta_id} falhou: ${e.message}`) }
    }
    return { contas: (data || []).length }
  }

  async function situacao(empresaId, contaId) {
    const conta = await contaML(empresaId, contaId)
    const cfg = await lerConfig(empresaId, conta.id)
    return { ligado: !!(cfg && cfg.ligado && !cfg.pausado), em_andamento: emAndamento.has(conta.id), execucao_real: execucaoReal(), regras: R, resumo: (cfg && cfg.ultima_rodada && cfg.ultima_rodada.desconto_proprio) || null }
  }
  function iniciar(empresaId, contaId, opcoes) { const p = rodada(empresaId, contaId, opcoes); p.catch((e) => log(`[DESCONTO-AUTO] conta ${contaId} falhou: ${e.message}`)); return p }

  return { rodada, rodadaAutomatica, situacao, iniciar, emAndamento, apoio: { enviar, completarPeloSku } }
}

module.exports = { criarDescontoAutomatico, PADRAO_DESCONTO, temPromocao }
