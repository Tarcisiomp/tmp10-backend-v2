// ETAPA 1 — MOTOR REAL da Central (src/comandos/) contra PostgreSQL LOCAL REAL com os GATILHOS do SQL 41 e 44,
// conectado COMO service_role (as permissões que o backend terá no Supabase). Prova que backend e banco concordam:
// o fluxo certo passa; os atalhos são barrados pelo banco mesmo que o backend tente.
// Rodar: TESTE_PG_URL=postgres://postgres:<senha>@127.0.0.1:5432/postgres node --test test/central-pg.test.js
// Sem TESTE_PG_URL: PULADO. Nunca use o Supabase real.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { Client, Pool } = require('pg')
const { criarSbPg } = require('./apoio-supabase-pg')
const RAIZ = path.join(__dirname, '..', '..', '..')
const { criarMotor } = require(path.join(RAIZ, 'src/comandos/motor'))
const { criarPermissoes } = require(path.join(RAIZ, 'src/comandos/permissoes'))
const { criarPin } = require(path.join(RAIZ, 'src/comandos/pin'))
const SQL = path.join(__dirname, '..', '..', 'sql')
const URL_BASE = process.env.TESTE_PG_URL
const opc = { skip: URL_BASE ? false : 'sem TESTE_PG_URL (PostgreSQL local de teste)' }

const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222'
const ADM = { id: 'a0000000-0000-0000-0000-00000000000a', empresa_id: A, role: 'admin', active: true, is_vendedor_externo: false }
const FUN = { id: 'a0000000-0000-0000-0000-0000000000f1', empresa_id: A, role: 'employee', active: true, is_vendedor_externo: false }
const ADM2 = { id: 'a0000000-0000-0000-0000-0000000000a2', empresa_id: A, role: 'admin', active: true, is_vendedor_externo: false }
const ADMB = { id: 'b0000000-0000-0000-0000-00000000000b', empresa_id: B, role: 'admin', active: true, is_vendedor_externo: false }
const PIN = '482915'
let dono, pool, sb, motor, permissoes, pin, servico
const logs = []

before(async () => {
  if (!URL_BASE) return
  const adm = new Client({ connectionString: URL_BASE }); await adm.connect()
  await adm.query('drop database if exists tmp10_teste_central'); await adm.query('create database tmp10_teste_central'); await adm.end()
  const url = URL_BASE.replace(/\/[^/]*$/, '/tmp10_teste_central')
  dono = new Client({ connectionString: url }); await dono.connect()
  await dono.query(fs.readFileSync(path.join(SQL, 'testes/esquema-simulado-para-teste.sql'), 'utf8'))
  // colunas/tabelas do TMP10 que o catálogo lê (iguais às de produção, só as usadas)
  await dono.query(`alter table public.users add column if not exists name text, add column if not exists is_vendedor_externo boolean default false;
    update public.users set role = 'employee' where role = 'funcionario';
    create table public.products (id uuid primary key default gen_random_uuid(), empresa_id uuid, sku text, name text, estoque_atual int, preco_venda numeric, active boolean default true);
    create table public.ml_orders (id uuid primary key default gen_random_uuid(), empresa_id uuid, ml_order_id text, account_nickname text);
    grant select on public.products, public.ml_orders to service_role;
    insert into public.products (empresa_id, sku, name, estoque_atual) values ('${A}', 'SKU-1', 'Telinha', 10), ('${B}', 'SKU-B', 'Da B', 99);`)
  for (const f of ['41-etapa1-central-comandos.sql', '44-etapa1-testemunha-fila.sql']) await dono.query(fs.readFileSync(path.join(SQL, f), 'utf8'))
  pool = new Pool({ connectionString: url, max: 10, options: '-c role=service_role' })
  sb = criarSbPg(pool)
  const log = (m) => logs.push(String(m))
  permissoes = criarPermissoes({ sb, log }); pin = criarPin({ sb, log })
  servico = { calcularDRE: async () => ({ resumo: { pedidos: 3, faturamento: 150, ticket_medio: 50, lucro: 40 } }) }
  motor = criarMotor({ sb, permissoes, pin, servicos: { inteligencia: servico }, log })
  await permissoes.garantirConfigPadrao(A); await permissoes.garantirPadraoAdmin(A, ADM)
})
after(async () => { if (pool) await pool.end(); if (dono) await dono.end() })

const chave = () => 'pg-' + require('crypto').randomUUID()
const tipos = async (id) => (await dono.query('select tipo from comandos_eventos where comando_id = $1 order by id', [id])).rows.map((r) => r.tipo)
const estado = async (id) => (await dono.query('select estado from comandos where id = $1', [id])).rows[0].estado

test('PG1 — consulta: fluxo completo aceito pelos gatilhos; hash calculado pelo banco; eventos encadeados', opc, async () => {
  const r = await motor.criar({ usuario: ADM, empresaId: A, origem: 'navegador', acao: 'estoque.consultar', parametros: { sku: 'SKU-1' }, chave: chave() })
  assert.equal(r.status, 200); assert.equal(r.comando.estado, 'concluido'); assert.equal(r.comando.resultado.resposta.estoque_atual, 10)
  const c = (await dono.query('select parametros_hash, previa_hash from comandos where id = $1', [r.comando.id])).rows[0]
  assert.match(c.parametros_hash, /^[0-9a-f]{64}$/); assert.notEqual(c.parametros_hash, 'calculado-pelo-banco')
  assert.deepEqual(await tipos(r.comando.id), ['criado', 'validado', 'previa', 'concluido'])
  const ev = (await dono.query('select hash, hash_anterior from comandos_eventos where empresa_id = $1 order by id', [A])).rows
  for (let i = 1; i < ev.length; i++) assert.equal(ev[i].hash_anterior, ev[i - 1].hash, 'cadeia de hash contínua')
})

test('PG2 — admin começa só com consultas (gravadas no banco); funcionário sem nada', opc, async () => {
  const p = (await dono.query('select usuario_id, permissao from permissoes_usuario where permitido order by permissao')).rows
  assert.deepEqual(p.map((x) => x.permissao), ['contas.listar', 'estoque.consultar', 'vendas.resumo'])
  assert.ok(p.every((x) => x.usuario_id === ADM.id))
  const r = await motor.criar({ usuario: FUN, empresaId: A, origem: 'navegador', acao: 'estoque.consultar', parametros: { sku: 'SKU-1' }, chave: chave() })
  assert.equal(r.status, 403); assert.equal(await estado(r.comando.id), 'recusado')
})

let pend
test('PG3 — alteração: prévia → aguardando → PIN → aprovado → SIMULADO; prova no banco; produto intacto', opc, async () => {
  await permissoes.definir(A, ADM, FUN.id, 'estoque.ajustar', true)
  await permissoes.definir(A, ADM, ADM.id, 'estoque.aprovar', true)
  await pin.definir(ADM.id, A, PIN)
  const r = await motor.criar({ usuario: FUN, empresaId: A, origem: 'navegador', acao: 'estoque.ajustar', parametros: { sku: 'SKU-1', novo_estoque: 7, motivo: 'contagem' }, chave: chave() })
  assert.equal(r.status, 202); assert.equal(r.comando.estado, 'aguardando_aprovacao'); assert.match(r.comando.previa_hash, /^[0-9a-f]{64}$/)
  pend = r.comando
  await assert.rejects(() => motor.aprovar({ usuario: ADM, empresaId: A, id: pend.id, pin: '000001', previaHash: pend.previa_hash }), /PIN incorreto/)
  const a = await motor.aprovar({ usuario: ADM, empresaId: A, id: pend.id, pin: PIN, previaHash: pend.previa_hash })
  assert.equal(a.status, 200); assert.equal(a.comando.estado, 'simulado'); assert.equal(a.comando.resultado.enviado_ao_marketplace, false)
  assert.deepEqual(await tipos(pend.id), ['criado', 'validado', 'previa', 'aprovacao_pedida', 'aprovacao_negada', 'aprovado', 'simulado'])
  const prova = (await dono.query('select aprovador_id, metodo from comandos_aprovacoes where comando_id = $1', [pend.id])).rows[0]
  assert.deepEqual(prova, { aprovador_id: ADM.id, metodo: 'pin' })
  assert.equal((await dono.query(`select estoque_atual from products where sku = 'SKU-1'`)).rows[0].estoque_atual, 10)
  const pinLinha = (await dono.query('select pin_hash from aprovacao_pins where usuario_id = $1', [ADM.id])).rows[0]
  assert.match(pinLinha.pin_hash, /^scrypt\$/); assert.ok(!pinLinha.pin_hash.includes(PIN))
})

test('PG4 — 2ª camada: atalhos feitos direto no banco pelo service_role são RECUSADOS pelos gatilhos', opc, async () => {
  const r = await motor.criar({ usuario: FUN, empresaId: A, origem: 'navegador', acao: 'estoque.ajustar', parametros: { sku: 'SKU-1', novo_estoque: 3, motivo: 'x' }, chave: chave() })
  const id = r.comando.id
  const tentar = (sql, p = []) => pool.query(sql, p)
  await assert.rejects(() => tentar(`update comandos set estado = 'simulado' where id = $1`, [id]), /transição não permitida/)
  await assert.rejects(() => tentar(`update comandos set estado = 'aprovado', aprovado_por = $2, metodo_aprovacao = 'pin' where id = $1`, [id, ADM.id]), /sem prova/)
  await assert.rejects(() => tentar(`insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) values ($1, $2, $3, 'pin', 'x')`, [id, A, ADM.id]), /não corresponde/)
  await assert.rejects(() => tentar(`insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select $1, $2, $3, 'pin', previa_hash from comandos where id = $1`, [id, A, FUN.id]), /autoaprovação proibida/)
  await assert.rejects(() => tentar(`insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select $1, $2, $3, 'pin', previa_hash from comandos where id = $1`, [id, A, ADM2.id]), /sem permissão de aprovar/)
  await assert.rejects(() => tentar(`insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco, estado) values ($1, $2, 'navegador', 'estoque.ajustar', 'h', 'pg-atalho-01', 'estoque', 'aprovado')`, [A, ADM.id]), /nascer como recebido/)
  await assert.rejects(() => tentar(`update comandos_config set modo = 'ativo' where empresa_id = $1 and acao = 'estoque.ajustar' returning 1`, [A]).then(() => tentar(`update comandos set estado = 'simulado' where id = $1`, [pend.id])), /estado final/)
  await tentar(`update comandos_config set modo = 'simulacao' where empresa_id = $1 and acao = 'estoque.ajustar'`, [A])
  await assert.rejects(() => tentar(`delete from comandos_eventos where comando_id = $1`, [id]), /permission denied/)
  await assert.rejects(() => tentar(`update comandos_aprovacoes set previa_hash = 'x'`), /permission denied/)
  assert.equal(await estado(id), 'aguardando_aprovacao', 'nada mudou')
})

test('PG5 — idempotência com 8 chamadas SIMULTÂNEAS: 1 comando no banco, todas devolvem o mesmo', opc, async () => {
  const k = chave()
  const rs = await Promise.all(Array.from({ length: 8 }, () => motor.criar({ usuario: ADM, empresaId: A, origem: 'navegador', acao: 'estoque.consultar', parametros: { sku: 'SKU-1' }, chave: k }).catch((e) => ({ erro: e.message }))))
  const ids = new Set(rs.filter((r) => r.comando).map((r) => r.comando.id))
  assert.equal(ids.size, 1, JSON.stringify(rs.filter((r) => r.erro)))
  assert.equal(Number((await dono.query('select count(*) from comandos where chave_idempotencia = $1', [k])).rows[0].count), 1)
})

test('PG6 — isolamento: empresa B não vê o pedido de A; consulta de A não acha o SKU de B', opc, async () => {
  await assert.rejects(() => motor.detalhe({ usuario: ADMB, empresaId: B, id: pend.id }), /não encontrado/)
  await assert.rejects(() => motor.aprovar({ usuario: ADMB, empresaId: B, id: pend.id, pin: PIN, previaHash: pend.previa_hash }), /não encontrado/)
  const r = await motor.criar({ usuario: ADM, empresaId: A, origem: 'navegador', acao: 'estoque.consultar', parametros: { sku: 'SKU-B' }, chave: chave() })
  assert.deepEqual(r.comando.resultado.resposta, { sku: 'SKU-B', encontrado: false })
})

test('PG7 — pausa geral: pedido novo recusado (registrado) e aprovação suspensa; banco também barra', opc, async () => {
  const p = await motor.criar({ usuario: FUN, empresaId: A, origem: 'navegador', acao: 'estoque.ajustar', parametros: { sku: 'SKU-1', novo_estoque: 4, motivo: 'x' }, chave: chave() })
  await motor.definirPausa({ usuario: ADM, empresaId: A, ligar: true, motivo: 'teste' })
  const r = await motor.criar({ usuario: ADM, empresaId: A, origem: 'navegador', acao: 'estoque.consultar', parametros: { sku: 'SKU-1' }, chave: chave() })
  assert.equal(r.status, 423); assert.equal(await estado(r.comando.id), 'recusado')
  await assert.rejects(() => motor.aprovar({ usuario: ADM, empresaId: A, id: p.comando.id, pin: PIN, previaHash: p.comando.previa_hash }), /PAUSA/)
  await assert.rejects(() => pool.query(`insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select id, empresa_id, $2, 'pin', previa_hash from comandos where id = $1`, [p.comando.id, ADM.id]), /PAUSA/)
  await motor.definirPausa({ usuario: ADM, empresaId: A, ligar: false })
})

test('PG8 — expiração: prévia vencida vira EXPIRADO pela rotina (aceito pelo banco, auditado)', opc, async () => {
  const p = await motor.criar({ usuario: FUN, empresaId: A, origem: 'navegador', acao: 'estoque.ajustar', parametros: { sku: 'SKU-1', novo_estoque: 5, motivo: 'x' }, chave: chave() })
  await dono.query(`alter table comandos disable trigger tmp10_cmd_fluxo; alter table comandos disable trigger tmp10_cmd_imutaveis;
    update comandos set previa_expira_em = now() - interval '1 second' where id = '${p.comando.id}';
    alter table comandos enable trigger tmp10_cmd_fluxo; alter table comandos enable trigger tmp10_cmd_imutaveis;`)
  const r = await motor.expirarVencidos()
  assert.ok(r.expirados >= 1); assert.equal(await estado(p.comando.id), 'expirado')
  assert.ok((await tipos(p.comando.id)).includes('expirado'))
})

test('PG9 — pagamento recusado; modo real recusado; PIN bloqueia após 5 erros (gravado no banco)', opc, async () => {
  const r = await motor.criar({ usuario: ADM, empresaId: A, origem: 'navegador', acao: 'financeiro.pagar', parametros: { conta_pagar_id: 'cp-1' }, chave: chave() })
  assert.equal(r.status, 403); assert.equal(await estado(r.comando.id), 'recusado')
  await assert.rejects(() => permissoes.definirModo(A, ADM, 'estoque.ajustar', 'ativo'), /só é possível/)
  for (let i = 0; i < 5; i++) await pin.conferir(ADM.id, A, '000001')
  const linha = (await dono.query('select bloqueado_ate from aprovacao_pins where usuario_id = $1', [ADM.id])).rows[0]
  assert.ok(new Date(linha.bloqueado_ate) > new Date())
  assert.equal((await pin.conferir(ADM.id, A, PIN)).ok, false)
})

test('PG10 — auditoria íntegra (verificação 43) e nenhum PIN em eventos/logs', opc, async () => {
  const sql43 = fs.readFileSync(path.join(SQL, '43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql'), 'utf8')
  const r = await dono.query(sql43)
  const linhas = (Array.isArray(r) ? r[r.length - 1] : r).rows
  assert.equal(linhas.length, 2)
  assert.ok(linhas.every((l) => /^íntegra/.test(l.resultado)), JSON.stringify(linhas.map((l) => l.resultado)))
  assert.ok(Number(linhas.find((l) => l.empresa_id === A).eventos) > 20)
  // controle negativo: o DONO adultera um evento (desligando o gatilho) → a verificação 43 acusa
  await dono.query(`begin; alter table comandos_eventos disable trigger user;
    update comandos_eventos set dados = '{"adulterado":true}' where id = (select min(id) from comandos_eventos where empresa_id = '${A}');`)
  const r2 = await dono.query(sql43)
  const l2 = (Array.isArray(r2) ? r2[r2.length - 1] : r2).rows
  await dono.query('rollback')
  assert.ok(!/^íntegra/.test(l2.find((l) => l.empresa_id === A).resultado), 'adulteração detectada: ' + l2.find((l) => l.empresa_id === A).resultado)
  const ev = JSON.stringify((await dono.query('select dados from comandos_eventos')).rows)
  assert.ok(!ev.includes(PIN) && !logs.join('\n').includes(PIN))
})

test('PG11 — 30 eventos de auditoria gravados AO MESMO TEMPO: a cadeia continua em ordem e íntegra (correção do 12/12)', opc, async () => {
  const id = (await dono.query(`select id from comandos where empresa_id = $1 order by criado_em limit 1`, [A])).rows[0].id
  await Promise.all(Array.from({ length: 30 }, (_, i) => pool.query(`insert into comandos_eventos (comando_id, empresa_id, usuario_id, tipo, dados) values ($1, $2, null, 'duplicado', $3)`, [id, A, JSON.stringify({ n: i })])))
  const ev = (await dono.query('select id, hash, hash_anterior from comandos_eventos where empresa_id = $1 order by id', [A])).rows
  for (let i = 1; i < ev.length; i++) assert.equal(ev[i].hash_anterior, ev[i - 1].hash, `evento ${ev[i].id} fora de ordem`)
  const r = await dono.query(fs.readFileSync(path.join(SQL, '43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql'), 'utf8'))
  const l = (Array.isArray(r) ? r[r.length - 1] : r).rows.find((x) => x.empresa_id === A)
  assert.match(l.resultado, /^íntegra/)
})


test('PG12 — AUTOAPROVAÇÃO: admin pede, TEM "estoque.aprovar" e PIN certo → bloqueado no backend E no banco; outro admin autorizado aprova', opc, async () => {
  await permissoes.definir(A, ADM, ADM.id, 'estoque.ajustar', true)
  assert.equal(await permissoes.permitido(A, ADM, 'estoque.aprovar'), true, 'admin tem a permissão de aprovar')
  await dono.query(`update aprovacao_pins set tentativas_falhas = 0, bloqueado_ate = null where usuario_id = $1`, [ADM.id])
  const r = await motor.criar({ usuario: ADM, empresaId: A, origem: 'navegador', acao: 'estoque.ajustar', parametros: { sku: 'SKU-1', novo_estoque: 9, motivo: 'auto' }, chave: chave() })
  assert.equal(r.status, 202)
  await assert.rejects(() => motor.aprovar({ usuario: ADM, empresaId: A, id: r.comando.id, pin: PIN, previaHash: r.comando.previa_hash }), /não pode aprová-lo/)
  // 2ª camada: o mesmo atalho DIRETO no banco (como service_role) é recusado pelo gatilho
  await assert.rejects(() => pool.query(`insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select id, empresa_id, usuario_id, 'pin', previa_hash from comandos where id = $1`, [r.comando.id]), /autoaprovação proibida/)
  await assert.rejects(() => pool.query(`update comandos set estado = 'aprovado', aprovado_por = usuario_id, metodo_aprovacao = 'pin' where id = $1`, [r.comando.id]), /autoaprovação proibida/)
  assert.equal(await estado(r.comando.id), 'aguardando_aprovacao')
  // outro administrador autorizado
  await permissoes.definir(A, ADM, ADM2.id, 'estoque.aprovar', true)
  await pin.definir(ADM2.id, A, '730264')
  const a = await motor.aprovar({ usuario: ADM2, empresaId: A, id: r.comando.id, pin: '730264', previaHash: r.comando.previa_hash })
  assert.equal(a.comando.estado, 'simulado')
  assert.equal((await dono.query('select aprovador_id from comandos_aprovacoes where comando_id = $1', [r.comando.id])).rows[0].aprovador_id, ADM2.id)
})

// conexões INDEPENDENTES: cada tentativa usa o SEU cliente PostgreSQL (como instâncias diferentes do backend)
async function conexoes(n) {
  const url = URL_BASE.replace(/\/[^/]*$/, '/tmp10_teste_central')
  const cs = []
  for (let i = 0; i < n; i++) { const c = new Client({ connectionString: url, options: '-c role=service_role' }); await c.connect(); cs.push(c) }
  return { pins: cs.map((c) => criarPin({ sb: criarSbPg(c), log: () => {} })), fechar: () => Promise.all(cs.map((c) => c.end())) }
}
const estadoPin = async (u) => (await dono.query(`select tentativas_falhas, coalesce(bloqueado_ate > now(), false) as bloqueado, round(extract(epoch from bloqueado_ate - now())) as segundos from aprovacao_pins where usuario_id = $1`, [u])).rows[0]

test('PG13 — PIN: 5 erros SEQUENCIAIS → bloqueio de 15 min (relógio do banco); PIN certo recusado no bloqueio; vencido, libera', opc, async () => {
  await pin.definir(FUN.id, A, '305917')
  for (let i = 1; i <= 4; i++) assert.equal((await pin.conferir(FUN.id, A, '000001')).restantes, 5 - i)
  const b = await pin.conferir(FUN.id, A, '000001')
  assert.equal(b.restantes, 0)
  const e = await estadoPin(FUN.id)
  assert.equal(e.tentativas_falhas, 5); assert.equal(e.bloqueado, true); assert.ok(Number(e.segundos) >= 899 && Number(e.segundos) <= 900, `bloqueio de ${e.segundos} s`)
  assert.equal((await pin.conferir(FUN.id, A, '305917')).ok, false, 'PIN certo durante o bloqueio')
  // passam os 15 minutos (o bloqueio é movido para o passado no banco; não dá para esperar 15 min no teste)
  await dono.query(`update aprovacao_pins set bloqueado_ate = now() - interval '1 second' where usuario_id = $1`, [FUN.id])
  assert.equal((await pin.conferir(FUN.id, A, '305917')).ok, true)
  assert.equal((await estadoPin(FUN.id)).tentativas_falhas, 0)
})

test('PG14 — PIN: erros SIMULTÂNEOS em CONEXÕES INDEPENDENTES — nenhum se perde (3 → 3) e 8 → bloqueio com 5', opc, async () => {
  for (const [n, esperado, bloqueado] of [[3, 3, false], [8, 5, true]]) {
    await dono.query(`update aprovacao_pins set tentativas_falhas = 0, bloqueado_ate = null where usuario_id = $1`, [FUN.id])
    const { pins, fechar } = await conexoes(n)
    const rs = await Promise.all(pins.map((p) => p.conferir(FUN.id, A, '000001')))
    await fechar()
    const e = await estadoPin(FUN.id)
    assert.equal(e.tentativas_falhas, esperado, `${n} simultâneos`); assert.equal(e.bloqueado, bloqueado)
    if (!bloqueado) assert.deepEqual(rs.map((r) => r.restantes).sort(), [2, 3, 4], 'cada conexão viu uma contagem diferente')
    else { assert.ok(rs.every((r) => r.ok === false)); assert.equal(rs.filter((r) => r.restantes === 0).length, 4) }
  }
})

test('PG15 — PIN: certo e errados AO MESMO TEMPO perto do limite — o certo nunca "fura" um bloqueio gravado antes dele', opc, async () => {
  for (let rodada = 0; rodada < 5; rodada++) {
    await dono.query(`update aprovacao_pins set tentativas_falhas = 4, bloqueado_ate = null where usuario_id = $1`, [FUN.id])
    const { pins, fechar } = await conexoes(4)
    const rs = await Promise.all([pins[0].conferir(FUN.id, A, '000001'), pins[1].conferir(FUN.id, A, '305917'), pins[2].conferir(FUN.id, A, '000001'), pins[3].conferir(FUN.id, A, '000001')])
    await fechar()
    const e = await estadoPin(FUN.id)
    // ou o certo veio antes (zerou e os errados recomeçam a contar) ou depois do bloqueio (recusado): nunca os dois
    if (rs[1].ok) assert.ok(e.tentativas_falhas <= 3 || e.bloqueado === true)
    else assert.equal(e.bloqueado, true, 'se o certo foi recusado, é porque o banco já estava bloqueado')
  }
})
