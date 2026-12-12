// ETAPA 1 — Central de Comandos LIGADA no servidor inteiro (banco em memória; nada acessa produção nem a internet).
// Cobre: inicialização, autenticação, empresa piloto, isolamento entre empresas, permissões (nega por padrão),
// validação, PIN (cadastro com senha, força, 5 tentativas → bloqueio), aprovação humana, simulação (nada enviado),
// idempotência (inclusive simultânea), pausa geral, modos, pagamento recusado, auditoria, falhas e vazamento de segredo.
// As regras do BANCO (gatilhos do SQL 41) são testadas contra PostgreSQL real em TMP10-Etapa1/codigo/test/central-pg.test.js.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { registro, envTeste, chamar } = require('./helpers')

const EA = '0a000000-0000-4000-8000-00000000000a' // empresa piloto ("Tarcisio")
const EB = '0b000000-0000-4000-8000-00000000000b' // outra empresa (fora do piloto)
const U = {
  admA: 'a1000000-0000-4000-8000-000000000001', funA: 'a1000000-0000-4000-8000-000000000002', vendA: 'a1000000-0000-4000-8000-000000000003',
  inatA: 'a1000000-0000-4000-8000-000000000004', admB: 'b1000000-0000-4000-8000-000000000001', fun2A: 'a1000000-0000-4000-8000-000000000005'
}
const CONTA_A = 'ca000000-0000-4000-8000-00000000000a', CONTA_B = 'cb000000-0000-4000-8000-00000000000b'
const SEGREDO = 'APP_USR-SEGREDO-DO-TOKEN-0123456789'
const SENHA = 'senha-de-login-forte-1'
const PIN_ADM = '482915', PIN_FUN = '730264'

envTeste({ COMANDOS_HABILITADO: '1', COMANDOS_EMPRESAS_PILOTO: EA, ESTOQUE_ENVIO_HABILITADO: '0' })
registro.idUuid = ['comandos']
registro.unicos = { comandos: [['empresa_id', 'chave_idempotencia']], comandos_aprovacoes: [['comando_id']], comandos_itens: [['referencia']], aprovacao_pins: [['usuario_id']] }
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex')
// imita o que o BANCO faz no SQL 41: hash da prévia calculado pelo banco; datas do banco
registro.ganchos = {
  'comandos.update': (q) => { if (q.payload && 'previa' in q.payload) q.payload.previa_hash = q.payload.previa ? sha(JSON.stringify(q.payload.previa)) : null },
  'comandos.insert': (q) => { q.payload.criado_em = new Date().toISOString() }
}
// imita as funções ATÔMICAS do PIN do SQL 41 (tmp10_cmd_pin_ler/_falha/_sucesso) com as MESMAS regras.
// A atomicidade de verdade (tentativas simultâneas, conexões independentes) é provada no PostgreSQL real
// (TMP10-Etapa1/codigo/test/central-pg.test.js e sql/testes/rodar-ciclo-completo-etapa1.sh).
const linhaPin = (a) => registro.db.aprovacao_pins.find((p) => p.usuario_id === a.p_usuario && p.empresa_id === a.p_empresa)
const bloqueadoAgora = (l) => !!(l.bloqueado_ate && Date.parse(l.bloqueado_ate) > Date.now())
registro.rpc = {
  tmp10_cmd_pin_ler: (a) => { const l = linhaPin(a); return { data: l ? [{ pin_hash: l.pin_hash, bloqueado: bloqueadoAgora(l), bloqueado_ate: bloqueadoAgora(l) ? l.bloqueado_ate : null, tentativas_falhas: l.tentativas_falhas || 0 }] : [], error: null } },
  tmp10_cmd_pin_falha: (a) => {
    const l = linhaPin(a)
    if (!l) return { data: null, error: { code: 'P0001', message: 'PIN não cadastrado' } }
    if (bloqueadoAgora(l)) return { data: [{ tentativas: l.tentativas_falhas, bloqueado: true, bloqueado_ate: l.bloqueado_ate }], error: null }
    const n = l.bloqueado_ate ? 1 : (l.tentativas_falhas || 0) + 1
    if (n >= 5) { l.tentativas_falhas = 5; l.bloqueado_ate = new Date(Date.now() + 15 * 60e3).toISOString(); return { data: [{ tentativas: 5, bloqueado: true, bloqueado_ate: l.bloqueado_ate }], error: null } }
    l.tentativas_falhas = n; l.bloqueado_ate = null
    return { data: [{ tentativas: n, bloqueado: false, bloqueado_ate: null }], error: null }
  },
  tmp10_cmd_pin_sucesso: (a) => { const l = linhaPin(a); if (!l || bloqueadoAgora(l)) return { data: false, error: null }; l.tentativas_falhas = 0; l.bloqueado_ate = null; return { data: true, error: null } }
}
const usuario = (id, empresa, role, extra = {}) => ({ id, empresa_id: empresa, role, active: true, is_vendedor_externo: false, name: 'U ' + id.slice(-2), auth_id: 'auth-' + id, email: `${id.slice(-2)}@x.com`, ...extra })
function banco() {
  registro.db = {
    empresas: [{ id: EA, nome_empresa: 'Tarcisio', status: 'ativo' }, { id: EB, nome_empresa: 'Outra', status: 'ativo' }],
    users: [usuario(U.admA, EA, 'admin'), usuario(U.funA, EA, 'employee'), usuario(U.vendA, EA, 'vendedor', { is_vendedor_externo: true }),
      usuario(U.inatA, EA, 'employee', { active: false }), usuario(U.admB, EB, 'admin'), usuario(U.fun2A, EA, 'employee')],
    products: [{ id: 'p1', empresa_id: EA, sku: 'SKU-1', name: 'Telinha', estoque_atual: 10, active: true }, { id: 'p2', empresa_id: EB, sku: 'SKU-B', name: 'Da B', estoque_atual: 99 }],
    ml_accounts: [{ id: CONTA_A, empresa_id: EA, nickname: 'TARCISIO', platform: 'mercadolivre', active: true, access_token: SEGREDO, refresh_token: SEGREDO },
      { id: CONTA_B, empresa_id: EB, nickname: 'OUTRA', platform: 'mercadolivre', active: true, access_token: SEGREDO, refresh_token: SEGREDO }],
    ml_orders: [{ id: 'o1', empresa_id: EA, ml_order_id: '2000001', account_nickname: 'TARCISIO' }],
    comandos: [], comandos_itens: [], comandos_eventos: [], comandos_config: [], comandos_empresa: [], permissoes_usuario: [], comandos_aprovacoes: [], aprovacao_pins: [], alertas: []
  }
  registro.auth.tokens = {}
  registro.auth.emails = {}
  for (const u of registro.db.users) { registro.auth.tokens['tok-' + u.id] = u.auth_id; registro.auth.emails[u.auth_id] = u.email }
  registro.auth.falhaLogin = false
}
banco()
const app = require('../server')
after(() => setTimeout(() => process.exit(0), 50))

const respostas = []
async function api(quem, metodo, caminho, body) {
  const r = await chamar(app, metodo, caminho, { headers: quem ? { authorization: 'Bearer tok-' + quem } : {}, body })
  respostas.push(r.texto)
  let j = null; try { j = JSON.parse(r.texto) } catch (e) { /* html */ }
  return { status: r.status, j, texto: r.texto }
}
const pedir = (quem, acao, parametros, chave = 'chave-' + crypto.randomUUID()) => api(quem, 'POST', '/api/comandos', { acao, parametros, chave_idempotencia: chave })
const eventos = (id) => registro.db.comandos_eventos.filter((e) => e.comando_id === id).map((e) => e.tipo)

test('inicialização: Central ligada no log, página /central sem dados, rotas registradas', async () => {
  assert.ok(registro.logs.some((l) => /\[CENTRAL\] ligada — empresas piloto: 1/.test(l)))
  const p = await chamar(app, 'GET', '/central')
  assert.equal(p.status, 200); assert.match(p.texto, /Central de Comandos/); assert.match(p.texto, /SIMULADAS/)
  assert.ok(!p.texto.includes(SEGREDO) && !p.texto.includes(EA), 'página sem dados')
})

test('autenticação: sem sessão 401, sessão inválida 401, usuário inativo 403', async () => {
  assert.equal((await api(null, 'GET', '/api/comandos')).status, 401)
  assert.equal((await chamar(app, 'GET', '/api/comandos', { headers: { authorization: 'Bearer falso' } })).status, 401)
  assert.equal((await api(U.inatA, 'GET', '/api/comandos')).status, 403)
})

test('empresa fora do piloto e vendedor externo não usam a Central', async () => {
  const b = await api(U.admB, 'GET', '/api/comandos/acoes')
  assert.equal(b.status, 403); assert.match(b.j.error, /não está liberada/)
  assert.equal((await api(U.vendA, 'GET', '/api/comandos/acoes')).status, 403)
  assert.equal(registro.db.comandos_config.filter((c) => c.empresa_id === EB).length, 0, 'nada preparado para a empresa B')
})

test('padrão: admin começa só com as CONSULTAS; funcionário sem nada; ações em simulação', async () => {
  const a = await api(U.admA, 'GET', '/api/comandos/acoes')
  assert.equal(a.status, 200)
  assert.deepEqual(a.j.minhas_permissoes, ['contas.listar', 'estoque.consultar', 'vendas.resumo'])
  assert.ok(a.j.acoes.filter((x) => !x.bloqueada).every((x) => x.modo === 'simulacao'))
  assert.equal(a.j.acoes.find((x) => x.acao === 'financeiro.pagar').modo, 'bloqueada')
  const f = await api(U.funA, 'GET', '/api/comandos/acoes')
  assert.deepEqual(f.j.minhas_permissoes, [])
})

test('consulta: estoque do SKU — conclui na hora, lê só o TMP10, auditoria completa', async () => {
  const r = await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1' })
  assert.equal(r.status, 200); assert.equal(r.j.comando.estado, 'concluido')
  assert.deepEqual(r.j.comando.resultado.resposta, { sku: 'SKU-1', nome: 'Telinha', estoque_atual: 10, ativo: true })
  assert.equal(r.j.comando.origem, 'navegador')
  assert.deepEqual(eventos(r.j.comando.id), ['criado', 'validado', 'previa', 'concluido'])
  const v = await pedir(U.admA, 'vendas.resumo', { periodo: 'mes' })
  assert.equal(v.status, 200); assert.equal(v.j.comando.estado, 'concluido'); assert.equal(v.j.comando.resultado.resposta.periodo, 'mes')
  const c = await pedir(U.admA, 'contas.listar', {})
  assert.deepEqual(c.j.comando.resultado.resposta.contas, [{ id: CONTA_A, apelido: 'TARCISIO', plataforma: 'mercadolivre', ativa: true }])
  assert.ok(!c.texto.includes(SEGREDO), 'nunca devolve token')
})

test('isolamento entre empresas: dados, contas e pedidos da empresa B são invisíveis para A', async () => {
  const sku = await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-B' })
  assert.deepEqual(sku.j.comando.resultado.resposta, { sku: 'SKU-B', encontrado: false })
  await api(U.admA, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: PIN_ADM })
  await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.admA, permissao: 'anuncio.alterar_preco', permitido: true, pin: PIN_ADM })
  const conta = await pedir(U.admA, 'anuncio.alterar_preco', { conta_id: CONTA_B, anuncio_id: 'MLB1234567', novo_preco: 10 })
  assert.equal(conta.status, 404); assert.equal(conta.j.comando.estado, 'recusado'); assert.match(conta.j.comando.erro, /não encontrada nesta empresa/)
  const idB = crypto.randomUUID()
  registro.db.comandos.push({ id: idB, empresa_id: EB, usuario_id: U.admB, acao: 'estoque.consultar', estado: 'concluido', parametros: {} })
  assert.equal((await api(U.admA, 'GET', `/api/comandos/${idB}`)).status, 404)
  assert.equal((await api(U.admA, 'POST', `/api/comandos/${idB}/cancelar`)).status, 404)
  const lista = await api(U.admA, 'GET', '/api/comandos')
  assert.ok(lista.j.comandos.every((c) => c.id !== idB))
  const perm = await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.admB, permissao: 'estoque.consultar', permitido: true, pin: PIN_ADM })
  assert.equal(perm.status, 404, 'admin de A não dá permissão para usuário de B')
})

test('validação: ação/campo desconhecido, segredo, origem/empresa no corpo e chave ruim — recusados SEM gravar', async () => {
  const antes = registro.db.comandos.length
  assert.equal((await pedir(U.admA, 'estoque.apagar_tudo', {})).status, 400)
  assert.equal((await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1', extra: 1 })).status, 400)
  assert.equal((await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1', token: 'x' })).status, 400)
  assert.equal((await pedir(U.admA, 'estoque.consultar', { sku: '<script>' })).status, 400)
  assert.equal((await api(U.admA, 'POST', '/api/comandos', { acao: 'estoque.consultar', parametros: { sku: 'SKU-1' }, chave_idempotencia: 'chave-orig-01', origem: 'sistema' })).status, 400)
  assert.equal((await api(U.admA, 'POST', '/api/comandos', { acao: 'estoque.consultar', parametros: { sku: 'SKU-1' }, chave_idempotencia: 'chave-orig-02', empresa_id: EB })).status, 400)
  assert.equal((await api(U.admA, 'POST', '/api/comandos', { acao: 'estoque.consultar', parametros: { sku: 'SKU-1' }, chave_idempotencia: 'curta' })).status, 400)
  assert.equal(registro.db.comandos.length, antes)
})

test('PIN: cadastro exige a SENHA de login; PIN fraco recusado; nunca volta na resposta', async () => {
  registro.auth.falhaLogin = true
  assert.equal((await api(U.funA, 'PUT', '/api/comandos/pin', { senha: 'errada', pin: PIN_FUN })).status, 403)
  registro.auth.falhaLogin = false
  assert.equal((await api(U.funA, 'PUT', '/api/comandos/pin', { pin: PIN_FUN })).status, 400)
  for (const fraco of ['123456', '111111', '98765', '9876543210', 'abc123']) assert.equal((await api(U.funA, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: fraco })).status, 400, fraco)
  const ok = await api(U.funA, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: PIN_FUN })
  assert.equal(ok.status, 200); assert.deepEqual(ok.j.pin, { cadastrado: true })
  const linha = registro.db.aprovacao_pins.find((p) => p.usuario_id === U.funA)
  assert.match(linha.pin_hash, /^scrypt\$[^$]+\$[^$]+$/); assert.ok(!linha.pin_hash.includes(PIN_FUN))
  assert.deepEqual((await api(U.funA, 'GET', '/api/comandos/pin')).j.pin, { cadastrado: true, bloqueado_ate: null })
})

test('permissões: funcionário sem permissão é RECUSADO (auditado); admin concede só com PIN', async () => {
  const r = await pedir(U.funA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 7, motivo: 'contagem' })
  assert.equal(r.status, 403); assert.equal(r.j.comando.estado, 'recusado')
  assert.deepEqual(eventos(r.j.comando.id), ['criado', 'recusado'])
  assert.equal((await api(U.funA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.funA, permissao: 'estoque.ajustar', permitido: true, pin: PIN_FUN })).status, 403, 'funcionário não se dá permissão')
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.funA, permissao: 'estoque.ajustar', permitido: true })).status, 403, 'sem PIN')
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.vendA, permissao: 'estoque.ajustar', permitido: true, pin: PIN_ADM })).status, 409, 'vendedor externo nunca')
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.funA, permissao: 'estoque.ajustar', permitido: true, pin: PIN_ADM })).status, 200)
})

let pendente
test('alteração: prévia + aguardando aprovação; nada muda no TMP10', async () => {
  const r = await pedir(U.funA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 7, motivo: 'contagem' })
  assert.equal(r.status, 202); assert.equal(r.j.comando.estado, 'aguardando_aprovacao')
  assert.match(r.j.comando.previa.resumo, /10 → 7/); assert.ok(r.j.comando.previa_hash)
  assert.deepEqual(eventos(r.j.comando.id), ['criado', 'validado', 'previa', 'aprovacao_pedida'])
  assert.equal(registro.db.products.find((p) => p.sku === 'SKU-1').estoque_atual, 10)
  pendente = r.j.comando
})

test('aprovação humana: quem pediu não aprova; admin sem "estoque.aprovar" não aprova; prévia diferente recusada', async () => {
  const a1 = await api(U.funA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: PIN_FUN, previa_hash: pendente.previa_hash })
  assert.equal(a1.status, 403)
  const a2 = await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: PIN_ADM, previa_hash: pendente.previa_hash })
  assert.equal(a2.status, 403)
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.admA, permissao: 'estoque.aprovar', permitido: true, pin: PIN_ADM })).status, 200)
  const a3 = await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: PIN_ADM, previa_hash: 'f'.repeat(64) })
  assert.equal(a3.status, 409)
  assert.deepEqual(eventos(pendente.id).filter((t) => t === 'aprovacao_negada').length, 2)
  const lista = await api(U.admA, 'GET', '/api/comandos/aprovacoes')
  assert.ok(lista.j.aprovacoes.some((c) => c.id === pendente.id))
})

test('PIN errado: conta as tentativas; 5 erradas → BLOQUEIO de 15 min (até o PIN certo é recusado)', async () => {
  const e1 = await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: '000001', previa_hash: pendente.previa_hash })
  assert.equal(e1.status, 403); assert.match(e1.j.error, /restantes: 4/)
  for (let i = 0; i < 3; i++) await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: '000001', previa_hash: pendente.previa_hash })
  const e5 = await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: '000001', previa_hash: pendente.previa_hash })
  assert.equal(e5.status, 423); assert.ok(e5.j.bloqueado_ate)
  const certoBloqueado = await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: PIN_ADM, previa_hash: pendente.previa_hash })
  assert.equal(certoBloqueado.status, 423)
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'desligado', pin: PIN_ADM })).status, 423, 'administração também bloqueia')
  // passam os 15 minutos
  registro.db.aprovacao_pins.find((p) => p.usuario_id === U.admA).bloqueado_ate = new Date(Date.now() - 1000).toISOString()
})

test('aprovado com PIN → SIMULADO: nada enviado, nada alterado, prova gravada, não aprova 2 vezes', async () => {
  registro.ops.length = 0
  const r = await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: PIN_ADM, previa_hash: pendente.previa_hash })
  assert.equal(r.status, 200); assert.equal(r.j.comando.estado, 'simulado')
  assert.equal(r.j.comando.resultado.simulacao, true); assert.equal(r.j.comando.resultado.enviado_ao_marketplace, false)
  assert.deepEqual(r.j.comando.resultado.o_que_seria_feito, [{ alvo: 'sku:SKU-1', antes: { estoque: 10 }, depois: { estoque: 7 } }])
  assert.equal(registro.db.products.find((p) => p.sku === 'SKU-1').estoque_atual, 10, 'estoque NÃO mudou')
  assert.ok(!registro.ops.some((o) => ['products', 'ml_accounts', 'estoque_movimentos'].includes(o.tabela) && o.acao !== 'select'), 'nenhuma gravação fora da Central')
  const prova = registro.db.comandos_aprovacoes.find((a) => a.comando_id === pendente.id)
  assert.equal(prova.aprovador_id, U.admA); assert.equal(prova.metodo, 'pin'); assert.equal(prova.previa_hash, pendente.previa_hash)
  assert.deepEqual(eventos(pendente.id).slice(-2), ['aprovado', 'simulado'])
  assert.equal((await api(U.admA, 'POST', `/api/comandos/${pendente.id}/aprovar`, { pin: PIN_ADM, previa_hash: pendente.previa_hash })).status, 409)
})

test('AUTOAPROVAÇÃO: admin que pediu NÃO aprova o próprio pedido, mesmo com "estoque.aprovar" e PIN certo', async () => {
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.admA, permissao: 'estoque.ajustar', permitido: true, pin: PIN_ADM })).status, 200)
  const minhas = (await api(U.admA, 'GET', '/api/comandos/acoes')).j.minhas_permissoes
  assert.ok(minhas.includes('estoque.aprovar') && minhas.includes('estoque.ajustar'), 'admin TEM a permissão de aprovar')
  const r = await pedir(U.admA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 8, motivo: 'auto' })
  assert.equal(r.status, 202)
  const a = await api(U.admA, 'POST', `/api/comandos/${r.j.comando.id}/aprovar`, { pin: PIN_ADM, previa_hash: r.j.comando.previa_hash })
  assert.equal(a.status, 403); assert.match(a.j.error, /não pode aprová-lo/)
  assert.equal(registro.db.comandos.find((c) => c.id === r.j.comando.id).estado, 'aguardando_aprovacao')
  assert.ok(!registro.db.comandos_aprovacoes.some((x) => x.comando_id === r.j.comando.id), 'nenhuma prova gravada')
  const neg = registro.db.comandos_eventos.filter((e) => e.comando_id === r.j.comando.id && e.tipo === 'aprovacao_negada')
  assert.deepEqual(neg.map((e) => e.dados), [{ motivo: 'autoaprovacao' }])
  assert.ok(!(await api(U.admA, 'GET', '/api/comandos/aprovacoes')).j.aprovacoes.some((c) => c.id === r.j.comando.id), 'o próprio pedido não aparece para aprovar')
  autoPendente = r.j.comando
})

let autoPendente
test('OUTRO usuário autorizado (com "estoque.aprovar" e PIN) aprova o pedido do admin normalmente', async () => {
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.fun2A, permissao: 'estoque.aprovar', permitido: true, pin: PIN_ADM })).status, 200)
  assert.equal((await api(U.fun2A, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: '305917' })).status, 200)
  assert.ok((await api(U.fun2A, 'GET', '/api/comandos/aprovacoes')).j.aprovacoes.some((c) => c.id === autoPendente.id))
  const a = await api(U.fun2A, 'POST', `/api/comandos/${autoPendente.id}/aprovar`, { pin: '305917', previa_hash: autoPendente.previa_hash })
  assert.equal(a.status, 200); assert.equal(a.j.comando.estado, 'simulado'); assert.equal(a.j.comando.aprovado_por, U.fun2A)
  assert.equal(registro.db.comandos_aprovacoes.find((x) => x.comando_id === autoPendente.id).aprovador_id, U.fun2A)
})

test('idempotência: repetir = MESMO comando; chave com outros parâmetros = 409; 6 chamadas SIMULTÂNEAS = 1 comando', async () => {
  const chave = 'chave-idem-' + crypto.randomUUID()
  const a = await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1' }, chave)
  const b = await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1' }, chave)
  assert.equal(b.status, 200); assert.equal(b.j.duplicado, true); assert.equal(b.j.comando.id, a.j.comando.id)
  assert.ok(eventos(a.j.comando.id).includes('duplicado'))
  assert.equal((await pedir(U.admA, 'estoque.consultar', { sku: 'OUTRO' }, chave)).status, 409)
  assert.equal((await pedir(U.funA, 'estoque.consultar', { sku: 'SKU-1' }, chave)).status, 409, 'outro usuário não reaproveita a chave')
  const chave2 = 'chave-simult-' + crypto.randomUUID()
  const rs = await Promise.all(Array.from({ length: 6 }, () => pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1' }, chave2)))
  assert.equal(new Set(rs.map((r) => r.j.comando.id)).size, 1)
  assert.equal(registro.db.comandos.filter((c) => c.chave_idempotencia === chave2).length, 1)
})

test('pagamento: sempre recusado; nunca chega a aprovado', async () => {
  const r = await pedir(U.admA, 'financeiro.pagar', { conta_pagar_id: 'cp-1' })
  assert.equal(r.status, 403); assert.equal(r.j.comando.estado, 'recusado'); assert.match(r.j.comando.erro, /nunca/)
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.admA, permissao: 'financeiro.pagar', permitido: true, pin: PIN_ADM })).status, 400)
})

test('modo: piloto/ativo (execução real) recusados; "desligado" recusa novos pedidos', async () => {
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'ativo', pin: PIN_ADM })).status, 400)
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'piloto', pin: PIN_ADM })).status, 400)
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'desligado' })).status, 403, 'sem PIN')
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'desligado', pin: PIN_ADM })).status, 200)
  const r = await pedir(U.funA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 3, motivo: 'x' })
  assert.equal(r.status, 409); assert.match(r.j.comando.erro, /desligada/)
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'simulacao', pin: PIN_ADM })).status, 200)
})

test('ação desligada DEPOIS do pedido: aprovação não simula — encerra sem executar', async () => {
  const r = await pedir(U.funA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 4, motivo: 'x' })
  await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'desligado', pin: PIN_ADM })
  const a = await api(U.admA, 'POST', `/api/comandos/${r.j.comando.id}/aprovar`, { pin: PIN_ADM, previa_hash: r.j.comando.previa_hash })
  assert.equal(a.status, 409); assert.equal(a.j.comando.estado, 'cancelado')
  await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'simulacao', pin: PIN_ADM })
})

test('pausa geral: ligar sem PIN; bloqueia pedidos e aprovações; desligar só com PIN', async () => {
  const p = await pedir(U.funA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 5, motivo: 'x' })
  assert.equal((await api(U.funA, 'POST', '/api/comandos/pausa/ligar', {})).status, 403, 'só admin')
  assert.equal((await api(U.admA, 'POST', '/api/comandos/pausa/ligar', { motivo: 'teste' })).status, 200)
  const novo = await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1' })
  assert.equal(novo.status, 423); assert.equal(novo.j.comando.estado, 'recusado')
  assert.equal((await api(U.admA, 'POST', `/api/comandos/${p.j.comando.id}/aprovar`, { pin: PIN_ADM, previa_hash: p.j.comando.previa_hash })).status, 423)
  assert.equal((await api(U.admA, 'POST', '/api/comandos/pausa/desligar', {})).status, 403, 'sem PIN')
  assert.equal((await api(U.admA, 'POST', '/api/comandos/pausa/desligar', { pin: PIN_ADM })).status, 200)
  assert.equal((await api(U.admA, 'GET', '/api/comandos/pausa')).j.pausa.pausa_geral, false)
})

test('prévia vencida: aprovação recusada e pedido EXPIRADO (auditado); rotina expira os vencidos', async () => {
  const r = await pedir(U.funA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 6, motivo: 'x' })
  registro.db.comandos.find((c) => c.id === r.j.comando.id).previa_expira_em = new Date(Date.now() - 1000).toISOString()
  const a = await api(U.admA, 'POST', `/api/comandos/${r.j.comando.id}/aprovar`, { pin: PIN_ADM, previa_hash: r.j.comando.previa_hash })
  assert.equal(a.status, 409); assert.equal(registro.db.comandos.find((c) => c.id === r.j.comando.id).estado, 'expirado')
  assert.ok(eventos(r.j.comando.id).includes('expirado'))
})

test('cancelar: quem pediu cancela; outro funcionário não vê nem cancela', async () => {
  // o outro funcionário perde a permissão de aprovar (com ela, ele VÊ os pendentes para poder aprovar)
  assert.equal((await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.fun2A, permissao: 'estoque.aprovar', permitido: false, pin: PIN_ADM })).status, 200)
  const r = await pedir(U.funA, 'estoque.ajustar', { sku: 'SKU-1', novo_estoque: 2, motivo: 'x' })
  assert.equal((await api(U.fun2A, 'GET', `/api/comandos/${r.j.comando.id}`)).status, 404)
  assert.equal((await api(U.fun2A, 'POST', `/api/comandos/${r.j.comando.id}/cancelar`)).status, 403)
  const c = await api(U.funA, 'POST', `/api/comandos/${r.j.comando.id}/cancelar`)
  assert.equal(c.status, 200); assert.equal(c.j.comando.estado, 'cancelado')
  const lista = await api(U.fun2A, 'GET', '/api/comandos')
  assert.ok(lista.j.comandos.every((x) => x.usuario_id === U.fun2A), 'funcionário só vê os próprios')
})

test('auditoria: detalhe traz a sequência de eventos do pedido', async () => {
  const d = await api(U.admA, 'GET', `/api/comandos/${pendente.id}`)
  assert.equal(d.status, 200)
  assert.deepEqual(d.j.eventos.map((e) => e.tipo), eventos(pendente.id))
  assert.equal(d.j.itens.length, 1)
})

test('falhas: auditoria indisponível interrompe o pedido; erro interno nunca é devolvido cru', async () => {
  registro.falhas['comandos_eventos.insert'] = { message: 'relation "comandos_eventos" detalhe interno XYZ' }
  const r = await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1' })
  delete registro.falhas['comandos_eventos.insert']
  assert.equal(r.status, 500); assert.ok(!r.texto.includes('XYZ'))
  assert.ok(registro.logs.some((l) => /CRÍTICO: evento de auditoria "criado"/.test(l)))
  registro.falhas['comandos.insert'] = { message: 'falha interna ABC' }
  const r2 = await pedir(U.admA, 'estoque.consultar', { sku: 'SKU-1' })
  delete registro.falhas['comandos.insert']
  assert.equal(r2.status, 500); assert.ok(!r2.texto.includes('ABC'))
  assert.ok(registro.logs.every((l) => !l.includes('ABC') && !l.includes('XYZ')), 'mensagem interna do banco fora do log')
})

test('SEGREDOS: nenhuma resposta, log, evento ou prévia contém token, PIN ou senha', async () => {
  const tudo = respostas.join('\n') + '\n' + registro.logs.join('\n') + '\n' + JSON.stringify(registro.db.comandos_eventos) + '\n' + JSON.stringify(registro.db.comandos) + '\n' + JSON.stringify(registro.db.comandos_itens)
  for (const s of [SEGREDO, SENHA, PIN_ADM, PIN_FUN, '305917']) assert.ok(!tudo.includes(s), `vazou: ${s.slice(0, 6)}…`)
})
