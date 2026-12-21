// TMP10 — DEVOLUÇÕES E CANCELAMENTOS DO MERCADO LIVRE · ETAPA B (guardar e atualizar sozinho)
//
// Regra confirmada pelo Tarcisio em 21/12/2026 (detalhe das vendas no painel do ML, pedidos ADAO 2000020094919968
// e 2000020159765888): numa devolução reembolsada o ML ESTORNA a venda, a tarifa, o frete e o Mercado Crédito —
// não cobra o envio de volta. Ou seja: venda reembolsada = venda que NÃO aconteceu.
//
// O que esta etapa FAZ:
//   • lê na API OFICIAL do ML (só GET) as reclamações dos últimos N dias de cada conta, a devolução de cada uma e o
//     PEDIDO (situação e quanto foi reembolsado);
//   • grava UMA linha por pedido na tabela ml_devolucoes (SQL 57), marcando "anulada" quando o pedido foi cancelado
//     ou o reembolso foi TOTAL. Reembolso parcial fica marcado como "parcial" (não anula a venda).
// O que NÃO faz: não altera nada no ML, não mexe em ml_orders, estoque, lucro ou DRE (isso é a Etapa C).
//
// Recursos oficiais: /post-purchase/v1/claims/search (filtro stage + range), /post-purchase/v2/claims/{id}/returns,
// /orders/{id} e, para o FRETE DE DEVOLUÇÃO (SQL 58), as cobranças oficiais de cada pedido no faturamento:
// /billing/integration/group/ML/order/details?order_ids=a,b,c (até 20 por consulta; o faturamento aceita só 5
// consultas por minuto no aplicativo inteiro → 13 s entre consultas e 65 s de espera se o ML recusar).
// Frete de devolução = cobranças do pedido cuja descrição fala em devolução (ex.: CXDED "Tarifa de devolução por envio
// externo ou intermunicipal") menos os estornos dessas cobranças (ex.: BXDED). A lista completa das cobranças do pedido
// fica gravada (cobrancas_ml) para conferência com o painel do ML.
// Roda todo dia (cron no server.js) e quando um administrador pede (POST).
'use strict'

const express = require('express')
const { criarAutenticar } = require('../auth/sessao')

const ML_API = 'https://api.mercadolibre.com'
const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado']
const DATA = /^\d{4}-\d{2}-\d{2}$/
const TABELA_AUSENTE = /42P01|PGRST205|does not exist|Could not find the table/i
const ETAPAS = ['claim', 'dispute', 'recontact', 'none']
const TIPOS_DEVOLUCAO = ['returns', 'return']
const TIPOS_CANCELAMENTO = ['cancel_purchase', 'cancel_sale']

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100
const COLUNA_AUSENTE = /42703|PGRST204|column .* does not exist|Could not find the '.*' column/i
const primeiro = (v) => (Array.isArray(v) ? v[0] : v) || null
const FRETE_DEVOLUCAO = /devolu/i

// Resposta do faturamento por pedido → lista de cobranças (sem dado pessoal), venha no formato que vier
function extrairCobrancas(d) {
  const out = new Map()
  const visitar = (x, pedidoPai) => {
    if (!x || typeof x !== 'object') return
    if (Array.isArray(x)) { for (const y of x) visitar(y, pedidoPai); return }
    const venda = primeiro(x.sales_info) || {}, mkt = primeiro(x.marketplace_info) || {}
    const pedido = venda.order_id || mkt.order_id || x.order_id || pedidoPai
    if (x.charge_info) {
      const c = x.charge_info
      const k = c.detail_id != null ? String(c.detail_id) : `${pedido}:${out.size}`
      if (!out.has(k)) out.set(k, { id: c.detail_id != null ? String(c.detail_id) : null, pedido: pedido != null ? String(pedido) : null,
        data: String(c.creation_date_time || c.detail_date || '').slice(0, 10) || null, tipo: c.detail_type || null, subtipo: c.detail_sub_type || null,
        descricao: c.transaction_detail || c.detail_description || null, valor: r2(c.detail_amount) })
      return
    }
    for (const k of Object.keys(x)) if (x[k] && typeof x[k] === 'object' && !['shipping_info', 'items_info', 'document_info', 'currency_info', 'discount_info', 'store_info'].includes(k)) visitar(x[k], pedido)
  }
  visitar(d, null)
  return [...out.values()]
}

// Cobranças de um pedido → frete de devolução (cobrado − estornado) e a data da primeira cobrança
function freteDevolucao(cobrancas) {
  const dev = cobrancas.filter((c) => FRETE_DEVOLUCAO.test(`${c.descricao || ''}`) || /^[CB]XDED$/.test(String(c.subtipo || '')))
  const estorno = (c) => c.tipo === 'BONUS' || /^B/.test(String(c.subtipo || '')) || c.valor < 0
  const cobrado = r2(dev.filter((c) => !estorno(c)).reduce((s, c) => s + Math.abs(c.valor), 0))
  const estornado = r2(dev.filter(estorno).reduce((s, c) => s + Math.abs(c.valor), 0))
  const datas = dev.filter((c) => !estorno(c) && c.data).map((c) => c.data).sort()
  return { frete_devolucao: r2(cobrado - estornado), frete_devolucao_cobrado: cobrado, frete_devolucao_estornado: estornado, frete_devolucao_data: datas[0] || null }
}
const dataValida = (s) => DATA.test(String(s || '')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s
const hojeBR = (agora) => new Date(agora() - 3 * 3600e3).toISOString().slice(0, 10)
const diasAtras = (agora, n) => new Date(agora() - 3 * 3600e3 - n * 864e5).toISOString().slice(0, 10)

// Pedido do ML → situação do dinheiro (sem dado pessoal)
function situacaoPedido(o) {
  const pagamentos = Array.isArray(o && o.payments) ? o.payments : []
  const validos = pagamentos.filter((p) => !['rejected', 'cancelled'].includes(p.status) || Number(p.transaction_amount_refunded) > 0)
  const pago = r2(validos.reduce((s, p) => s + (Number(p.total_paid_amount) || Number(p.transaction_amount) || 0), 0))
  const reembolsado = r2(pagamentos.reduce((s, p) => s + (Number(p.transaction_amount_refunded) > 0 ? Number(p.transaction_amount_refunded)
    : p.status === 'refunded' ? (Number(p.total_paid_amount) || Number(p.transaction_amount) || 0) : 0), 0))
  const cancelado = o && o.status === 'cancelled'
  const total = pago > 0 && reembolsado >= pago - 0.01
  return {
    status: (o && o.status) || null,
    data_venda: (o && o.date_created) || null,
    valor_venda: o && o.total_amount != null ? r2(o.total_amount) : null,
    valor_pago: pago,
    valor_reembolsado: reembolsado,
    anulada: Boolean(cancelado || total),
    parcial: Boolean(!cancelado && !total && reembolsado > 0)
  }
}

function criarDevolucoesML({ sb, http, getToken, log = console.log, agora = () => Date.now(), esperar = (ms) => new Promise((r) => setTimeout(r, ms)), pausaMs = 150,
  intervaloFaturamentoMs = 13000, esperaLimiteMs = 65000 }) {
  let ultimaFaturamento = 0 // o limite de 5/min do faturamento é do aplicativo inteiro: um relógio só
  async function chamar(conta, caminho, { faturamento = false } = {}) {
    let ultimo
    const tentativas = faturamento ? 4 : 3
    for (let i = 0; i < tentativas; i++) {
      if (faturamento) {
        const falta = ultimaFaturamento + intervaloFaturamentoMs - agora()
        if (falta > 0) await esperar(falta)
        ultimaFaturamento = agora()
      }
      const token = await getToken(conta)
      if (!token) throw Object.assign(new Error('Conta sem autorização válida no Mercado Livre.'), { status: 409 })
      try {
        const r = await http.get(ML_API + caminho, { headers: { Authorization: `Bearer ${token}` }, timeout: 25000 })
        if (pausaMs) await esperar(pausaMs)
        return r.data
      } catch (e) {
        const st = e && e.response ? e.response.status : null
        const d = e && e.response && e.response.data ? e.response.data : null
        ultimo = Object.assign(new Error(d ? String(d.message || d.error || `erro ${st}`).slice(0, 200) : String((e && e.message) || 'falha de rede').slice(0, 200)), { status: st })
        const limite = st === 429 || /code 429|rate limit|too many requests/i.test(ultimo.message)
        if (!(limite || st === null || (st >= 500 && st < 600)) || i === tentativas - 1) throw ultimo
        await esperar(limite ? (faturamento ? esperaLimiteMs : 20000) : 1000 * Math.pow(2, i))
      }
    }
    throw ultimo
  }

  async function reclamacoesDaConta(conta, de, ate, avisos) {
    const faixa = `date_created:after:${de}T00:00:00.000-03:00,before:${ate}T23:59:59.999-03:00`
    const vistas = new Map()
    for (const etapa of ETAPAS) {
      for (let offset = 0, pag = 0; pag < 40; pag++, offset += 50) {
        let d
        try { d = await chamar(conta, `/post-purchase/v1/claims/search?stage=${etapa}&range=${encodeURIComponent(faixa)}&offset=${offset}&limit=50`) } catch (e) { avisos.push(`reclamações (${etapa}): ${e.message}`); break }
        const res = (d && (d.data || d.results)) || []
        for (const c of res) {
          if (c.id == null || vistas.has(String(c.id))) continue
          if (c.resource && c.resource !== 'order') continue
          vistas.set(String(c.id), { id: String(c.id), tipo: c.type || null, etapa: c.stage || null, situacao: c.status || null, motivo: c.reason_id || null,
            pedido: c.resource_id != null ? String(c.resource_id) : null, aberta_em: c.date_created || null, resolucao: c.resolution && c.resolution.reason ? String(c.resolution.reason) : null })
        }
        const total = d && d.paging ? Number(d.paging.total) : null
        if (res.length < 50 || (total !== null && offset + 50 >= total)) break
      }
    }
    return [...vistas.values()].filter((c) => c.pedido)
  }

  async function sincronizarConta(empresaId, conta, { de, ate, sinal } = {}) {
    const avisos = []
    const recl = await reclamacoesDaConta(conta, de, ate, avisos)
    const porPedido = new Map()
    for (const c of recl) { if (!porPedido.has(c.pedido)) porPedido.set(c.pedido, []); porPedido.get(c.pedido).push(c) }
    const linhas = []
    for (const [pedido, lista] of porPedido) {
      if (sinal && sinal.aborted) { avisos.push('parou antes do fim (tempo limite)'); break }
      lista.sort((a, b) => String(a.aberta_em).localeCompare(String(b.aberta_em)))
      const dev = lista.find((c) => TIPOS_DEVOLUCAO.includes(c.tipo))
      const tipo = dev ? 'devolucao' : lista.some((c) => TIPOS_CANCELAMENTO.includes(c.tipo)) ? 'cancelamento' : 'reclamacao'
      let devolucao = null
      if (dev) {
        try {
          const d = await chamar(conta, `/post-purchase/v2/claims/${encodeURIComponent(dev.id)}/returns`)
          const envio = ((d && d.shipments) || []).find((s) => s.type === 'return') || ((d && d.shipments) || [])[0] || null
          devolucao = { situacao: d.status || null, subtipo: d.subtype || null, dinheiro: d.status_money || null, destino: envio && envio.destination ? envio.destination.name || null : null }
        } catch (e) { if (e.status !== 404) avisos.push(`devolução ${dev.id}: ${e.message}`) }
      }
      let ped
      try { ped = situacaoPedido(await chamar(conta, `/orders/${encodeURIComponent(pedido)}`)) } catch (e) { avisos.push(`pedido ${pedido}: ${e.message}`); continue }
      // o ML marca o dinheiro da devolução como "refunded" mesmo quando o pagamento ainda não mostra o estorno
      const anulada = ped.anulada || (devolucao && devolucao.dinheiro === 'refunded' && !ped.parcial)
      linhas.push({
        empresa_id: empresaId, ml_account_id: conta.id, conta_apelido: conta.nickname || null, ml_order_id: pedido, tipo,
        reclamacoes: lista.map((c) => ({ id: c.id, tipo: c.tipo, etapa: c.etapa, situacao: c.situacao, motivo: c.motivo, resolucao: c.resolucao, aberta_em: c.aberta_em })),
        aberta_em: lista[0].aberta_em,
        devolucao_situacao: devolucao ? devolucao.situacao : null, devolucao_subtipo: devolucao ? devolucao.subtipo : null,
        devolucao_destino: devolucao ? devolucao.destino : null, dinheiro: devolucao ? devolucao.dinheiro : null,
        pedido_status_ml: ped.status, data_venda: ped.data_venda, valor_venda: ped.valor_venda, valor_pago: ped.valor_pago,
        valor_reembolsado: ped.valor_reembolsado, anulada: Boolean(anulada), parcial: ped.parcial,
        sincronizado_em: new Date(agora()).toISOString(), updated_at: new Date(agora()).toISOString()
      })
    }
    // Frete de devolução: cobranças oficiais de cada pedido com devolução (20 pedidos por consulta)
    const comDev = linhas.filter((l) => l.tipo === 'devolucao')
    const lidas = new Map()
    for (let i = 0; i < comDev.length; i += 20) {
      if (sinal && sinal.aborted) break
      const ids = comDev.slice(i, i + 20).map((l) => l.ml_order_id)
      try {
        const d = await chamar(conta, `/billing/integration/group/ML/order/details?order_ids=${ids.map(encodeURIComponent).join(',')}`, { faturamento: true })
        const cobr = extrairCobrancas(d)
        for (const id of ids) lidas.set(id, cobr.filter((c) => c.pedido === id))
      } catch (e) { avisos.push(`cobranças (${ids.length} pedidos): ${e.message}`) }
    }
    const agoraIso = new Date(agora()).toISOString()
    const comFrete = [], semFrete = []
    for (const l of linhas) {
      if (lidas.has(l.ml_order_id)) {
        const cobr = lidas.get(l.ml_order_id)
        comFrete.push({ ...l, ...freteDevolucao(cobr), cobrancas_ml: cobr.slice(0, 40).map(({ pedido, ...c }) => c), cobrancas_lidas_em: agoraIso })
      } else semFrete.push(l)
    }
    let faltaSql58 = false
    const gravar = async (grupo) => {
      for (let i = 0; i < grupo.length; i += 200) {
        const { error } = await sb.from('ml_devolucoes').upsert(grupo.slice(i, i + 200), { onConflict: 'empresa_id,ml_order_id' })
        if (error) {
          if (TABELA_AUSENTE.test(`${error.code} ${error.message}`)) throw Object.assign(new Error('As devoluções ainda não estão instaladas (falta rodar o SQL 57 no Supabase).'), { status: 409, semTabela: true })
          if (COLUNA_AUSENTE.test(`${error.code} ${error.message}`)) return false
          throw new Error('Não foi possível gravar as devoluções.')
        }
      }
      return true
    }
    await gravar(semFrete)
    if (comFrete.length && !(await gravar(comFrete))) {
      // colunas do frete ainda não existem (SQL 58 não rodado): grava o resto e avisa
      faltaSql58 = true
      await gravar(comFrete.map(({ frete_devolucao, frete_devolucao_cobrado, frete_devolucao_estornado, frete_devolucao_data, cobrancas_ml, cobrancas_lidas_em, ...resto }) => resto))
      avisos.push('frete de devolução não gravado: falta rodar o SQL 58 no Supabase')
    }
    return {
      conta: conta.id, apelido: conta.nickname || null, reclamacoes: recl.length, pedidos: linhas.length,
      devolucoes: linhas.filter((l) => l.tipo === 'devolucao').length, cancelamentos: linhas.filter((l) => l.tipo === 'cancelamento').length,
      anuladas: linhas.filter((l) => l.anulada).length, valor_anulado: r2(linhas.filter((l) => l.anulada).reduce((s, l) => s + (Number(l.valor_venda) || 0), 0)),
      parciais: linhas.filter((l) => l.parcial).length,
      frete_devolucao: faltaSql58 ? null : r2(comFrete.reduce((s, l) => s + l.frete_devolucao, 0)), cobrancas_lidas: comFrete.length,
      avisos: avisos.slice(0, 20)
    }
  }

  async function contasML(empresaId) {
    let q = sb.from('ml_accounts').select('*')
    if (empresaId) q = q.eq('empresa_id', empresaId)
    const { data, error } = await q
    if (error) throw new Error('Não foi possível ler as contas.')
    return (data || []).filter((c) => c.active !== false && String(c.platform || '').toLowerCase() !== 'shopee')
  }

  async function sincronizarEmpresa(empresaId, { dias = 60, sinal, progresso = () => {} } = {}) {
    const de = diasAtras(agora, dias), ate = hojeBR(agora)
    const contas = []
    for (const conta of await contasML(empresaId)) {
      if (sinal && sinal.aborted) break
      progresso(conta.nickname || conta.id)
      try { contas.push(await sincronizarConta(empresaId, conta, { de, ate, sinal })) } catch (e) {
        if (e.semTabela) throw e
        contas.push({ conta: conta.id, apelido: conta.nickname || null, erro: e.message })
      }
    }
    return { periodo: { de, ate }, contas }
  }

  // Rotina diária: todas as empresas com conta ML. Sem a tabela (SQL 57 não rodado) não faz nada.
  async function sincronizarTodas({ signal } = {}) {
    const contas = await contasML(null)
    const empresas = [...new Set(contas.map((c) => c.empresa_id))]
    for (const empresaId of empresas) {
      if (signal && signal.aborted) break
      const { data: emp } = await sb.from('empresas').select('id, status').eq('id', empresaId).maybeSingle()
      if (!emp || EMPRESA_SEM_ACESSO.includes(emp.status)) continue
      try {
        const r = await sincronizarEmpresa(empresaId, { sinal: signal })
        log(`[DEVOLUCOES-ML] empresa ${empresaId}: ${r.contas.map((c) => `${c.apelido || c.conta}: ${c.erro ? 'erro' : `${c.pedidos} pedido(s), ${c.anuladas} anulada(s)`}`).join(' · ')}`)
      } catch (e) {
        if (e.semTabela) { log('[DEVOLUCOES-ML] tabela ml_devolucoes não instalada (SQL 57) — rotina sem efeito'); return { semTabela: true } }
        log(`[DEVOLUCOES-ML] empresa ${empresaId}: erro ao sincronizar`)
      }
    }
    return { ok: true }
  }

  async function listar(empresaId, { de, ate }) {
    const { data, error } = await sb.from('ml_devolucoes').select('*').eq('empresa_id', empresaId)
      .gte('aberta_em', `${de}T00:00:00-03:00`).lte('aberta_em', `${ate}T23:59:59.999-03:00`).order('aberta_em', { ascending: false })
    if (error) {
      if (TABELA_AUSENTE.test(`${error.code} ${error.message}`)) throw Object.assign(new Error('As devoluções ainda não estão instaladas (falta rodar o SQL 57 no Supabase).'), { status: 409 })
      throw new Error('Não foi possível ler as devoluções.')
    }
    const linhas = data || []
    const dia = (l) => new Date(Date.parse(l.aberta_em) - 3 * 3600e3).toISOString().slice(0, 10)
    const porDia = {}
    for (const l of linhas) {
      const k = dia(l)
      porDia[k] = porDia[k] || { pedidos: 0, anuladas: 0, valor_anulado: 0, frete_devolucao: 0 }
      porDia[k].pedidos++
      if (l.anulada) { porDia[k].anuladas++; porDia[k].valor_anulado = r2(porDia[k].valor_anulado + (Number(l.valor_venda) || 0)) }
      porDia[k].frete_devolucao = r2(porDia[k].frete_devolucao + (Number(l.frete_devolucao) || 0))
    }
    const temColunasFrete = linhas.length === 0 || linhas.some((l) => Object.prototype.hasOwnProperty.call(l, 'frete_devolucao'))
    return {
      periodo: { de, ate },
      resumo: {
        pedidos: linhas.length, devolucoes: linhas.filter((l) => l.tipo === 'devolucao').length, cancelamentos: linhas.filter((l) => l.tipo === 'cancelamento').length,
        anuladas: linhas.filter((l) => l.anulada).length, valor_anulado: r2(linhas.filter((l) => l.anulada).reduce((s, l) => s + (Number(l.valor_venda) || 0), 0)),
        parciais: linhas.filter((l) => l.parcial).length, valor_reembolsado_parcial: r2(linhas.filter((l) => l.parcial).reduce((s, l) => s + (Number(l.valor_reembolsado) || 0), 0)),
        frete_devolucao: r2(linhas.reduce((s, l) => s + (Number(l.frete_devolucao) || 0), 0)),
        frete_devolucao_instalado: temColunasFrete,
        devolucoes_sem_cobrancas_lidas: linhas.filter((l) => l.tipo === 'devolucao' && !l.cobrancas_lidas_em).length
      },
      por_dia: Object.keys(porDia).sort().map((k) => ({ dia: k, ...porDia[k] })),
      itens: linhas.map((l) => ({ pedido: l.ml_order_id, conta: l.conta_apelido, tipo: l.tipo, aberta_em: l.aberta_em, data_venda: l.data_venda, valor_venda: l.valor_venda,
        valor_reembolsado: l.valor_reembolsado, anulada: l.anulada, parcial: l.parcial, situacao: l.devolucao_situacao, subtipo: l.devolucao_subtipo, destino: l.devolucao_destino, dinheiro: l.dinheiro, pedido_status_ml: l.pedido_status_ml,
        frete_devolucao: Number(l.frete_devolucao) || 0, frete_devolucao_cobrado: Number(l.frete_devolucao_cobrado) || 0, frete_devolucao_estornado: Number(l.frete_devolucao_estornado) || 0,
        frete_devolucao_data: l.frete_devolucao_data || null, cobrancas_lidas: !!l.cobrancas_lidas_em, cobrancas: Array.isArray(l.cobrancas_ml) ? l.cobrancas_ml : [] }))
    }
  }

  return { sincronizarEmpresa, sincronizarTodas, listar, situacaoPedido, extrairCobrancas, freteDevolucao }
}

function criarRotasDevolucoesML({ sb, http, getToken, env = process.env, log = console.log, opcoes = {} }) {
  const router = express.Router()
  const habilitada = String(env.DEVOLUCOES_ML_HABILITADO || '1') !== '0'
  const autenticar = criarAutenticar({ sb, log })
  const dev = criarDevolucoesML({ sb, http, getToken, log, ...opcoes })
  const trabalhos = new Map()

  router.use('/api/financeiro/devolucoes-ml', (req, res, next) => {
    if (!habilitada) return res.status(503).json({ ok: false, error: 'As devoluções do Mercado Livre estão desligadas neste servidor.' })
    next()
  })
  async function empresaComAcesso(req, res, next) {
    try {
      const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data || EMPRESA_SEM_ACESSO.includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
      next()
    } catch (e) { res.status(500).json({ ok: false, error: 'Não foi possível verificar seu acesso agora.' }) }
  }
  function soAdmin(req, res, next) {
    if (!req.usuario || req.usuario.role !== 'admin' || req.usuario.is_vendedor_externo) return res.status(403).json({ ok: false, error: 'Só um administrador pode ver as devoluções do Mercado Livre.' })
    next()
  }

  // Atualizar agora (em segundo plano). Corpo opcional: { dias } (1 a 90, padrão 60)
  router.post('/api/financeiro/devolucoes-ml/sincronizar', express.json({ limit: '10kb' }), autenticar, empresaComAcesso, soAdmin, (req, res) => {
    const dias = req.body && req.body.dias != null ? Number(req.body.dias) : 60
    if (!Number.isInteger(dias) || dias < 1 || dias > 90) return res.status(400).json({ ok: false, error: 'dias deve ser um número inteiro de 1 a 90.' })
    const atual = trabalhos.get(req.empresaId)
    if (atual && atual.situacao === 'rodando') return res.status(409).json({ ok: false, error: 'A atualização das devoluções já está rodando. Aguarde terminar.', etapa: atual.etapa })
    const t = { situacao: 'rodando', inicio: new Date().toISOString(), fim: null, etapa: 'começando', resultado: null, erro: null }
    trabalhos.set(req.empresaId, t)
    dev.sincronizarEmpresa(req.empresaId, { dias, progresso: (e) => { t.etapa = e } })
      .then((r) => { t.resultado = r; t.situacao = 'pronto' })
      .catch((e) => { t.situacao = 'erro'; t.erro = e.status && e.status < 500 ? e.message : 'Não foi possível atualizar as devoluções agora.'; if (!e.status || e.status >= 500) log(`[DEVOLUCOES-ML] erro ao atualizar (empresa ${req.empresaId})`) })
      .finally(() => { t.fim = new Date().toISOString() })
    res.status(202).json({ ok: true, iniciado: true })
  })
  router.get('/api/financeiro/devolucoes-ml/sincronizar', autenticar, empresaComAcesso, soAdmin, (req, res) => {
    const t = trabalhos.get(req.empresaId)
    if (!t) return res.json({ ok: true, situacao: 'nenhum' })
    res.json({ ok: true, situacao: t.situacao, inicio: t.inicio, fim: t.fim, etapa: t.etapa, erro: t.erro, ...(t.situacao === 'pronto' ? t.resultado : {}) })
  })

  // Lista e resumo por dia: ?de=AAAA-MM-DD&ate=AAAA-MM-DD (dia em que a devolução/cancelamento foi aberto)
  router.get('/api/financeiro/devolucoes-ml', autenticar, empresaComAcesso, soAdmin, async (req, res) => {
    const de = String(req.query.de || ''), ate = String(req.query.ate || '')
    if (!dataValida(de) || !dataValida(ate) || de > ate) return res.status(400).json({ ok: false, error: 'Informe de e ate no formato AAAA-MM-DD (de ≤ ate).' })
    if ((Date.parse(ate) - Date.parse(de)) / 864e5 > 370) return res.status(400).json({ ok: false, error: 'Período máximo: 1 ano.' })
    try { res.json({ ok: true, ...(await dev.listar(req.empresaId, { de, ate })) }) } catch (e) {
      res.status(e.status || 500).json({ ok: false, error: e.status ? e.message : 'Não foi possível ler as devoluções agora.' })
    }
  })

  return { router, sincronizarTodas: dev.sincronizarTodas }
}

module.exports = { criarRotasDevolucoesML, criarDevolucoesML, situacaoPedido, extrairCobrancas, freteDevolucao }
