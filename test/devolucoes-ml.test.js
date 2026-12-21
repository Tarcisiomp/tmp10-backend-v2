// Devoluções e cancelamentos do ML — Etapa B. Mercado Livre e Supabase SIMULADOS (nada sai da máquina).
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { criarRotasDevolucoesML, situacaoPedido, extrairCobrancas, freteDevolucao } = require('../src/financeiro/devolucoesML')

const EMP = 'e1000000-0000-4000-8000-000000000001', OUTRA = 'e2000000-0000-4000-8000-000000000002', BLOQ = 'e3000000-0000-4000-8000-000000000003'
const TOKEN = 'APP_USR-segredo-que-nunca-pode-aparecer'
const AGORA = Date.parse('2026-12-21T12:00:00Z')

function bancoFalso({ semTabela = false, semColunas58 = false } = {}) {
  const escritas = []
  const t = {
    users: [
      { id: 'u1', role: 'admin', active: true, empresa_id: EMP, is_vendedor_externo: false, auth_id: 'a-admin' },
      { id: 'u2', role: 'funcionario', active: true, empresa_id: EMP, is_vendedor_externo: false, auth_id: 'a-func' }
    ],
    empresas: [{ id: EMP, status: 'ativo' }, { id: OUTRA, status: 'ativo' }, { id: BLOQ, status: 'bloqueado' }],
    ml_accounts: [
      { id: 'c1', empresa_id: EMP, nickname: 'ADAO MATERIAIS', platform: 'mercadolivre', active: true, access_token: TOKEN },
      { id: 'c-shopee', empresa_id: EMP, nickname: 'Shopee', platform: 'shopee', active: true },
      { id: 'c2', empresa_id: OUTRA, nickname: 'OUTRA', platform: 'mercadolivre', active: true, access_token: 'tok-outra' },
      { id: 'c3', empresa_id: BLOQ, nickname: 'BLOQUEADA', platform: 'mercadolivre', active: true, access_token: 'tok-bloq' }
    ],
    ml_devolucoes: []
  }
  const sb = {
    escritas, t,
    auth: { getUser: async (tok) => ({ data: { user: tok === 'tok-admin' ? { id: 'a-admin' } : tok === 'tok-func' ? { id: 'a-func' } : null }, error: null }) },
    from(nome) {
      const f = []
      const q = {
        select() { return q }, order() { return q },
        eq(c, v) { f.push((r) => r[c] === v); return q }, gte(c, v) { f.push((r) => Date.parse(r[c]) >= Date.parse(v)); return q }, lte(c, v) { f.push((r) => Date.parse(r[c]) <= Date.parse(v)); return q },
        upsert(linhas, op) {
          escritas.push(['upsert', nome, op])
          if (semTabela && nome === 'ml_devolucoes') return Promise.resolve({ error: { code: 'PGRST205', message: "Could not find the table 'public.ml_devolucoes'" } })
          if (semColunas58 && linhas.some((l) => 'frete_devolucao' in l)) return Promise.resolve({ error: { code: 'PGRST204', message: "Could not find the 'frete_devolucao' column of 'ml_devolucoes' in the schema cache" } })
          for (const l of linhas) { const i = t[nome].findIndex((x) => x.empresa_id === l.empresa_id && x.ml_order_id === l.ml_order_id); if (i >= 0) t[nome][i] = { ...t[nome][i], ...l }; else t[nome].push({ ...l }) }
          return Promise.resolve({ error: null })
        },
        insert(x) { escritas.push(['insert', nome]); return q }, update() { escritas.push(['update', nome]); return q }, delete() { escritas.push(['delete', nome]); return q },
        maybeSingle() { return Promise.resolve({ data: (t[nome] || []).filter((r) => f.every((fn) => fn(r)))[0] || null, error: null }) },
        then(ok, er) {
          if (semTabela && nome === 'ml_devolucoes') return Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'Could not find the table' } }).then(ok, er)
          return Promise.resolve({ data: (t[nome] || []).filter((r) => f.every((fn) => fn(r))), error: null }).then(ok, er)
        }
      }
      return q
    }
  }
  return sb
}

function mlFalso() {
  const chamadas = []
  let limite429 = true
  const claims = {
    claim: [
      { id: 11, type: 'returns', stage: 'claim', status: 'closed', resource: 'order', resource_id: 9001, date_created: '2026-12-15T10:00:00.000-04:00', players: [{ user_id: 5 }] },
      { id: 12, type: 'mediations', stage: 'claim', status: 'opened', resource: 'order', resource_id: 9001, date_created: '2026-12-14T10:00:00.000-04:00' },
      { id: 13, type: 'mediations', stage: 'claim', status: 'opened', resource: 'order', resource_id: 9003, date_created: '2026-12-16T10:00:00.000-04:00' },
      { id: 14, type: 'mediations', stage: 'claim', status: 'closed', resource: 'shipment', resource_id: 777, date_created: '2026-12-16T10:00:00.000-04:00' }
    ],
    none: [{ id: 21, type: 'cancel_purchase', stage: 'none', status: 'closed', resource: 'order', resource_id: 9002, date_created: '2026-12-10T10:00:00.000-04:00' }],
    dispute: [{ id: 31, type: 'mediations', stage: 'dispute', status: 'closed', resource: 'order', resource_id: 9004, date_created: '2026-12-18T10:00:00.000-04:00', resolution: { reason: 'payment_refunded' } }]
  }
  const pedidos = {
    9001: { id: 9001, status: 'paid', total_amount: 71.09, date_created: '2026-12-09T11:00:00.000-04:00', buyer: { nickname: 'COMPRADOR' }, payments: [{ status: 'refunded', transaction_amount: 71.09, total_paid_amount: 71.09, transaction_amount_refunded: 71.09 }] },
    9002: { id: 9002, status: 'cancelled', total_amount: 30, date_created: '2026-12-10T09:00:00.000-04:00', payments: [{ status: 'refunded', transaction_amount: 30, transaction_amount_refunded: 30 }] },
    9003: { id: 9003, status: 'paid', total_amount: 50, date_created: '2026-12-12T09:00:00.000-04:00', payments: [{ status: 'approved', transaction_amount: 50, total_paid_amount: 50, transaction_amount_refunded: 0 }] },
    9004: { id: 9004, status: 'paid', total_amount: 100, date_created: '2026-11-30T09:00:00.000-04:00', payments: [{ status: 'approved', transaction_amount: 100, total_paid_amount: 100, transaction_amount_refunded: 40 }] }
  }
  const http = {
    async get(url, { headers }) {
      chamadas.push({ url, auth: headers.Authorization })
      const u = new URL(url)
      if (u.pathname === '/post-purchase/v1/claims/search') {
        if (!u.searchParams.get('stage') || !u.searchParams.get('range')) { const e = new Error('x'); e.response = { status: 400, data: { message: 'atLeastOneFilterProvided' } }; throw e }
        return { data: { paging: { total: (claims[u.searchParams.get('stage')] || []).length }, data: claims[u.searchParams.get('stage')] || [] } }
      }
      if (u.pathname === '/post-purchase/v2/claims/11/returns') return { data: { status: 'delivered', subtype: 'return_total', status_money: 'refunded', shipments: [{ type: 'return', destination: { name: 'seller_address', shipping_address: { street_name: 'Rua Secreta' } } }] } }
      if (u.pathname === '/billing/integration/group/ML/order/details') {
        if (limite429) { limite429 = false; const e = new Error('x'); e.response = { status: 400, data: { message: 'Http status error with code 429' } }; throw e }
        const ids = (u.searchParams.get('order_ids') || '').split(',')
        const ch = (id, pedido, data, tipo, sub, desc, valor) => ({ charge_info: { detail_id: id, creation_date_time: data + 'T10:00:00', detail_type: tipo, detail_sub_type: sub, transaction_detail: desc, detail_amount: valor }, sales_info: [{ order_id: pedido, buyer_name: 'COMPRADOR' }] })
        const todas = [
          ch(1, 9001, '2026-12-09', 'CHARGE', 'CV', 'Tarifa de venda', 8.18),
          ch(2, 9001, '2026-12-16', 'CHARGE', 'CXDED', 'Tarifa de devolução por envio externo ou intermunicipal', 12.07),
          ch(3, 9001, '2026-12-17', 'BONUS', 'BXDED', 'Cancelamento da tarifa de devolução por envio externo ou intermunicipal', 5),
          ch(4, 9001, '2026-12-16', 'BONUS', 'BV', 'Cancelamento de tarifa de venda', 8.18)
        ].filter((r) => ids.includes(String(r.sales_info[0].order_id)))
        return { data: { results: todas } }
      }
      const m = u.pathname.match(/^\/orders\/(\d+)$/)
      if (m && pedidos[m[1]]) return { data: pedidos[m[1]] }
      const e = new Error('x'); e.response = { status: 404, data: { message: 'not found' } }; throw e
    }
  }
  return { http, chamadas }
}

async function subir(opBanco = {}) {
  const sb = bancoFalso(opBanco); const ml = mlFalso()
  const esperas = []
  const app = express()
  const r = criarRotasDevolucoesML({ sb, http: ml.http, getToken: async (c) => c.access_token || null, env: {}, log: () => {}, opcoes: { agora: () => AGORA, esperar: async (ms) => { esperas.push(ms) }, pausaMs: 0 } })
  app.use(r.router)
  return new Promise((res) => { const s = app.listen(0, () => res({ url: `http://127.0.0.1:${s.address().port}`, fechar: () => s.close(), sb, ml, esperas, sincronizarTodas: r.sincronizarTodas })) })
}
const U = '/api/financeiro/devolucoes-ml'
const req = (url, caminho, { metodo = 'GET', corpo, tok = 'tok-admin' } = {}) => fetch(url + caminho, { method: metodo, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined }).then(async (r) => ({ status: r.status, j: await r.json() }))
async function sincronizar(s, tok = 'tok-admin') {
  const a = await req(s.url, U + '/sincronizar', { metodo: 'POST', corpo: {}, tok })
  if (a.status !== 202) return a
  for (let i = 0; i < 200; i++) { const r = await req(s.url, U + '/sincronizar', { tok }); if (r.j.situacao !== 'rodando') return r; await new Promise((ok) => setTimeout(ok, 10)) }
  throw new Error('não terminou')
}

test('situação do pedido: reembolso total, cancelado, parcial e normal', () => {
  assert.deepEqual([situacaoPedido({ status: 'paid', payments: [{ status: 'refunded', transaction_amount: 10, transaction_amount_refunded: 10 }] }).anulada], [true])
  assert.equal(situacaoPedido({ status: 'cancelled', payments: [] }).anulada, true)
  const p = situacaoPedido({ status: 'paid', payments: [{ status: 'approved', transaction_amount: 100, total_paid_amount: 100, transaction_amount_refunded: 40 }] })
  assert.equal(p.anulada, false); assert.equal(p.parcial, true); assert.equal(p.valor_reembolsado, 40)
  const n = situacaoPedido({ status: 'paid', payments: [{ status: 'approved', transaction_amount: 50 }] })
  assert.equal(n.anulada, false); assert.equal(n.parcial, false)
})

test('segurança: sem login 401, funcionário 403, dias inválido 400', async () => {
  const s = await subir()
  try {
    assert.equal((await req(s.url, U + '?de=2026-12-01&ate=2026-12-21', { tok: null })).status, 401)
    assert.equal((await req(s.url, U + '/sincronizar', { metodo: 'POST', corpo: {}, tok: 'tok-func' })).status, 403)
    assert.equal((await req(s.url, U + '?de=2026-12-01&ate=2026-12-21', { tok: 'tok-func' })).status, 403)
    assert.equal((await req(s.url, U + '/sincronizar', { metodo: 'POST', corpo: { dias: 500 } })).status, 400)
    assert.equal(s.ml.chamadas.length, 0)
  } finally { s.fechar() }
})

test('sincronizar: 1 linha por pedido, anula reembolso total e cancelamento, parcial não anula', async () => {
  const s = await subir()
  try {
    const r = await sincronizar(s)
    assert.equal(r.j.situacao, 'pronto')
    const c = r.j.contas.find((x) => x.apelido === 'ADAO MATERIAIS')
    assert.equal(r.j.contas.length, 1, 'só a conta ML desta empresa')
    assert.deepEqual({ pedidos: c.pedidos, anuladas: c.anuladas, valor_anulado: c.valor_anulado, parciais: c.parciais, devolucoes: c.devolucoes, cancelamentos: c.cancelamentos },
      { pedidos: 4, anuladas: 2, valor_anulado: 101.09, parciais: 1, devolucoes: 1, cancelamentos: 1 })
    const linhas = s.sb.t.ml_devolucoes
    assert.ok(linhas.every((l) => l.empresa_id === EMP))
    const d1 = linhas.find((l) => l.ml_order_id === '9001')
    assert.equal(d1.tipo, 'devolucao'); assert.equal(d1.anulada, true); assert.equal(d1.dinheiro, 'refunded'); assert.equal(d1.devolucao_destino, 'seller_address')
    assert.equal(d1.reclamacoes.length, 2, 'duas reclamações do mesmo pedido = uma linha')
    assert.equal(d1.aberta_em, '2026-12-14T10:00:00.000-04:00', 'abertura = reclamação mais antiga')
    assert.equal(linhas.find((l) => l.ml_order_id === '9002').anulada, true)
    assert.equal(linhas.find((l) => l.ml_order_id === '9003').anulada, false)
    const p = linhas.find((l) => l.ml_order_id === '9004'); assert.equal(p.parcial, true); assert.equal(p.anulada, false)
    assert.ok(!linhas.some((l) => l.ml_order_id === '777'), 'reclamação de envio (não de pedido) ignorada')
    const tudo = JSON.stringify(linhas) + JSON.stringify(r.j)
    assert.ok(!tudo.includes(TOKEN) && !tudo.includes('COMPRADOR') && !tudo.includes('Rua Secreta'), 'sem token, comprador ou endereço')
    assert.ok(s.ml.chamadas.every((x) => new URL(x.url).hostname === 'api.mercadolibre.com'))
    assert.ok(s.sb.escritas.every((e) => e[0] === 'upsert' && e[1] === 'ml_devolucoes' && e[2].onConflict === 'empresa_id,ml_order_id'), 'só grava em ml_devolucoes')
    // de novo: não duplica
    await sincronizar(s)
    assert.equal(s.sb.t.ml_devolucoes.length, 4)
  } finally { s.fechar() }
})

test('lista por período com resumo e por dia', async () => {
  const s = await subir()
  try {
    await sincronizar(s)
    const r = await req(s.url, U + '?de=2026-12-01&ate=2026-12-21')
    assert.equal(r.status, 200)
    assert.deepEqual(r.j.resumo, { pedidos: 4, devolucoes: 1, cancelamentos: 1, anuladas: 2, valor_anulado: 101.09, parciais: 1, valor_reembolsado_parcial: 40,
      frete_devolucao: 7.07, frete_devolucao_instalado: true, devolucoes_sem_cobrancas_lidas: 0 })
    assert.deepEqual(r.j.por_dia.find((d) => d.dia === '2026-12-14'), { dia: '2026-12-14', pedidos: 1, anuladas: 1, valor_anulado: 71.09, frete_devolucao: 7.07 })
    const it = r.j.itens.find((i) => i.pedido === '9001')
    assert.equal(it.frete_devolucao, 7.07); assert.equal(it.frete_devolucao_cobrado, 12.07); assert.equal(it.frete_devolucao_estornado, 5)
    assert.equal(it.cobrancas.length, 4, 'lista completa das cobranças do pedido para conferência')
    assert.equal((await req(s.url, U + '?de=2026-12-15&ate=2026-12-21')).j.resumo.pedidos, 2)
  } finally { s.fechar() }
})

test('sem o SQL 57: mensagem clara, nada quebra; rotina diária sem efeito', async () => {
  const s = await subir({ semTabela: true })
  try {
    const r = await sincronizar(s)
    assert.equal(r.j.situacao, 'erro'); assert.match(r.j.erro, /SQL 57/)
    const l = await req(s.url, U + '?de=2026-12-01&ate=2026-12-21')
    assert.equal(l.status, 409); assert.match(l.j.error, /SQL 57/)
    assert.deepEqual(await s.sincronizarTodas({}), { semTabela: true })
  } finally { s.fechar() }
})

test('rotina diária: todas as empresas ativas com conta ML, pula empresa bloqueada', async () => {
  const s = await subir()
  try {
    assert.deepEqual(await s.sincronizarTodas({}), { ok: true })
    const empresas = [...new Set(s.sb.t.ml_devolucoes.map((l) => l.empresa_id))].sort()
    assert.deepEqual(empresas, [EMP, OUTRA].sort())
    assert.ok(!s.ml.chamadas.some((x) => x.auth === 'Bearer tok-bloq'), 'empresa bloqueada não consulta o ML')
  } finally { s.fechar() }
})

test('cobranças: extrai de qualquer formato e separa só o frete de devolução (cobrado − estornado)', () => {
  const c = extrairCobrancas({ results: [{ order_id: 77, details: [{ charge_info: { detail_id: 1, creation_date_time: '2026-12-10T08:00:00', detail_type: 'CHARGE', detail_sub_type: 'CXDED', transaction_detail: 'Tarifa de devolução por envio externo ou intermunicipal', detail_amount: 12.07 } },
    { charge_info: { detail_id: 2, creation_date_time: '2026-12-10T08:00:00', detail_type: 'CHARGE', detail_sub_type: 'CXD', transaction_detail: 'Envios no Mercado Livre por sua conta', detail_amount: 16.51 } }] }] })
  assert.deepEqual(c.map((x) => x.pedido), ['77', '77'])
  assert.deepEqual(freteDevolucao(c), { frete_devolucao: 12.07, frete_devolucao_cobrado: 12.07, frete_devolucao_estornado: 0, frete_devolucao_data: '2026-12-10' })
  assert.deepEqual(freteDevolucao([]), { frete_devolucao: 0, frete_devolucao_cobrado: 0, frete_devolucao_estornado: 0, frete_devolucao_data: null })
})

test('frete de devolução: lê as cobranças do pedido devolvido (faturamento com ritmo e espera do limite) e grava', async () => {
  const s = await subir()
  try {
    const r = await sincronizar(s)
    const c = r.j.contas.find((x) => x.apelido === 'ADAO MATERIAIS')
    assert.equal(c.frete_devolucao, 7.07); assert.equal(c.cobrancas_lidas, 1)
    const l = s.sb.t.ml_devolucoes.find((x) => x.ml_order_id === '9001')
    assert.deepEqual([l.frete_devolucao, l.frete_devolucao_cobrado, l.frete_devolucao_estornado, l.frete_devolucao_data], [7.07, 12.07, 5, '2026-12-16'])
    assert.ok(!JSON.stringify(l.cobrancas_ml).includes('COMPRADOR'), 'sem dado do comprador')
    assert.ok(s.esperas.includes(65000), 'limite do faturamento (400 "code 429"): espera 65 s e tenta de novo')
    const fat = s.ml.chamadas.filter((x) => x.url.includes('/billing/'))
    assert.equal(fat.length, 2, 'uma consulta (que levou limite) + a repetição; só o pedido com devolução')
    assert.ok(fat.every((x) => new URL(x.url).searchParams.get('order_ids') === '9001'))
    assert.ok(!('frete_devolucao' in s.sb.t.ml_devolucoes.find((x) => x.ml_order_id === '9002')), 'pedido sem devolução não recebe frete')
  } finally { s.fechar() }
})

test('sem o SQL 58: grava as devoluções sem o frete e avisa', async () => {
  const s = await subir({ semColunas58: true })
  try {
    const r = await sincronizar(s)
    assert.equal(r.j.situacao, 'pronto')
    const c = r.j.contas.find((x) => x.apelido === 'ADAO MATERIAIS')
    assert.equal(c.frete_devolucao, null)
    assert.ok(c.avisos.some((a) => /SQL 58/.test(a)))
    assert.equal(s.sb.t.ml_devolucoes.filter((l) => l.empresa_id === EMP).length, 4, 'as 4 devoluções foram gravadas mesmo assim')
    assert.ok(!('frete_devolucao' in s.sb.t.ml_devolucoes.find((x) => x.ml_order_id === '9001')))
  } finally { s.fechar() }
})
