// ETAPA 2 (02/12/2026, revisão 03/12): travas contra sobreposição das rotinas automáticas (src/rotinas.js)
// Regra testada: uma rotina NUNCA tem duas execuções trabalhando ao mesmo tempo — nem depois do limite de tempo.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarRotinas, pararSeCancelado } = require('../src/rotinas')

const dorme = (ms) => new Promise((ok) => setTimeout(ok, ms))
const MIN = 60 * 1000
// relógio simulado: o tempo só anda quando o teste manda (15 minutos "passam" na hora)
function relogio() {
  let agora = 1_000_000; const timers = []
  return {
    agora: () => agora,
    agendarTimer: (fn, ms) => { const t = { quando: agora + ms, fn, ativo: true }; timers.push(t); return t },
    cancelarTimer: (t) => { if (t) t.ativo = false },
    async avancar(ms) { agora += ms; for (const t of timers) if (t.ativo && t.quando <= agora) { t.ativo = false; t.fn() } await dorme(5) }
  }
}

test('ROTINAS — cron: o 2º e o 3º disparo com a rotina rodando são PULADOS (aviso); depois que termina, roda de novo', async () => {
  const logs = []; const r = criarRotinas({ log: (m) => logs.push(m) })
  let execucoes = 0, simultaneas = 0, max = 0
  const fn = async () => { execucoes++; simultaneas++; max = Math.max(max, simultaneas); await dorme(60); simultaneas--; return 'ok' }
  const cron = r.agendada('pedidos', fn)
  assert.deepEqual(await Promise.all([cron(), cron(), cron()]), ['ok', { pulada: true }, { pulada: true }])
  assert.equal(execucoes, 1); assert.equal(max, 1)
  assert.equal(logs.filter((l) => /pedidos: a execução anterior ainda está em andamento .* este disparo foi pulado/.test(l)).length, 2)
  assert.equal(await cron(), 'ok'); assert.equal(execucoes, 2); assert.deepEqual(r.estado(), [])
})

test('ROTINAS — disparo MANUAL com a rotina rodando ESPERA a execução em andamento (não inicia outra) e recebe o resultado dela', async () => {
  const r = criarRotinas({ log: () => {} }); let execucoes = 0
  const fn = async () => { execucoes++; await dorme(50); return 'resultado-' + execucoes }
  const [a, b, c] = await Promise.all([r.agendada('pedidos', fn)(), r.manual('pedidos', fn), r.manual('pedidos', fn)])
  assert.equal(execucoes, 1); assert.deepEqual([a, b, c], ['resultado-1', 'resultado-1', 'resultado-1'])
  assert.equal(await r.manual('pedidos', fn), 'resultado-2', 'sem nada rodando, o manual inicia normalmente')
})

test('ROTINAS — ERRO libera a trava (cron e manual), inclusive erro lançado na hora (função não-async); o erro vai para o log', async () => {
  const logs = []; const r = criarRotinas({ log: (m) => logs.push(m) }); let n = 0
  const fn = async () => { n++; if (n === 1) throw new Error('banco fora do ar'); return 'voltou' }
  const cron = r.agendada('entregas', fn)
  assert.equal(await cron(), undefined); assert.ok(logs.some((l) => /entregas: banco fora do ar/.test(l)))
  assert.equal(await cron(), 'voltou'); assert.deepEqual(r.estado(), [])
  await assert.rejects(r.manual('entregas', async () => { throw new Error('x') }), /x/); assert.deepEqual(r.estado(), [])
  const sincrono = () => { throw new Error('falhou na hora') }
  assert.equal(await r.agendada('perguntas', sincrono)(), undefined); assert.deepEqual(r.estado(), [], 'erro síncrono não deixa trava presa')
  assert.equal(await r.agendada('perguntas', async () => 'ok')(), 'ok')
})

test('ROTINAS — PRESA por mais de 15 min (simulados) e que NÃO atende o cancelamento: NENHUMA 2ª execução; cancelamento pedido; erro no log a cada disparo; só libera quando ela realmente termina', async () => {
  const rel = relogio(); const logs = []; const r = criarRotinas({ log: (m) => logs.push(m), agora: rel.agora, agendarTimer: rel.agendarTimer, cancelarTimer: rel.cancelarTimer })
  let execucoes = 0, simultaneas = 0, max = 0, soltar; let sinalRecebido = null
  const fn = async ({ signal }) => {
    execucoes++; simultaneas++; max = Math.max(max, simultaneas); sinalRecebido = signal
    if (execucoes === 1) await new Promise((ok) => { soltar = ok })      // presa (ignora o signal de propósito)
    simultaneas--; return 'fim-' + execucoes
  }
  const cron = r.agendada('pedidos', fn, { limiteMs: 15 * MIN })
  const primeira = cron()
  await rel.avancar(5 * MIN); assert.deepEqual(await cron(), { pulada: true }, '5 min: pula')
  await rel.avancar(10 * MIN)                                            // 15 min: o temporizador pede o cancelamento
  assert.equal(sinalRecebido.aborted, true, 'o AbortSignal entregue à rotina foi acionado')
  assert.equal(sinalRecebido.reason.codigo, 'ROTINA_CANCELADA')
  assert.ok(logs.some((l) => /pedidos: passou do limite de 15 min — cancelamento solicitado\. A trava continua/.test(l)))
  await rel.avancar(1 * MIN); assert.deepEqual(await cron(), { pulada: true }, '16 min: continua sem sobrepor')
  await rel.avancar(14 * MIN); assert.deepEqual(await r.agendada('pedidos', fn, { limiteMs: 15 * MIN })(), { pulada: true }, '30 min: continua sem sobrepor')
  const manualDurante = r.manual('pedidos', fn)                          // botão durante a trava: espera, não inicia
  assert.equal(execucoes, 1, 'NUNCA iniciou uma 2ª execução'); assert.equal(max, 1)
  assert.equal(logs.filter((l) => /ainda NÃO terminou .* nenhuma nova foi iniciada/.test(l)).length, 3, 'erro registrado a cada disparo depois do limite')
  assert.deepEqual(r.estado().map((e) => [e.nome, e.cancelamento_pedido]), [['pedidos', true]])
  soltar()                                                               // a operação presa finalmente termina
  assert.equal(await primeira, 'fim-1'); assert.equal(await manualDurante, 'fim-1', 'o manual recebeu o resultado da execução que esperou')
  assert.ok(logs.some((l) => /pedidos: a execução cancelada parou .* trava liberada/.test(l)))
  assert.deepEqual(r.estado(), [])
  assert.equal(await cron(), 'fim-2', 'só depois que ela parou, o próximo disparo roda'); assert.equal(max, 1)
})

test('ROTINAS — CANCELAMENTO real: rotina que atende o AbortSignal para no limite, libera a trava e o próximo disparo roda; o manual que esperava recebe { cancelada: true }', async () => {
  const rel = relogio(); const logs = []; const r = criarRotinas({ log: (m) => logs.push(m), agora: rel.agora, agendarTimer: rel.agendarTimer, cancelarTimer: rel.cancelarTimer })
  let execucoes = 0
  const fn = async ({ signal }) => {
    execucoes++
    if (execucoes === 1) await new Promise((ok, falha) => signal.addEventListener('abort', () => falha(signal.reason)))   // ex.: chamada HTTP com signal
    return 'ok-' + execucoes
  }
  const cron = r.agendada('pedidos', fn, { limiteMs: 15 * MIN })
  const primeira = cron(); const manual = r.manual('pedidos', fn)
  await rel.avancar(15 * MIN)
  assert.equal(await primeira, undefined); assert.deepEqual(await manual, { cancelada: true })
  assert.ok(logs.some((l) => /pedidos: execução cancelada por tempo/.test(l)))
  assert.deepEqual(r.estado(), [])
  assert.equal(await cron(), 'ok-2'); assert.equal(execucoes, 2)
})

test('ROTINAS — cancelamento NUNCA interrompe um trecho que não pode ser dividido (gravar pedido + baixar estoque): a rotina termina o trecho e para no próximo ponto seguro', async () => {
  const rel = relogio(); const r = criarRotinas({ log: () => {}, agora: rel.agora, agendarTimer: rel.agendarTimer, cancelarTimer: rel.cancelarTimer })
  const gravados = [], baixas = []; let liberarGravacao
  const fn = async ({ signal }) => {
    for (const pedido of ['P1', 'P2', 'P3']) {
      pararSeCancelado(signal)                                             // ponto seguro: entre um pedido e outro
      if (pedido === 'P2') await new Promise((ok) => { liberarGravacao = ok })   // gravação lenta (não pode ser abortada)
      gravados.push(pedido); baixas.push(pedido)                          // gravar + baixar: sempre juntos
    }
    return 'completo'
  }
  const p = r.executar('pedidos', fn, { limiteMs: 15 * MIN }).promessa
  await rel.avancar(16 * MIN)                                            // cancelamento pedido no meio do P2
  liberarGravacao()
  await assert.rejects(p, (e) => e.codigo === 'ROTINA_CANCELADA')
  assert.deepEqual(gravados, ['P1', 'P2']); assert.deepEqual(baixas, gravados, 'nenhum pedido gravado sem a baixa; P3 fica para o próximo ciclo')
  assert.deepEqual(r.estado(), [])
})

test('ROTINAS — rotinas DIFERENTES continuam independentes (como antes); o temporizador de limite é desligado quando a rotina termina', async () => {
  const rel = relogio(); const logs = []; const r = criarRotinas({ log: (m) => logs.push(m), agora: rel.agora, agendarTimer: rel.agendarTimer, cancelarTimer: rel.cancelarTimer })
  let simultaneas = 0, max = 0
  const fn = async () => { simultaneas++; max = Math.max(max, simultaneas); await dorme(40); simultaneas-- }
  await Promise.all([r.agendada('pedidos', fn)(), r.agendada('entregas', fn)(), r.agendada('perguntas', fn)()])
  assert.equal(max, 3)
  await rel.avancar(60 * MIN); assert.ok(!logs.some((l) => /cancelamento/.test(l)), 'rotina que já terminou não recebe cancelamento atrasado')
})
