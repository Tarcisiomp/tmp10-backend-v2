// ETAPA 0.10 — servidor INTEIRO no estado ATUAL de produção (TOKENS_MODO não definido = legado, sem TOKENS_CONTAS_COFRE).
// Prova que a Etapa 0.10, publicada assim, NÃO muda nada: webhook e renovação usam a tabela, o cofre não é tocado e a
// rota de migração recusa sem gravar no cofre nem nas contas.
const { test, beforeEach, after } = require('node:test')
const assert = require('node:assert/strict')
const { registro, envTeste, chamar, TOKEN_ADMIN } = require('./helpers')
delete process.env.TOKENS_MODO; delete process.env.TOKENS_CHAVE; delete process.env.TOKENS_CONTAS_COFRE
envTeste({ ESTOQUE_ENVIO_HABILITADO: '0' })
const app = require('../server')
after(() => setTimeout(() => process.exit(0), 50))
const espera = (ms) => new Promise((r) => setTimeout(r, ms))
const ADM = { 'x-admin-token': TOKEN_ADMIN }

beforeEach(() => {
  registro.ops = []; registro.axiosGet = null; registro.axiosPost = null; registro.falhas = {}
  registro.db = {
    ml_accounts: [
      { id: 'c1', nickname: 'ADAO MATERIAIS', platform: 'mercadolivre', ml_user_id: '111', active: true, empresa_id: 'e1', access_token: 'AT-1', refresh_token: 'RT-1', expires_at: new Date(Date.now() - 60e3).toISOString() },
      { id: 'cT', nickname: 'TARCISIOMORAISPEREIRA', platform: 'mercadolivre', ml_user_id: '999', active: true, empresa_id: 'e2', access_token: 'AT-T', refresh_token: 'RT-T', expires_at: new Date(Date.now() + 3e6).toISOString() }
    ],
    ml_account_tokens: [], ml_token_migracoes: [], ml_token_migracao_eventos: [], ml_orders: [], alertas: []
  }
})

test('log de inicialização: modo legado, sem bloqueio', () => {
  assert.ok(registro.logs.some((l) => /\[COFRE\] tokens dos marketplaces — modo: legado$/.test(l)))
})

test('webhook com token vencido: renova pela TABELA (refresh da tabela) e grava na tabela — cofre intocado', async () => {
  const posts = []
  registro.axiosPost = async (url, corpo) => { posts.push(corpo); return { data: { access_token: 'AT-1b', refresh_token: 'RT-1b', expires_in: 21600 } } }
  const auths = []
  registro.axiosGet = async (url, op) => { auths.push(op && op.headers && op.headers.Authorization); return { data: { status: 'shipped' } } }
  await chamar(app, 'POST', '/ml/notifications', { body: { topic: 'shipments', resource: '/shipments/1', user_id: 111 } })
  for (let i = 0; i < 40 && !auths.length; i++) await espera(25)
  assert.equal(posts[0].refresh_token, 'RT-1'); assert.deepEqual(auths, ['Bearer AT-1b'])
  assert.equal(registro.db.ml_accounts[0].access_token, 'AT-1b')
  assert.equal(registro.ops.filter((o) => o.tabela === 'ml_account_tokens' || o.tabela === 'ml_token_migracoes').length, 0)
})

test('rota de migração no modo legado: recusada (V01), nada gravado no cofre, no controle nem nas contas', async () => {
  const antes = JSON.stringify(registro.db.ml_accounts)
  const r = await chamar(app, 'POST', '/api/seguranca/tokens/migracao/conta/cT/migrar', { headers: ADM, body: { confirmar: true, empresa_id: 'e2', apelido: 'TARCISIOMORAISPEREIRA' } })
  const j = JSON.parse(r.texto)
  assert.equal(j.migracao.resultado, 'recusada'); assert.ok(j.migracao.pre_verificacao.reprovadas.includes('V01'))
  assert.equal(registro.db.ml_account_tokens.length, 0); assert.equal(registro.db.ml_token_migracoes.length, 0)
  assert.equal(JSON.stringify(registro.db.ml_accounts.map(({ tokens_versao, ...c }) => c)), antes)
  assert.doesNotMatch(r.texto, /AT-T\b|RT-T\b/)
  const p = await chamar(app, 'GET', '/api/seguranca/tokens/migracao/plano', { headers: ADM })
  assert.equal(JSON.parse(p.texto).plano.modo, 'legado'); assert.doesNotMatch(p.texto, /AT-T\b|RT-T\b|AT-1\b/)
})
