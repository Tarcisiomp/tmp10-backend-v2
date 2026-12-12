// ETAPA 1 — ROTAS da Central de Comandos (/api/comandos/*) e página /central.
//
// Liga/desliga:  COMANDOS_HABILITADO=1 (padrão 0 → tudo responde 503 "desligada" SEM tocar no banco)
// Empresas:      COMANDOS_EMPRESAS_PILOTO=<uuid>[,<uuid>] — só essas empresas usam a Central (padrão: nenhuma)
//
// Toda rota de dados: sessão Supabase (Bearer) → usuário ativo → empresa DA SESSÃO (nunca do corpo) → empresa com
// acesso → empresa piloto → papel que pode usar a Central. A origem do comando é 'navegador' (canal com sessão);
// o corpo do pedido nunca escolhe origem, empresa, usuário, risco ou estado.
// Mudanças de administração (permissões, modos, tirar a pausa) exigem papel admin + PIN do próprio admin.
// Ligar a pausa geral NÃO exige PIN (segurança primeiro). Cadastrar/trocar PIN exige a SENHA de login.
const express = require('express')
const catalogo = require('./catalogo')
const { criarPin } = require('./pin')
const { criarPermissoes, papelPodeUsar } = require('./permissoes')
const { criarMotor } = require('./motor')
const { paginaCentral } = require('./paginas')
const { criarAutenticar } = require('../auth/sessao')
const { criarLimitadorLogin } = require('../conta/loginUsuario')

const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado'] // mesma regra do Super Admin, estoque e inteligência
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function lerEmpresasPiloto(texto) {
  return String(texto || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => UUID.test(s))
}

function criarRotasComandos({ sb, env = process.env, servicos = {}, envioPush = null, criarClienteLogin = null, cron = null, rotinas = null,
  agora = () => Date.now(), log = console.log, limitePorMinuto = 30 }) {
  const router = express.Router()
  const habilitada = String(env.COMANDOS_HABILITADO || '0') === '1'
  const piloto = lerEmpresasPiloto(env.COMANDOS_EMPRESAS_PILOTO)
  const pin = criarPin({ sb, agora, log })
  const permissoes = criarPermissoes({ sb, agora, log })
  const motor = criarMotor({ sb, permissoes, pin, servicos, envioPush, agora, log })
  const autenticar = criarAutenticar({ sb, log })
  const limitadorEntrar = criarLimitadorLogin({ agora })
  const limitadorPin = criarLimitadorLogin({ porUsuario: 10, porIp: 30, porUsuarioTotal: 20, agora }) // troca de PIN: no máximo 10 tentativas por 15 min

  // página (sem dados; o que ela mostra vem das rotas com sessão)
  router.get('/central', (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(paginaCentral({ habilitada })) })

  // Central desligada: responde ANTES de autenticar e sem tocar no banco
  router.use('/api/comandos', (req, res, next) => {
    if (!habilitada) return res.status(503).json({ ok: false, desligada: true, error: 'A Central de Comandos está desligada.' })
    next()
  })

  // Login da página da Central com E-MAIL (usuário sem e-mail usa POST /api/conta/entrar-usuario, que já existe).
  // Abre a sessão num cliente NOVO (nunca no "sb" do servidor). Nunca registra a senha.
  router.post('/api/comandos/entrar', limitadorEntrar, async (req, res) => {
    const b = req.body || {}
    const email = String(b.usuario || '').trim().toLowerCase()
    const senha = typeof b.senha === 'string' ? b.senha : ''
    if (!email.includes('@') || !senha) return res.status(400).json({ ok: false, error: 'Informe e-mail e senha.' })
    if (!criarClienteLogin) return res.status(503).json({ ok: false, error: 'Login indisponível.' })
    try {
      const { data: s, error } = await criarClienteLogin().auth.signInWithPassword({ email, password: senha })
      if (error || !s || !s.session) return res.status(401).json({ ok: false, error: 'E-mail ou senha incorretos.' })
      const ss = s.session
      return res.json({ ok: true, sessao: { access_token: ss.access_token, refresh_token: ss.refresh_token, expires_in: ss.expires_in, expires_at: ss.expires_at, token_type: 'bearer' } })
    } catch (e) {
      log('[CENTRAL] erro no login da página da Central')
      return res.status(500).json({ ok: false, error: 'Não foi possível entrar agora.' })
    }
  })

  async function empresaComAcesso(req, res, next) {
    try {
      const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data || EMPRESA_SEM_ACESSO.includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
      next()
    } catch (e) {
      log(`[CENTRAL] não foi possível conferir a empresa ${req.empresaId}`)
      res.status(500).json({ ok: false, error: 'Não foi possível verificar seu acesso agora.' })
    }
  }
  function empresaPiloto(req, res, next) {
    if (!piloto.includes(String(req.empresaId).toLowerCase())) return res.status(403).json({ ok: false, error: 'A Central de Comandos ainda não está liberada para a sua empresa.' })
    next()
  }
  function papelCentral(req, res, next) {
    if (!papelPodeUsar(req.usuario)) return res.status(403).json({ ok: false, error: 'Seu usuário não pode usar a Central de Comandos.' })
    next()
  }
  async function preparar(req, res, next) {
    try { await permissoes.garantirConfigPadrao(req.empresaId); await permissoes.garantirPadraoAdmin(req.empresaId, req.usuario); next() } catch (e) { responderErro(req, res, e) }
  }
  const janelas = new Map()
  function limitar(req, res, next) {
    const k = req.usuario.id, t = agora()
    const j = (janelas.get(k) || []).filter((x) => t - x < 60000)
    if (j.length >= limitePorMinuto) return res.status(429).json({ ok: false, error: 'Muitos pedidos seguidos. Aguarde um minuto.' })
    j.push(t); janelas.set(k, j)
    if (janelas.size > 5000) for (const [kk, v] of janelas) if (!v.some((x) => t - x < 60000)) janelas.delete(kk)
    next()
  }
  function soAdmin(req, res, next) {
    if (req.usuario.role !== 'admin' || req.usuario.is_vendedor_externo) return res.status(403).json({ ok: false, error: 'Só o administrador da empresa pode fazer isto.' })
    next()
  }
  // Admin + PIN do próprio admin (para a IA, que usa a sessão do admin, não conseguir mudar permissões/modos sozinha)
  async function comPin(req, res, next) {
    try {
      const r = await pin.conferir(req.usuario.id, req.empresaId, (req.body || {}).pin)
      if (r.ok) return next()
      if (r.semPin) return res.status(409).json({ ok: false, error: 'Cadastre o seu PIN de aprovação primeiro.' })
      if (r.restantes === 0) return res.status(423).json({ ok: false, error: 'PIN bloqueado por 15 minutos após 5 tentativas erradas.', bloqueado_ate: r.bloqueado_ate })
      return res.status(403).json({ ok: false, error: `PIN incorreto. Tentativas restantes: ${r.restantes}.` })
    } catch (e) { responderErro(req, res, e) }
  }
  function responderErro(req, res, e) {
    const status = e.status || 500
    if (status >= 500) log(`[CENTRAL] erro em ${req.method} ${req.path} (empresa ${req.empresaId || '-'})`) // mensagem interna do banco NÃO vai para o log nem para a resposta
    if (!res.headersSent) res.status(status).json({ ok: false, error: status >= 500 ? 'Não foi possível concluir agora. Tente de novo em instantes.' : e.message, ...(e.bloqueado_ate ? { bloqueado_ate: e.bloqueado_ate } : {}) })
  }
  const responder = (fn, statusPadrao = 200) => async (req, res) => {
    try {
      const r = await fn(req, res)
      if (!res.headersSent) res.status((r && r.status) || statusPadrao).json({ ok: (r && r.status ? r.status < 400 : true), ...(r && r.corpo ? r.corpo : r) })
    } catch (e) { responderErro(req, res, e) }
  }
  const base = [autenticar, empresaComAcesso, empresaPiloto, papelCentral, preparar]
  const corpo = (req) => req.body || {}

  // Catálogo + modo de cada ação + o que EU posso fazer
  router.get('/api/comandos/acoes', ...base, responder(async (req) => {
    const config = await permissoes.listarConfig(req.empresaId)
    const minhas = []
    for (const p of catalogo.permissoesConhecidas()) if (await permissoes.permitido(req.empresaId, req.usuario, p)) minhas.push(p)
    return { acoes: config, minhas_permissoes: minhas, etapa: '1.0 — alterações só em SIMULAÇÃO' }
  }))

  // Criar um pedido (IA ou pessoa). Origem: 'navegador' (canal com sessão).
  router.post('/api/comandos', ...base, limitar, responder(async (req) => {
    const b = corpo(req)
    for (const proibido of ['origem', 'empresa_id', 'usuario_id', 'estado', 'risco', 'exige_aprovacao', 'aprovado_por']) {
      if (b[proibido] !== undefined) throw Object.assign(new Error(`Campo "${proibido}" não pode ser enviado: é definido pelo sistema.`), { status: 400 })
    }
    const r = await motor.criar({ usuario: req.usuario, empresaId: req.empresaId, origem: 'navegador', acao: b.acao, parametros: b.parametros, chave: b.chave_idempotencia })
    return { status: r.status, corpo: { comando: r.comando, ...(r.duplicado ? { duplicado: true } : {}) } }
  }))

  router.get('/api/comandos', ...base, responder(async (req) => ({ comandos: await motor.listar({ usuario: req.usuario, empresaId: req.empresaId, estado: req.query.estado }) })))
  router.get('/api/comandos/aprovacoes', ...base, responder(async (req) => ({ aprovacoes: await motor.pendentesParaAprovar({ usuario: req.usuario, empresaId: req.empresaId }) })))

  // PIN: situação e cadastro/troca (exige a SENHA de login; o PIN e a senha nunca voltam nem vão para log)
  router.get('/api/comandos/pin', ...base, responder(async (req) => ({ pin: await pin.situacao(req.usuario.id, req.empresaId) })))
  router.put('/api/comandos/pin', ...base, (req, res, next) => { req.body = { ...corpo(req), usuario: req.usuario.id }; next() }, limitadorPin, responder(async (req) => {
    const b = corpo(req)
    if (typeof b.senha !== 'string' || !b.senha) throw Object.assign(new Error('Confirme a sua senha de login para cadastrar o PIN.'), { status: 400 })
    if (!criarClienteLogin || !req.usuario.auth_id) throw Object.assign(new Error('Não foi possível confirmar a senha agora.'), { status: 503 })
    const { data: au } = await sb.auth.admin.getUserById(req.usuario.auth_id)
    const email = au && au.user && au.user.email
    if (!email) throw Object.assign(new Error('Não foi possível confirmar a senha agora.'), { status: 503 })
    const { data: s, error } = await criarClienteLogin().auth.signInWithPassword({ email, password: b.senha })
    if (error || !s || !s.session) throw Object.assign(new Error('Senha de login incorreta.'), { status: 403 })
    return { pin: await pin.definir(req.usuario.id, req.empresaId, b.pin) }
  }))

  // Administração (só admin; mudanças com PIN)
  router.get('/api/comandos/permissoes', ...base, soAdmin, responder(async (req) => permissoes.listar(req.empresaId)))
  router.put('/api/comandos/permissoes', ...base, soAdmin, comPin, responder(async (req) => {
    const b = corpo(req)
    return { permissao: await permissoes.definir(req.empresaId, req.usuario, String(b.usuario_id || ''), String(b.permissao || ''), b.permitido) }
  }))
  router.get('/api/comandos/config', ...base, soAdmin, responder(async (req) => ({ acoes: await permissoes.listarConfig(req.empresaId) })))
  router.put('/api/comandos/config', ...base, soAdmin, comPin, responder(async (req) => ({ config: await permissoes.definirModo(req.empresaId, req.usuario, String(corpo(req).acao || ''), String(corpo(req).modo || '')) })))
  router.get('/api/comandos/pausa', ...base, responder(async (req) => ({ pausa: await motor.situacaoPausa(req.empresaId) })))
  router.post('/api/comandos/pausa/ligar', ...base, soAdmin, responder(async (req) => ({ pausa: await motor.definirPausa({ usuario: req.usuario, empresaId: req.empresaId, ligar: true, motivo: corpo(req).motivo }) })))
  router.post('/api/comandos/pausa/desligar', ...base, soAdmin, comPin, responder(async (req) => ({ pausa: await motor.definirPausa({ usuario: req.usuario, empresaId: req.empresaId, ligar: false }) })))

  // Um pedido: detalhe, aprovar (PIN + prévia vista), cancelar
  router.get('/api/comandos/:id', ...base, responder(async (req) => {
    if (!UUID.test(req.params.id)) throw Object.assign(new Error('Pedido não encontrado.'), { status: 404 })
    return motor.detalhe({ usuario: req.usuario, empresaId: req.empresaId, id: req.params.id })
  }))
  router.post('/api/comandos/:id/aprovar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.id)) throw Object.assign(new Error('Pedido não encontrado.'), { status: 404 })
    const b = corpo(req)
    const r = await motor.aprovar({ usuario: req.usuario, empresaId: req.empresaId, id: req.params.id, pin: b.pin, previaHash: b.previa_hash })
    return { status: r.status, corpo: { comando: r.comando } }
  }))
  router.post('/api/comandos/:id/cancelar', ...base, responder(async (req) => {
    if (!UUID.test(req.params.id)) throw Object.assign(new Error('Pedido não encontrado.'), { status: 404 })
    return motor.cancelar({ usuario: req.usuario, empresaId: req.empresaId, id: req.params.id })
  }))

  // Rotina: expira prévias vencidas (só com a Central ligada; não altera a contagem de rotinas com ela desligada)
  if (habilitada && cron && rotinas) {
    cron.schedule('*/5 * * * *', rotinas.agendada('central-expirar', () => motor.expirarVencidos(), { limiteMs: 4 * 60e3 }))
  }
  log(habilitada ? `🧭 [CENTRAL] ligada — empresas piloto: ${piloto.length} · alterações SÓ em simulação` : '🧭 [CENTRAL] desligada (COMANDOS_HABILITADO≠1)')
  return { router, motor, permissoes, pin, habilitada, piloto }
}

module.exports = { criarRotasComandos, lerEmpresasPiloto }
