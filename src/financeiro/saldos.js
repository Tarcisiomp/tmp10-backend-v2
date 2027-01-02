// TMP10 — CAIXA DAS LOJAS, Etapa 1: TESTE DE LEITURA (01/01/2027)
//
// Responde, com as contas REAIS, duas perguntas antes de montar o caixa: (1) dá para ler o saldo de cada conta?
// (2) dá para saber o dia e o valor líquido de cada dinheiro liberado?
//
// O que FAZ: consultas de leitura no Mercado Pago (contas do Mercado Livre) e na carteira da Shopee.
// O que NÃO FAZ: não grava no banco, não move dinheiro, não saca, não altera nada nas contas.
// Uma única exceção, só quando pedida com { gerar_relatorio: true }: pedir ao Mercado Pago o relatório de liberações (um arquivo de consulta).
//
// Segurança: sessão → usuário ativo → empresa DA SESSÃO → só administrador. O token nunca vai para resposta nem log.
// Dados de comprador (nome, e-mail, documento) são descartados aqui e nunca devolvidos.
'use strict'
const express = require('express')
const { criarAutenticar } = require('../auth/sessao')

const MP = 'https://api.mercadopago.com', ML = 'https://api.mercadolibre.com'
const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado']
const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const r2 = (v) => (num(v) === null ? null : Math.round(Number(v) * 100) / 100)
const ehShopee = (c) => String(c.platform || '').toLowerCase() === 'shopee'
const quando = (s) => (num(s) ? new Date(Number(s) * 1000).toISOString() : null)

function criarTesteDeSaldos({ sb, http, getToken, shopee, agora = () => Date.now(), log = console.log }) {
  const falha = (e) => {
    const r = e && e.response, d = (r && r.data) || {}
    return { ok: false, status: (r && r.status) || e.status || null, motivo: String(d.message || d.error || e.message || 'falha').replace(/(APP_USR|TEST)-[\w-]+/g, '[oculto]').slice(0, 200) }
  }
  const tentar = async (fn) => { try { return { ok: true, ...(await fn()) } } catch (e) { return falha(e) } }

  async function mercadoLivre(conta, { gerar }) {
    const token = await getToken(conta)
    if (!token) return { ligada: false, motivo: 'Conta sem autorização válida no Mercado Livre. Reconecte a conta no TMP10.' }
    const op = { headers: { Authorization: `Bearer ${token}` }, timeout: 25000 }, get = async (u) => (await http.get(u, op)).data || {}
    const dia = (n) => new Date(agora() + n * 864e5).toISOString().slice(0, 10)
    const saldoDe = (d) => ({ disponivel: r2(d.available_balance), a_liberar: r2(d.unavailable_balance), total: r2(d.total_amount), campos: Object.keys(d).slice(0, 25) })
    // pagamentos pela data em que o dinheiro é liberado
    const pagamentos = (de, ate, ordem) => tentar(async () => {
      const d = await get(`${MP}/v1/payments/search?sort=money_release_date&criteria=${ordem}&range=money_release_date&begin_date=${de}T00:00:00.000-03:00&end_date=${ate}T23:59:59.000-03:00&status=approved&limit=50&offset=0`)
      const l = Array.isArray(d.results) ? d.results : []
      return { total: num((d.paging || {}).total), lidos: l.length, soma_liquida: r2(l.reduce((s, p) => s + (num((p.transaction_details || {}).net_received_amount) || 0), 0)),
        exemplos: l.slice(0, 5).map((p) => ({ pagamento: String(p.id), pedido: p.order && p.order.id ? String(p.order.id) : p.external_reference ? 'tem referência' : null, valor: r2(p.transaction_amount), liquido: r2((p.transaction_details || {}).net_received_amount),
          frete: r2(p.shipping_amount), devolvido: r2(p.transaction_amount_refunded), liberado_em: p.money_release_date || null, situacao: p.money_release_status || null, recebedor_e_a_conta: p.collector_id !== undefined ? String(p.collector_id) === String(conta.ml_user_id) : null,
          descontos: (p.charges_details || []).slice(0, 12).map((c) => ({ tipo: c.type, nome: c.name, valor: r2((c.amounts || {}).original), devolvido: r2((c.amounts || {}).refunded) })) })) }
    })
    const r = { ligada: true,
      saldo_ml: await tentar(async () => saldoDe(await get(`${ML}/users/${encodeURIComponent(conta.ml_user_id)}/mercadopago_account/balance`))),
      saldo_mp: await tentar(async () => saldoDe(await get(`${MP}/users/${encodeURIComponent(conta.ml_user_id)}/mercadopago_account/balance`))),
      liberados_7_dias: await pagamentos(dia(-7), dia(0), 'desc'), a_liberar_30_dias: await pagamentos(dia(1), dia(30), 'asc'),
      relatorio_configurado: await tentar(async () => ({ colunas: ((await get(`${MP}/v1/account/release_report/config`)).columns || []).length })),
      relatorios_prontos: await tentar(async () => { const l = await get(`${MP}/v1/account/release_report/list`); const a = Array.isArray(l) ? l : []; return { quantos: a.length, ultimos: a.slice(0, 3).map((x) => ({ arquivo: x.file_name, criado: x.date_created, de: x.begin_date, ate: x.end_date })) } }) }
    if (gerar) r.relatorio_pedido = await tentar(async () => { const d = (await http.post(`${MP}/v1/account/release_report`, { begin_date: `${dia(-2)}T00:00:00Z`, end_date: `${dia(0)}T00:00:00Z` }, op)).data || {}; return { pedido: d.id ? String(d.id) : true, situacao: d.status || null } })
    return r
  }

  async function daShopee(conta) {
    const fim = Math.floor(agora() / 1000), ini = fim - 14 * 86400
    const pedir = async (p, params) => { const d = (await shopee.chamar(conta, 'get', '/api/v2/payment/' + p, { params }, `Shopee ${p}`)) || {}; if (d.error) throw new Error(`${d.error}: ${d.message || ''}`); return d.response || {} }
    return { ligada: true,
      carteira: await tentar(async () => {
        const l = (await pedir('get_wallet_transaction_list', { page_no: 0, page_size: 40, create_time_from: ini, create_time_to: fim })).transaction_list || []
        const o = [...l].sort((a, b) => Number(b.create_time) - Number(a.create_time))
        return { saldo: o.length ? r2(o[0].current_balance) : null, movimentos: o.length, ultimos: o.slice(0, 8).map((t) => ({ quando: quando(t.create_time), tipo: t.transaction_type, situacao: t.status, valor: r2(t.amount), saldo: r2(t.current_balance), entrada_ou_saida: t.money_flow || null, tem_pedido: !!t.order_sn })) }
      }),
      liberados_14_dias: await tentar(async () => {
        const d = await pedir('get_escrow_list', { release_time_from: ini, release_time_to: fim, page_size: 100, page_no: 1 }), l = d.escrow_list || []
        return { lidos: l.length, tem_mais: !!d.more, soma: r2(l.reduce((s, x) => s + (num(x.payout_amount) || 0), 0)), exemplos: l.slice(0, 5).map((x) => ({ pedido: x.order_sn, valor: r2(x.payout_amount), liberado_em: quando(x.escrow_release_time) })) }
      }) }
  }

  async function testar(empresaId, { gerar = false } = {}) {
    const { data, error } = await sb.from('ml_accounts').select('*').eq('empresa_id', empresaId)
    if (error) throw Object.assign(new Error('Não foi possível ler as contas da empresa.'), { status: 500 })
    const contas = []
    for (const c of (data || []).filter((x) => x.active !== false)) {
      let r
      try { r = ehShopee(c) ? await daShopee(c) : await mercadoLivre(c, { gerar }) } catch (e) { r = { ligada: false, motivo: falha(e).motivo } }
      contas.push({ conta: c.nickname, plataforma: ehShopee(c) ? 'shopee' : 'mercadolivre', ...r })
    }
    log(`[CAIXA] teste de leitura de saldos, empresa ${empresaId}: ${contas.length} conta(s)`)
    return { somente_leitura: !gerar, feito_em: new Date(agora()).toISOString(), contas }
  }
  return { testar }
}

function criarRotasSaldos({ sb, http, getToken, shopee, env = process.env, log = console.log, agora }) {
  const router = express.Router(), teste = criarTesteDeSaldos({ sb, http, getToken, shopee, log, ...(agora ? { agora } : {}) })
  const rodando = new Set()
  router.post('/api/financeiro/saldos/teste', express.json({ limit: '2kb' }), (req, res, next) => (String(env.CAIXA_LOJAS_HABILITADO || '1') === '0' ? res.status(503).json({ ok: false, error: 'O caixa das lojas está desligado neste servidor.' }) : next()), criarAutenticar({ sb, log }), async (req, res) => {
    try {
      if (!req.usuario || req.usuario.role !== 'admin' || req.usuario.is_vendedor_externo) return res.status(403).json({ ok: false, error: 'Só um administrador pode ver os saldos.' })
      const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data || EMPRESA_SEM_ACESSO.includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
      if (rodando.has(req.empresaId)) return res.status(409).json({ ok: false, error: 'O teste já está rodando. Espere terminar.' })
      rodando.add(req.empresaId)
      try { res.json({ ok: true, ...(await teste.testar(req.empresaId, { gerar: (req.body || {}).gerar_relatorio === true })) }) } finally { rodando.delete(req.empresaId) }
    } catch (e) { log(`[CAIXA] teste de saldos falhou (empresa ${req.empresaId})`); res.status(500).json({ ok: false, error: 'Não foi possível ler os saldos agora.' }) }
  })
  return router
}
module.exports = { criarRotasSaldos, criarTesteDeSaldos }
