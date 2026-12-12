// ETAPA 1 — testemunha LIGADA no servidor inteiro (banco simulado em memória). Confere: rotas protegidas por
// X-Admin-Token, rotinas registradas, nenhum segredo nas respostas e nos logs.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { registro, envTeste, chamar, TOKEN_ADMIN } = require('./helpers')
const CHAVE = 'xkeysib-CHAVE-FALSA-SERVIDOR-123456'
envTeste({ TESTEMUNHA_HABILITADA: '1', BREVO_API_KEY: CHAVE, TESTEMUNHA_EMAIL_DE: 'auditoria@tmp10.com.br', TESTEMUNHA_EMAIL_PARA: 'dono@exemplo.com', ESTOQUE_ENVIO_HABILITADO: '0' })
registro.db = { empresas: [{ id: 'e1', nome_empresa: 'Empresa 1' }], alertas: [] }
const app = require('../server')
after(() => setTimeout(() => process.exit(0), 50))

test('log diz que a testemunha está LIGADA, sem mostrar a chave', () => {
  assert.ok(registro.logs.some((l) => /\[TESTEMUNHA\] ligada — canais: email/.test(l)))
  assert.ok(registro.logs.every((l) => !String(l).includes(CHAVE)))
})

test('rotas da testemunha exigem X-Admin-Token', async () => {
  const sem = await chamar(app, 'GET', '/api/seguranca/testemunha/situacao')
  assert.ok([401, 403].includes(sem.status))
  const semPost = await chamar(app, 'POST', '/api/seguranca/testemunha/confirmar', { body: { texto: 'x' } })
  assert.ok([401, 403].includes(semPost.status))
})

test('situação com token: responde por empresa, sem segredo', async () => {
  registro.rpc = { tmp10_cmd_testemunha_situacao: () => ({ data: [{ ultimo_recibo: 3, ultimo_recibo_em: new Date().toISOString(), envios_pendentes: 0, envios_enviando: 0,
    envios_com_falha: 0, maior_tentativa: 0, ultimo_aceito_em: new Date().toISOString(), recibos_sem_aceite: 0, recibos_sem_confirmacao: 3, lacunas_numeracao: 0 }], error: null }) }
  const r = await chamar(app, 'GET', '/api/seguranca/testemunha/situacao', { headers: { 'x-admin-token': TOKEN_ADMIN } })
  assert.equal(r.status, 200)
  const b = JSON.parse(r.texto)
  assert.equal(b.empresas[0].situacao.ultimo_recibo, 3); assert.deepEqual(b.empresas[0].alertas, [])
  assert.ok(!r.texto.includes(CHAVE))
})

test('confirmar com texto que não é recibo → 400; recibo adulterado → 409', async () => {
  const r1 = await chamar(app, 'POST', '/api/seguranca/testemunha/confirmar', { headers: { 'x-admin-token': TOKEN_ADMIN }, body: { texto: 'oi' } })
  assert.equal(r1.status, 400)
  const T = require('../src/comandos/testemunha')
  const rec = { empresa_id: 'e1', numero: 1, ultimo_evento_id: 5, ultimo_hash: 'a'.repeat(64), eventos: 5, hash_recibo_anterior: 'inicio', criado_txt: '2026-12-12T09:10:00.000000Z' }
  rec.hash_recibo = T.hashRecibo(rec)
  const texto = T.montarMensagem(rec, 'Empresa 1').texto.replace('"eventos":5', '"eventos":4')
  const r2 = await chamar(app, 'POST', '/api/seguranca/testemunha/confirmar', { headers: { 'x-admin-token': TOKEN_ADMIN }, body: { texto } })
  assert.equal(r2.status, 409)
  assert.ok(registro.db.alertas.some((a) => a.tipo === 'testemunha' && a.nivel === 'critico'))
})
