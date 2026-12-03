// TMP10 — ETAPA 2 (02/12/2026, revisão 03/12): travas contra sobreposição das rotinas automáticas.
//
// Problema medido (auditoria 27/11): o node-cron dispara a rotina no horário mesmo que a execução anterior ainda
// não tenha terminado. Com o banco lento, a sincronização de pedidos passava de 2 min e as execuções se acumulavam.
//
// REGRA PRINCIPAL: uma rotina (pelo NOME) NUNCA tem duas execuções trabalhando ao mesmo tempo. A trava só é liberada
// quando a execução REALMENTE termina (com sucesso, com erro ou cancelada) — nunca por tempo.
//
//   • cron dispara com a anterior rodando → o disparo é PULADO (aviso no log). Nada se perde: o próximo ciclo relê o
//     período inteiro (pedidos: 30 dias; rastreio, entregas, perguntas: a lista pendente);
//   • disparo MANUAL (botão/rota) com a rotina rodando → ESPERA a execução em andamento e devolve o resultado dela;
//   • passou do LIMITE da rotina → é pedido o CANCELAMENTO pelo AbortSignal entregue à rotina ({ signal }). A rotina
//     para no próximo ponto SEGURO (ex.: pedidos: entre um pedido e outro — nunca entre gravar o pedido e baixar o
//     estoque) e só então a trava é liberada;
//   • se a rotina não atende o cancelamento (ou está presa numa operação que não pode ser interrompida com segurança),
//     a trava CONTINUA (sem sobreposição) e cada novo disparo registra um ERRO no log dizendo há quanto tempo ela está
//     presa — para alguém olhar. Nunca são iniciadas duas execuções.
// Rotinas DIFERENTES continuam independentes (como antes): só a mesma rotina não se sobrepõe.

class ErroRotinaCancelada extends Error {
  constructor(nome, limiteMs) {
    super(`rotina "${nome}" cancelada: passou do limite de ${Math.round(limiteMs / 60000)} min`)
    this.name = 'AbortError'; this.codigo = 'ROTINA_CANCELADA'
  }
}

function criarRotinas({ log = console.log, agora = () => Date.now(),
  agendarTimer = (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t }, cancelarTimer = (t) => clearTimeout(t) } = {}) {
  const emExecucao = new Map() // nome → { inicio, limiteMs, controle, cancelamentoEm, timer, promessa }
  const min = (ms) => Math.round(ms / 60000)

  function pedirCancelamento(nome, registro) {
    if (registro.cancelamentoEm !== null) return
    registro.cancelamentoEm = agora()
    log(`❌ [ROTINA] ${nome}: passou do limite de ${min(registro.limiteMs)} min — cancelamento solicitado. A trava continua até a execução realmente parar (nenhuma outra é iniciada antes disso).`)
    try { registro.controle.abort(new ErroRotinaCancelada(nome, registro.limiteMs)) } catch (e) { log(`❌ [ROTINA] ${nome}: falha ao sinalizar o cancelamento: ${e.message}`) }
  }

  // Inicia a rotina se ela não estiver rodando. Devolve { promessa, jaRodando, decorridoMs, cancelamentoPedido }.
  function executar(nome, fn, { limiteMs = 30 * 60 * 1000 } = {}) {
    const atual = emExecucao.get(nome)
    if (atual) {
      const decorridoMs = agora() - atual.inicio
      if (decorridoMs >= atual.limiteMs || atual.cancelamentoEm !== null) {
        pedirCancelamento(nome, atual)   // (normalmente o temporizador já pediu)
        log(`❌ [ROTINA] ${nome}: a execução iniciada há ${min(decorridoMs)} min ainda NÃO terminou (cancelamento pedido há ${min(agora() - atual.cancelamentoEm)} min). Para não haver duas execuções ao mesmo tempo, nenhuma nova foi iniciada — verificar o servidor se isso se repetir.`)
      }
      return { promessa: atual.promessa, jaRodando: true, decorridoMs, cancelamentoPedido: atual.cancelamentoEm !== null }
    }
    // a trava é registrada ANTES de a rotina começar (uma rotina que falha na hora também libera certo)
    const registro = { inicio: agora(), limiteMs, controle: new AbortController(), cancelamentoEm: null, timer: null, promessa: null }
    emExecucao.set(nome, registro)
    registro.timer = agendarTimer(() => { if (emExecucao.get(nome) === registro) pedirCancelamento(nome, registro) }, limiteMs)
    registro.promessa = (async () => {
      try { return await fn({ signal: registro.controle.signal }) } finally {
        cancelarTimer(registro.timer)
        if (emExecucao.get(nome) === registro) emExecucao.delete(nome)
        if (registro.cancelamentoEm !== null) log(`ℹ️ [ROTINA] ${nome}: a execução cancelada parou ${Math.round((agora() - registro.cancelamentoEm) / 1000)} s depois do pedido de cancelamento — trava liberada`)
      }
    })()
    return { promessa: registro.promessa, jaRodando: false, decorridoMs: 0, cancelamentoPedido: false }
  }

  // Para o cron e os disparos automáticos: se já estiver rodando, pula (com aviso) em vez de iniciar outra.
  function agendada(nome, fn, opcoes) {
    return async () => {
      const r = executar(nome, fn, opcoes)
      if (r.jaRodando) {
        if (!r.cancelamentoPedido) log(`⏭️ [ROTINA] ${nome}: a execução anterior ainda está em andamento (${Math.round(r.decorridoMs / 1000)} s) — este disparo foi pulado`)
        return { pulada: true }
      }
      try { return await r.promessa } catch (e) {
        if (e && e.codigo === 'ROTINA_CANCELADA') log(`⚠️ [ROTINA] ${nome}: execução cancelada por tempo — o próximo ciclo continua de onde precisar`)
        else log(`❌ [ROTINA] ${nome}: ${e && e.message ? e.message : e}`)
      }
    }
  }

  // Para os disparos manuais (rotas): se já estiver rodando, espera a execução em andamento. Se ela for cancelada por
  // tempo, a rota recebe { cancelada: true } (e responde normalmente); outros erros sobem como antes.
  const manual = (nome, fn, opcoes) => executar(nome, fn, opcoes).promessa.catch((e) => {
    if (e && e.codigo === 'ROTINA_CANCELADA') { log(`⚠️ [ROTINA] ${nome}: o disparo manual esperou uma execução que foi cancelada por tempo`); return { cancelada: true } }
    throw e
  })

  const estado = () => [...emExecucao].map(([nome, r]) => ({ nome, desde: new Date(r.inicio).toISOString(), segundos: Math.round((agora() - r.inicio) / 1000), cancelamento_pedido: r.cancelamentoEm !== null }))

  return { executar, agendada, manual, estado }
}

// Ponto seguro de parada dentro de uma rotina: lança o erro de cancelamento se ele foi pedido.
function pararSeCancelado(signal) { if (signal && signal.aborted) throw (signal.reason || Object.assign(new Error('cancelada'), { name: 'AbortError', codigo: 'ROTINA_CANCELADA' })) }

module.exports = { criarRotinas, pararSeCancelado, ErroRotinaCancelada }
