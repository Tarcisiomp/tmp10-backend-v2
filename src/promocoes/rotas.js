// CENTRAL DE PROMOÇÕES — rotas (/api/promocoes/*) e página /promocoes.
//
// Liga/desliga: PROMOCOES_HABILITADO=1 (padrão 0 → rotas respondem 503 sem tocar no banco nem no ML).
// Empresas: as MESMAS da Central de Comandos (COMANDOS_EMPRESAS_PILOTO), porque a ativação passa por ela.
// Segurança reaproveitada da Central: sessão Supabase → usuário ativo → empresa DA SESSÃO → empresa com acesso →
// empresa piloto → papel admin/funcionário (vendedor externo não entra). Conta sempre conferida como da empresa.
// ATIVAR = criar o pedido 'promocoes.ativar' NA CENTRAL (permissão 'promocoes.ativar'; aprovação por OUTRA pessoa
// com PIN — 'promocoes.aprovar'; Testemunha acompanha). Depois da aprovação:
//   • PROMOCOES_EXECUCAO_REAL=1 + ação em modo "ativo" na Central → o lote é ENVIADO ao Mercado Livre;
//   • caso contrário → SIMULAÇÃO (nada é enviado).
// Entrada direta pelo ERP: a página recebe a sessão do ERP por postMessage, só das origens PROMOCOES_ORIGENS_ERP.
const express = require('express')
const { criarAutenticar } = require('../auth/sessao')
const { papelPodeUsar, criarPermissoes } = require('../comandos/permissoes')
const { criarPin } = require('../comandos/pin')
const { criarMotor } = require('../comandos/motor')
const { criarServicoPromocoes } = require('./servico')
const { criarClienteML } = require('./mercadoLivre')
const { paginaPromocoes } = require('./pagina')

const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function criarRotasPromocoes({ sb, env = process.env, http, getToken, urlItensML, entradasItensML, servicos = {}, envioPush = null,
  agora = () => Date.now(), log = console.log, esperar, concorrencia, pausaMs }) {
  const router = express.Router()
  const habilitada = String(env.PROMOCOES_HABILITADO || '0') === '1'
  const centralLigada = String(env.COMANDOS_HABILITADO || '0') === '1'
  const piloto = String(env.COMANDOS_EMPRESAS_PILOTO || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => UUID.test(s))
  const ml = criarClienteML({ http, getToken, urlItensML, entradasItensML, ...(esperar ? { esperar } : {}), log })
  // pausa entre chamadas ao ML (limite da API): PROMOCOES_PAUSA_MS (padrão 150 ms por trabalhador, 4 trabalhadores)
  const pausa = pausaMs !== undefined ? pausaMs : (Number.isFinite(Number(env.PROMOCOES_PAUSA_MS)) && env.PROMOCOES_PAUSA_MS !== undefined && env.PROMOCOES_PAUSA_MS !== '' ? Number(env.PROMOCOES_PAUSA_MS) : 150)
  const numEnv = (v, padrao) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : padrao)
  const servico = criarServicoPromocoes({ sb, ml, log, agora, pausaMs: pausa, ...(concorrencia ? { concorrencia } : {}),
    execucao: { pausaMs: numEnv(env.PROMOCOES_EXEC_PAUSA_MS, 300), concorrencia: numEnv(env.PROMOCOES_EXEC_CONCORRENCIA, 3) } })
  // execução REAL permitida por este servidor? (a empresa ainda precisa pôr a ação em modo "ativo" na Central)
  const execucaoReal = String(env.PROMOCOES_EXECUCAO_REAL || '0') === '1'
  // o executor do lote fica disponível para a Central de Comandos (mesmo objeto de serviços das duas Centrais)
  servicos.promocoes = { execucaoRealLigada: () => habilitada && execucaoReal, executarLoteDoComando: servico.executarLoteDoComando }
  // origens do ERP que podem entregar a sessão à página (entrada direta, sem novo login)
  const origensErp = String(env.PROMOCOES_ORIGENS_ERP || 'https://sistema.tmp10.com.br,https://roaring-pixie-c02520.netlify.app')
    .split(',').map((s) => s.trim()).filter((s) => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s))
  // a MESMA Central (mesmas tabelas, regras, PIN e auditoria) — instância do motor existente, sem regra nova
  const permissoes = criarPermissoes({ sb, agora, log })
  const motor = criarMotor({ sb, permissoes, pin: criarPin({ sb, agora, log }), servicos, envioPush, agora, log })
  const autenticar = criarAutenticar({ sb, log })

  router.get('/promocoes', (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(paginaPromocoes({ habilitada, origensErp })) })

  router.use('/api/promocoes', (req, res, next) => {
    if (!habilitada) return res.status(503).json({ ok: false, desligada: true, error: 'A Central de Promoções está desligada neste servidor.' })
    next()
  })

  async function empresaComAcesso(req, res, next) {
    try {
      const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data || EMPRESA_SEM_ACESSO.includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
      next()
    } catch (e) { log(`[PROMOCOES] não foi possível conferir a empresa ${req.empresaId}`); res.status(500).json({ ok: false, error: 'Não foi possível verificar seu acesso agora.' }) }
  }
  function empresaPiloto(req, res, next) {
    if (!piloto.includes(String(req.empresaId).toLowerCase())) return res.status(403).json({ ok: false, error: 'A Central de Promoções ainda não está liberada para a sua empresa.' })
    next()
  }
  function papel(req, res, next) {
    if (!papelPodeUsar(req.usuario)) return res.status(403).json({ ok: false, error: 'Seu usuário não pode usar a Central de Promoções.' })
    next()
  }
  function responderErro(req, res, e) {
    const status = e.status || 500
    if (status >= 500 && status !== 501) log(`[PROMOCOES] erro em ${req.method} ${req.path} (empresa ${req.empresaId || '-'})`)
    if (!res.headersSent) res.status(status).json({ ok: false, error: status >= 500 && status !== 501 && status !== 503 ? 'Não foi possível concluir agora. Tente de novo em instantes.' : e.message,
      ...(e.pede_confirmacao ? { pede_confirmacao: true } : {}), ...(e.individuais ? { individuais: e.individuais } : {}), ...(e.lote_id ? { lote_id: e.lote_id } : {}), ...(e.problemas ? { problemas: e.problemas } : {}) })
  }
  const responder = (fn) => async (req, res) => {
    try {
      const r = await fn(req, res)
      const st = (r && r._status) || 200
      if (!res.headersSent) res.status(st).json({ ok: st < 400, ...r, _status: undefined, ...(st >= 400 && r && r.comando && r.comando.erro ? { error: r.comando.erro } : {}) })
    } catch (e) { responderErro(req, res, e) }
  }
  const base = [autenticar, empresaComAcesso, empresaPiloto, papel]
  const b = (req) => req.body || {}

  router.get('/api/promocoes/contas', ...base, responder(async (req) => ({ contas: await servico.contas(req.empresaId) })))
  // a ativação desta empresa é REAL ou SIMULAÇÃO? (servidor + modo da ação na Central) — a tela mostra o aviso certo
  router.get('/api/promocoes/execucao', ...base, responder(async (req) => {
    if (centralLigada) await permissoes.garantirConfigPadrao(req.empresaId) // mesma configuração inicial do primeiro envio (simulação)
    const modo = centralLigada ? await permissoes.modo(req.empresaId, 'promocoes.ativar') : 'desligado'
    const real = execucaoReal && modo === 'ativo'
    return { execucao: real ? 'real' : (modo === 'simulacao' ? 'simulacao' : (modo === 'ativo' ? 'bloqueada_servidor' : 'desligada')), modo_central: modo, servidor_permite_real: execucaoReal, central_ligada: centralLigada }
  }))
  router.post('/api/promocoes/contas/:conta/sincronizar', ...base, responder(async (req) => {
    const r = await servico.iniciarSincronizacao(req.empresaId, req.params.conta)
    return { ja_em_andamento: r.ja_em_andamento, sincronizacao: r.sincronizacao, _status: 202 }
  }))
  router.get('/api/promocoes/contas/:conta/sincronizacao', ...base, responder(async (req) => ({ sincronizacao: await servico.situacaoSincronizacao(req.empresaId, req.params.conta) })))
  router.get('/api/promocoes/contas/:conta/campanhas', ...base, responder(async (req) => ({ campanhas: await servico.campanhas(req.empresaId, req.params.conta) })))
  router.get('/api/promocoes/contas/:conta/anuncios', ...base, responder(async (req) => servico.pesquisar(req.empresaId, req.usuario, req.params.conta, req.query || {})))
  router.post('/api/promocoes/contas/:conta/selecao', ...base, responder(async (req) => servico.selecionar(req.empresaId, req.usuario, req.params.conta, b(req))))
  router.get('/api/promocoes/contas/:conta/selecao/resumo', ...base, responder(async (req) => ({ resumo: await servico.resumoSelecao(req.empresaId, req.usuario, req.params.conta) })))
  router.put('/api/promocoes/contas/:conta/rascunho', ...base, responder(async (req) => ({ rascunho: await servico.gravarRascunho(req.empresaId, req.usuario, req.params.conta, b(req)) })))
  router.put('/api/promocoes/contas/:conta/anuncios/:item', ...base, responder(async (req) => ({ item: await servico.ajustarItem(req.empresaId, req.usuario, req.params.conta, req.params.item, b(req)) })))
  router.post('/api/promocoes/contas/:conta/calcular', ...base, responder(async (req) => ({ itens: await servico.calcular(req.empresaId, req.usuario, req.params.conta, b(req).item_ids) })))
  router.get('/api/promocoes/contas/:conta/historico', ...base, responder(async (req) => ({ lotes: await servico.historico(req.empresaId, req.params.conta) })))

  // ATIVAR PROMOÇÕES — passo 1: congela e revalida o lote no backend (em segundo plano)
  router.post('/api/promocoes/contas/:conta/lotes', ...base, responder(async (req) => {
    if (!centralLigada) { const e = new Error('A Central de Comandos está desligada: sem ela não há aprovação, então não dá para ativar.'); e.status = 503; throw e }
    const r = await servico.prepararLote(req.empresaId, req.usuario, req.params.conta)
    return { lote: r.lote, _status: 202 }
  }))
  // passo 2: lote pronto → pedido na Central (PIN de OUTRA pessoa + Testemunha). Idempotente pela chave do lote.
  router.post('/api/promocoes/lotes/:lote/enviar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    if (!centralLigada) { const e = new Error('A Central de Comandos está desligada.'); e.status = 503; throw e }
    const lote = await servico.lerLote(req.empresaId, req.params.lote)
    if (!lote) { const e = new Error('Lote não encontrado.'); e.status = 404; throw e }
    // revalidação final NO SERVIDOR (custos e imposto de agora, margem mínima, regra única) antes da Central
    if (lote.estado === 'pronto') await servico.conferirLoteParaEnvio(req.empresaId, lote.id)
    await permissoes.garantirConfigPadrao(req.empresaId)
    const r = await motor.criar({ usuario: req.usuario, empresaId: req.empresaId, origem: 'navegador', acao: 'promocoes.ativar', parametros: { lote_id: lote.id }, chave: `promocoes-lote-${lote.id}` })
    if (lote.estado === 'pronto') await servico.vincularComando(req.empresaId, lote.id, r.comando)
    return { comando: r.comando, _status: r.status }
  }))
  router.get('/api/promocoes/lotes/:lote', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    return servico.situacaoLote(req.empresaId, req.params.lote)
  }))
  router.get('/api/promocoes/lotes/:lote/itens', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    return servico.itensDoLote(req.empresaId, req.params.lote, req.query || {})
  }))
  // retomar o envio de um lote interrompido (ex.: servidor reiniciou no meio) — só administrador; não reenvia o que já foi
  router.post('/api/promocoes/lotes/:lote/retomar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    if (req.usuario.role !== 'admin') { const e = new Error('Só o administrador pode retomar um envio.'); e.status = 403; throw e }
    const lote = await servico.lerLote(req.empresaId, req.params.lote)
    if (!lote) { const e = new Error('Lote não encontrado.'); e.status = 404; throw e }
    if (lote.estado !== 'executando' || !lote.comando_id) { const e = new Error('Este lote não está em envio.'); e.status = 409; throw e }
    motor.retomarExecucao({ empresaId: req.empresaId, id: lote.comando_id }).catch(() => {})
    return { retomando: true, _status: 202 }
  }))
  router.post('/api/promocoes/lotes/:lote/cancelar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    return servico.cancelarLote(req.empresaId, req.params.lote)
  }))

  // envio interrompido por reinício do servidor: retoma sozinho depois de alguns segundos (sem duplicar)
  const retomarMs = numEnv(env.PROMOCOES_RETOMAR_MS, 30000)
  if (habilitada && execucaoReal && centralLigada && retomarMs >= 0) {
    const t = setTimeout(async () => {
      try {
        for (const l of await servico.lotesEmExecucao()) await motor.retomarExecucao({ empresaId: l.empresa_id, id: l.comando_id }).catch(() => {})
      } catch (e) { log('[PROMOCOES] não foi possível verificar envios interrompidos') }
    }, retomarMs)
    if (t.unref) t.unref()
  }

  log(habilitada ? `[PROMOCOES] Central de Promoções ligada — empresas: ${piloto.length}; envio ao Mercado Livre: ${execucaoReal ? 'REAL permitido (só com a ação em modo "ativo" na Central)' : 'SIMULAÇÃO'}` : '[PROMOCOES] Central de Promoções desligada (PROMOCOES_HABILITADO≠1)')
  return Object.assign(router, { servico, ml, servicos, motor })
}

module.exports = { criarRotasPromocoes }
