// ETAPA 1 — Testemunha: FILA PERSISTENTE, RECUPERAÇÃO e INTEGRAÇÃO NO BACKEND, contra PostgreSQL LOCAL REAL.
// Rodar: TESTE_PG_URL=postgres://postgres:<senha>@127.0.0.1:5432/postgres node --test test/*.test.js
// Sem TESTE_PG_URL estes testes são PULADOS (e aparecem como "skipped" no relatório). Nunca use o Supabase real.
// E-mail (Brevo) e push são SIMULADOS: nada sai para a internet.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const T = require('../src/comandos/testemunha')
const { instalarTestemunha } = require('../src/comandos/integracaoTestemunha')
const { criarBanco, temBanco } = require('./apoio-pg')

const A = '11111111-1111-1111-1111-111111111111'
const CHAVE_FALSA = 'xkeysib-CHAVE-FALSA-DE-TESTE-0123456789'
const opc = { skip: temBanco ? false : 'sem TESTE_PG_URL (PostgreSQL local de teste)' }
let db
const logs = []
const log = (m) => logs.push(String(m))

before(async () => { if (temBanco) db = await criarBanco('tmp10_teste_testemunha') })
after(async () => { if (db) await db.fechar() })

const situacao = async () => (await db.sb.rpc('tmp10_cmd_testemunha_situacao', { p_empresa: A })).data[0]
const envios = async () => (await db.dono.query('select recibo_id, canal, estado, tentativas, ultimo_erro, dono from comandos_recibos_envios order by recibo_id, canal')).rows
const vencerTudo = () => db.dono.query(`alter table comandos_recibos_envios disable trigger tmp10_cmd_envio_regras;
  update comandos_recibos_envios set proximo_em = now() - interval '1 second', reservado_ate = case when estado = 'enviando' then now() - interval '1 second' end;
  alter table comandos_recibos_envios enable trigger tmp10_cmd_envio_regras;`)

// canal de e-mail simulado: grava o que "chegou na caixa"; pode falhar como a Brevo (erro que CARREGA a chave)
function caixaSimulada() {
  const c = { recebidos: [], falhar: 0, lento: 0 }
  c.email = async (msg) => {
    if (c.lento) await new Promise((r) => setTimeout(r, c.lento))
    if (c.falhar > 0) { c.falhar--; throw new Error(`Request failed: headers {"api-key":"${CHAVE_FALSA}"} status 503`) }
    c.recebidos.push(msg.texto); return { id: `msg-${c.recebidos.length}` }
  }
  return c
}

test('R0 — o backend (service_role) NÃO grava direto na fila nem emite recibo "solto"', opc, async () => {
  const pool = db.pool
  await assert.rejects(() => pool.query(`insert into comandos_recibos_envios (recibo_id, empresa_id, canal) values (1, '${A}', 'email')`), /permission denied/)
  await assert.rejects(() => pool.query(`select tmp10_cmd_emitir_recibo('${A}')`), /permission denied/)
  await assert.rejects(() => pool.query(`insert into comandos_recibos_confirmacoes (recibo_id, empresa_id, hash_recibo) values (1, '${A}', 'x')`), /permission denied/)
})

test('R1 — e-mail FALHA: recibo fica na fila (pendente), erro gravado SEM a chave; depois reenvia o MESMO recibo', opc, async () => {
  const caixa = caixaSimulada(); caixa.falhar = 1
  const em = await T.emitir({ sb: db.sb, empresas: [{ id: A }], canais: ['email'], log })
  assert.deepEqual(em, [{ empresa_id: A, ok: true, numero: 1, novo: true }])
  const r1 = await T.processarFila({ sb: db.sb, enviar: { email: caixa.email }, dono: 'inst-1', segredos: [CHAVE_FALSA], log })
  assert.deepEqual(r1, { pegos: 1, aceitos: 0, falhas: 1, perdeu_reserva: 0 })
  const [e] = await envios()
  assert.equal(e.estado, 'pendente'); assert.equal(e.tentativas, 1)
  assert.ok(!e.ultimo_erro.includes(CHAVE_FALSA) && !e.ultimo_erro.includes('xkeysib'), 'erro gravado sem a chave')
  assert.ok(logs.every((l) => !l.includes(CHAVE_FALSA)), 'nenhum log com a chave')
  // espera de 1 min: rodar já não pega nada
  assert.equal((await T.processarFila({ sb: db.sb, enviar: { email: caixa.email }, dono: 'inst-1', log })).pegos, 0)
  await vencerTudo()
  const r2 = await T.processarFila({ sb: db.sb, enviar: { email: caixa.email }, dono: 'inst-1', log })
  assert.equal(r2.aceitos, 1)
  const recibo = T.lerReciboDaMensagem(caixa.recebidos[0])
  const banco = (await db.dono.query('select hash_recibo from comandos_recibos where numero = 1')).rows[0]
  assert.equal(recibo.hash_recibo, banco.hash_recibo, 'reenviou exatamente o recibo nº 1 do banco')
  assert.equal(T.hashRecibo(recibo), recibo.hash_recibo)
})

test('R2 — recibo novo NÃO esconde recibo que não saiu: com pendência, emitir devolve o ANTIGO', opc, async () => {
  const caixa = caixaSimulada(); caixa.falhar = 99
  await db.dono.query(`insert into comandos_eventos (comando_id, empresa_id, tipo, dados) values ('cccccccc-0000-0000-0000-0000000000e1', '${A}', 'expirado', '{"n":3}')`)
  const e2 = await T.emitir({ sb: db.sb, empresas: [{ id: A }], canais: ['email'], log })
  assert.equal(e2[0].numero, 2); assert.equal(e2[0].novo, true)
  await T.processarFila({ sb: db.sb, enviar: { email: caixa.email }, dono: 'inst-1', log }) // falha
  const e3 = await T.emitir({ sb: db.sb, empresas: [{ id: A }], canais: ['email'], log })
  assert.deepEqual(e3, [{ empresa_id: A, ok: true, numero: 2, novo: false }], 'não criou o nº 3')
  assert.equal(Number((await db.dono.query('select count(*) from comandos_recibos')).rows[0].count), 2)
  assert.ok(logs.some((l) => /nº 2 ainda não saiu/.test(l)))
})

test('R3 — QUEDA do backend no meio do envio: depois da reserva vencer, outra instância reenvia o mesmo recibo; a resposta atrasada da instância morta não estraga nada', opc, async () => {
  await vencerTudo()
  const pego = (await db.sb.rpc('tmp10_cmd_testemunha_pegar', { p_dono: 'inst-MORTA', p_reserva_segundos: 30, p_limite: 10 })).data
  assert.equal(pego.length, 1); assert.equal(pego[0].numero, 2)
  // a instância "morreu" aqui (não gravou resultado). Outra instância, logo depois: nada para pegar (reserva vale)
  const caixa = caixaSimulada()
  assert.equal((await T.processarFila({ sb: db.sb, enviar: { email: caixa.email }, dono: 'inst-NOVA', log })).pegos, 0)
  await vencerTudo() // passou o tempo da reserva
  const r = await T.processarFila({ sb: db.sb, enviar: { email: caixa.email }, dono: 'inst-NOVA', log })
  assert.equal(r.aceitos, 1)
  assert.equal(T.lerReciboDaMensagem(caixa.recebidos[0]).numero, 2)
  const atrasada = (await db.sb.rpc('tmp10_cmd_testemunha_resultado', { p_recibo: pego[0].recibo_id, p_canal: 'email', p_dono: 'inst-MORTA', p_ok: false, p_erro: 'timeout' })).data
  assert.equal(atrasada, false, 'resposta da instância morta é ignorada')
  assert.equal((await envios()).find((x) => x.recibo_id === pego[0].recibo_id).estado, 'aceito')
  await assert.rejects(() => db.dono.query(`update comandos_recibos_envios set estado = 'pendente' where recibo_id = ${pego[0].recibo_id}`), /aceito não volta/)
})

test('R4 — DUAS instâncias processando a fila AO MESMO TEMPO: cada envio sai uma vez só', opc, async () => {
  await db.dono.query(`insert into comandos_eventos (comando_id, empresa_id, tipo, dados) values ('cccccccc-0000-0000-0000-0000000000e1', '${A}', 'cancelado', '{"n":4}')`)
  await T.emitir({ sb: db.sb, empresas: [{ id: A }], canais: ['email', 'push'], log }) // recibo nº 3, 2 canais
  const chamadas = []
  const canal = (nome) => async (msg) => { chamadas.push(`${nome}:${T.lerReciboDaMensagem(msg.texto).numero}`); await new Promise((r) => setTimeout(r, 150)); return { id: 'ok' } }
  const enviar = { email: canal('email'), push: canal('push') }
  const [a, b] = await Promise.all([
    T.processarFila({ sb: db.sb, enviar, dono: 'inst-A', log }), T.processarFila({ sb: db.sb, enviar, dono: 'inst-B', log })])
  assert.equal(a.pegos + b.pegos, 2)
  assert.deepEqual(chamadas.sort(), ['email:3', 'push:3'])
})

test('R5 — "aceito pela API" ≠ "recibo confirmado": confirmação exige o hash certo e é inalterável', opc, async () => {
  const s = await situacao()
  assert.equal(s.ultimo_recibo, 3); assert.equal(Number(s.recibos_sem_aceite), 0); assert.equal(Number(s.recibos_sem_confirmacao), 3)
  const r1 = (await db.dono.query('select hash_recibo from comandos_recibos where numero = 1')).rows[0].hash_recibo
  const errado = await db.sb.rpc('tmp10_cmd_testemunha_confirmar', { p_empresa: A, p_numero: 1, p_hash: 'f'.repeat(64), p_usuario: null })
  assert.match(errado.error.message, /DIVERGÊNCIA/)
  const nao = await db.sb.rpc('tmp10_cmd_testemunha_confirmar', { p_empresa: A, p_numero: 99, p_hash: r1, p_usuario: null })
  assert.match(nao.error.message, /não existe no banco/)
  const ok = await db.sb.rpc('tmp10_cmd_testemunha_confirmar', { p_empresa: A, p_numero: 1, p_hash: r1, p_usuario: 'a0000000-0000-0000-0000-00000000000a' })
  assert.equal(ok.error, null)
  assert.equal(Number((await situacao()).recibos_sem_confirmacao), 2)
  await assert.rejects(() => db.dono.query('delete from comandos_recibos_confirmacoes'), /imutável/)
  await assert.rejects(() => db.dono.query('delete from comandos_recibos_envios'), /não pode ser apagado/)
})

test('R6 — ALERTAS: recibo sem sair após várias tentativas e sem aceite recente', opc, async () => {
  await db.dono.query(`insert into comandos_eventos (comando_id, empresa_id, tipo, dados) values ('cccccccc-0000-0000-0000-0000000000e1', '${A}', 'pausa', '{"n":5}')`)
  await T.emitir({ sb: db.sb, empresas: [{ id: A }], canais: ['email'], log }) // nº 4
  const caixa = caixaSimulada(); caixa.falhar = 99
  for (let i = 0; i < 3; i++) { await vencerTudo(); await T.processarFila({ sb: db.sb, enviar: { email: caixa.email }, dono: 'inst-1', log }) }
  const s = await situacao()
  assert.equal(s.maior_tentativa, 3); assert.equal(Number(s.recibos_sem_aceite), 1)
  const alertas = T.avaliarSituacao(s, { agora: Date.now() + 27 * 3600e3 })
  assert.ok(alertas.some((a) => /sem sair após 3 tentativas/.test(a)))
  assert.ok(alertas.some((a) => /sem aceite há mais de 26 h/.test(a)))
  assert.ok(alertas.some((a) => /nenhum recibo aceito/.test(a)))
  assert.ok(T.avaliarSituacao({ ...s, lacunas_numeracao: 1 }).some((a) => /faltam 1 recibo/.test(a)))
})

function appFalso() {
  const rotas = {}
  return { rotas, get: (p, ...h) => { rotas['GET ' + p] = h[h.length - 1] }, post: (p, ...h) => { rotas['POST ' + p] = h[h.length - 1] } }
}
const cronFalso = () => { const lista = []; return { lista, schedule: (expr, fn, o) => lista.push({ expr, fn, o }) } }
const rotinasFalsas = { agendada: (nome, fn) => fn }
function resFalso() { const r = { status: 200, body: null }; r.status_ = r; return Object.assign(r, { status(c) { r.code = c; return r }, json(b) { r.body = b; return r } }) }

test('R7 — INTEGRAÇÃO no backend: desligada por padrão (nenhuma rota/rotina); ligada registra rotinas e rotas', opc, async () => {
  const app = appFalso(), cron = cronFalso()
  const off = instalarTestemunha({ app, cron, rotinas: rotinasFalsas, sb: db.sb, axios: {}, exigirAdmin: () => {}, env: {}, log })
  assert.equal(off.habilitada, false); assert.equal(cron.lista.length, 0); assert.equal(Object.keys(app.rotas).length, 0)
  const env = { TESTEMUNHA_HABILITADA: '1', TESTEMUNHA_CANAIS: 'email', BREVO_API_KEY: CHAVE_FALSA, TESTEMUNHA_EMAIL_DE: 'auditoria@tmp10.com.br', TESTEMUNHA_EMAIL_PARA: 'dono@exemplo.com' }
  const on = instalarTestemunha({ app, cron, rotinas: rotinasFalsas, sb: db.sb, axios: {}, exigirAdmin: () => {}, env, instancia: 'teste', log })
  assert.equal(on.habilitada, true)
  assert.deepEqual(cron.lista.map((c) => c.expr), ['10 6 * * *', '*/5 * * * *', '17 * * * *'])
  assert.deepEqual(Object.keys(app.rotas).sort(), ['GET /api/seguranca/testemunha/situacao', 'POST /api/seguranca/testemunha/confirmar'])
})

test('R8 — REINÍCIO do backend: a instância nova (sem memória) reenvia o recibo pendente pela API da Brevo simulada, sem vazar a chave', opc, async () => {
  await vencerTudo()
  const enviados = []
  let falhaPrimeiro = true
  const axios = { post: async (url, corpo, cfg) => {
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email'); assert.equal(cfg.headers['api-key'], CHAVE_FALSA)
    if (falhaPrimeiro) { falhaPrimeiro = false; const e = new Error('Request failed with status code 401'); e.response = { status: 401, data: { message: 'Key not found', code: 'unauthorized' } }; e.config = cfg; throw e }
    enviados.push(corpo); return { data: { messageId: '<id-brevo-1>' } }
  } }
  const env = { TESTEMUNHA_HABILITADA: '1', BREVO_API_KEY: CHAVE_FALSA, TESTEMUNHA_EMAIL_DE: 'auditoria@tmp10.com.br', TESTEMUNHA_EMAIL_PARA: 'dono@exemplo.com' }
  const nova = instalarTestemunha({ app: appFalso(), cron: cronFalso(), rotinas: rotinasFalsas, sb: db.sb, axios, exigirAdmin: () => {}, env, instancia: 'reiniciada', log })
  const r1 = await nova.processar() // 1ª tentativa: Brevo recusa (401)
  assert.equal(r1.falhas, 1)
  const env4 = (await envios()).find((x) => x.estado !== 'aceito')
  assert.match(env4.ultimo_erro, /Brevo recusou \(401\)/); assert.ok(!env4.ultimo_erro.includes(CHAVE_FALSA))
  await vencerTudo()
  const r2 = await nova.processar()
  assert.equal(r2.aceitos, 1); assert.equal(enviados.length, 1)
  assert.equal(T.lerReciboDaMensagem(enviados[0].textContent).numero, 4)
  assert.ok(!JSON.stringify(enviados[0]).includes(CHAVE_FALSA), 'o e-mail não leva segredo')
  assert.ok(logs.every((l) => !l.includes(CHAVE_FALSA)), 'nenhum log com a chave')
  const [aceito] = (await db.dono.query(`select id_externo from comandos_recibos_envios where estado = 'aceito' and recibo_id = (select id from comandos_recibos where numero = 4)`)).rows
  assert.equal(aceito.id_externo, '<id-brevo-1>')
})

test('R9 — ROTAS: situação sem segredo; confirmar o e-mail colado (certo → confirmado; adulterado → 409 + alerta CRÍTICO)', opc, async () => {
  const app = appFalso()
  const env = { TESTEMUNHA_HABILITADA: '1', BREVO_API_KEY: CHAVE_FALSA, TESTEMUNHA_EMAIL_DE: 'a@b.c', TESTEMUNHA_EMAIL_PARA: 'd@e.f' }
  instalarTestemunha({ app, cron: cronFalso(), rotinas: rotinasFalsas, sb: db.sb, axios: {}, exigirAdmin: () => {}, env, log })
  const s = resFalso(); await app.rotas['GET /api/seguranca/testemunha/situacao']({}, s)
  assert.equal(s.body.ok, true); assert.ok(!JSON.stringify(s.body).includes(CHAVE_FALSA))
  const rec = (await db.dono.query(`select empresa_id, numero, ultimo_evento_id, ultimo_hash, eventos, hash_recibo_anterior, hash_recibo, tmp10_cmd_ts(criado_em) as criado_txt from comandos_recibos where numero = 2`)).rows[0]
  rec.ultimo_evento_id = rec.ultimo_evento_id == null ? null : Number(rec.ultimo_evento_id); rec.eventos = Number(rec.eventos)
  const texto = T.montarMensagem(rec, 'TMP10').texto
  const ok = resFalso(); await app.rotas['POST /api/seguranca/testemunha/confirmar']({ body: { texto } }, ok)
  assert.equal(ok.body.confirmado, true)
  const adulterado = texto.replace(/"eventos":\d+/, '"eventos":999')
  const ruim = resFalso(); await app.rotas['POST /api/seguranca/testemunha/confirmar']({ body: { texto: adulterado } }, ruim)
  assert.equal(ruim.code, 409); assert.equal(ruim.body.divergente, true)
  const al = (await db.dono.query(`select nivel, mensagem from alertas where tipo = 'testemunha' order by id desc limit 1`)).rows[0]
  assert.equal(al.nivel, 'critico'); assert.match(al.mensagem, /adulterado/)
})

test('R10 — conferência final: os e-mails RECEBIDOS × banco = íntegra; apagar cadeia+recibos no banco é DETECTADO', opc, async () => {
  const ev = (await db.dono.query(`select id, comando_id, empresa_id, usuario_id, tipo, dados::text as dados_txt, tmp10_cmd_ts(criado_em) as criado_txt, hash_anterior, hash from comandos_eventos order by id`)).rows
    .map((e) => ({ ...e, id: Number(e.id) }))
  const rb = (await db.dono.query(`select empresa_id, numero, ultimo_evento_id, ultimo_hash, eventos, hash_recibo_anterior, hash_recibo, tmp10_cmd_ts(criado_em) as criado_txt from comandos_recibos order by numero`)).rows
    .map((r) => ({ ...r, ultimo_evento_id: r.ultimo_evento_id == null ? null : Number(r.ultimo_evento_id), eventos: Number(r.eventos) }))
  const recebidos = rb.map((r) => T.lerReciboDaMensagem(T.montarMensagem(r).texto))
  assert.deepEqual(T.conferirComRecibosExternos({ empresaId: A, eventos: ev, recibosBanco: rb, recibosRecebidos: recebidos }), { integra: true, problemas: [] })
  const r = T.conferirComRecibosExternos({ empresaId: A, eventos: [], recibosBanco: [], recibosRecebidos: recebidos })
  assert.equal(r.integra, false)
})
