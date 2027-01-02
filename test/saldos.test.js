// CAIXA DAS LOJAS — teste de leitura de saldos. Mercado Pago, Shopee e banco SIMULADOS (nada sai da máquina).
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { criarRotasSaldos } = require('../src/financeiro/saldos')
const EMP = 'e1', TOKEN = 'APP_USR-segredo-123', AGORA = Date.parse('2027-01-02T12:00:00Z')

function monta({ negar = false, env = {}, statusEmpresa = 'ativo' } = {}) {
  const t = { users: [{ id: 'u1', role: 'admin', active: true, empresa_id: EMP, is_vendedor_externo: false, auth_id: 'adm' }, { id: 'u2', role: 'employee', active: true, empresa_id: EMP, is_vendedor_externo: false, auth_id: 'fun' }], empresas: [{ id: EMP, status: statusEmpresa }],
    ml_accounts: [{ id: 'c1', empresa_id: EMP, nickname: 'ADAO', platform: 'mercadolivre', active: true, ml_user_id: 7 }, { id: 'c2', empresa_id: EMP, nickname: 'LOJA S', platform: 'shopee', active: true, ml_user_id: 9 }, { id: 'c3', empresa_id: 'e2', nickname: 'DE OUTRA', platform: 'mercadolivre', active: true, ml_user_id: 8 }] }
  const chamadas = [], posts = []
  const sb = { auth: { getUser: async (k) => ({ data: { user: k === 'adm' || k === 'fun' ? { id: k } : null }, error: null }) }, from: (n) => { const f = []; const q = { select: () => q, eq: (c, v) => { f.push((r) => r[c] === v); return q }, maybeSingle: async () => ({ data: (t[n] || []).filter((r) => f.every((g) => g(r)))[0] || null, error: null }), then: (a, b) => Promise.resolve({ data: (t[n] || []).filter((r) => f.every((g) => g(r))), error: null }).then(a, b) }; for (const m of ['insert', 'update', 'upsert', 'delete']) q[m] = () => { throw new Error('não pode gravar') }; return q } }
  const http = { get: async (u) => { chamadas.push(u); if (/balance/.test(u) && negar) throw { response: { status: 403, data: { message: 'token ' + TOKEN + ' sem permissão' } } }
    if (/balance/.test(u)) return { data: { available_balance: 1500.456, unavailable_balance: 300, total_amount: 1800.456 } }
    if (/payments\/search/.test(u)) return { data: { paging: { total: 1 }, results: [{ id: 5, order: { id: 77 }, transaction_amount: 100, transaction_details: { net_received_amount: 72.5 }, money_release_date: '2027-01-01', collector_id: 7, payer: { email: 'comprador@x.com', first_name: 'Fulano' } }] } }
    if (/list$/.test(u)) return { data: [] }; return { data: { columns: [1, 2] } } }, post: async (u) => { posts.push(u); return { data: { id: 1, status: 'pending' } } } }
  const shopee = { chamar: async (c, m, p) => { chamadas.push(m + p); return /wallet/.test(p) ? { response: { transaction_list: [{ create_time: 10, current_balance: 5, amount: 5 }, { create_time: 20, current_balance: 880.1, amount: 75, transaction_type: 'ESCROW_VERIFIED_ADD', order_sn: 'X', buyer_name: 'Fulano' }] } } : { error: 'error_permission', message: 'sem acesso' } } }
  const app = express(); app.use(criarRotasSaldos({ sb, http, getToken: async () => TOKEN, shopee, env, log: () => {}, agora: () => AGORA }))
  const pedir = (quem, corpo = {}) => new Promise((ok) => { const s = app.listen(0, async () => { const r = await fetch(`http://127.0.0.1:${s.address().port}/api/financeiro/saldos/teste`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(quem ? { Authorization: 'Bearer ' + quem } : {}) }, body: JSON.stringify(corpo) }); const txt = await r.text(); s.close(); ok({ status: r.status, txt, json: JSON.parse(txt) }) }) })
  return { pedir, chamadas, posts }
}
test('lê as contas da empresa, sem gravar, sem token e sem dado de comprador', async () => {
  const m = monta(), r = await m.pedir('adm'); assert.equal(r.status, 200); assert.deepEqual(r.json.contas.map((c) => c.conta), ['ADAO', 'LOJA S'])
  const [a, s] = r.json.contas; assert.equal(a.saldo_ml.disponivel, 1500.46); assert.equal(a.liberados_7_dias.soma_liquida, 72.5); assert.equal(a.liberados_7_dias.exemplos[0].pedido, '77')
  assert.equal(s.carteira.saldo, 880.1); assert.equal(s.liberados_14_dias.ok, false); assert.match(s.liberados_14_dias.motivo, /error_permission/)
  assert.equal(m.posts.length, 0); assert.doesNotMatch(r.txt, /segredo|comprador|Fulano/)
})
test('conta que não libera o saldo aparece com o motivo, sem vazar o token, e as outras seguem', async () => {
  const r = await monta({ negar: true }).pedir('adm'), a = r.json.contas[0]; assert.equal(a.saldo_ml.ok, false); assert.equal(a.saldo_ml.status, 403); assert.doesNotMatch(r.txt, /segredo/); assert.equal(a.liberados_7_dias.ok, true); assert.equal(r.json.contas[1].carteira.saldo, 880.1)
})
test('o relatório só é pedido quando mandam', async () => { const m = monta(); await m.pedir('adm', { gerar_relatorio: true }); assert.deepEqual(m.posts, ['https://api.mercadopago.com/v1/account/release_report']) })
test('sem sessão, funcionário, empresa suspensa ou desligado: não lê nada', async () => {
  for (const [cfg, quem, st] of [[{}, null, 401], [{}, 'fun', 403], [{ statusEmpresa: 'bloqueado' }, 'adm', 403], [{ env: { CAIXA_LOJAS_HABILITADO: '0' } }, 'adm', 503]]) { const m = monta(cfg), r = await m.pedir(quem); assert.equal(r.status, st); assert.equal(m.chamadas.length, 0) }
})
