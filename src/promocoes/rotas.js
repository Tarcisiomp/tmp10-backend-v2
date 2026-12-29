// CENTRAL DE PROMOÇÕES — rotas (/api/promocoes/*) e página /promocoes.
//
// Liga/desliga: PROMOCOES_HABILITADO=1 (padrão 0 → rotas respondem 503 sem tocar no banco nem no ML).
// Empresas: as MESMAS da Central de Comandos (COMANDOS_EMPRESAS_PILOTO), porque a ativação passa por ela.
// Segurança reaproveitada da Central: sessão Supabase → usuário ativo → empresa DA SESSÃO → empresa com acesso →
// empresa piloto → papel admin/funcionário (vendedor externo não entra). Conta sempre conferida como da empresa.
// ATIVAR (sem PIN e sem segunda pessoa): prepara e revalida o lote → a tela mostra o resumo e, havendo prejuízo dentro
// do limite máximo, um ALERTA com os valores → o usuário CONFIRMA (POST /lotes/:id/confirmar) → o servidor confere tudo
// de novo (lote igual ao que ele viu, limites de prejuízo, conferência ao vivo no ML) → registra o pedido
// 'promocoes.ativar' na Central (auditoria: quem confirmou) e:
//   • PROMOCOES_EXECUCAO_REAL=1 + ação em modo "ativo" → ENVIA ao Mercado Livre;
//   • caso contrário → SIMULAÇÃO (nada é enviado).
// Nada é enviado sem a confirmação explícita. Acima do limite máximo de prejuízo, a confirmação é recusada.
// Entrada direta pelo ERP: a página recebe a sessão do ERP por postMessage, só das origens PROMOCOES_ORIGENS_ERP.
const express = require('express')
const { criarAutenticar } = require('../auth/sessao')
const { papelPodeUsar, criarPermissoes } = require('../comandos/permissoes')
const { criarPin } = require('../comandos/pin')
const { criarMotor } = require('../comandos/motor')
const { criarServicoPromocoes } = require('./servico')
const { criarClienteML } = require('./mercadoLivre')
const { paginaPromocoes } = require('./pagina')
const { criarRelampago } = require('./relampago')
const { criarPrejuizo } = require('./prejuizo')
const { criarDescontoAutomatico } = require('./descontoAutomatico')
const { criarDescontoEscolhido } = require('./descontoEscolhido')
const { criarAnunciosParados } = require('./anunciosParados')
const { criarFimDeSemana } = require('./fimDeSemana')
const { instalarAnuncios } = require('../anuncios/rotas')

const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function criarRotasPromocoes({ sb, env = process.env, http, getToken, urlItensML, entradasItensML, servicos = {}, envioPush = null,
  agora = () => Date.now(), log = console.log, esperar, concorrencia, pausaMs, cron = null, rotinas = null }) {
  const router = express.Router()
  const habilitada = String(env.PROMOCOES_HABILITADO || '0') === '1'
  const centralLigada = String(env.COMANDOS_HABILITADO || '0') === '1'
  const piloto = String(env.COMANDOS_EMPRESAS_PILOTO || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => UUID.test(s))
  const ml = criarClienteML({ http, getToken, urlItensML, entradasItensML, ...(esperar ? { esperar } : {}), log })
  // pausa entre chamadas ao ML (limite da API): PROMOCOES_PAUSA_MS (padrão 150 ms por trabalhador, 4 trabalhadores)
  const pausa = pausaMs !== undefined ? pausaMs : (Number.isFinite(Number(env.PROMOCOES_PAUSA_MS)) && env.PROMOCOES_PAUSA_MS !== undefined && env.PROMOCOES_PAUSA_MS !== '' ? Number(env.PROMOCOES_PAUSA_MS) : 150)
  const numEnv = (v, padrao) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : padrao)
  const servico = criarServicoPromocoes({ sb, ml, log, agora, pausaMs: pausa, ...(concorrencia ? { concorrencia } : {}),
    execucao: { pausaMs: numEnv(env.PROMOCOES_EXEC_PAUSA_MS, 300), concorrencia: numEnv(env.PROMOCOES_EXEC_CONCORRENCIA, 3) },
    // custo de envio (R$) dos anúncios SEM frete grátis quando o anúncio não tem pedidos recentes: padrão R$ 6,95
    // (mediana real das vendas abaixo de R$ 79 em dez/2026). 0 = comportamento antigo (contava zero).
    custoEnvioPiso: numEnv(env.PROMOCOES_CUSTO_ENVIO_PISO, 6.95) })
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
      ...(e.pede_confirmacao ? { pede_confirmacao: true } : {}), ...(e.individuais ? { individuais: e.individuais } : {}), ...(e.lote_id ? { lote_id: e.lote_id } : {}), ...(e.problemas ? { problemas: e.problemas } : {}),
      ...(e.pede_confirmacao_prejuizo ? { pede_confirmacao_prejuizo: true } : {}), ...(e.bloqueado ? { bloqueado: true } : {}), ...(e.prejuizo ? { prejuizo: e.prejuizo } : {}) })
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

  // EDITAR ANÚNCIO (src/anuncios/, SQL 59): preço cheio, título, descrição, ficha, fotos e pausar/reativar, um anúncio por vez
  instalarAnuncios({ router, base, responder, sb, http, getToken, mlPromo: ml, apoio: servico.apoio, env, log, agora, ...(esperar ? { esperar } : {}) })

  // ATIVAR PROMOÇÕES — passo 1: congela e revalida o lote no backend (em segundo plano)
  router.post('/api/promocoes/contas/:conta/lotes', ...base, responder(async (req) => {
    if (!centralLigada) { const e = new Error('A Central de Comandos está desligada: sem ela não há aprovação, então não dá para ativar.'); e.status = 503; throw e }
    const r = await servico.prepararLote(req.empresaId, req.usuario, req.params.conta)
    return { lote: r.lote, _status: 202 }
  }))
  // passo 2: CONFIRMAÇÃO EXPLÍCITA do usuário (botão "Confirmar"). Sem ela, nada é enviado.
  // Corpo: { itens_hash: impressão digital do lote mostrado na tela, aceito_prejuizo: true quando há prejuízo }.
  // Idempotente pela chave do lote (dois cliques não criam dois pedidos).
  async function permissaoDeAtivar(usuario, empresaId) {
    // admin já pode ativar (sem PIN para liberar); funcionário só com a permissão dada pelo admin na Central
    if (usuario.role === 'admin' && !usuario.is_vendedor_externo) {
      const { error } = await sb.from('permissoes_usuario').upsert({ empresa_id: empresaId, usuario_id: usuario.id, permissao: 'promocoes.ativar', permitido: true, concedido_por: null, concedido_em: new Date(agora()).toISOString() },
        { onConflict: 'empresa_id,usuario_id,permissao', ignoreDuplicates: true }) // nunca sobrescreve uma escolha já feita
      if (error) { const e = new Error('Não foi possível preparar sua permissão agora.'); e.status = 500; throw e }
    }
  }
  router.post('/api/promocoes/lotes/:lote/confirmar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    if (!centralLigada) { const e = new Error('A Central de Comandos está desligada: sem ela não há registro de auditoria, então nada é enviado.'); e.status = 503; throw e }
    const corpo = b(req)
    if (corpo.confirmar !== true) { const e = new Error('Confirme o envio clicando no botão "Confirmar".'); e.status = 400; throw e }
    const lote0 = await servico.lerLote(req.empresaId, req.params.lote)
    if (!lote0) { const e = new Error('Lote não encontrado.'); e.status = 404; throw e }
    if (lote0.estado !== 'pronto' && lote0.comando_id) { // repetição do clique: devolve o mesmo pedido
      const { data: c } = await sb.from('comandos').select('id, estado, erro').eq('id', lote0.comando_id).eq('empresa_id', req.empresaId).maybeSingle()
      return { comando: c || null, repetido: true, _status: 200 }
    }
    const { lote, prejuizo, excluidos = [] } = await servico.validarConfirmacao(req.empresaId, req.params.lote, { itens_hash: corpo.itens_hash, aceito_prejuizo: corpo.aceito_prejuizo })
    await permissoes.garantirConfigPadrao(req.empresaId)
    await permissaoDeAtivar(req.usuario, req.empresaId)
    const r = await motor.criar({ usuario: req.usuario, empresaId: req.empresaId, origem: 'navegador', acao: 'promocoes.ativar',
      parametros: { lote_id: lote.id, itens_hash: lote.itens_hash, aceito_prejuizo: prejuizo.quantidade > 0 ? 'sim' : 'nao' }, chave: `promocoes-lote-${lote.id}` })
    await servico.vincularComando(req.empresaId, lote.id, r.comando)
    log(`[PROMOCOES][auditoria] lote ${lote.id} CONFIRMADO por ${req.usuario.id}: ${lote.totais && lote.totais.incluidos} anúncio(s)` + (prejuizo.quantidade ? `, ${prejuizo.quantidade} com prejuízo confirmado (R$ ${prejuizo.total})` : '') + ` → pedido ${r.comando.id} (${r.comando.estado})`)
    if (excluidos.length) log(`[PROMOCOES][auditoria] lote ${lote.id}: ${excluidos.length} anúncio(s) tirado(s) por erro do ML na conferência: ${excluidos.map((x) => x.item_id).join(', ')}`)
    return { comando: r.comando, excluidos, _status: r.status }
  }))
  // a rota antiga (que levava à aprovação por PIN) não envia mais nada
  router.post('/api/promocoes/lotes/:lote/enviar', ...base, (req, res) => res.status(410).json({ ok: false, error: 'Use "Confirmar" na Central de Promoções: o envio agora exige a sua confirmação explícita (sem PIN).' }))
  // PAUSAR / RETIRAR A PAUSA do envio de um lote. Pausado: para antes do próximo anúncio; o resto fica pendente.
  router.post('/api/promocoes/lotes/:lote/pausar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    const l = await servico.marcarPausa(req.empresaId, req.params.lote, req.usuario, true)
    return { lote: { id: l.id, estado: l.estado, pausado: true } }
  }))
  router.get('/api/promocoes/lotes/:lote', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    return servico.situacaoLote(req.empresaId, req.params.lote)
  }))
  router.get('/api/promocoes/lotes/:lote/itens', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    return servico.itensDoLote(req.empresaId, req.params.lote, req.query || {})
  }))
  // retomar o envio (depois de pausa ou de queda do servidor) — quem confirmou o lote ou um administrador.
  // Não reenvia o que já foi aplicado no Mercado Livre.
  router.post('/api/promocoes/lotes/:lote/retomar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    const lote = await servico.lerLote(req.empresaId, req.params.lote)
    if (!lote) { const e = new Error('Lote não encontrado.'); e.status = 404; throw e }
    if (lote.estado !== 'executando' || !lote.comando_id) { const e = new Error('Este lote não está em envio.'); e.status = 409; throw e }
    const { data: c } = await sb.from('comandos').select('usuario_id').eq('id', lote.comando_id).eq('empresa_id', req.empresaId).maybeSingle()
    if (req.usuario.role !== 'admin' && !(c && c.usuario_id === req.usuario.id)) { const e = new Error('Só quem confirmou o lote ou um administrador pode retomar o envio.'); e.status = 403; throw e }
    if (lote.totais && lote.totais.pausado) await servico.marcarPausa(req.empresaId, lote.id, req.usuario, false)
    motor.retomarExecucao({ empresaId: req.empresaId, id: lote.comando_id }).catch(() => {})
    return { retomando: true, _status: 202 }
  }))
  router.post('/api/promocoes/lotes/:lote/cancelar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.lote)) { const e = new Error('Lote inválido.'); e.status = 400; throw e }
    return servico.cancelarLote(req.empresaId, req.params.lote)
  }))

  // ── OFERTA RELÂMPAGO (src/promocoes/relampago.js) ──────────────────────────────────────────────────────
  // PROMOCOES_RELAMPAGO_EXECUCAO_REAL=1 → envia de verdade ao ML (sem isso: SIMULAÇÃO, nada é enviado)
  // PROMOCOES_RELAMPAGO_AUTOMATICO=1    → liga o agendador para as contas com a chave ligada
  // PROMOCOES_RELAMPAGO_HORARIOS        → horários do agendador em formato cron (padrão '0 1,13,17 * * *' = 1h, 13h e 17h de Brasília)
  const relampagoReal = String(env.PROMOCOES_RELAMPAGO_EXECUCAO_REAL || '0') === '1'
  const relampagoAuto = String(env.PROMOCOES_RELAMPAGO_AUTOMATICO || '0') === '1'
  const relampago = criarRelampago({ sb, ml, servico, log, agora, execucaoReal: () => habilitada && relampagoReal,
    concorrencia: numEnv(env.PROMOCOES_RELAMPAGO_CONCORRENCIA, 3), pausaMs: numEnv(env.PROMOCOES_RELAMPAGO_PAUSA_MS, 200),
    // tipos de promoção automáticos (padrão: todos — Relâmpago, DEAL, SMART, SMART_LIGHTNING, PRICE_MATCHING, UNHEALTHY_STOCK, SELLER_CAMPAIGN)
    tipos: env.PROMOCOES_CAMPANHAS_TIPOS || undefined })
  function soAdmin(req) {
    if (req.usuario.role !== 'admin' || req.usuario.is_vendedor_externo) { const e = new Error('Só um administrador pode alterar ou rodar a Oferta Relâmpago.'); e.status = 403; throw e }
  }
  router.get('/api/promocoes/contas/:conta/relampago', ...base, responder(async (req) => ({ ...(await relampago.situacao(req.empresaId, req.params.conta)), automatico_no_servidor: relampagoAuto })))
  router.put('/api/promocoes/contas/:conta/relampago', ...base, responder(async (req) => { soAdmin(req); return { config: await relampago.salvarConfig(req.empresaId, req.usuario, req.params.conta, b(req)) } }))
  // só AVALIA (nada vai ao ML): roda em segundo plano; a tela acompanha pelo GET acima
  router.post('/api/promocoes/contas/:conta/relampago/avaliar', ...base, responder(async (req) => {
    await relampago.situacao(req.empresaId, req.params.conta) // confere a conta antes de responder
    relampago.iniciarRodada(req.empresaId, req.params.conta, { enviar: false, origem: 'avaliacao', usuario: req.usuario })
    return { iniciado: true, _status: 202 }
  }))
  // ENTRAR AGORA: mesma regra do automático (lucro, margem mínima, limites); real só com o envio real ligado no servidor
  router.post('/api/promocoes/contas/:conta/relampago/rodar', ...base, responder(async (req) => {
    soAdmin(req)
    const sit = await relampago.situacao(req.empresaId, req.params.conta)
    if (sit.config.pausado) { const e = new Error('A Oferta Relâmpago desta conta está PAUSADA. Tire a pausa para entrar.'); e.status = 409; throw e }
    relampago.iniciarRodada(req.empresaId, req.params.conta, { enviar: true, origem: 'manual', usuario: req.usuario })
    log(`[RELAMPAGO][auditoria] "Entrar agora" pedido por ${req.usuario.id} na conta ${req.params.conta}`)
    return { iniciado: true, real: relampagoReal, _status: 202 }
  }))
  // escolha manual: anúncios convidados de UMA campanha (da última avaliação) e entrar nos escolhidos (admin)
  router.get('/api/promocoes/contas/:conta/campanhas/convidados', ...base, responder(async (req) => relampago.convidadosDaCampanha(req.empresaId, req.params.conta, { campanhaId: req.query.campanha, tipo: req.query.tipo })))
  router.post('/api/promocoes/contas/:conta/campanhas/entrar', ...base, responder(async (req) => {
    soAdmin(req)
    const corpo = b(req)
    return relampago.entrarManual(req.empresaId, req.usuario, req.params.conta, { campanhaId: corpo.campanha_id, tipo: corpo.tipo, itens: corpo.itens })
  }))
  // ── PROMOÇÕES ATIVAS COM PREJUÍZO (src/promocoes/prejuizo.js) — 21/12/2026 ─────────────────────────────
  // Analisar = só leitura (consulta ao vivo no ML + mesma conta de lucro da Relâmpago).
  // Tirar = só administrador, por LISTA, com { confirmar: true }; cada anúncio é conferido de novo ao vivo antes de sair
  // e só sai se ainda der prejuízo. PROMOCOES_PREJUIZO_REMOVER_REAL=0 → SIMULAÇÃO (padrão: 1 = tira de verdade).
  const prejuizo = criarPrejuizo({ sb, ml, servico, log, agora, removerReal: () => habilitada && String(env.PROMOCOES_PREJUIZO_REMOVER_REAL || '1') === '1',
    concorrencia: numEnv(env.PROMOCOES_RELAMPAGO_CONCORRENCIA, 3), pausaMs: numEnv(env.PROMOCOES_RELAMPAGO_PAUSA_MS, 200) })
  router.get('/api/promocoes/prejuizo', ...base, responder(async (req) => prejuizo.situacaoAnalise(req.empresaId)))
  router.post('/api/promocoes/prejuizo/analisar', ...base, responder(async (req) => {
    const conta = b(req).conta ? String(b(req).conta) : null
    if (conta && !UUID.test(conta)) { const e = new Error('Conta inválida.'); e.status = 400; throw e }
    return { ...prejuizo.iniciarAnalise(req.empresaId, conta), _status: 202 }
  }))
  router.post('/api/promocoes/contas/:conta/prejuizo/remover', ...base, responder(async (req) => {
    if (b(req).confirmar !== true) { const e = new Error('Confirme a lista antes de tirar os anúncios das promoções.'); e.status = 400; throw e }
    return prejuizo.remover(req.empresaId, req.usuario, req.params.conta, b(req).itens)
  }))
  // Guarda automática: 4 vezes por dia, em horário longe das outras rotinas. PROMOCOES_PREJUIZO_AUTOMATICO=0 desliga;
  // PROMOCOES_PREJUIZO_HORARIO muda o horário. Usa os mesmos interruptores da conta (ligado/pausado).
  if (habilitada && cron && String(env.PROMOCOES_PREJUIZO_AUTOMATICO || '1') === '1' && String(env.PROMOCOES_RELAMPAGO_AUTOMATICO || '') === '1') {
    const tarefaPrejuizo = (o) => prejuizo.rodadaAutomatica({ signal: o && o.signal })
    const horarioPrejuizo = String(env.PROMOCOES_PREJUIZO_HORARIO || '30 4,10,15,20 * * *').trim()
    cron.schedule(horarioPrejuizo, rotinas && rotinas.agendada ? rotinas.agendada('promocoes-prejuizo', tarefaPrejuizo, { limiteMs: 60 * 60 * 1000 }) : () => tarefaPrejuizo().catch((e) => log(`[PREJUIZO] agendador: ${e.message}`)), { timezone: 'America/Sao_Paulo' })
    log(`[PREJUIZO] guarda automática ligada: "${horarioPrejuizo}" (Brasília)`)
  }
  router.get('/api/promocoes/contas/:conta/relampago/historico', ...base, responder(async (req) => ({ adesoes: await relampago.historico(req.empresaId, req.params.conta) })))
  // ── DESCONTO PRÓPRIO AUTOMÁTICO (src/promocoes/descontoAutomatico.js) — 23/12/2026 ─────────────────────
  // Todo dia às 2h30 (depois da rodada da 1h): anúncio sem nenhuma promoção recebe o desconto por porcentagem, com 30% livre.
  // Usa os mesmos interruptores da Relâmpago (servidor e conta). PROMOCOES_DESCONTO_AUTOMATICO=0 desliga só esta parte.
  // PROMOCOES_DESCONTO_AUTO_HORARIO → horário em formato cron (padrão '30 2 * * *', Brasília).
  const descontoAutoLigado = relampagoAuto && String(env.PROMOCOES_DESCONTO_AUTOMATICO || '1') === '1'
  const descontoAuto = criarDescontoAutomatico({ sb, ml, servico, log, agora, execucaoReal: () => habilitada && relampagoReal,
    concorrencia: numEnv(env.PROMOCOES_RELAMPAGO_CONCORRENCIA, 3), pausaMs: numEnv(env.PROMOCOES_RELAMPAGO_PAUSA_MS, 200) })
  router.get('/api/promocoes/contas/:conta/desconto-automatico', ...base, responder(async (req) => ({ ...(await descontoAuto.situacao(req.empresaId, req.params.conta)), agendado: descontoAutoLigado })))
  router.post('/api/promocoes/contas/:conta/desconto-automatico/:acao(avaliar|rodar)', ...base, responder(async (req) => {
    const enviar = req.params.acao === 'rodar'
    if (enviar) soAdmin(req)
    const sit = await descontoAuto.situacao(req.empresaId, req.params.conta) // confere a conta antes de responder
    if (sit.em_andamento) { const e = new Error('Já existe uma conferência em andamento nesta conta.'); e.status = 409; throw e }
    descontoAuto.iniciar(req.empresaId, req.params.conta, { enviar, origem: 'manual', usuario: req.usuario })
    log(`[DESCONTO-AUTO][auditoria] ${enviar ? 'envio' : 'avaliação'} pedido por ${req.usuario.id} na conta ${req.params.conta}`)
    return { iniciado: true, _status: 202 }
  }))
  // DESCONTO ESCOLHIDO (src/promocoes/descontoEscolhido.js) — 24/12/2026: a mesma % em todas as promoções abertas do anúncio
  const escolhido = criarDescontoEscolhido({ sb, ml, servico, descontoAuto, log, agora, execucaoReal: () => habilitada && relampagoReal, ...(esperar ? { esperaMs: 0 } : {}) })
  router.post('/api/promocoes/contas/:conta/desconto-escolhido/conferir', ...base, responder(async (req) => { soAdmin(req); return escolhido.conferir(req.empresaId, req.params.conta, b(req)) }))
  router.post('/api/promocoes/contas/:conta/desconto-escolhido/aplicar', ...base, responder(async (req) => { soAdmin(req); return escolhido.aplicar(req.empresaId, req.usuario, req.params.conta, b(req)) }))
  // tirar da promoção (campanha do ML, campanha da loja e desconto próprio): confere e só depois tira
  router.post('/api/promocoes/contas/:conta/tirar-da-promocao/conferir', ...base, responder(async (req) => { soAdmin(req); return escolhido.tirarConferir(req.empresaId, req.params.conta, b(req)) }))
  router.post('/api/promocoes/contas/:conta/tirar-da-promocao/aplicar', ...base, responder(async (req) => { soAdmin(req); return escolhido.tirar(req.empresaId, req.usuario, req.params.conta, b(req)) }))
  if (habilitada && descontoAutoLigado && cron) {
    const tarefaDesconto = (o) => descontoAuto.rodadaAutomatica({ signal: o && o.signal })
    const horarioDesconto = String(env.PROMOCOES_DESCONTO_AUTO_HORARIO || '30 2 * * *').trim()
    cron.schedule(horarioDesconto, rotinas && rotinas.agendada ? rotinas.agendada('desconto-automatico', tarefaDesconto, { limiteMs: 90 * 60 * 1000 }) : () => tarefaDesconto().catch((e) => log(`[DESCONTO-AUTO] agendador: ${e.message}`)), { timezone: 'America/Sao_Paulo' })
    log(`[DESCONTO-AUTO] ligado: horário "${horarioDesconto}" (Brasília); envio ${relampagoReal ? 'REAL' : 'SIMULADO'}`)
  }

  // ── ANÚNCIO PARADO (src/promocoes/anunciosParados.js) — 23/12/2026 ─────────────────────────────────────
  // 30 dias sem vender: desconto próprio até sobrar 30% livre JÁ COM O ADS, mesmo em campanha. O preço cheio não muda.
  // Automático todo dia às 2h, só nas contas ligadas na tela. PROMOCOES_PARADOS=0 desliga; PROMOCOES_PARADOS_HORARIO muda o horário.
  const paradosLigado = relampagoAuto && String(env.PROMOCOES_PARADOS || '1') === '1'
  const parados = criarAnunciosParados({ sb, ml, servico, descontoAuto, log, agora, execucaoReal: () => habilitada && relampagoReal && String(env.PROMOCOES_PARADOS || '1') === '1',
    concorrencia: numEnv(env.PROMOCOES_RELAMPAGO_CONCORRENCIA, 3), pausaMs: numEnv(env.PROMOCOES_RELAMPAGO_PAUSA_MS, 200) })
  router.get('/api/promocoes/contas/:conta/parados', ...base, responder(async (req) => ({ ...(await parados.situacao(req.empresaId, req.params.conta)), agendado: paradosLigado })))
  router.put('/api/promocoes/contas/:conta/parados', ...base, responder(async (req) => {
    soAdmin(req)
    const config = await parados.salvar(req.empresaId, req.params.conta, b(req))
    log(`[PARADOS][auditoria] automático ${config.ligado ? 'LIGADO' : 'desligado'} por ${req.usuario.id} na conta ${req.params.conta}`)
    return { config }
  }))
  router.post('/api/promocoes/contas/:conta/parados/:acao(conferir|baixar)', ...base, responder(async (req) => {
    soAdmin(req)
    const corpo = b(req), enviar = req.params.acao === 'baixar', falhar = (m, s) => { const e = new Error(m); e.status = s; throw e }
    let itens = null
    if (enviar) {
      if (corpo.confirmar !== true) falhar('Confirme a lista antes de baixar os preços.', 400)
      itens = Array.isArray(corpo.itens) ? corpo.itens : []
      if (!itens.length || itens.length > 200 || itens.some((i) => !i || !/^MLB\d{5,15}$/.test(String(i.item_id)) || !(Number(i.preco_novo) > 0))) falhar('Marque de 1 a 200 anúncios da lista.', 400)
    }
    const sit = await parados.situacao(req.empresaId, req.params.conta) // confere a conta antes de responder
    if (sit.em_andamento) falhar('Já existe uma conferência em andamento nesta conta.', 409)
    const ads = parados.validarAds(enviar ? sit.ads_pct : corpo.ads_pct)
    const modo = corpo.modo === undefined ? 'normal' : corpo.modo
    if (!['normal', 'liberar'].includes(modo)) falhar('Modo inválido.', 400)
    if (enviar && (!sit.resumo || (sit.resumo.modo || 'normal') !== modo)) falhar('A lista mudou. Clique em "Conferir agora" de novo.', 409)
    parados.iniciar(req.empresaId, req.params.conta, { enviar, itens, ads, modo, origem: 'manual', usuario: req.usuario })
    log(`[PARADOS][auditoria] ${enviar ? `baixar ${itens.length} anúncio(s)` : 'conferência'} pedido por ${req.usuario.id} na conta ${req.params.conta}`)
    return { iniciado: true, _status: 202 }
  }))
  if (habilitada && paradosLigado && cron) {
    const tarefaParados = (o) => parados.rodadaAutomatica({ signal: o && o.signal })
    const horarioParados = String(env.PROMOCOES_PARADOS_HORARIO || '0 2 * * *').trim()
    cron.schedule(horarioParados, rotinas && rotinas.agendada ? rotinas.agendada('anuncios-parados', tarefaParados, { limiteMs: 90 * 60 * 1000 }) : () => tarefaParados().catch((e) => log(`[PARADOS] agendador: ${e.message}`)), { timezone: 'America/Sao_Paulo' })
    log(`[PARADOS] agendado: "${horarioParados}" (Brasília), só nas contas ligadas na tela; envio ${relampagoReal ? 'REAL' : 'SIMULADO'}`)
  }

  // ── PROMOÇÃO DE FIM DE SEMANA DAS TELAS DE RALO (src/promocoes/fimDeSemana.js) — 23/12/2026 ─────────────
  // Todo dia às 0h05 e 6h05: de sexta a domingo coloca (só contas ligadas na tela); nos outros dias devolve o desconto anterior.
  // PROMOCOES_FIM_DE_SEMANA=0 não coloca mais nada e não agenda; PROMOCOES_FIM_DE_SEMANA_HORARIO muda o horário.
  const fdsLigado = relampagoAuto && String(env.PROMOCOES_FIM_DE_SEMANA || '1') === '1'
  const fds = criarFimDeSemana({ sb, ml, servico, descontoAuto, log, agora, execucaoReal: () => habilitada && relampagoReal && String(env.PROMOCOES_FIM_DE_SEMANA || '1') === '1',
    concorrencia: numEnv(env.PROMOCOES_RELAMPAGO_CONCORRENCIA, 3), pausaMs: numEnv(env.PROMOCOES_RELAMPAGO_PAUSA_MS, 200) })
  router.get('/api/promocoes/contas/:conta/fim-de-semana', ...base, responder(async (req) => ({ ...(await fds.situacao(req.empresaId, req.params.conta)), agendado: fdsLigado })))
  router.put('/api/promocoes/contas/:conta/fim-de-semana', ...base, responder(async (req) => {
    soAdmin(req)
    const config = await fds.salvar(req.empresaId, req.params.conta, b(req))
    log(`[FIM-DE-SEMANA][auditoria] ${config.ligado ? 'LIGADA' : 'desligada'} por ${req.usuario.id} na conta ${req.params.conta} (${config.excluidos.length} desmarcado(s))`)
    return { config }
  }))
  router.post('/api/promocoes/contas/:conta/fim-de-semana/:acao(conferir|colocar|encerrar)', ...base, responder(async (req) => {
    soAdmin(req)
    const acao = req.params.acao, corpo = b(req), falhar = (m, s) => { const e = new Error(m); e.status = s; throw e }
    const sit = await fds.situacao(req.empresaId, req.params.conta)
    if (sit.em_andamento) falhar('Já existe uma conferência em andamento nesta conta.', 409)
    if (acao !== 'conferir' && corpo.confirmar !== true) falhar('Confirme antes de mudar os preços.', 400)
    if (acao === 'colocar' && !sit.ligado) falhar('Ligue a promoção antes de colocar.', 409)
    if (acao === 'colocar' && !sit.fim_de_semana.valendo) falhar('A promoção só entra na sexta, no sábado ou no domingo.', 409)
    log(`[FIM-DE-SEMANA][auditoria] ${acao} pedido por ${req.usuario.id} na conta ${req.params.conta}`)
    if (acao === 'encerrar') {
      await fds.salvar(req.empresaId, req.params.conta, { ligado: false })
      fds.restaurar(req.empresaId, req.params.conta, { encerrar: true }).catch((e) => log(`[FIM-DE-SEMANA] encerrar: ${e.message}`))
    } else fds.iniciar(req.empresaId, req.params.conta, { enviar: acao === 'colocar', ads: acao === 'conferir' ? fds.validarAds(corpo.ads_pct) : null, origem: 'manual', usuario: req.usuario })
    return { iniciado: true, _status: 202 }
  }))
  if (habilitada && fdsLigado && cron) {
    const tarefaFds = (o) => fds.rodadaAutomatica({ signal: o && o.signal })
    const horarioFds = String(env.PROMOCOES_FIM_DE_SEMANA_HORARIO || '5 0,6 * * *').trim()
    cron.schedule(horarioFds, rotinas && rotinas.agendada ? rotinas.agendada('promocao-fim-de-semana', tarefaFds, { limiteMs: 50 * 60 * 1000 }) : () => tarefaFds().catch((e) => log(`[FIM-DE-SEMANA] agendador: ${e.message}`)), { timezone: 'America/Sao_Paulo' })
    log(`[FIM-DE-SEMANA] agendada: "${horarioFds}" (Brasília), só nas contas ligadas na tela; envio ${relampagoReal ? 'REAL' : 'SIMULADO'}`)
  }

  if (habilitada && relampagoAuto && cron) {
    const tarefa = async () => { await relampago.rodadaAutomatica() }
    const horarios = String(env.PROMOCOES_RELAMPAGO_HORARIOS || '0 1,13,17 * * *').trim()
    cron.schedule(horarios, rotinas && rotinas.agendada ? rotinas.agendada('oferta-relampago', tarefa, { limiteMs: 60 * 60 * 1000 }) : () => tarefa().catch((e) => log(`[RELAMPAGO] agendador: ${e.message}`)), { timezone: 'America/Sao_Paulo' })
    log(`[RELAMPAGO] automático ligado: horários "${horarios}" (Brasília); envio ${relampagoReal ? 'REAL' : 'SIMULADO'}`)
  }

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
  return Object.assign(router, { servico, ml, servicos, motor, relampago, descontoAuto, parados, fds, prejuizo })
}

module.exports = { criarRotasPromocoes }
