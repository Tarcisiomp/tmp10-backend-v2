// CENTRAL DE PROMOÇÕES — PROMOÇÕES ATIVAS COM PREJUÍZO (21/12/2026)
//
// Pedido do Tarcisio: "tenho promoção que está dando prejuízo, quero que tire as promoções com prejuízo".
// Regra da loja: nunca vender com prejuízo.
//
// 1) ANALISAR (só leitura): para cada anúncio em promoção, consulta AO VIVO no ML as promoções ativas do anúncio
//    (GET /seller-promotions/items/{id}) e calcula o lucro NO PREÇO DE CADA PROMOÇÃO com a MESMA conta da Oferta
//    Relâmpago (calcularNoPreco: comissão do ML naquele preço, frete pago pela loja, imposto, custo do produto,
//    embalagem; a parte do desconto paga pelo ML entra como receita). Lucro < 0 → "prejuízo".
//    Promoção 100% paga pelo ML (financiada) não tira dinheiro da loja e não é marcada.
// 2) TIRAR (só com confirmação, por lista): antes de tirar CADA anúncio, consulta de novo ao vivo; só tira se a
//    promoção ainda estiver ativa E ainda der prejuízo. Pela API oficial (DELETE /seller-promotions/items/{id}).
//    Liquidação (CLEARANCE) o ML não deixa tirar pela API (fica marcado como "não dá para tirar pela API").
//    Envio real só com PROMOCOES_PREJUIZO_REMOVER_REAL=1 (sem isso: SIMULAÇÃO, nada é tirado). Cada saída vai para o
//    log com [PROMOCOES][auditoria] e para o resultado guardado na tela.
//
// 23/12/2026 — venda com prejuízo de Oferta Relâmpago que não entrou pelo robô. Agora:
//   • também enxerga e tira promoção PROGRAMADA (pending) que daria prejuízo, antes de ela começar;
//   • GUARDA AUTOMÁTICA (rodadaAutomatica): confere as contas com o automático ligado e sem pausa e tira sozinha o que dá
//     prejuízo, venha de onde vier. Sem custo cadastrado = sem cálculo = não mexe. O preço cheio nunca muda.
'use strict'

const { calcularNoPreco, r2 } = require('./calculo')
const { classificarPromocoes } = require('./classificar')
const { emLotes } = require('./mercadoLivre')

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const NAO_REMOVIVEIS = ['CLEARANCE']
const VALENDO = ['started', 'active'], PROGRAMADA = ['pending', 'programmed']
const NOME_TIPO = { LIGHTNING: 'Oferta Relâmpago', SMART_LIGHTNING: 'Relâmpago cofinanciada', DEAL: 'Campanha do ML', SELLER_CAMPAIGN: 'Campanha da loja',
  SMART: 'Campanha cofinanciada', PRICE_MATCHING: 'Preço competitivo', PRICE_MATCHING_MELI_ALL: 'Preço competitivo (pago pelo ML)', UNHEALTHY_STOCK: 'Estoque parado (Full)',
  PRICE_DISCOUNT: 'Desconto próprio', PRE_NEGOTIATED: 'Desconto pré-acordado', DOD: 'Oferta do dia', CLEARANCE: 'Liquidação', MARKETPLACE_CAMPAIGN: 'Campanha do ML', VOLUME: 'Desconto por quantidade' }
function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }

function criarPrejuizo({ sb, ml, servico, log = console.log, agora = () => Date.now(), removerReal = () => false, concorrencia = 3, pausaMs = 200 }) {
  const { contaML, impostoDaEmpresa, produtosPorItem, tarifa, freteDaLoja } = servico.apoio
  const analises = new Map() // conta_id → { situacao, inicio, fim, etapa, resultado, erro }
  const removendo = new Set()

  // lucro de UMA promoção ativa do anúncio, no preço dela
  async function lucroNaPromocao({ conta, imposto, vivo, produto, ativa }) {
    const tipoMl = ativa.tipo_ml || 'OUTRA'
    const precoBase = num(ativa.preco_original) || num(vivo.original_price) || num(vivo.price)
    const preco = num(ativa.preco) || num(vivo.price)
    const meli = num(ativa.meli_pct)
    const aporte = meli !== null && meli > 0 && precoBase ? r2(precoBase * meli / 100) : 0
    let t = null, f = null
    try { t = await tarifa(conta, { preco, categoria: vivo.category_id, tipoAnuncio: vivo.listing_type_id, fresca: true }) } catch (e) { t = null }
    try { f = await freteDaLoja(conta, { item_id: String(vivo.id), frete_gratis: !!(vivo.shipping && vivo.shipping.free_shipping) }) } catch (e) { f = null }
    const k = calcularNoPreco({ precoOriginal: precoBase, precoFinal: preco, produto, impostoPct: imposto, tarifa: t, frete: f, aporteMarketplace: aporte })
    return { tipo_ml: tipoMl, tipo_nome: NOME_TIPO[tipoMl] || tipoMl, tipo: ativa.tipo, campanha: ativa.nome || null, promocao_id: ativa.id || null, oferta_id: ativa.oferta_id || null,
      status: ativa.status, inicio: ativa.inicio || null, fim: ativa.fim || null, preco_original: precoBase, preco_promocao: preco, desconto_pct: k.desconto_pct,
      meli_pct: meli, aporte_ml: aporte, lucro: k.lucro, margem_pct: k.margem_pct, pendencias: k.pendencias || [],
      comissao: k.comissao, taxas: k.taxas, frete: f ? f.valor : null, impostos: k.impostos, custo: produto ? r2((num(produto.custo_produto) || 0) + (num(produto.custo_embalagem) || 0) + (num(produto.custo_saquinho) || 0) + (num(produto.custo_frete) || 0) + (num(produto.custo_outros) || 0)) : null }
  }

  // avalia um anúncio ao vivo → lista de promoções ativas com o lucro de cada uma
  async function avaliarAnuncio({ conta, imposto, item_id, vivo, produto }) {
    if (!vivo) return [{ item_id, situacao: 'erro', motivo: 'anúncio não encontrado no Mercado Livre' }]
    const cls = classificarPromocoes(await ml.promocoesDoItem(conta, item_id))
    const ativas = cls.ativas.filter((a) => VALENDO.includes(a.status) || (PROGRAMADA.includes(a.status) && num(a.preco) > 0))
    const out = []
    for (const a of ativas) {
      const base = { item_id, titulo: String(vivo.title || '').slice(0, 120), sku: produto ? produto.sku : null, status_anuncio: vivo.status, preco_anuncio: num(vivo.price) }
      if (a.tipo === 'financiada_marketplace') { out.push({ ...base, tipo_ml: a.tipo_ml, tipo_nome: NOME_TIPO[a.tipo_ml] || a.tipo_ml, campanha: a.nome || null, promocao_id: a.id || null, situacao: 'pago_pelo_ml', motivo: 'desconto pago pelo Mercado Livre: não tira dinheiro da loja' }); continue }
      const c = await lucroNaPromocao({ conta, imposto, vivo, produto, ativa: a })
      const situacao = c.lucro === null ? 'sem_calculo' : c.lucro < 0 ? 'prejuizo' : 'lucro'
      out.push({ ...base, ...c, situacao, removivel: situacao === 'prejuizo' && !NAO_REMOVIVEIS.includes(c.tipo_ml),
        motivo: situacao === 'sem_calculo' ? `não deu para calcular: ${c.pendencias.join('; ')}` : situacao === 'prejuizo' && NAO_REMOVIVEIS.includes(c.tipo_ml) ? 'o Mercado Livre não deixa tirar a Liquidação pela API' : null })
    }
    return out
  }

  // anúncios da conta que estão em promoção: espelho da Central + o que a Oferta Relâmpago colocou nos últimos 30 dias
  async function anunciosEmPromocao(empresaId, conta) {
    const ids = new Set()
    for (let de = 0; de < 50000; de += 1000) {
      const { data, error } = await sb.from('promocoes_anuncios').select('item_id').eq('empresa_id', empresaId).eq('conta_id', conta.id).neq('situacao_promo', 'sem_promocao').order('item_id').range(de, de + 999)
      if (error) throw Object.assign(new Error('Não foi possível ler os anúncios da Central.'), { status: 500 })
      for (const x of data || []) ids.add(String(x.item_id))
      if (!data || data.length < 1000) break
    }
    const { data: ad } = await sb.from('promocoes_relampago_adesoes').select('item_id').eq('empresa_id', empresaId).eq('conta_id', conta.id).eq('estado', 'ativado').gte('criado_em', new Date(agora() - 30 * 864e5).toISOString())
    for (const x of ad || []) ids.add(String(x.item_id))
    return [...ids]
  }

  async function lerVivos(conta, itens) {
    const vivos = new Map()
    for (let i = 0; i < itens.length; i += 20) {
      try { for (const it of await ml.detalhes(conta, itens.slice(i, i + 20))) vivos.set(String(it.id), it) } catch (e) { log(`[PROMOCOES] ${conta.nickname}: falha ao ler anúncios no ML (${e.message})`) }
    }
    return vivos
  }

  async function analisarConta(empresaId, conta, progresso = () => {}) {
    const imposto = await impostoDaEmpresa(empresaId)
    const itens = await anunciosEmPromocao(empresaId, conta)
    progresso(`${conta.nickname}: lendo ${itens.length} anúncio(s) em promoção`)
    const vivos = await lerVivos(conta, itens)
    const produtos = itens.length ? await produtosPorItem(empresaId, conta, itens) : new Map()
    const res = await emLotes(itens, (item_id) => avaliarAnuncio({ conta, imposto, item_id, vivo: vivos.get(item_id), produto: produtos.get(item_id) || null }), { concorrencia, pausaMs, esperar: ml.esperar })
    const linhas = []
    res.forEach((x, i) => { if (x.ok) linhas.push(...x.valor); else linhas.push({ item_id: itens[i], situacao: 'erro', motivo: `erro ao consultar o Mercado Livre (${String((x.erro && x.erro.message) || 'falha').slice(0, 120)})` }) })
    const prej = linhas.filter((l) => l.situacao === 'prejuizo')
    linhas.sort((a, b) => ({ prejuizo: 0, sem_calculo: 1, erro: 2, lucro: 3, pago_pelo_ml: 4 }[a.situacao] - { prejuizo: 0, sem_calculo: 1, erro: 2, lucro: 3, pago_pelo_ml: 4 }[b.situacao]) || ((num(a.lucro) ?? 0) - (num(b.lucro) ?? 0)))
    return {
      conta: conta.id, apelido: conta.nickname, em: new Date(agora()).toISOString(), anuncios_em_promocao: itens.length,
      resumo: { promocoes_ativas: linhas.filter((l) => !['erro'].includes(l.situacao)).length, com_prejuizo: prej.length, prejuizo_total_por_venda: r2(prej.reduce((s, l) => s + l.lucro, 0)),
        removiveis: prej.filter((l) => l.removivel).length, com_lucro: linhas.filter((l) => l.situacao === 'lucro').length, pagas_pelo_ml: linhas.filter((l) => l.situacao === 'pago_pelo_ml').length,
        sem_calculo: linhas.filter((l) => l.situacao === 'sem_calculo').length, erros: linhas.filter((l) => l.situacao === 'erro').length },
      itens: linhas.slice(0, 3000)
    }
  }

  // ── análise em segundo plano (todas as contas ML da empresa, ou uma) ─────────────────────────────────────
  async function contasML(empresaId) {
    const { data, error } = await sb.from('ml_accounts').select('*').eq('empresa_id', empresaId)
    if (error) throw Object.assign(new Error('Não foi possível ler as contas.'), { status: 500 })
    return (data || []).filter((c) => c.active !== false && String(c.platform || '').toLowerCase() !== 'shopee')
  }
  function iniciarAnalise(empresaId, contaId = null) {
    const atual = analises.get(empresaId)
    if (atual && atual.situacao === 'rodando') throw erro('A análise de prejuízo já está rodando. Aguarde terminar.', 409)
    const t = { situacao: 'rodando', inicio: new Date(agora()).toISOString(), fim: null, etapa: 'começando', contas: [], erro: null }
    analises.set(empresaId, t)
    ;(async () => {
      const contas = contaId ? [await contaML(empresaId, contaId)] : await contasML(empresaId)
      for (const c of contas) {
        t.etapa = c.nickname
        try { t.contas.push(await analisarConta(empresaId, c, (e) => { t.etapa = e })) } catch (e) { t.contas.push({ conta: c.id, apelido: c.nickname, erro: e.status && e.status < 500 ? e.message : 'falha ao analisar esta conta' }) }
      }
    })().then(() => { t.situacao = 'pronto' }).catch((e) => { t.situacao = 'erro'; t.erro = e.status && e.status < 500 ? e.message : 'Não foi possível concluir a análise.' })
      .finally(() => { t.fim = new Date(agora()).toISOString() })
    return { iniciado: true }
  }
  function situacaoAnalise(empresaId) {
    const t = analises.get(empresaId)
    return t ? { situacao: t.situacao, inicio: t.inicio, fim: t.fim, etapa: t.etapa, erro: t.erro, contas: t.contas, remocao_real: removerReal() } : { situacao: 'nenhum', remocao_real: removerReal() }
  }

  // ── tirar as promoções com prejuízo (lista confirmada pelo usuário) ──────────────────────────────────────
  async function remover(empresaId, usuario, contaId, itens) {
    if (!usuario || usuario.role !== 'admin' || usuario.is_vendedor_externo) throw erro('Só um administrador pode tirar anúncios de promoções.', 403)
    if (!Array.isArray(itens) || !itens.length) throw erro('Informe a lista de anúncios para tirar da promoção.')
    if (itens.length > 300) throw erro('No máximo 300 anúncios por vez.')
    return tirar(empresaId, usuario.id, contaId, itens)
  }
  async function tirar(empresaId, quem, contaId, itens) {
    const conta = await contaML(empresaId, contaId)
    if (removendo.has(conta.id)) throw erro('Já existe uma remoção em andamento nesta conta.', 409)
    removendo.add(conta.id)
    const real = removerReal()
    try {
      const imposto = await impostoDaEmpresa(empresaId)
      const pedidos = itens.map((x) => ({ item_id: String(x.item_id || ''), tipo_ml: String(x.tipo_ml || ''), promocao_id: x.promocao_id ? String(x.promocao_id) : null })).filter((x) => /^MLB\d+$/.test(x.item_id) && /^[A-Z_]+$/.test(x.tipo_ml))
      if (!pedidos.length) throw erro('Nenhum anúncio válido na lista.')
      const ids = [...new Set(pedidos.map((p) => p.item_id))]
      const vivos = await lerVivos(conta, ids)
      const produtos = await produtosPorItem(empresaId, conta, ids)
      const saida = []
      for (const p of pedidos) {
        const r = { item_id: p.item_id, tipo_ml: p.tipo_ml, promocao_id: p.promocao_id, estado: null, mensagem: null }
        try {
          // conferência AO VIVO: a promoção ainda está ativa e ainda dá prejuízo?
          // o mesmo código pode aparecer duas vezes (uma valendo e outra programada): vale a que dá prejuízo
          const iguais = (await avaliarAnuncio({ conta, imposto, item_id: p.item_id, vivo: vivos.get(p.item_id), produto: produtos.get(p.item_id) || null }))
            .filter((a) => a.tipo_ml === p.tipo_ml && (!p.promocao_id || a.promocao_id === p.promocao_id))
          const atual = iguais.find((a) => a.situacao === 'prejuizo') || iguais[0]
          if (!atual || !['prejuizo', 'lucro', 'sem_calculo', 'pago_pelo_ml'].includes(atual.situacao)) { r.estado = 'ignorado'; r.mensagem = 'a promoção não está mais ativa neste anúncio'; saida.push(r); continue }
          if (atual.situacao !== 'prejuizo') { r.estado = 'ignorado'; r.mensagem = atual.situacao === 'lucro' ? `agora dá lucro (R$ ${atual.lucro}): não foi tirado` : `não tirado: ${atual.motivo || atual.situacao}`; saida.push(r); continue }
          if (!atual.removivel) { r.estado = 'ignorado'; r.mensagem = atual.motivo || 'o Mercado Livre não deixa tirar esta promoção pela API'; saida.push(r); continue }
          r.lucro = atual.lucro; r.preco_promocao = atual.preco_promocao
          if (!real) { r.estado = 'simulado'; r.mensagem = `SIMULAÇÃO: seria tirado de ${atual.tipo_nome} (prejuízo de R$ ${Math.abs(atual.lucro)} por venda); nada foi enviado`; saida.push(r); continue }
          await ml.sairDaPromocao(conta, p.item_id, { tipo: p.tipo_ml, promocaoId: atual.promocao_id, ofertaId: ['PRE_NEGOTIATED', 'UNHEALTHY_STOCK', 'SMART', 'PRICE_MATCHING', 'SMART_LIGHTNING'].includes(p.tipo_ml) ? atual.oferta_id : null })
          r.estado = 'removido'; r.mensagem = `tirado de ${atual.tipo_nome} (dava prejuízo de R$ ${Math.abs(atual.lucro)} por venda a R$ ${atual.preco_promocao})`
          log(`[PROMOCOES][auditoria] ${conta.nickname} ${p.item_id}: TIRADO de ${atual.tipo_nome} (${p.tipo_ml} ${atual.promocao_id || ''}) — preço R$ ${atual.preco_promocao}, lucro R$ ${atual.lucro} — por ${quem}`)
        } catch (e) {
          r.estado = 'erro'; r.mensagem = `o Mercado Livre recusou ou falhou: ${String(e.message || 'falha').slice(0, 200)}`
          log(`[PROMOCOES] ${conta.nickname} ${p.item_id}: não foi possível tirar de ${p.tipo_ml} (${String(e.message || '').slice(0, 120)})`)
        }
        saida.push(r)
      }
      if (real && saida.some((x) => x.estado === 'removido')) {
        try { await servico.atualizarEspelhoDosItens(empresaId, conta, [...new Set(saida.filter((x) => x.estado === 'removido').map((x) => x.item_id))]) } catch (e) { log(`[PROMOCOES] ${conta.nickname}: não foi possível atualizar a tela depois de tirar (${e.message})`) }
      }
      // marca na última análise guardada
      const t = analises.get(empresaId)
      if (t) for (const c of t.contas) if (c.conta === conta.id) for (const it of c.itens || []) { const x = saida.find((s) => s.item_id === it.item_id && s.tipo_ml === it.tipo_ml); if (x) { it.remocao = x.estado; it.remocao_msg = x.mensagem } }
      const cont = (e) => saida.filter((x) => x.estado === e).length
      return { real, conta: conta.nickname, removidos: cont('removido'), simulados: cont('simulado'), ignorados: cont('ignorado'), erros: cont('erro'), itens: saida }
    } finally { removendo.delete(conta.id) }
  }

  // ── guarda automática (chamada pelo agendador): só contas com o automático ligado e sem pausa ─────────────
  async function rodadaAutomatica({ signal = null } = {}) {
    const { data, error } = await sb.from('promocoes_relampago_config').select('empresa_id, conta_id').eq('ligado', true).eq('pausado', false).limit(200)
    if (error) throw new Error('não foi possível listar as contas com o automático ligado')
    const saida = []
    for (const c of data || []) {
      if (signal && signal.aborted) break
      try {
        const conta = await contaML(c.empresa_id, c.conta_id)
        const a = await analisarConta(c.empresa_id, conta)
        const vistos = new Set()
        const lista = a.itens.filter((l) => l.situacao === 'prejuizo' && l.removivel).filter((l) => { const k = `${l.item_id}|${l.tipo_ml}|${l.promocao_id || ''}`; if (vistos.has(k)) return false; vistos.add(k); return true })
        const r = { conta: conta.nickname, com_prejuizo: a.resumo.com_prejuizo, removidos: 0, erros: 0, sem_calculo: a.resumo.sem_calculo }
        for (let i = 0; i < lista.length && !(signal && signal.aborted); i += 100) {
          const x = await tirar(c.empresa_id, 'guarda automática', conta.id, lista.slice(i, i + 100))
          r.removidos += x.removidos; r.erros += x.erros
        }
        saida.push(r)
        log(`[PREJUIZO] ${conta.nickname}: ${r.com_prejuizo} promoção(ões) com prejuízo, ${r.removidos} tirada(s), ${r.erros} erro(s), ${r.sem_calculo} sem cálculo`)
      } catch (e) { log(`[PREJUIZO] conta ${c.conta_id} falhou: ${e.message}`) }
    }
    return saida
  }

  return { iniciarAnalise, situacaoAnalise, analisarConta, remover, avaliarAnuncio, rodadaAutomatica }
}

module.exports = { criarPrejuizo }
