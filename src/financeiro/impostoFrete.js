// TMP10 — IMPOSTO DO FRETE PAGO PELO CLIENTE (02/01/2027, SQL 63).
//
// Desde 01/01/2027 a nota sai com o valor do produto + o frete que o cliente pagou, e o imposto é sobre tudo.
// Este arquivo: (1) busca quanto o cliente pagou de frete em cada venda nova (Mercado Livre: /shipments/{id}/costs, campo receiver;
// Shopee: get_escrow_detail, buyer_paid_shipping_fee); (2) soma por mês; (3) guarda a % do imposto com a data em que começa a valer.
// Frete grátis pago pela loja NÃO entra (não vai na nota do cliente). Só leitura nos marketplaces.
'use strict'
const express = require('express')
const { criarAutenticar } = require('../auth/sessao')
const dados = require('../inteligencia/dados')
const dre = require('../inteligencia/dre')

const HORA = 36e5, DIA = 864e5
const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100
const diaBR = (ms) => new Date(ms - 3 * HORA).toISOString().slice(0, 10)
const ehShopee = (o) => String(o.platform || '').toLowerCase() === 'shopee'
const erro = (m, status = 400) => Object.assign(new Error(m), { status, publico: true })
const INICIO = '2027-01-01T03:00:00Z'

function criarImpostoFrete({ sb, http, getToken, escrowShopee, agora = () => Date.now(), log = console.log, esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const tentado = new Map() // venda que o marketplace ainda não respondeu: tenta de novo só depois de 6 h

  async function freteDaVenda(o, conta, signal) {
    if (ehShopee(o)) {
      const e = await escrowShopee(conta, o.ml_order_id, await getToken(conta), signal)
      const f = e ? num(e.freteCliente) : null
      if (f !== null) return r2(Math.max(0, f))
      if (num(o.sale_fee) > 0 && num(o.paid_amount) !== null) return r2(Math.max(0, num(o.total_amount) - num(o.sale_fee) - num(o.paid_amount) - (num(o.shipping_cost_ml) || 0)))
      return null
    }
    if (!o.shipment_id) return 0 // sem envio do marketplace: não há frete cobrado do cliente
    // carrinho: várias vendas no mesmo envio. O frete conta UMA vez.
    const { data: irmas, error } = await sb.from('ml_orders').select('id, frete_cliente').eq('empresa_id', o.empresa_id).eq('shipment_id', o.shipment_id)
    if (error) throw new Error(error.message)
    if ((irmas || []).some((x) => x.id !== o.id && num(x.frete_cliente) > 0)) return 0
    const { data } = await http.get(`https://api.mercadolibre.com/shipments/${encodeURIComponent(o.shipment_id)}/costs`, { headers: { Authorization: `Bearer ${await getToken(conta)}` }, timeout: 8000, signal })
    const f = num(data && data.receiver && data.receiver.cost)
    return f === null ? null : r2(Math.max(0, f))
  }

  // rotina: vendas de 2027 em diante que ainda não têm o frete do cliente
  async function completar({ signal, limite = 120 } = {}) {
    const { data, error } = await sb.from('ml_orders').select('id, empresa_id, ml_order_id, account_nickname, platform, shipment_id, total_amount, paid_amount, sale_fee, shipping_cost_ml')
      .is('frete_cliente', null).gte('created_at_ml', INICIO).neq('status', 'cancelado').order('created_at_ml', { ascending: false }).limit(1000)
    if (error) { if (/frete_cliente/.test(error.message)) return { feitos: 0, falta_sql: true }; throw new Error(error.message) }
    const fila = (data || []).filter((o) => !(tentado.get(o.id) > agora() - 6 * HORA)).slice(0, limite)
    if (!fila.length) return { feitos: 0 }
    const { data: contas, error: e2 } = await sb.from('ml_accounts').select('*')
    if (e2) throw new Error(e2.message)
    let feitos = 0, falhas = 0
    for (const o of fila) {
      if (signal && signal.aborted) break
      const conta = (contas || []).find((c) => c.active !== false && c.empresa_id === o.empresa_id && c.nickname === o.account_nickname)
      try {
        const f = conta ? await freteDaVenda(o, conta, signal) : null
        if (f === null) { tentado.set(o.id, agora()); falhas++ } else {
          const { error: e3 } = await sb.from('ml_orders').update({ frete_cliente: f }).eq('id', o.id)
          if (e3) throw new Error(e3.message)
          feitos++
        }
      } catch (e) { tentado.set(o.id, agora()); falhas++; log(`[IMPOSTO-FRETE] venda ${o.ml_order_id}: ${String(e.message).replace(/APP_USR-[\w-]+/g, '[oculto]').slice(0, 120)}`) }
      await esperar(120)
    }
    if (tentado.size > 5000) tentado.clear()
    if (feitos) log(`[IMPOSTO-FRETE] ${feitos} venda(s) com o frete do cliente gravado${falhas ? `, ${falhas} para tentar depois` : ''}`)
    return { feitos, falhas }
  }

  async function mensal(empresaId, meses = 12) {
    const hoje = diaBR(agora()), n = Math.min(Math.max(parseInt(meses, 10) || 12, 1), 24)
    const d = new Date(Date.UTC(Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7)) - n, 1, 3)), fim = new Date(agora() + DIA)
    const [pedidos, anuladas, cfg] = await Promise.all([dados.pedidosMarketplace(sb, empresaId, d, fim), dados.vendasAnuladas(sb, empresaId), dados.configFinanceira(sb, empresaId)])
    const fora = new Set(anuladas.map((a) => String(a.ml_order_id))), m = new Map(), frete = new Map(pedidos.map((o) => [o.id, num(o.frete_cliente)]))
    const validos = pedidos.filter((o) => ehShopee(o) || !fora.has(String(o.ml_order_id)))
    const zero = () => ({ vendas: 0, com_frete: 0, sem_leitura: 0, vendido: 0, frete: 0, imposto_frete: 0, imposto_produto: 0 })
    const por = (a, l) => { const v = l.valores, f = frete.get(l.id); a.vendas++; if (f === null) a.sem_leitura++; if (v.frete_cliente > 0) a.com_frete++; a.vendido += v.faturamento; a.frete += v.frete_cliente; a.imposto_frete += v.imposto_frete; a.imposto_produto += v.imposto_interno - v.imposto_frete }
    for (const l of dre.calcularVendas({ pedidosMarketplace: validos, produtos: [], impostoGlobalPct: cfg.impostoGlobalPct, vigencias: cfg.vigencias })) {
      const k = diaBR(Date.parse(l.data)).slice(0, 7)
      if (!m.has(k)) m.set(k, { mes: k, ...zero(), contas: new Map() })
      const x = m.get(k); por(x, l); if (!x.contas.has(l.conta)) x.contas.set(l.conta, { conta: l.conta, marketplace: l.marketplace, ...zero() }); por(x.contas.get(l.conta), l)
    }
    const limpo = (x) => ({ ...x, vendido: r2(x.vendido), frete: r2(x.frete), imposto_frete: r2(x.imposto_frete), imposto_produto: r2(x.imposto_produto) })
    return { meses: [...m.values()].sort((a, b) => b.mes.localeCompare(a.mes)).map((x) => ({ ...limpo(x), contas: [...x.contas.values()].map(limpo).sort((a, b) => b.imposto_frete - a.imposto_frete || b.vendido - a.vendido) })),
      vigencias: cfg.vigencias, atual: dre.impostoNoDia(cfg.vigencias, hoje, cfg.impostoGlobalPct), instalado: cfg.vigencias.length > 0 }
  }

  async function salvar(empresaId, usuario, { produto_pct: p0, frete_pct: f0 } = {}) {
    const ler = (v) => num(typeof v === 'string' ? v.trim().replace(',', '.') : v), p = ler(p0), cfg = await dados.configFinanceira(sb, empresaId), hoje = diaBR(agora())
    const f = f0 === undefined || f0 === null || f0 === '' ? dre.impostoNoDia(cfg.vigencias, hoje, p).frete_pct : ler(f0)
    if (p === null || p < 0 || p > 100) throw erro('Coloque o imposto do produto, de 0 a 100.')
    if (f === null || f < 0 || f > 100) throw erro('Coloque o imposto do frete, de 0 a 100.')
    const { error } = await sb.from('imposto_vigencias').upsert({ empresa_id: empresaId, desde: hoje, produto_pct: r2(p), frete_pct: r2(f), usuario_nome: (usuario && usuario.name) || null, atualizado_em: new Date(agora()).toISOString() }, { onConflict: 'empresa_id,desde' })
    if (error) throw /imposto_vigencias/.test(error.message) ? erro('Falta rodar o SQL 63 no Supabase.', 503) : new Error(error.message)
    // o número que as promoções usam é o do produto
    const u = await sb.from('config_financeiro').update({ imposto_global: r2(p), updated_at: new Date(agora()).toISOString() }).eq('empresa_id', empresaId).select('id')
    if (u.error) throw new Error(u.error.message)
    if (!(u.data || []).length) { const i = await sb.from('config_financeiro').insert({ empresa_id: empresaId, imposto_global: r2(p) }); if (i.error) throw new Error(i.error.message) }
    return { produto_pct: r2(p), frete_pct: r2(f), desde: hoje }
  }
  return { completar, mensal, salvar }
}

function criarRotasImpostoFrete({ log = console.log, ...dep }) {
  const s = criarImpostoFrete({ log, ...dep }), router = express.Router(), P = '/api/financeiro/imposto'
  const admin = async (req, res, next) => {
    if (!req.usuario || req.usuario.role !== 'admin' || req.usuario.is_vendedor_externo) return res.status(403).json({ ok: false, error: 'Só um administrador vê e muda o imposto.' })
    const { data, error } = await dep.sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
    if (error) return res.status(500).json({ ok: false, error: 'Não foi possível verificar seu acesso agora.' })
    if (!data || ['bloqueado', 'inativo', 'cancelado'].includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
    next()
  }
  const base = [express.json({ limit: '4kb' }), criarAutenticar({ sb: dep.sb, log }), admin]
  const r = (fn) => async (req, res) => { try { res.json({ ok: true, ...(await fn(req)) }) } catch (e) { if (!e.publico) log(`[IMPOSTO-FRETE] ${String(e.message).slice(0, 200)}`); res.status(e.publico ? e.status : 500).json({ ok: false, error: e.publico ? e.message : 'Não foi possível concluir agora. Tente de novo.' }) } }
  router.get(P, ...base, r((q) => s.mensal(q.empresaId, q.query.meses)))
  router.post(P, ...base, r((q) => s.salvar(q.empresaId, q.usuario, q.body || {})))
  return { router, completar: s.completar }
}
module.exports = { criarRotasImpostoFrete, criarImpostoFrete }
