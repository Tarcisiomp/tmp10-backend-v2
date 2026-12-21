// Cobranças do Mercado Livre — Etapa A (diagnóstico SÓ LEITURA). Mercado Livre e Supabase SIMULADOS (nada sai da máquina).
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { criarRotasCobrancasML, chavesDeMes, registroSeguro } = require('../src/financeiro/cobrancasML')

const EMP = 'e1000000-0000-4000-8000-000000000001', OUTRA = 'e2000000-0000-4000-8000-000000000002'
const CONTA = 'c1000000-0000-4000-8000-000000000001', CONTA_OUTRA = 'c2000000-0000-4000-8000-000000000002'
const TOKEN_SECRETO = 'APP_USR-segredo-que-nunca-pode-aparecer'

function bancoFalso() {
  const escritas = []
  const t = {
    users: [
      { id: 'u1', role: 'admin', active: true, empresa_id: EMP, is_vendedor_externo: false, auth_id: 'a-admin' },
      { id: 'u2', role: 'funcionario', active: true, empresa_id: EMP, is_vendedor_externo: false, auth_id: 'a-func' }
    ],
    empresas: [{ id: EMP, status: 'ativo' }, { id: OUTRA, status: 'ativo' }],
    ml_accounts: [
      { id: CONTA, empresa_id: EMP, nickname: 'ADAO MATERIAIS', platform: 'mercadolivre', active: true, ml_user_id: 111, access_token: TOKEN_SECRETO },
      { id: 'c-shopee', empresa_id: EMP, nickname: 'Loja Shopee', platform: 'shopee', active: true },
      { id: CONTA_OUTRA, empresa_id: OUTRA, nickname: 'DE OUTRA EMPRESA', platform: 'mercadolivre', active: true }
    ],
    ml_orders: [
      { empresa_id: EMP, ml_order_id: '9001', status: 'embalado', total_amount: 120, created_at_ml: '2026-12-03T10:00:00Z' },
      { empresa_id: EMP, ml_order_id: '9002', status: 'cancelado', total_amount: 80, created_at_ml: '2026-12-04T10:00:00Z' }
    ]
  }
  const sb = {
    escritas,
    auth: { getUser: async (tok) => ({ data: { user: tok === 'tok-admin' ? { id: 'a-admin' } : tok === 'tok-func' ? { id: 'a-func' } : null }, error: null }) },
    from(nome) {
      const f = []
      const q = {
        select() { return q }, eq(c, v) { f.push((r) => r[c] === v); return q }, in(c, v) { f.push((r) => v.includes(r[c])); return q },
        insert(x) { escritas.push(['insert', nome, x]); return q }, update(x) { escritas.push(['update', nome, x]); return q }, upsert(x) { escritas.push(['upsert', nome, x]); return q }, delete() { escritas.push(['delete', nome]); return q },
        maybeSingle() { return Promise.resolve({ data: (t[nome] || []).filter((r) => f.every((fn) => fn(r)))[0] || null, error: null }) },
        then(ok, er) { return Promise.resolve({ data: (t[nome] || []).filter((r) => f.every((fn) => fn(r))), error: null }).then(ok, er) }
      }
      return q
    }
  }
  return sb
}

// Mercado Livre simulado: 2 páginas de BILL (from_id), CREDIT_NOTE, um período que dá erro, reclamações
function mlFalso({ falharPeriodos = false } = {}) {
  const chamadas = []
  const reg = (id, data, tipo, sub, desc, valor, pedido) => ({ charge_info: { detail_id: id, creation_date_time: data + 'T10:00:00', detail_type: tipo, detail_sub_type: sub, transaction_detail: desc, detail_amount: valor }, sales_info: [{ order_id: pedido, payer_nickname: 'COMPRADOR', buyer_name: 'Fulano de Tal' }], shipping_info: { receiver_address: 'Rua X, 123' } })
  const pag1 = Array.from({ length: 1000 }, (_, i) => reg(1000 + i, '2026-12-0' + (1 + (i % 9)), 'CHARGE', 'CV', 'Tarifa de venda', 5, '9001'))
  const pag2 = [reg(5000, '2026-12-05', 'CHARGE', 'CXD', 'Envio da devolução', 18.5, '9001'), reg(5001, '2026-11-28', 'CHARGE', 'CV', 'Tarifa de venda', 7, '8000'), reg(1000, '2026-12-01', 'CHARGE', 'CV', 'Tarifa de venda', 5, '9001')]
  const cn = [reg(7000, '2026-12-06', 'BONUS', 'BV', 'Bonificação tarifa de venda', -5, '9001')]
  const http = {
    async get(url, { headers }) {
      chamadas.push({ url, auth: headers.Authorization })
      const u = new URL(url)
      if (u.pathname === '/billing/integration/monthly/periods') {
        if (falharPeriodos) { const e = new Error('x'); e.response = { status: 403, data: { message: 'forbidden', error: 'forbidden' } }; throw e }
        return { data: { results: [{ key: '2026-12-01', period: { date_from: '2026-12-01', date_to: '2026-12-31' }, period_status: 'OPEN', amount: 100 }] } }
      }
      const m = u.pathname.match(/^\/billing\/integration\/periods\/key\/([\d-]+)\/group\/ML\/details$/)
      if (m) {
        if (m[1] !== '2026-12-01') { const e = new Error('x'); e.response = { status: 404, data: { message: 'period not found' } }; throw e }
        const doc = u.searchParams.get('document_type'), from = Number(u.searchParams.get('from_id'))
        if (doc === 'CREDIT_NOTE') return { data: { results: cn } }
        return { data: { results: from === 0 ? pag1 : from === 1999 ? pag2 : [] } }
      }
      if (u.pathname === '/post-purchase/v1/claims/search') {
        return { data: { paging: { total: 3 }, data: [
          { id: 1, type: 'mediations', stage: 'claim', status: 'closed', resource: 'order', resource_id: 9001, related_entities: ['return'], reason_id: 'PDD1', players: [{ user_id: 5 }] },
          { id: 2, type: 'mediations', stage: 'claim', status: 'opened', resource: 'order', resource_id: 9002, related_entities: ['return'] },
          { id: 3, type: 'mediations', stage: 'claim', status: 'opened', resource: 'order', resource_id: 9003, related_entities: [] }
        ] } }
      }
      throw Object.assign(new Error('rota inesperada ' + url), { response: { status: 404, data: {} } })
    }
  }
  return { http, chamadas }
}

async function subir(opcoes = {}) {
  const sb = bancoFalso(); const ml = mlFalso(opcoes)
  const app = express()
  app.use(criarRotasCobrancasML({ sb, http: ml.http, getToken: async (conta) => conta.access_token || null, env: {}, log: () => {}, esperar: async () => {}, pausaMs: 0 }))
  return new Promise((res) => { const s = app.listen(0, () => res({ url: `http://127.0.0.1:${s.address().port}`, fechar: () => s.close(), sb, ml })) })
}
const get = (url, q, tok = 'tok-admin') => fetch(url + '/api/financeiro/cobrancas-ml/diagnostico?' + q, { headers: tok ? { authorization: 'Bearer ' + tok } : {} }).then(async (r) => ({ status: r.status, j: await r.json(), texto: '' }))

test('chaves de período: meses do intervalo + o mês seguinte', () => {
  assert.deepEqual(chavesDeMes('2026-12-01', '2026-12-20'), ['2026-12-01', '2027-01-01'])
  assert.deepEqual(chavesDeMes('2026-11-15', '2026-12-20'), ['2026-11-01', '2026-12-01', '2027-01-01'])
})

test('registro seguro: sem nome, apelido ou endereço do comprador', () => {
  const r = registroSeguro({ charge_info: { detail_id: 1, creation_date_time: '2026-12-05T10:00:00', detail_amount: 3 }, sales_info: [{ order_id: 9, buyer_name: 'Fulano', payer_nickname: 'X' }], shipping_info: { receiver_address: 'Rua' } })
  assert.equal(r.pedido, '9'); assert.equal(r.data, '2026-12-05')
  assert.ok(!JSON.stringify(r).includes('Fulano') && !JSON.stringify(r).includes('Rua'))
})

test('segurança: sem login 401, funcionário 403, datas inválidas 400, conta de outra empresa 404', async () => {
  const s = await subir()
  try {
    assert.equal((await get(s.url, 'de=2026-12-01&ate=2026-12-20', null)).status, 401)
    assert.equal((await get(s.url, 'de=2026-12-01&ate=2026-12-20', 'tok-func')).status, 403)
    assert.equal((await get(s.url, 'de=2026-12-20&ate=2026-12-01')).status, 400)
    assert.equal((await get(s.url, 'de=2026-10-01&ate=2026-12-20')).status, 400, 'mais de 62 dias')
    assert.equal((await get(s.url, `de=2026-12-01&ate=2026-12-20&conta=${CONTA_OUTRA}`)).status, 404)
    assert.equal(s.ml.chamadas.length, 0, 'nenhuma chamada ao ML nas recusas')
  } finally { s.fechar() }
})

test('diagnóstico: pagina por from_id, tira repetidos e fora do período, separa tipos, confere devoluções', async () => {
  const s = await subir()
  try {
    const { status, j } = await get(s.url, 'de=2026-12-01&ate=2026-12-20')
    assert.equal(status, 200); assert.equal(j.somente_leitura, true)
    assert.equal(j.contas.length, 1, 'só a conta ML desta empresa (Shopee e outra empresa fora)')
    const c = j.contas[0]
    assert.equal(c.apelido, 'ADAO MATERIAIS')
    assert.deepEqual(c.chaves_consultadas, ['2026-12-01', '2027-01-01'])
    assert.equal(c.registros_no_periodo, 1000 + 1 + 1, '1000 da pág. 1 + devolução + bonificação (repetido e de novembro fora)')
    const dev = c.tipos.find((t) => t.descricao === 'Envio da devolução')
    assert.equal(dev.total, 18.5); assert.equal(dev.suspeita_devolucao, true); assert.deepEqual(dev.por_dia, { '2026-12-05': 18.5 })
    const tarifa = c.tipos.find((t) => t.descricao === 'Tarifa de venda')
    assert.equal(tarifa.total, 5000); assert.equal(tarifa.suspeita_devolucao, false)
    assert.equal(c.tipos.find((t) => t.documento === 'CREDIT_NOTE').total, -5)
    assert.ok(c.avisos.some((a) => a.etapa.startsWith('detalhes 2027-01-01') && a.status === 404), 'período futuro vira aviso, não erro')
    assert.equal(c.reclamacoes.total, 3)
    assert.deepEqual(c.devolucoes_x_faturamento, { pedidos_com_devolucao: 2, encontrados_no_tmp10: 2, ainda_contam_como_venda: 1, valor_que_ainda_conta: 120,
      exemplos: [{ pedido: '9001', status_tmp10: 'embalado', valor: 120, data: '2026-12-03' }] })
    const txt = JSON.stringify(j)
    assert.ok(!txt.includes(TOKEN_SECRETO), 'token nunca na resposta'); assert.ok(!txt.includes('Fulano') && !txt.includes('COMPRADOR') && !txt.includes('Rua X'), 'sem dados do comprador')
    assert.ok(s.ml.chamadas.every((x) => x.auth === 'Bearer ' + TOKEN_SECRETO && new URL(x.url).hostname === 'api.mercadolibre.com'), 'só a API oficial, com o token da conta')
    assert.ok(s.ml.chamadas.some((x) => x.url.includes('from_id=1999')), 'segunda página pelo último detail_id')
    assert.deepEqual(s.sb.escritas, [], 'SÓ LEITURA: nada gravado no banco')
  } finally { s.fechar() }
})

test('erro de permissão do ML vira aviso legível (não derruba o diagnóstico)', async () => {
  const s = await subir({ falharPeriodos: true })
  try {
    const { status, j } = await get(s.url, 'de=2026-12-01&ate=2026-12-20')
    assert.equal(status, 200)
    const av = j.contas[0].avisos.find((a) => a.etapa === 'periodos')
    assert.equal(av.status, 403); assert.equal(av.codigo, 'forbidden')
    assert.equal(j.contas[0].registros_no_periodo, 1002, 'segue pelos meses do intervalo')
  } finally { s.fechar() }
})
