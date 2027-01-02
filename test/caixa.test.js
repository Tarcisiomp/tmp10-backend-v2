// CAIXA DAS LOJAS — Mercado Pago, Shopee e banco SIMULADOS (nada sai da máquina).
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { criarRotasCaixa, valorDoPagamento } = require('../src/financeiro/caixa')
const b = require('../src/financeiro/boleto')
const EMP = '11111111-1111-4111-8111-111111111111', C1 = '21111111-1111-4111-8111-111111111111', C2 = '31111111-1111-4111-8111-111111111111', OP = '51111111-1111-4111-8111-111111111111', DESDE = '2027-01-02T02:00:00Z'
const seg = (s) => Date.parse(s) / 1000
function boleto(valor, venc, livre, banco = '341') { const f = Math.round((Date.parse(venc) - Date.UTC(2025, 1, 22)) / 864e5) + 1000, s = banco + '9' + String(f).padStart(4, '0') + String(Math.round(valor * 100)).padStart(10, '0') + livre; return s.slice(0, 4) + b.mod11Banco(s) + s.slice(4) }
const pag = (o) => ({ id: 1, collector_id: 7, operation_type: 'regular_payment', status: 'approved', transaction_amount: 78.99, transaction_amount_refunded: 0, transaction_details: { net_received_amount: 57.71 }, money_release_date: '2027-01-03T10:00:00.000-04:00', money_release_status: 'released', date_last_updated: '2027-01-03T10:00:00.000-04:00', order: { id: 900 }, payer: { email: 'comprador@x.com' }, ...o })

function monta({ ligado = true, pagamentos = [], carteira = [], cargo = 'Financeiro', mlFalha = false } = {}) {
  const t = { empresas: [{ id: EMP, status: 'ativo', cnpj: '11.222.333/0001-81' }], ml_accounts: [{ id: C1, empresa_id: EMP, nickname: 'ADAO', platform: 'mercadolivre', active: true, ml_user_id: 7 }, { id: C2, empresa_id: EMP, nickname: 'LOJA S', platform: 'shopee', active: true, ml_user_id: 9 }],
    users: [{ id: 'u1', name: 'Tarcisio', role: 'admin', active: true, empresa_id: EMP, auth_id: 'adm' }, { id: 'u2', name: 'Fin', role: 'employee', cargo, active: true, empresa_id: EMP, auth_id: 'fin' }, { id: 'u3', role: 'employee', cargo: 'Separador', active: true, empresa_id: EMP, auth_id: 'sep' }],
    caixa_lojas: ligado ? [{ empresa_id: EMP, desde: DESDE }] : [], caixa_lojas_contas: ligado ? [{ empresa_id: EMP, conta_id: C1, nome: 'ADAO', plataforma: 'mercadolivre', lido_em: null }, { empresa_id: EMP, conta_id: C2, nome: 'LOJA S', plataforma: 'shopee', lido_em: null }] : [], caixa_lojas_movimentos: [], fin_contas_pagar: [], fin_fornecedores: [], fin_compras: [], fin_documentos: [] }
  const rpcs = [], consultas = [], relogio = { t: Date.parse('2027-01-04T15:00:00Z') }; let seq = 0
  const sb = { auth: { getUser: async (k) => ({ data: { user: t.users.some((u) => u.auth_id === k) ? { id: k } : null }, error: null }) }, rpc: async (n, p) => { rpcs.push([n, p]); return { data: n === 'caixa_lojas_resumo' ? { saldo: 100, tinha: 50, entrou: 60, saiu: 10, contas: {}, motivos: [] } : 'id', error: null } },
    storage: { from: () => ({ createSignedUrl: async (a) => ({ data: { signedUrl: 'https://x/' + a }, error: null }) }) },
    from: (n) => { const f = []; let up = null, lim = 1e9; const linhas = () => t[n].filter((r) => f.every((g) => g(r))).slice(0, lim); const q = { select: () => q, order: () => q, limit: (v) => { lim = v; return q }, eq: (c, v) => { f.push((r) => r[c] === v); return q }, in: (c, v) => { f.push((r) => v.includes(r[c])); return q }, gte: (c, v) => { f.push((r) => r[c] >= v); return q }, lt: (c, v) => { f.push((r) => r[c] < v); return q }, like: (c, v) => { f.push((r) => String(r[c] || '').startsWith(v.replace('%', ''))); return q }, ilike: (c, v) => { f.push((r) => r[c].toLowerCase() === v.toLowerCase()); return q },
      insert: (x) => { const l = { id: 'n' + ++seq, created_at: '2027-01-04T00:00:00Z', ...x }; t[n].push(l); f.push((r) => r === l); return q }, upsert: (l) => { for (const x of l) if (!t[n].some((r) => r.chave === x.chave)) t[n].push({ ...x }); return q }, update: (x) => { up = x; return q }, maybeSingle: async () => ({ data: linhas()[0] || null, error: null }), then: (a, z) => { const l = linhas(); if (up) l.forEach((r) => Object.assign(r, up)); return Promise.resolve({ data: l, error: null }).then(a, z) } }; return q } }
  const http = { get: async (u) => { consultas.push(u); if (/brasilapi/.test(u)) return { data: { razao_social: 'COFEMA LTDA' } }; if (mlFalha) throw { response: { status: 500 } }; const p = new URL(u).searchParams, c = p.get('range'), de = Date.parse(p.get('begin_date')), ate = Date.parse(p.get('end_date')); return { data: { results: pagamentos.filter((x) => { const q = Date.parse(x[c]); return q >= de && q <= ate }).slice(+p.get('offset'), +p.get('offset') + 50) } } } }
  const shopee = { chamar: async (c, m, p, { params }) => ({ response: { more: false, transaction_list: carteira.filter((x) => x.create_time >= params.create_time_from && x.create_time <= params.create_time_to) } }) }
  const rt = criarRotasCaixa({ sb, http, getToken: async () => 'APP_USR-segredo', shopee, env: {}, log: () => {}, agora: () => relogio.t }), app = express(); app.use(rt.router)
  const pedir = (quem, metodo, caminho = '', corpo) => new Promise((ok) => { const s = app.listen(0, async () => { const r = await fetch(`http://127.0.0.1:${s.address().port}/api/financeiro/caixa${caminho}`, { method: metodo, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + quem }, body: corpo ? JSON.stringify(corpo) : undefined }); const txt = await r.text(); s.close(); ok({ status: r.status, txt, ...JSON.parse(txt) }) }) })
  return { t, rpcs, consultas, relogio, pedir }
}
const soma = (m) => Math.round(m.t.caixa_lojas_movimentos.reduce((s, x) => s + x.valor, 0) * 100) / 100

test('Mercado Livre: entra o líquido do que foi liberado depois de ligar; repetir não duplica; o resto fica a liberar', async () => {
  const m = monta({ pagamentos: [pag(), pag({ id: 2, money_release_date: '2027-01-01T10:00:00Z' }), pag({ id: 3, money_release_date: '2027-01-20T10:00:00Z', money_release_status: 'pending' }), pag({ id: 4, collector_id: 99 }), pag({ id: 5, operation_type: 'account_fund', transaction_details: { net_received_amount: 5000 } }), pag({ id: 6, status: 'refunded', transaction_amount_refunded: 78.99 })] })
  const r = await m.pedir('adm', 'POST', '/atualizar', {}); assert.equal(r.contas[0].erro, null); assert.deepEqual(m.t.caixa_lojas_movimentos.map((x) => [x.chave, x.valor]), [['ml:1', 57.71]])
  await m.pedir('adm', 'POST', '/atualizar', {}); assert.equal(soma(m), 57.71); assert.equal(m.t.caixa_lojas_contas[0].a_liberar, 57.71); assert.doesNotMatch(r.txt, /segredo|comprador/)
})
test('devolução depois de ter entrado tira só a diferença, uma vez', async () => {
  const p = pag(), m = monta({ pagamentos: [p] }); await m.pedir('adm', 'POST', '/atualizar', {})
  Object.assign(p, { status: 'refunded', transaction_amount_refunded: 78.99, date_last_updated: '2027-01-04T14:00:00Z' }); await m.pedir('adm', 'POST', '/atualizar', {}); await m.pedir('adm', 'POST', '/atualizar', {})
  assert.deepEqual(m.t.caixa_lojas_movimentos.map((x) => x.valor), [57.71, -57.71])
})
test('Shopee: soma a carteira, tira os descontos e ignora saque e movimento de antes de ligar', async () => {
  const w = (h, v, tipo, o = {}) => ({ create_time: seg(h), amount: v, transaction_type: tipo, status: 'COMPLETED', current_balance: 1, ...o })
  const m = monta({ carteira: [w('2027-01-03T10:00:00Z', 87.67, 'FAST_ESCROW_DISBURSE'), w('2027-01-03T11:00:00Z', -5.92, 'FAST_ESCROW_DEDUCT'), w('2027-01-03T12:00:00Z', -80, 'WITHDRAWAL_CREATED'), w('2027-01-01T10:00:00Z', 50, 'FAST_ESCROW_DISBURSE'), w('2027-01-03T13:00:00Z', 9, 'FAST_ESCROW_DISBURSE', { status: 'PENDING' })] })
  await m.pedir('adm', 'POST', '/atualizar', {}); await m.pedir('adm', 'POST', '/atualizar', {}); assert.equal(soma(m), 81.75)
})
test('leitura que falha não perde nada: a próxima volta ao mesmo ponto', async () => {
  const m = monta({ mlFalha: true }); const r = await m.pedir('adm', 'POST', '/atualizar', {}); assert.match(r.contas[0].erro, /500/); assert.equal(m.t.caixa_lojas_contas[0].lido_em, null); assert.ok(m.t.caixa_lojas_contas[1].lido_em)
})
test('valor do pagamento: devolução parcial e de outra pessoa', () => { assert.equal(valorDoPagamento(pag({ transaction_amount_refunded: 20 }), 7), 37.71); assert.equal(valorDoPagamento(pag({ collector_id: undefined, collector: { id: 8 } }), 7), null); assert.equal(valorDoPagamento(pag({ status: 'pending' }), 7), null) })
test('ligar: só administrador, com saldo conferido; a Shopee é lida na hora', async () => {
  const m = monta({ ligado: false, carteira: [{ create_time: seg('2027-01-04T12:00:00Z'), amount: 1, current_balance: 230.13 }] }), g = await m.pedir('adm', 'GET'); assert.equal(g.ligado, false); assert.deepEqual(g.contas.map((c) => c.saldo), [null, 230.13])
  const s = [{ conta_id: C1, valor: 53.23 }, { conta_id: C2, valor: 1 }]; assert.equal((await m.pedir('fin', 'POST', '/ligar', { saldos: s })).status, 403); assert.equal((await m.pedir('adm', 'POST', '/ligar', { saldos: [{ conta_id: C1, valor: '' }] })).status, 400)
  await m.pedir('adm', 'POST', '/ligar', { saldos: s }); assert.deepEqual(m.rpcs[0][1].p_saldos.map((x) => x.valor), [53.23, 230.13]); assert.equal((await monta().pedir('adm', 'POST', '/ligar', { saldos: s })).status, 409)
})
test('quem usa: administrador e cargo Financeiro; separador e sem sessão não', async () => {
  for (const [q, st] of [['adm', 200], ['fin', 200], ['sep', 403], ['ninguem', 401]]) assert.equal((await monta().pedir(q, 'GET')).status, st)
})
test('saída: exige valor, motivo, o que pagou e dia válido', async () => {
  const ok = { valor: 200, motivo: 'Combustível', descricao: 'Gasolina', dia: '2027-01-04', id_operacao: OP }, m = monta()
  for (const [o, e] of [[{ valor: 0 }, /valor/], [{ motivo: 'X' }, /para onde/], [{ descricao: ' ' }, /foi pago/], [{ dia: '2027-01-05' }, /depois de hoje/], [{ dia: '2026-12-30' }, /antes de o caixa/], [{ comprovante: 'outra/a.jpg' }, /fora da pasta/], [{ id_operacao: '' }, /identifica/]]) assert.match((await m.pedir('fin', 'POST', '/saida', { ...ok, ...o })).error, e)
  assert.equal(m.rpcs.length, 0); assert.equal((await m.pedir('fin', 'POST', '/saida', ok)).status, 200); assert.equal(m.rpcs[0][1].p.usuario_nome, 'Fin')
})
test('boleto: lê valor e vencimento, reconhece a empresa no próximo e barra repetido', async () => {
  const L = '1750012345670567890123000', A = boleto(427, '2027-01-18', L), B = boleto(510.5, '2027-02-18', L.slice(0, 3) + '77' + L.slice(5)), X = boleto(90, '2027-02-20', '9998887776665554443332221'), m = monta()
  const a = await m.pedir('adm', 'POST', '/boleto/ler', { codigos: [A], texto: 'Pagador 11.222.333/0001-81 Beneficiário 11.444.777/0001-61' }); assert.deepEqual([a.valor, a.vencimento, a.empresa.nome, a.empresa.cnpj], [427, '2027-01-18', 'COFEMA LTDA', '11.444.777/0001-61'])
  const s = await m.pedir('adm', 'POST', '/boleto', { codigo: A, valor: '427,00', vencimento: '18/01/2027', empresa: 'COFEMA', cnpj: '11.444.777/0001-61', arquivo: EMP + '/a.jpg', nota: { arquivo: EMP + '/n.jpg', numero: '55', valor: '427,00' } }); assert.equal(s.status, 200)
  assert.equal(m.t.fin_contas_pagar[0].vencimento, '2027-01-18'); assert.deepEqual(m.t.fin_documentos.map((d) => d.tipo), ['nota_fiscal', 'boleto'])
  assert.equal((await m.pedir('adm', 'POST', '/boleto/ler', { codigos: [B] })).empresa.nome, 'COFEMA'); assert.equal((await m.pedir('adm', 'POST', '/boleto/ler', { codigos: [X] })).empresa, null)
  assert.equal((await m.pedir('adm', 'POST', '/boleto/ler', { codigos: [A] })).repetido.fornecedor, 'COFEMA'); assert.equal((await m.pedir('adm', 'POST', '/boleto', { codigo: A, valor: 427, vencimento: '2027-01-18', empresa: 'COFEMA' })).status, 409)
  assert.equal((await m.pedir('adm', 'POST', '/boleto/ler', { codigos: ['123'], texto: '' })).lido, false)
  const g = await m.pedir('adm', 'GET'); assert.equal(g.boletos.length, 1); assert.equal(g.notas[0].numero, '55')
})
