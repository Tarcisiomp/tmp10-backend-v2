// ETAPA 0 — FALHA FECHADA no servidor inteiro: TOKENS_MODO=cofre com TOKENS_CHAVE inválida.
// Nenhuma chamada usa token (nem o que estiver na tabela), conexões novas são recusadas, o status mostra o motivo.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { registro, envTeste, chamar, TOKEN_ADMIN } = require('./helpers')
envTeste({ TOKENS_MODO: 'cofre', TOKENS_CHAVE: 'chave-curta-invalida', ESTOQUE_ENVIO_HABILITADO: '0' })
const app = require('../server')
const { criarTicket, segredoOAuth } = require('../src/seguranca/legado')
after(() => setTimeout(() => process.exit(0), 50))
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

registro.db = {
  ml_accounts: [{ id: 'c1', nickname: 'ADAO', platform: 'mercadolivre', ml_user_id: '111', active: true, empresa_id: 'e1', access_token: 'AT-TABELA', refresh_token: 'RT-TABELA', expires_at: new Date(Date.now() + 3600e3).toISOString() }],
  ml_account_tokens: [], ml_orders: []
}

test('log de inicialização avisa CRÍTICO e o modo fica bloqueado', () => {
  assert.ok(registro.logs.some((l) => /CRÍTICO/.test(l) && /TOKENS_CHAVE ausente ou inválida/.test(l)))
  assert.ok(registro.logs.some((l) => /modo: cofre · ❌ BLOQUEADO/.test(l)))
})

test('webhook do ML NÃO usa o token da tabela (falha fechada)', async () => {
  const chamadas = []
  registro.axiosGet = async (url, op) => { chamadas.push(op && op.headers && op.headers.Authorization); return { data: {} } }
  await chamar(app, 'POST', '/ml/notifications', { body: { topic: 'shipments', resource: '/shipments/1', user_id: 111 } })
  await espera(150)
  assert.ok(!chamadas.includes('Bearer AT-TABELA'))
})

test('conexão nova (OAuth ML e Shopee) é recusada antes de trocar o código', async () => {
  let trocou = false
  registro.axiosPost = async () => { trocou = true; return { data: {} } }
  const s = segredoOAuth()
  const r1 = await chamar(app, 'GET', `/ml/callback?code=x&state=${encodeURIComponent(criarTicket({ p: 'ml', accountId: 'c1', empresaId: 'e1', u: 'u' }, s))}`)
  assert.match(r1.location || '', /ml_error=true/)
  const r2 = await chamar(app, 'GET', `/shopee/callback?code=x&shop_id=1&t=${encodeURIComponent(criarTicket({ p: 'shopee', accountId: 'c1', empresaId: 'e1', u: 'u' }, s))}`)
  assert.match(r2.location || '', /shopee_error=/)
  assert.equal(trocou, false, 'o código de autorização não foi gasto')
})

test('status mostra o bloqueio e o motivo (sem token)', async () => {
  const r = await chamar(app, 'GET', '/api/seguranca/tokens/status', { headers: { 'x-admin-token': TOKEN_ADMIN } })
  const j = JSON.parse(r.texto)
  assert.equal(j.bloqueado, true); assert.match(j.erro_config, /TOKENS_CHAVE/)
  assert.doesNotMatch(r.texto, /AT-TABELA|RT-TABELA/)
})
