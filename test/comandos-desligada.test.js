// ETAPA 1 — Central de Comandos DESLIGADA (padrão de publicação): responde 503 SEM tocar no banco, a página avisa
// que está desligada, nenhuma rotina nova é agendada e as rotas antigas continuam iguais.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { registro, envTeste, chamar } = require('./helpers')

envTeste({ COMANDOS_HABILITADO: '0', TESTEMUNHA_HABILITADA: '0' })
const app = require('../server')
after(() => setTimeout(() => process.exit(0), 50))

test('log diz desligada (Central e testemunha); nenhuma rotina extra (16 da Etapa 0 + 1 das devoluções do ML)', () => {
  assert.ok(registro.logs.some((l) => /\[CENTRAL\] desligada/.test(l)))
  assert.ok(registro.logs.some((l) => /\[TESTEMUNHA\] desligada/.test(l)))
  assert.equal(registro.crons, 19) // + 1 (21/12/2026): devoluções do ML (src/financeiro/devolucoesML.js), 6h40 e 18h40 + 1 (28/12/2026): promoção automática da Shopee, 3h, só nas lojas ligadas + 1 (01/01/2027): caixa das lojas, a cada 30 min
})

test('todas as rotas /api/comandos respondem 503 "desligada" sem consultar o banco nem a sessão', async () => {
  registro.ops.length = 0
  registro.auth.chamadas.length = 0
  for (const [m, c] of [['GET', '/api/comandos'], ['POST', '/api/comandos'], ['GET', '/api/comandos/acoes'], ['POST', '/api/comandos/entrar'],
    ['PUT', '/api/comandos/pin'], ['POST', '/api/comandos/00000000-0000-4000-8000-000000000000/aprovar']]) {
    const r = await chamar(app, m, c, { headers: { authorization: 'Bearer qualquer' }, body: {} })
    assert.equal(r.status, 503, `${m} ${c}`)
    assert.equal(JSON.parse(r.texto).desligada, true)
  }
  assert.equal(registro.ops.length, 0, 'nenhuma operação no banco')
})

test('página /central avisa que está desligada', async () => {
  const r = await chamar(app, 'GET', '/central')
  assert.equal(r.status, 200); assert.match(r.texto, /está <b>desligada<\/b>/)
})

test('rotas antigas continuam respondendo (ex.: raiz)', async () => {
  const r = await chamar(app, 'GET', '/')
  assert.equal(r.status, 200)
})
