// TMP10 — COBRANÇAS DO MERCADO LIVRE: Etapa A (DIAGNÓSTICO, SÓ LEITURA)
//
// Objetivo: ver, com os dados REAIS de cada conta, tudo o que o Mercado Livre cobrou/estornou num período
// (tarifa de venda, envios, devoluções, bonificações…) e quais vendas tiveram reclamação/devolução.
// Com isso definimos, sem chute, quais tipos de cobrança são "custo de devolução" antes de gravar qualquer coisa.
//
// O que esta etapa FAZ:  só consultas GET na API oficial do Mercado Livre e leitura de ml_accounts / ml_orders.
// O que esta etapa NÃO FAZ: não grava no banco, não altera nada no Mercado Livre, não mexe em lucro/relatórios.
//
// Recursos oficiais usados (documentação "Relatórios de faturamento" e "Gerenciar reclamações/devoluções"):
//   GET /billing/integration/monthly/periods?group=ML&document_type=BILL                 períodos de faturamento
//   GET /billing/integration/periods/key/{KEY}/group/{ML|MP}/details?document_type=BILL|CREDIT_NOTE&limit=1000&from_id=
//       (o faturamento aceita só 5 consultas por minuto por conta: espaçamos 13 s e, se o ML recusar, esperamos 65 s)
//   GET /post-purchase/v1/claims/search?players.role=respondent&players.user_id=..&range=date_created:..  reclamações
//   GET /post-purchase/v2/claims/{CLAIM_ID}/returns                                       a devolução da reclamação
//   GET /shipments/{SHIPMENT_ID}/costs                                                    quanto o envio da devolução custou
// Roda em SEGUNDO PLANO: POST inicia, GET acompanha. O faturamento só é lido com { faturamento: true } (lento).
// Visto em 21/12/2026: no ML a devolução vem como reclamação do tipo "returns"; o custo do envio de volta sai de
// /post-purchase/v2/claims/{id}/returns → /shipments/{id}/costs (sem o limite de 5/min do faturamento).
//
// Segurança: sessão do Supabase → usuário ATIVO → empresa DA SESSÃO → só ADMINISTRADOR (vendedor externo não entra).
// A conta é sempre conferida como da empresa da sessão. O token vem do cofre pelo getToken já existente e
// nunca vai para resposta nem para log. Dados pessoais de comprador (nome, endereço, documento) não são devolvidos.
'use strict'

const express = require('express')
const { criarAutenticar } = require('../auth/sessao')

const ML_API = 'https://api.mercadolibre.com'
const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado']
const DATA = /^\d{4}-\d{2}-\d{2}$/
const SUSPEITA_DEVOLUCAO = /devolu|retorn|return|reembols|estorn|cancel|reclama|claim|bonifica|bonus/i

const dataValida = (s) => DATA.test(String(s || '')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100
const primeiro = (v) => (Array.isArray(v) ? v[0] : v) || null

// primeiro dia de cada mês entre de e ate, mais o mês seguinte (o período de faturamento pode fechar depois)
function chavesDeMes(de, ate) {
  const chaves = []
  let [a, m] = de.slice(0, 7).split('-').map(Number)
  const [a2, m2] = ate.slice(0, 7).split('-').map(Number)
  const fimA = m2 === 12 ? a2 + 1 : a2, fimM = m2 === 12 ? 1 : m2 + 1
  while (a < fimA || (a === fimA && m <= fimM)) {
    chaves.push(`${a}-${String(m).padStart(2, '0')}-01`)
    m++; if (m > 12) { m = 1; a++ }
  }
  return chaves
}

// Um registro de faturamento → só os campos que interessam (sem dado pessoal)
function registroSeguro(r) {
  const c = (r && r.charge_info) || {}
  const venda = primeiro(r && r.sales_info) || {}
  const mkt = primeiro(r && r.marketplace_info) || {}
  const envio = primeiro(r && r.shipping_info) || {}
  const item = primeiro(r && r.items_info) || {}
  const quando = String(c.creation_date_time || c.detail_date || '')
  return {
    detail_id: c.detail_id != null ? String(c.detail_id) : null,
    data: quando.slice(0, 10),
    data_hora: quando || null,
    tipo: c.detail_type || null,
    subtipo: c.detail_sub_type || null,
    descricao: c.transaction_detail || c.detail_description || null,
    valor: Number(c.detail_amount) || 0,
    situacao_documento: c.legal_document_status || null,
    bonificacao_de: c.charge_bonified_id != null ? String(c.charge_bonified_id) : null,
    pedido: String(venda.order_id || mkt.order_id || mkt.marketplace_order_id || '') || null,
    pack: String(venda.pack_id || mkt.pack_id || '') || null,
    envio: String(envio.shipping_id || envio.shipment_id || '') || null,
    item: String(item.item_id || '') || null
  }
}

function criarDiagnosticoCobrancasML({ sb, http, getToken, log = console.log, esperar = (ms) => new Promise((r) => setTimeout(r, ms)), pausaMs = 250, maxPaginas = 30,
  intervaloFaturamentoMs = 13000, esperaLimiteMs = 65000, agoraMs = () => Date.now() }) {
  // O limite de 5 consultas/min do faturamento vale para o APLICATIVO inteiro (visto em 20/12/2026: 3 contas juntas = recusa).
  // Por isso há UM relógio só para todas as contas.
  let ultimaFaturamento = 0
  async function chamar(conta, caminho, { tentativas = 3, faturamento = false } = {}) {
    let ultimo
    for (let i = 0; i < (faturamento ? 4 : tentativas); i++) {
      if (faturamento) {
        const falta = ultimaFaturamento + intervaloFaturamentoMs - agoraMs()
        if (falta > 0) await esperar(falta)
        ultimaFaturamento = agoraMs()
      }
      const token = await getToken(conta)
      if (!token) throw Object.assign(new Error('Conta sem autorização válida no Mercado Livre. Reconecte a conta no TMP10.'), { status: 409, semToken: true })
      try {
        const r = await http.get(ML_API + caminho, { headers: { Authorization: `Bearer ${token}` }, timeout: 25000 })
        await esperar(pausaMs)
        return r.data
      } catch (e) {
        const st = e && e.response ? e.response.status : null
        const d = e && e.response && e.response.data ? e.response.data : null
        ultimo = Object.assign(new Error(d ? String(d.message || d.error || `erro ${st}`).slice(0, 300) : String((e && e.message) || 'falha de rede').slice(0, 200)),
          { status: st, codigoML: d && (d.error || d.code) ? String(d.error || d.code).slice(0, 80) : null })
        const limite = st === 429 || /code 429|rate limit/i.test(ultimo.message)
        if (limite) ultimo.status = 429
        if (!(limite || st === null || (st >= 500 && st < 600)) || i === (faturamento ? 4 : tentativas) - 1) throw ultimo
        await esperar(limite ? esperaLimiteMs : 800 * Math.pow(2, i))
      }
    }
    throw ultimo
  }
  const erroSeguro = (etapa, e) => ({ etapa, status: e.status || null, codigo: e.codigoML || null, mensagem: String(e.message || '').slice(0, 300) })

  async function periodos(conta, avisos) {
    try {
      const d = await chamar(conta, '/billing/integration/monthly/periods?group=ML&document_type=BILL&offset=0&limit=12', { faturamento: true })
      return ((d && d.results) || []).map((p) => ({
        chave: p.key || p.period_key || null,
        de: (p.period && p.period.date_from) || p.date_from || null,
        ate: (p.period && p.period.date_to) || p.date_to || null,
        situacao: p.period_status || p.status || null,
        valor: p.amount != null ? Number(p.amount) : null
      }))
    } catch (e) { avisos.push(erroSeguro('periodos', e)); return [] }
  }

  async function detalhes(conta, grupo, chave, tipoDoc, avisos) {
    const lista = []
    let fromId = 0, paginas = 0, amostraCrua = null
    for (;;) {
      let d
      try { d = await chamar(conta, `/billing/integration/periods/key/${encodeURIComponent(chave)}/group/${grupo}/details?document_type=${tipoDoc}&limit=1000&from_id=${fromId}`, { faturamento: true }) } catch (e) { avisos.push(erroSeguro(`detalhes ${grupo} ${chave} ${tipoDoc}`, e)); break }
      const res = (d && d.results) || []
      if (!amostraCrua && res[0]) amostraCrua = Object.keys(res[0]).sort()
      for (const r of res) lista.push(registroSeguro(r))
      paginas++
      const ultimo = res.length ? res[res.length - 1] : null
      const ultimoId = ultimo && ultimo.charge_info ? Number(ultimo.charge_info.detail_id) : null
      if (res.length < 1000 || !ultimoId || ultimoId === fromId) break
      if (paginas >= maxPaginas) { avisos.push({ etapa: `detalhes ${grupo} ${chave} ${tipoDoc}`, mensagem: `Parou em ${maxPaginas} páginas (limite de segurança).` }); break }
      fromId = ultimoId
    }
    return { lista, paginas, campos: amostraCrua }
  }

  async function reclamacoes(conta, de, ate, avisos) {
    const lista = []
    const faixa = `date_created:after:${de}T00:00:00.000-03:00,before:${ate}T23:59:59.999-03:00`
    const vistas = new Set()
    for (const etapa of ['claim', 'dispute', 'recontact', 'none']) {
    for (let offset = 0, pag = 0; pag < 40; pag++, offset += 50) {
      let d
      try { d = await chamar(conta, `/post-purchase/v1/claims/search?stage=${etapa}&range=${encodeURIComponent(faixa)}&offset=${offset}&limit=50`) } catch (e) { avisos.push(erroSeguro(`reclamacoes ${etapa}`, e)); break }
      const res = (d && (d.data || d.results)) || []
      for (const c of res) {
        if (c.id != null && vistas.has(String(c.id))) continue
        if (c.id != null) vistas.add(String(c.id))
        lista.push({
          id: c.id != null ? String(c.id) : null,
          tipo: c.type || null, etapa: c.stage || null, situacao: c.status || null,
          motivo: c.reason_id || null,
          recurso: c.resource || null, pedido: c.resource_id != null ? String(c.resource_id) : null,
          entidades: Array.isArray(c.related_entities) ? c.related_entities.map(String) : [],
          criada: c.date_created || null, fechada: c.last_updated && c.status === 'closed' ? c.last_updated : null,
          resolucao: c.resolution ? { motivo: c.resolution.reason || null, beneficiado: c.resolution.benefited || null } : null
        })
      }
      const total = d && d.paging ? Number(d.paging.total) : null
      if (res.length < 50 || (total !== null && offset + 50 >= total)) break
    }
    }
    return lista
  }

  // Devolução da reclamação + quanto custou o envio de volta (sem endereço nem nome)
  async function devolucao(conta, claimId, avisos) {
    let d
    try { d = await chamar(conta, `/post-purchase/v2/claims/${encodeURIComponent(claimId)}/returns`) } catch (e) { if (e.status !== 404) avisos.push(erroSeguro(`devolucao ${claimId}`, e)); return null }
    const envios = []
    for (const s of ((d && d.shipments) || []).slice(0, 4)) {
      const id = s.shipment_id || s.id
      let custo = null
      if (id) {
        try {
          const c = await chamar(conta, `/shipments/${encodeURIComponent(id)}/costs`)
          const sellerId = String(conta.ml_user_id)
          custo = {
            bruto: c && c.gross_amount != null ? Number(c.gross_amount) : null,
            destinatario: c && c.receiver ? { custo: Number(c.receiver.cost) || 0, e_o_vendedor: String(c.receiver.user_id) === sellerId } : null,
            remetentes: ((c && c.senders) || []).map((x) => ({ custo: Number(x.cost) || 0, e_o_vendedor: String(x.user_id) === sellerId }))
          }
        } catch (e) { if (e.status !== 404) avisos.push(erroSeguro(`custo envio ${id}`, e)) }
      }
      envios.push({ tipo: s.type || null, situacao: s.status || null, destino: s.destination && s.destination.name ? s.destination.name : null, custo })
    }
    return {
      situacao: (d && d.status) || null, subtipo: (d && d.subtype) || null, tipo: (d && d.type) || null,
      dinheiro: (d && d.status_money) || null, reembolso_em: (d && d.refund_at) || null,
      criada: (d && d.date_created) || null, fechada: (d && d.date_closed) || null, envios
    }
  }

  async function diagnosticar(empresaId, { de, ate, contaId = null, faturamento = false, progresso = () => {} }) {
    const { data: contas, error } = await sb.from('ml_accounts').select('*').eq('empresa_id', empresaId)
    if (error) throw new Error('Não foi possível ler as contas.')
    const alvo = (contas || []).filter((c) => c.active !== false && String(c.platform || '').toLowerCase() !== 'shopee' && (!contaId || c.id === contaId))
    if (contaId && !alvo.length) throw Object.assign(new Error('Conta do Mercado Livre não encontrada nesta empresa.'), { status: 404 })
    // contas UMA DE CADA VEZ (o limite do faturamento é do aplicativo inteiro)
    const saida = []
    for (const conta of alvo) saida.push(await (async () => {
      const avisos = []
      const r = { conta: conta.id, apelido: conta.nickname || null, avisos }
      try {
        // 1) faturamento (opcional: { faturamento: true }) — todas as cobranças e estornos do período
        const pers = faturamento ? await periodos(conta, avisos) : []
        r.periodos_ml = pers.slice(0, 6)
        const daLista = pers.filter((p) => p.chave && (!p.ate || p.ate >= de) && (!p.de || p.de <= ate)).map((p) => p.chave)
        const chaves = faturamento ? [...new Set(daLista.length ? daLista : chavesDeMes(de, ate))] : []
        r.chaves_consultadas = chaves
        const vistos = new Map()
        r.campos_ml = {}
        for (const grupo of ['ML', 'MP']) {
          for (const chave of chaves) {
            for (const doc of ['BILL', 'CREDIT_NOTE']) {
              progresso(`${r.apelido}: faturamento ${grupo} ${chave} ${doc}`)
              const d = await detalhes(conta, grupo, chave, doc, avisos)
              if (d.campos) r.campos_ml[`${grupo} ${doc}`] = d.campos
              for (const x of d.lista) {
                const k = `${grupo}:${x.detail_id || `${chave}:${doc}:${vistos.size}`}`
                if (!vistos.has(k)) vistos.set(k, { ...x, documento: `${grupo} ${doc}` })
              }
            }
          }
        }
        const doPeriodo = [...vistos.values()].filter((x) => x.data >= de && x.data <= ate)
        r.registros_no_periodo = doPeriodo.length
        r.registros_fora_do_periodo = vistos.size - doPeriodo.length
        const tipos = new Map()
        for (const x of doPeriodo) {
          const k = [x.documento, x.tipo, x.subtipo, x.descricao].join('|')
          if (!tipos.has(k)) tipos.set(k, { documento: x.documento, tipo: x.tipo, subtipo: x.subtipo, descricao: x.descricao, qtd: 0, total: 0, por_dia: {}, pedidos_exemplo: [], suspeita_devolucao: SUSPEITA_DEVOLUCAO.test(`${x.descricao} ${x.subtipo}`) || x.tipo === 'BONUS' || x.documento.endsWith('CREDIT_NOTE') })
          const t = tipos.get(k)
          t.qtd++; t.total += x.valor; t.por_dia[x.data] = r2((t.por_dia[x.data] || 0) + x.valor)
          if (x.pedido && t.pedidos_exemplo.length < 5 && !t.pedidos_exemplo.includes(x.pedido)) t.pedidos_exemplo.push(x.pedido)
        }
        r.tipos = [...tipos.values()].map((t) => ({ ...t, total: r2(t.total) })).sort((a, b) => Math.abs(b.total) - Math.abs(a.total))

        // 2) reclamações/devoluções abertas no período e se a venda ainda conta como faturamento no TMP10
        progresso(`${r.apelido}: reclamações e devoluções`)
        const recl = await reclamacoes(conta, de, ate, avisos)
        const resumoRecl = {}
        const ehDevolucao = (c) => c.entidades.includes('return') || c.tipo === 'return' || c.tipo === 'returns'
        for (const c of recl) { const k = `${c.tipo}|${c.etapa}|${c.situacao}|${ehDevolucao(c) ? 'com devolução' : 'sem devolução'}`; resumoRecl[k] = (resumoRecl[k] || 0) + 1 }
        r.reclamacoes = { total: recl.length, por_tipo: resumoRecl }
        const pedidos = [...new Set(recl.filter((c) => c.pedido && ehDevolucao(c)).map((c) => c.pedido))]
        const noTmp = []
        for (let i = 0; i < pedidos.length; i += 100) {
          const { data: ords, error: e2 } = await sb.from('ml_orders').select('ml_order_id, status, total_amount, created_at_ml').eq('empresa_id', empresaId).in('ml_order_id', pedidos.slice(i, i + 100))
          if (e2) { avisos.push({ etapa: 'ml_orders', mensagem: 'Não foi possível conferir os pedidos no TMP10.' }); break }
          noTmp.push(...(ords || []))
        }
        const contando = noTmp.filter((o) => o.status !== 'cancelado')
        const statusTmp = new Map(noTmp.map((o) => [String(o.ml_order_id), o]))
        const comDev = recl.filter((c) => c.pedido && ehDevolucao(c)).slice(0, 300)
        r.devolucoes = []
        for (const c of comDev) {
          progresso(`${r.apelido}: devolução ${r.devolucoes.length + 1} de ${comDev.length}`)
          const dv = await devolucao(conta, c.id, avisos)
          const o = statusTmp.get(c.pedido)
          const custoVendedor = dv ? dv.envios.reduce((s, e) => s + (e.custo ? (e.custo.remetentes.filter((x) => x.e_o_vendedor).reduce((t, x) => t + x.custo, 0) + (e.custo.destinatario && e.custo.destinatario.e_o_vendedor ? e.custo.destinatario.custo : 0)) : 0), 0) : null
          r.devolucoes.push({ reclamacao: c.id, pedido: c.pedido, aberta_em: String(c.criada || '').slice(0, 10), situacao_reclamacao: c.situacao, etapa: c.etapa, motivo: c.motivo, resolucao: c.resolucao,
            devolucao: dv, custo_envio_vendedor: custoVendedor === null ? null : r2(custoVendedor),
            no_tmp10: o ? { status: o.status, valor: Number(o.total_amount) || 0, data_venda: String(o.created_at_ml || '').slice(0, 10) } : null })
        }
        r.devolucoes_x_faturamento = {
          pedidos_com_devolucao: pedidos.length,
          encontrados_no_tmp10: noTmp.length,
          ainda_contam_como_venda: contando.length,
          valor_que_ainda_conta: r2(contando.reduce((s, o) => s + (Number(o.total_amount) || 0), 0)),
          exemplos: contando.slice(0, 10).map((o) => ({ pedido: o.ml_order_id, status_tmp10: o.status, valor: Number(o.total_amount) || 0, data: String(o.created_at_ml || '').slice(0, 10) }))
        }
      } catch (e) {
        avisos.push(erroSeguro('conta', e))
      }
      log(`[COBRANCAS-ML] diagnóstico empresa ${empresaId} conta ${conta.id}: ${r.registros_no_periodo || 0} registro(s), ${avisos.length} aviso(s)`)
      return r
    })())
    return { periodo: { de, ate }, somente_leitura: true, contas: saida }
  }

  return { diagnosticar, registroSeguro, chavesDeMes }
}

function criarRotasCobrancasML({ sb, http, getToken, env = process.env, log = console.log, esperar, pausaMs, opcoesDiagnostico = {} }) {
  const router = express.Router()
  const habilitada = String(env.COBRANCAS_ML_HABILITADO || '1') !== '0'
  const autenticar = criarAutenticar({ sb, log })
  const diag = criarDiagnosticoCobrancasML({ sb, http, getToken, log, ...(esperar ? { esperar } : {}), ...(pausaMs !== undefined ? { pausaMs } : {}), ...opcoesDiagnostico })

  router.use('/api/financeiro/cobrancas-ml', (req, res, next) => {
    if (!habilitada) return res.status(503).json({ ok: false, error: 'A leitura de cobranças do Mercado Livre está desligada neste servidor.' })
    next()
  })
  async function empresaComAcesso(req, res, next) {
    try {
      const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data || EMPRESA_SEM_ACESSO.includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
      next()
    } catch (e) { log(`[COBRANCAS-ML] não foi possível conferir a empresa ${req.empresaId}`); res.status(500).json({ ok: false, error: 'Não foi possível verificar seu acesso agora.' }) }
  }
  function soAdmin(req, res, next) {
    if (!req.usuario || req.usuario.role !== 'admin' || req.usuario.is_vendedor_externo) return res.status(403).json({ ok: false, error: 'Só um administrador pode consultar as cobranças do Mercado Livre.' })
    next()
  }

  // DIAGNÓSTICO (só leitura), em SEGUNDO PLANO:
  //   POST /api/financeiro/cobrancas-ml/diagnostico  { de, ate, conta? }  → 202 (começou)  — período máximo de 62 dias
  //   GET  /api/financeiro/cobrancas-ml/diagnostico                        → situação e, quando terminar, o resultado
  const trabalhos = new Map() // empresa → { situacao, inicio, fim, etapa, pedido, resultado, erro }
  router.post('/api/financeiro/cobrancas-ml/diagnostico', express.json({ limit: '10kb' }), autenticar, empresaComAcesso, soAdmin, async (req, res) => {
    const corpo = req.body || {}
    const de = String(corpo.de || ''), ate = String(corpo.ate || '')
    const conta = corpo.conta ? String(corpo.conta) : null
    const faturamento = corpo.faturamento === true
    if (!dataValida(de) || !dataValida(ate) || de > ate) return res.status(400).json({ ok: false, error: 'Informe de e ate no formato AAAA-MM-DD (de ≤ ate).' })
    if ((Date.parse(ate) - Date.parse(de)) / 864e5 > 62) return res.status(400).json({ ok: false, error: 'Período máximo: 62 dias.' })
    if (conta && !/^[0-9a-f-]{36}$/i.test(conta)) return res.status(400).json({ ok: false, error: 'Conta inválida.' })
    if (conta) {
      const { data: c, error } = await sb.from('ml_accounts').select('id, platform, active').eq('id', conta).eq('empresa_id', req.empresaId).maybeSingle()
      if (error) return res.status(500).json({ ok: false, error: 'Não foi possível conferir a conta.' })
      if (!c || c.active === false || String(c.platform || '').toLowerCase() === 'shopee') return res.status(404).json({ ok: false, error: 'Conta do Mercado Livre não encontrada nesta empresa.' })
    }
    const atual = trabalhos.get(req.empresaId)
    if (atual && atual.situacao === 'rodando') return res.status(409).json({ ok: false, error: 'Já existe um diagnóstico rodando para a sua empresa. Aguarde terminar.', etapa: atual.etapa })
    const t = { situacao: 'rodando', inicio: new Date().toISOString(), fim: null, etapa: 'começando', pedido: { de, ate, conta, faturamento }, resultado: null, erro: null }
    trabalhos.set(req.empresaId, t)
    diag.diagnosticar(req.empresaId, { de, ate, contaId: conta, faturamento, progresso: (e) => { t.etapa = e } })
      .then((r) => { t.resultado = r; t.situacao = 'pronto' })
      .catch((e) => { t.situacao = 'erro'; t.erro = e.status && e.status < 500 ? e.message : 'Não foi possível concluir o diagnóstico.'; log(`[COBRANCAS-ML] erro no diagnóstico (empresa ${req.empresaId})`) })
      .finally(() => { t.fim = new Date().toISOString() })
    res.status(202).json({ ok: true, iniciado: true, somente_leitura: true })
  })
  router.get('/api/financeiro/cobrancas-ml/diagnostico', autenticar, empresaComAcesso, soAdmin, (req, res) => {
    const t = trabalhos.get(req.empresaId)
    if (!t) return res.json({ ok: true, situacao: 'nenhum' })
    res.json({ ok: true, situacao: t.situacao, inicio: t.inicio, fim: t.fim, etapa: t.etapa, pedido: t.pedido, erro: t.erro, ...(t.situacao === 'pronto' ? t.resultado : {}) })
  })

  return router
}

module.exports = { criarRotasCobrancasML, criarDiagnosticoCobrancasML, chavesDeMes, registroSeguro }
