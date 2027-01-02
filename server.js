require('dotenv').config()
const express = require('express')
const cors = require('cors')
const axios = require('axios')
const cron = require('node-cron')
// ETAPA 2 (02/12/2026): travas contra sobreposição — uma rotina nunca roda 2× ao mesmo tempo (ver src/rotinas.js)
const { criarRotinas, pararSeCancelado } = require('./src/rotinas')
const rotinas = criarRotinas()
const MIN = 60 * 1000
// limite de segurança de cada rotina: passou disso, a trava é liberada (com aviso) para nunca ficar bloqueada
const LIMITE_ROTINA = { pedidos: 15 * MIN, conferenciaML: 60 * MIN, conferenciaShopee: 90 * MIN, fila: 10 * MIN, entregas: 30 * MIN, rastreio: 20 * MIN,
  perguntas: 20 * MIN, custos: 30 * MIN, tokenShopee: 20 * MIN, reclassificar: 30 * MIN, financeiro: 180 * MIN, diaria: 360 * MIN, inteligencia: 120 * MIN }
const { createClient } = require('@supabase/supabase-js')
const webpush = require('web-push')
const ws = require('ws')

// ── Configuração (Etapa 0 de segurança) ─────────────────────────────
// Todos os segredos vêm SOMENTE das variáveis de ambiente do Railway. Ver src/config.js e .env.example.
const { lerConfig } = require('./src/config')
const { criarExigirAdmin } = require('./src/adminAuth')
let CONFIG
try {
  CONFIG = lerConfig()
} catch (e) {
  console.error(`❌ [Config] ${e.message}`)
  console.error('❌ [Config] Configure as variáveis no Railway (Settings → Variables) e faça o deploy de novo. O servidor não vai iniciar sem elas.')
  process.exit(1)
}
// Rotas de manutenção/faturamento/admin: só com o cabeçalho X-Admin-Token (ver src/adminAuth.js)
const exigirAdmin = criarExigirAdmin({ token: CONFIG.ADMIN_API_TOKEN, modo: CONFIG.ADMIN_ROUTES_MODE })

const app = express()
// CORS: o painel Super Admin (/api/superadmin/*) e a conta do ERP (/api/conta/*) têm listas próprias de origens.
// Todas as outras rotas continuam exatamente como antes (cors() aberto).
// ETAPA 0: as demais rotas também passam a ter lista de origens. CORS_GERAL_MODO=report (padrão) só registra no log
// as origens fora da lista (não bloqueia nada); CORS_GERAL_MODO=enforce bloqueia. Requisição sem origem (webhook do
// Mercado Livre, servidor, abertura direta no navegador) continua permitida — CORS só vale para páginas de outros sites.
const CORS_GERAL_MODO = String(process.env.CORS_GERAL_MODO || 'report').trim().toLowerCase() === 'enforce' ? 'enforce' : 'report'
const origensVistas = new Set()
let ORIGENS_GERAL = []
const corsGeral = cors({ origin: (origem, cb) => {
  if (!origem || ORIGENS_GERAL.includes(origem)) return cb(null, true)
  if (!origensVistas.has(origem) && origensVistas.size < 200) {
    origensVistas.add(origem)
    console.warn(`[SEGURANCA][CORS] origem fora da lista: ${origem} — ${CORS_GERAL_MODO === 'enforce' ? 'BLOQUEADA' : 'permitida (modo report)'}`)
  }
  return cb(null, CORS_GERAL_MODO !== 'enforce')
} })
const ORIGENS_SUPERADMIN = (process.env.CORS_ORIGENS_SUPERADMIN || 'https://admin.tmp10.com.br,https://bright-mooncake-1b7cd3.netlify.app')
  .split(',').map((o) => o.trim()).filter(Boolean)
const corsSuperAdmin = cors({ origin: (origem, cb) => cb(null, !origem || ORIGENS_SUPERADMIN.includes(origem)) })
// Conta central do ERP (passo 0.4, /api/conta/*): só os endereços oficiais do TMP10 (ERP e site)
const ORIGENS_CONTA = (process.env.CORS_ORIGENS_CONTA || 'https://tmp10.com.br,https://www.tmp10.com.br,https://sistema.tmp10.com.br,https://roaring-pixie-c02520.netlify.app,https://tmp10combr.netlify.app')
  .split(',').map((o) => o.trim()).filter(Boolean)
const corsConta = cors({ origin: (origem, cb) => cb(null, !origem || ORIGENS_CONTA.includes(origem)) })
ORIGENS_GERAL = (process.env.CORS_ORIGENS_GERAL || [...ORIGENS_CONTA, ...ORIGENS_SUPERADMIN].join(','))
  .split(',').map((o) => o.trim()).filter(Boolean)
app.use((req, res, next) => {
  if (req.path.startsWith('/api/superadmin/')) return corsSuperAdmin(req, res, next)
  if (req.path.startsWith('/api/conta/')) return corsConta(req, res, next)
  if (req.path.startsWith('/api/inteligencia/')) return corsConta(req, res, next) // mesmas origens oficiais do ERP
  return corsGeral(req, res, next)
})
app.use(express.json())

const sb = createClient(
  CONFIG.SUPABASE_URL,
  CONFIG.SUPABASE_SERVICE_KEY,
  {
    // Node.js não tem WebSocket nativo — o Supabase Realtime precisa do pacote "ws" pra funcionar.
    // Este backend não usa Realtime (só REST via .from()), mas isso evita o erro/aviso na inicialização.
    realtime: {
      transport: ws
    }
  }
)

// ── ETAPA 0 — Cofre de tokens (ver src/seguranca/cofreTokens.js e LEIA-ME-ETAPA0.md) ─────────────────────────
// TOKENS_MODO: legado (padrão, nada muda) → duplo (migra e confere) → cofre (tokens só no cofre, criptografados).
// TOKENS_CHAVE: 64 caracteres hexadecimais, só no Railway. FALHA FECHADA: com modo duplo/cofre e chave inválida, as
// operações que usam token ficam bloqueadas e o log avisa — o sistema não volta sozinho para o legado.
const { criarCofreTokens } = require('./src/seguranca/cofreTokens')
const cofre = criarCofreTokens({ sb, chave: process.env.TOKENS_CHAVE, chaveAnterior: process.env.TOKENS_CHAVE_ANTERIOR,
  modo: process.env.TOKENS_MODO, instancia: process.env.RAILWAY_REPLICA_ID || undefined,
  // ETAPA 0.10: só as contas de TOKENS_CONTAS_COFRE tocam o cofre (vazia = nenhuma) e só leem dele depois de "migrada"
  escopo: process.env.TOKENS_CONTAS_COFRE || '', exigirMigracaoConfirmada: true })
console.log(`🔐 [COFRE] tokens dos marketplaces — modo: ${cofre.modo()}${cofre.bloqueado() ? ' · ❌ BLOQUEADO: ' + cofre.erroConfig() : ''}`)

// ── Super Admin da plataforma (/api/superadmin/*) — ver src/superadmin/ ──
// Login pelo Supabase Auth + id do usuário em SUPERADMIN_AUTH_IDS. O banco é acessado só aqui, com a chave de serviço.
const { criarExigirSuperAdmin } = require('./src/superadmin/auth')
const { criarRotasSuperAdmin } = require('./src/superadmin/rotas')
// Assinatura: situação de pagamento e bloqueio por inadimplência (tolerância em dias: TOLERANCIA_DIAS, padrão 5)
const { criarAssinatura, lerTolerancia } = require('./src/superadmin/assinatura')
const assinatura = criarAssinatura({ sb, tolerancia: lerTolerancia(process.env.TOLERANCIA_DIAS) })
app.use(criarRotasSuperAdmin({
  sb,
  exigirSuperAdmin: criarExigirSuperAdmin({ sb, ids: process.env.SUPERADMIN_AUTH_IDS }),
  calcularStatusFaturamento: (empresaId) => calcularStatusFaturamento(empresaId),
  assinatura
}))

// ── Conta central do ERP (passo 0.4): login por e-mail no Supabase Auth ──
// Rotas /api/conta/* (ver src/conta/rotas.js). A empresa vem sempre da sessão, nunca do navegador.
// Empresa sem acesso (bloqueado/inativo/cancelado) não cria nem reativa funcionário (mesma regra do V4).
const { criarRotasConta } = require('./src/conta/rotas')
const APP_URL = (process.env.APP_URL || 'https://sistema.tmp10.com.br').trim()
app.use(criarRotasConta({ sb, appUrl: APP_URL, dominioTecnico: (process.env.LOGIN_DOMINIO_TECNICO || 'login.tmp10.com.br').trim().toLowerCase() }))
// Cadastro de cliente novo vindo do site tmp10.com.br (substitui o cadastro feito direto no banco pelo navegador)
const { criarRotaCadastro, criarLimitador } = require('./src/conta/cadastro')
const SUPABASE_PUBLIC_KEY = (process.env.SUPABASE_PUBLIC_KEY || '').trim() // chave PÚBLICA (publishable/anon) — só para abrir a sessão do cliente recém-cadastrado
app.use(criarRotaCadastro({
  sb,
  limitador: criarLimitador({ maxPorJanela: Number(process.env.CADASTRO_LIMITE_POR_HORA) || 5 }),
  criarClientePublico: SUPABASE_PUBLIC_KEY ? () => createClient(CONFIG.SUPABASE_URL, SUPABASE_PUBLIC_KEY, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: ws } }) : null
}))
// Login por USUÁRIO + SENHA para funcionários sem e-mail (conta no Auth com identificador técnico interno) + migração
// por usuário feita pelo Super Admin. Ver src/conta/loginUsuario.js.
// O login abre a sessão num cliente NOVO a cada pedido (nunca no cliente "sb" do servidor). Usa a chave pública se existir.
const { criarRotasLoginUsuario } = require('./src/conta/loginUsuario')
app.use(criarRotasLoginUsuario({
  sb,
  exigirSuperAdmin: criarExigirSuperAdmin({ sb, ids: process.env.SUPERADMIN_AUTH_IDS }),
  criarClienteLogin: () => createClient(CONFIG.SUPABASE_URL, SUPABASE_PUBLIC_KEY || CONFIG.SUPABASE_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, realtime: { transport: ws } }),
  dominio: (process.env.LOGIN_DOMINIO_TECNICO || 'login.tmp10.com.br').trim().toLowerCase(),
  senhaMinima: Number(process.env.SENHA_MINIMA_AUTH) || 6
}))

const ML_CLIENT_ID     = CONFIG.ML_CLIENT_ID
const ML_CLIENT_SECRET = CONFIG.ML_CLIENT_SECRET
const RAILWAY_URL      = 'https://tmp10-backend-v2-production.up.railway.app'
const ERP_URL          = process.env.ERP_URL || 'https://roaring-pixie-c02520.netlify.app'

// ── Shopee Open Platform (OAuth v2) ─────────────────────────────────
const SHOPEE_PARTNER_ID  = (process.env.SHOPEE_PARTNER_ID || '').trim()
const SHOPEE_PARTNER_KEY = (process.env.SHOPEE_PARTNER_KEY || '').trim()
// Ambiente de teste (sandbox) — quando o app virar produção, troca pra https://partner.shopeemobile.com
const SHOPEE_HOST        = process.env.SHOPEE_HOST || 'https://partner.test-stable.shopeemobile.com'
const crypto = require('crypto')
function shopeeSign(path, timestamp, accessToken = '', shopId = '') {
  const baseString = `${SHOPEE_PARTNER_ID}${path}${timestamp}${accessToken}${shopId}`
  return crypto.createHmac('sha256', SHOPEE_PARTNER_KEY).update(baseString).digest('hex')
}
// ── DOIS APLICATIVOS SHOPEE (src/shopee/apps.js) ──
// Cada loja usa SEMPRE o app que a autorizou (coluna ml_accounts.shopee_app — SQL 53):
//   vazia = app PRINCIPAL (as variáveis SHOPEE_* de sempre: assinatura, endereço e partner_id idênticos aos de antes);
//   'app2' = app NOVO (SHOPEE_APP2_*), só com SHOPEE_APP2_HABILITADO=1. Desligar o app2 não toca na loja principal.
const { criarAppsShopee } = require('./src/shopee/apps')
const appsShopee = criarAppsShopee(process.env)
function shopeeAppDe(conta) {
  const app = appsShopee.appDe(conta)
  if (!app || !app.habilitado) throw new Error(`loja Shopee ${(conta && conta.nickname) || '?'}: aplicativo ${(conta && conta.shopee_app) || 'principal'} desligado ou não configurado`)
  return app
}
const shopeeSignConta = (conta, path, timestamp, accessToken = '', shopId = '') => appsShopee.assinar(shopeeAppDe(conta), path, timestamp, accessToken, shopId)
const shopeeHostDe = (conta) => shopeeAppDe(conta).host
const shopeePartnerDe = (conta) => Number(shopeeAppDe(conta).partnerId)
const shopeeLiberada = (conta) => appsShopee.liberada(conta)

// ── Notificações Push (Web Push) ────────────────────────────────────
const VAPID_PUBLIC_KEY  = CONFIG.VAPID_PUBLIC_KEY
const VAPID_PRIVATE_KEY = CONFIG.VAPID_PRIVATE_KEY
webpush.setVapidDetails('mailto:contato@tmp10.com.br', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
// Envio único para todo o backend (src/push/enviar.js): urgência alta, validade 24 h, erros registrados no log
const { criarEnvioPush, conferirParVapid } = require('./src/push/enviar')
const envioPush = criarEnvioPush({ sb, webpush })
{ const par = conferirParVapid(VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
  if (par.ok) console.log('🔔 [PUSH] chaves VAPID OK (pública e privada formam um par)')
  else console.error('❌ [PUSH] ' + par.motivo + ' — NENHUMA notificação push vai chegar enquanto isso não for corrigido.') }

// Proteção (pacote final): com sessão, empresa/usuário vêm da sessão; sem sessão, só enquanto PUSH_EXIGIR_SESSAO != 1
const { criarProtecaoPush } = require('./src/conta/pushSeguro')
app.use(['/api/push/subscribe', '/api/push/notificar-venda', '/api/push/notificar-mensagem'],
  criarProtecaoPush({ sb, exigirSessao: process.env.PUSH_EXIGIR_SESSAO === '1' }))

// Chave PÚBLICA do VAPID (não é segredo). O ERP inscreve o aparelho SEMPRE com a chave que o backend usa para
// assinar — se as chaves forem trocadas no Railway, os aparelhos se reinscrevem sozinhos no próximo acesso.
app.get('/api/push/chave-publica', (req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json({ ok: true, chave: VAPID_PUBLIC_KEY })
})

// Salva a inscrição de notificação de um usuário (chamado pelo frontend)
app.post('/api/push/subscribe', async (req, res) => {
  try {
    const { empresa_id, user_id, subscription } = req.body
    if (!empresa_id || !user_id || !subscription?.endpoint) {
      return res.status(400).json({ error: 'Dados incompletos' })
    }
    if (!subscription.keys?.p256dh || !subscription.keys?.auth) {
      return res.status(400).json({ error: 'Inscrição sem as chaves do aparelho. Ative as notificações de novo.' })
    }
    const { error } = await sb.from('push_subscriptions').upsert({
      empresa_id,
      user_id,
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth
    }, { onConflict: 'endpoint' })
    if (error) return res.status(500).json({ error: error.message })
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

// Remove a inscrição (quando o usuário desativa a notificação)
app.post('/api/push/unsubscribe', async (req, res) => {
  try {
    const { endpoint } = req.body
    if (!endpoint) return res.status(400).json({ error: 'endpoint obrigatório' })
    await sb.from('push_subscriptions').delete().eq('endpoint', endpoint)
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

// Envia notificação push pra todos os inscritos de uma empresa (usado quando o vendedor finaliza uma venda).
// Quem fez a venda (excluir_user_id) não recebe o aviso da própria venda.
app.post('/api/push/notificar-venda', async (req, res) => {
  try {
    const { empresa_id, titulo, mensagem, excluir_user_id } = req.body
    if (!empresa_id) return res.status(400).json({ error: 'empresa_id obrigatório' })
    const r = await envioPush.enviarParaEmpresa(empresa_id, {
      title: titulo || '🔔 Nova venda!',
      body: mensagem || 'Um pedido novo foi registrado.',
      tag: 'nova-venda'
    }, { excluirUserId: excluir_user_id || null })
    res.json({ ok: true, enviados: r.enviados, falhas: r.falhas, inscricoes: r.inscricoes })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

// Manda uma notificação de aviso pra um vendedor específico ou pra todos (usado no "Avisar Vendedores")
app.post('/api/push/notificar-mensagem', async (req, res) => {
  try {
    const { empresa_id, titulo, mensagem, user_ids } = req.body
    if (!empresa_id || !mensagem) return res.status(400).json({ error: 'empresa_id e mensagem são obrigatórios' })
    const r = await envioPush.enviarParaEmpresa(empresa_id, {
      title: titulo || '📢 Aviso',
      body: mensagem,
      tag: 'aviso-equipe'
    }, { userIds: Array.isArray(user_ids) ? user_ids : null })
    res.json({ ok: true, enviados: r.enviados, falhas: r.falhas, inscricoes: r.inscricoes })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

// TESTE: manda uma notificação SÓ para os aparelhos de quem está logado (sempre exige sessão) e devolve,
// aparelho por aparelho, se o serviço de push aceitou — e o motivo quando não aceitou.
const { criarAutenticar: criarAutenticarPush } = require('./src/auth/sessao')
app.post('/api/push/testar', criarAutenticarPush({ sb }), async (req, res) => {
  try {
    const r = await envioPush.enviarParaEmpresa(req.empresaId, {
      title: '🔔 Teste de notificação — TMP10',
      body: `Olá, ${req.usuario.name || 'tudo certo'}! Se você está vendo isto, as notificações deste aparelho estão funcionando.`,
      tag: 'teste'
    }, { userIds: [req.usuario.id] })
    res.json({ ok: true, inscricoes: r.inscricoes, enviados: r.enviados, falhas: r.falhas, aparelhos: r.detalhes })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Central de Inteligência (DRE, alertas, agentes, relatório diário, memória, assistente) ──
// Rotas /api/inteligencia/* (ver src/inteligencia/). Sempre com sessão; empresa da sessão; dados financeiros só para admin.
// Tabelas novas da migração docs/sql/20-inteligencia.sql (sem ela, o DRE funciona e o resto responde 503 explicando).
const { criarRotasInteligencia } = require('./src/inteligencia/rotas')
const { exigirPapel: exigirPapelInteligencia } = require('./src/auth/sessao')
const inteligencia = criarRotasInteligencia({ sb, autenticar: criarAutenticarPush({ sb }), exigirPapel: exigirPapelInteligencia, envioPush, limitePorMinuto: Number(process.env.INTELIGENCIA_LIMITE_POR_MINUTO) || 30 })
app.use(inteligencia.router)

// ── Estoque Central (migração 21; ver src/estoque/) ──────────────────────────────────────────────────
// O TMP10 é a fonte oficial do estoque. Toda alteração vira movimento rastreável; os anúncios vinculados recebem
// o número do TMP10 por uma fila. ENVIO REAL só com ESTOQUE_ENVIO_HABILITADO=1 E a empresa em 'piloto' (SKUs da
// lista) ou 'ativo' — fora disso tudo roda em SIMULAÇÃO (nada é enviado ao Mercado Livre / Shopee).
const { criarServicoEstoque } = require('./src/estoque/servico')
const { criarMercadoLivre, criarShopee, urlItensML, entradasItensML } = require('./src/estoque/plataformas')
const { criarRotasEstoque } = require('./src/estoque/rotas')
const shopeeCliente = criarShopee({ axios, host: SHOPEE_HOST, partnerId: SHOPEE_PARTNER_ID, assinar: shopeeSign, getToken: getShopeeToken, refreshToken: refreshShopeeToken,
    appDaConta: (conta) => { const a = shopeeAppDe(conta); return { host: a.host, partnerId: a.partnerId, assinar: (path, ts, token, shopId) => appsShopee.assinar(a, path, ts, token, shopId) } } })
const estoque = criarServicoEstoque({
  sb,
  ml: criarMercadoLivre({ axios, getToken, refreshToken }),
  shopee: shopeeCliente,
  envioHabilitado: () => process.env.ESTOQUE_ENVIO_HABILITADO === '1',
  permitirSandbox: process.env.ESTOQUE_PERMITIR_SHOPEE_SANDBOX === '1'
})
app.use(criarRotasEstoque({ sb, estoque, autenticar: criarAutenticarPush({ sb }), exigirPapel: exigirPapelInteligencia }))
console.log(`📦 [ESTOQUE] envio aos marketplaces: ${process.env.ESTOQUE_ENVIO_HABILITADO === '1' ? 'HABILITADO (respeita o modo de cada empresa)' : 'DESLIGADO (simulação)'}${/test-stable/i.test(SHOPEE_HOST) ? ' · ⚠️ SHOPEE_HOST é o sandbox' : ''}`)
// Rotina automática (desligada por padrão): INTELIGENCIA_AGENDADA=1 no Railway roda os agentes de hora em hora
// para as empresas com acesso. Sem ela, os agentes rodam quando o admin abre a Central (relatório com mais de 60 min).
if (process.env.INTELIGENCIA_AGENDADA === '1') {
  cron.schedule('7 * * * *', rotinas.agendada('inteligencia-agendada', async () => {
    try {
      const { data: emps, error } = await sb.from('empresas').select('id, status')
      if (error) throw new Error(error.message)
      for (const e of (emps || []).filter((x) => !['bloqueado', 'inativo', 'cancelado'].includes(x.status))) {
        try { await inteligencia.servico.rodarAgentes(e.id) } catch (err) { console.log(`[INTELIGENCIA] rotina: empresa ${e.id}: ${err.message}`) }
      }
    } catch (err) { console.log(`[INTELIGENCIA] rotina automática falhou: ${err.message}`) }
  }, { limiteMs: LIMITE_ROTINA.inteligencia }))
}

// ── Fase 2: proteção das rotas antigas do Mercado Livre / Shopee (achados A1–A4) ──
// Ver src/seguranca/legado.js. A empresa vem SEMPRE da sessão; sem sessão (ou X-Admin-Token da plataforma) nada roda.
const { criarGuardaLegado, criarTicket, lerTicket, segredoOAuth } = require('./src/seguranca/legado')
const guarda = criarGuardaLegado({ adminToken: CONFIG.ADMIN_API_TOKEN, autenticar: criarAutenticarPush({ sb }) })
const SEGREDO_OAUTH = segredoOAuth()
const ID_CONTA_VALIDO = /^[A-Za-z0-9_-]{1,64}$/

// O ERP pede, COM a sessão do administrador, o link de conexão. O backend devolve o endereço com um ticket
// assinado (conta + empresa da sessão, válido por 15 min). O navegador abre esse endereço.
app.post('/api/ml/auth-link', guarda.sessaoAdmin, (req, res) => {
  const accountId = String((req.body && req.body.account_id) || 'conta1')
  if (!ID_CONTA_VALIDO.test(accountId)) return res.status(400).json({ ok: false, error: 'Conta inválida.' })
  const t = criarTicket({ p: 'ml', accountId, empresaId: req.empresaId, u: req.usuario.id }, SEGREDO_OAUTH)
  res.json({ ok: true, url: `${RAILWAY_URL}/ml/auth/${encodeURIComponent(accountId)}?t=${encodeURIComponent(t)}` })
})
app.post('/api/shopee/auth-link', guarda.sessaoAdmin, async (req, res) => {
  const accountId = String((req.body && req.body.account_id) || '')
  if (!ID_CONTA_VALIDO.test(accountId)) return res.status(400).json({ ok: false, error: 'Conta inválida.' })
  // a conta (linha em ml_accounts) tem que ser da empresa de quem está logado
  const { data: conta, error } = await sb.from('ml_accounts').select('*').eq('id', accountId).eq('empresa_id', req.empresaId).maybeSingle()
  if (error || !conta) return res.status(404).json({ ok: false, error: 'Conta não encontrada.' })
  // conta do APP NOVO (shopee_app = 'app2'): link e callback PRÓPRIOS, com as credenciais do app2
  if (conta.shopee_app === 'app2') {
    if (!appsShopee.app2.habilitado) return res.status(503).json({ ok: false, error: 'O segundo aplicativo Shopee está desligado ou sem credenciais neste servidor.' })
    const t2 = criarTicket({ p: 'shopee-app2', accountId, empresaId: req.empresaId, u: req.usuario.id }, SEGREDO_OAUTH)
    return res.json({ ok: true, url: `${RAILWAY_URL}/shopee/app2/auth/${encodeURIComponent(accountId)}?t=${encodeURIComponent(t2)}` })
  }
  if (conta.shopee_app) return res.status(409).json({ ok: false, error: 'Aplicativo Shopee desta conta desconhecido.' })
  const t = criarTicket({ p: 'shopee', accountId, empresaId: req.empresaId, u: req.usuario.id }, SEGREDO_OAUTH)
  res.json({ ok: true, url: `${RAILWAY_URL}/shopee/auth/${encodeURIComponent(accountId)}?t=${encodeURIComponent(t)}` })
})
function paginaErroConexao(res, msg) {
  return res.status(400).send(`<!doctype html><meta charset="utf-8"><title>TMP10</title><p style="font-family:sans-serif;padding:24px">${msg}</p>`)
}

// ── Auth ──────────────────────────────────────────────────────────
// O "state" é o ticket assinado (conta + empresa da SESSÃO) — o callback sabe de qual empresa é a conexão
// sem confiar em nada que venha do navegador.
app.get('/ml/auth/:accountId', (req, res) => {
  const ticket = lerTicket(req.query.t, SEGREDO_OAUTH)
  if (!ticket || ticket.p !== 'ml' || ticket.accountId !== req.params.accountId) {
    return paginaErroConexao(res, 'Link de conexão inválido ou vencido. Volte ao TMP10, atualize a página (Ctrl+F5) e clique em Conectar de novo.')
  }
  const redirectUri = `${RAILWAY_URL}/ml/callback`
  const state = String(req.query.t)
  const url = `https://auth.mercadolivre.com.br/authorization?response_type=code&client_id=${ML_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`
  res.redirect(url)
})

app.get('/ml/callback', async (req, res) => {
  const { code, state } = req.query
  const ticket = lerTicket(state, SEGREDO_OAUTH)
  if (!ticket || ticket.p !== 'ml') {
    console.error('Auth error: state inválido ou vencido (conexão recusada)')
    return res.redirect(`${ERP_URL}?ml_error=true`)
  }
  const { accountId, empresaId } = ticket
  if (cofre.bloqueado()) {
    console.error(`[COFRE] conexão ML recusada: ${cofre.erroConfig()}`)
    return res.redirect(`${ERP_URL}?ml_error=true`)
  }
  try {
    const { data: tok } = await axios.post('https://api.mercadolibre.com/oauth/token', {
      grant_type: 'authorization_code',
      client_id: ML_CLIENT_ID,
      client_secret: ML_CLIENT_SECRET,
      code,
      redirect_uri: `${RAILWAY_URL}/ml/callback`
    })
    const { data: userInfo } = await axios.get(
      `https://api.mercadolibre.com/users/${tok.user_id}`,
      { headers: { Authorization: `Bearer ${tok.access_token}` } }
    )
    // uma conta do ML já ligada a OUTRA empresa não muda de dono por aqui
    const { data: existente } = await sb.from('ml_accounts').select('empresa_id').eq('ml_user_id', String(tok.user_id)).maybeSingle()
    if (existente && existente.empresa_id && existente.empresa_id !== empresaId) {
      console.error(`Auth error: conta ML ${tok.user_id} já pertence a outra empresa — conexão recusada`)
      return res.redirect(`${ERP_URL}?ml_error=true`)
    }
    const tokensML = { access_token: tok.access_token, refresh_token: tok.refresh_token, expires_at: new Date(Date.now() + tok.expires_in * 1000).toISOString() }
    // ETAPA 0: a linha da conta recebe os tokens reais (legado/duplo) ou só o marcador (cofre)
    // modo cofre: a linha NÃO recebe nada de token aqui — o marcador só entra depois que o cofre confirmar a gravação
    const { error: errUpsertML } = await sb.from('ml_accounts').upsert({
      account_id: accountId,
      empresa_id: empresaId || null,
      ml_user_id: String(tok.user_id),
      nickname: userInfo.nickname,
      ...(cofre.modo() === 'cofre' ? {} : cofre.camposConta(tokensML)),
      active: true
    }, { onConflict: 'ml_user_id' })
    if (errUpsertML) throw new Error(errUpsertML.message)
    if (cofre.modo() !== 'legado') {
      // ml_user_id é a chave única do upsert → localiza a linha por ele; o cofre recebe a autorização (cifrada).
      const { data: linhaML } = await sb.from('ml_accounts').select('id, empresa_id, nickname').eq('ml_user_id', String(tok.user_id)).limit(2)
      if (!linhaML || linhaML.length !== 1) throw new Error('conta não localizada depois de salvar')
      const gravado = await cofre.gravar({ id: String(linhaML[0].id), ml_user_id: String(tok.user_id), empresa_id: linhaML[0].empresa_id, nickname: linhaML[0].nickname }, tokensML)
      // a conexão só é concluída com o token PERSISTIDO no cofre; pendente = não mostra sucesso
      if (gravado.pendente || gravado.protegendo) {
        console.error(`[COFRE] conexão ML ${userInfo.nickname}: autorização recebida mas ainda NÃO concluída com segurança (${gravado.pendente ? 'cofre pendente' : 'tabela ainda com credencial real'})`)
        return res.redirect(`${ERP_URL}?ml_error=true&motivo=${encodeURIComponent('Conexão pendente: o cofre de tokens não confirmou a gravação. Tente de novo em alguns minutos.')}`)
      }
    }
    await syncMLOrders({ ml_user_id: String(tok.user_id), access_token: tok.access_token, nickname: userInfo.nickname, empresa_id: empresaId || null })
    res.redirect(`${ERP_URL}?ml_connected=true&nickname=${userInfo.nickname}`)
  } catch (e) {
    console.error('Auth error:', e.response?.data || e.message)
    res.redirect(`${ERP_URL}?ml_error=true`)
  }
})

// ── Shopee OAuth v2 ──────────────────────────────────────────────────
// accountId aqui é o próprio "id" (uuid) da linha em ml_accounts que foi criada manualmente
// pra essa loja — o callback atualiza essa MESMA linha com os tokens de verdade.
app.get('/shopee/auth/:accountId', (req, res) => {
  if (!SHOPEE_PARTNER_ID || !SHOPEE_PARTNER_KEY) {
    return res.status(500).send('SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY não configurados no Railway')
  }
  const ticket = lerTicket(req.query.t, SEGREDO_OAUTH)
  if (!ticket || ticket.p !== 'shopee' || ticket.accountId !== req.params.accountId) {
    return paginaErroConexao(res, 'Link de conexão inválido ou vencido. Volte ao TMP10, atualize a página (Ctrl+F5) e clique em Conectar de novo.')
  }
  const path = '/api/v2/shop/auth_partner'
  const timestamp = Math.floor(Date.now() / 1000)
  const sign = shopeeSign(path, timestamp)
  // a conta e a empresa voltam DENTRO do ticket assinado (não em parâmetros soltos que qualquer um poderia trocar)
  const redirectBack = `${RAILWAY_URL}/shopee/callback?t=${encodeURIComponent(String(req.query.t))}`
  const url = `${SHOPEE_HOST}${path}?partner_id=${SHOPEE_PARTNER_ID}&timestamp=${timestamp}&sign=${sign}&redirect=${encodeURIComponent(redirectBack)}`

  // ── Diagnóstico temporário (seguro — nunca loga a Partner Key em si) ──
  const baseStringDebug = `${SHOPEE_PARTNER_ID}${path}${timestamp}`
  console.log('🔎 [Shopee DEBUG] ===== /shopee/auth chamado =====')
  console.log('🔎 [Shopee DEBUG] SHOPEE_PARTNER_ID:', JSON.stringify(SHOPEE_PARTNER_ID))
  console.log('🔎 [Shopee DEBUG] SHOPEE_HOST:', JSON.stringify(SHOPEE_HOST))
  console.log('🔎 [Shopee DEBUG] path:', JSON.stringify(path))
  console.log('🔎 [Shopee DEBUG] timestamp:', timestamp)
  console.log('🔎 [Shopee DEBUG] SHOPEE_PARTNER_KEY length:', SHOPEE_PARTNER_KEY.length)
  console.log('🔎 [Shopee DEBUG] baseString:', JSON.stringify(baseStringDebug))
  console.log('🔎 [Shopee DEBUG] sign gerado:', sign)
  console.log('🔎 [Shopee DEBUG] URL final:', url)
  console.log('🔎 [Shopee DEBUG] ================================')

  res.redirect(url)
})

app.get('/shopee/callback', async (req, res) => {
  const { code, shop_id } = req.query
  const ticket = lerTicket(req.query.t, SEGREDO_OAUTH)
  if (!ticket || ticket.p !== 'shopee') {
    console.error('Shopee auth error: ticket inválido ou vencido (conexão recusada)')
    return res.redirect(`${ERP_URL}?shopee_error=${encodeURIComponent('Link de conexão inválido ou vencido')}`)
  }
  const account_id = ticket.accountId, empresa_id = ticket.empresaId
  if (cofre.bloqueado()) {
    console.error(`[COFRE] conexão Shopee recusada: ${cofre.erroConfig()}`)
    return res.redirect(`${ERP_URL}?shopee_error=${encodeURIComponent('Cofre de tokens indisponível — avise o administrador')}`)
  }
  try {
    if (!code || !shop_id) throw new Error('Shopee não devolveu code/shop_id — autorização cancelada ou incompleta')
    const path = '/api/v2/auth/token/get'
    const timestamp = Math.floor(Date.now() / 1000)
    const sign = shopeeSign(path, timestamp)
    const { data: tok } = await axios.post(
      `${SHOPEE_HOST}${path}?partner_id=${SHOPEE_PARTNER_ID}&timestamp=${timestamp}&sign=${sign}`,
      { code, shop_id: Number(shop_id), partner_id: Number(SHOPEE_PARTNER_ID) }
    )
    if (tok.error) throw new Error(`${tok.error}: ${tok.message}`)

    const tokensShopee = { access_token: tok.access_token, refresh_token: tok.refresh_token, expires_at: new Date(Date.now() + tok.expire_in * 1000).toISOString() }
    // ETAPA 0: a linha recebe os tokens reais (legado/duplo) ou só o marcador (cofre); depois o cofre recebe a autorização
    const updatePayload = {
      platform: 'shopee',
      ml_user_id: String(shop_id),
      ...(cofre.modo() === 'cofre' ? {} : cofre.camposConta(tokensShopee)), // modo cofre: token só depois do cofre confirmar
      active: true
    }
    let idShopee = null
    if (account_id) {
      // a conta do APP NOVO nunca recebe autorização do app principal (cada loja = um app)
      const { data: alvo } = await sb.from('ml_accounts').select('*').eq('id', account_id).eq('empresa_id', empresa_id).maybeSingle()
      if (alvo && alvo.shopee_app) throw new Error('Esta conta é do segundo aplicativo Shopee: conecte pelo botão Conectar da própria conta.')
      // só a linha DESTA empresa (a do ticket) é atualizada
      const { data: atualizadas, error: errUpd } = await sb.from('ml_accounts').update(updatePayload).eq('id', account_id).eq('empresa_id', empresa_id).select('id')
      if (errUpd) throw new Error(errUpd.message)
      if (!atualizadas || !atualizadas.length) throw new Error('Conta não encontrada nesta empresa')
      idShopee = String(atualizadas[0].id)
    } else {
      const { data: inseridas, error: errIns } = await sb.from('ml_accounts').insert({ ...updatePayload, empresa_id: empresa_id || null, nickname: `Shopee ${shop_id}` }).select('id')
      if (errIns) throw new Error(errIns.message)
      idShopee = inseridas && inseridas[0] ? String(inseridas[0].id) : null
    }
    if (cofre.modo() !== 'legado') {
      if (!idShopee) throw new Error('conta não localizada depois de salvar')
      const gravado = await cofre.gravar({ id: idShopee, ml_user_id: String(shop_id), platform: 'shopee', empresa_id }, tokensShopee)
      if (gravado.pendente || gravado.protegendo) {
        console.error(`[COFRE] conexão Shopee ${shop_id}: autorização recebida mas ainda NÃO concluída com segurança (${gravado.pendente ? 'cofre pendente' : 'tabela ainda com credencial real'})`)
        return res.redirect(`${ERP_URL}?shopee_error=${encodeURIComponent('Conexão pendente: o cofre de tokens não confirmou a gravação. Tente de novo em alguns minutos.')}`)
      }
    }
    res.redirect(`${ERP_URL}?shopee_connected=true&shop_id=${shop_id}`)
  } catch (e) {
    console.error('Shopee auth error:', e.response?.data || e.message)
    res.redirect(`${ERP_URL}?shopee_error=${encodeURIComponent(e.message)}`)
  }
})

// ── SHOPEE — SEGUNDO APLICATIVO (app2) ───────────────────────────────────────────────────────────────────────
// Autorização própria, com as credenciais do app2 (SHOPEE_APP2_*), em endereço próprio — o app principal e a loja
// que ele já conecta NÃO passam por aqui. O endereço de retorno a cadastrar no painel do app2 é:
//   https://tmp10-backend-v2-production.up.railway.app/shopee/app2/callback
// Travas: só grava na linha marcada shopee_app='app2' da empresa do ticket; recusa loja já conectada em outra linha
// (ex.: a loja do app principal); recusa trocar a loja de uma conta que já tem token; apelido não pode repetir na empresa.
app.get('/shopee/app2/auth/:accountId', (req, res) => {
  const app2 = appsShopee.app2
  if (!app2.habilitado) return paginaErroConexao(res, 'O segundo aplicativo Shopee está desligado neste servidor.')
  const ticket = lerTicket(req.query.t, SEGREDO_OAUTH)
  if (!ticket || ticket.p !== 'shopee-app2' || ticket.accountId !== req.params.accountId) {
    return paginaErroConexao(res, 'Link de conexão inválido ou vencido. Volte ao TMP10, atualize a página (Ctrl+F5) e clique em Conectar de novo.')
  }
  const path = '/api/v2/shop/auth_partner'
  const timestamp = Math.floor(Date.now() / 1000)
  const sign = appsShopee.assinar(app2, path, timestamp)
  const redirectBack = `${RAILWAY_URL}/shopee/app2/callback?t=${encodeURIComponent(String(req.query.t))}`
  console.log(`🔗 [Shopee app2] autorização iniciada (conta ${req.params.accountId})`)
  res.redirect(`${app2.host}${path}?partner_id=${app2.partnerId}&timestamp=${timestamp}&sign=${sign}&redirect=${encodeURIComponent(redirectBack)}`)
})

app.get('/shopee/app2/callback', async (req, res) => {
  const app2 = appsShopee.app2
  const erro = (msg) => res.redirect(`${ERP_URL}?shopee_error=${encodeURIComponent(msg)}`)
  const ticket = lerTicket(req.query.t, SEGREDO_OAUTH)
  if (!ticket || ticket.p !== 'shopee-app2' || !ticket.accountId) return erro('Link de conexão inválido ou vencido')
  if (!app2.habilitado) return erro('O segundo aplicativo Shopee está desligado neste servidor')
  if (cofre.bloqueado()) { console.error(`[COFRE] conexão Shopee app2 recusada: ${cofre.erroConfig()}`); return erro('Cofre de tokens indisponível — avise o administrador') }
  const { code } = req.query
  const shopId = String(req.query.shop_id || '').trim()
  const accountId = ticket.accountId, empresaId = ticket.empresaId
  try {
    if (!code || !/^\d{1,20}$/.test(shopId)) throw new Error('Shopee não devolveu code/shop_id — autorização cancelada ou incompleta')
    // 1) a conta tem que ser DESTA empresa, Shopee e do app2
    const { data: conta, error: eC } = await sb.from('ml_accounts').select('*').eq('id', accountId).eq('empresa_id', empresaId).maybeSingle()
    if (eC) throw new Error(eC.message)
    if (!conta || conta.platform !== 'shopee' || conta.shopee_app !== 'app2') throw new Error('Conta não encontrada ou não é do segundo aplicativo Shopee')
    // 2) a loja não pode estar em OUTRA linha (protege a loja do app principal e qualquer outra conta)
    const { data: outras, error: eO } = await sb.from('ml_accounts').select('id, nickname, shopee_app').eq('ml_user_id', shopId)
    if (eO) throw new Error(eO.message)
    const outra = (outras || []).find((o) => String(o.id) !== String(accountId))
    if (outra) throw new Error(`A loja ${shopId} já está conectada no TMP10 (${outra.nickname || 'outra conta'}). Nada foi alterado.`)
    // 3) conta que já tem token só pode ser reconectada com a MESMA loja
    const temToken = await cofre.temToken(conta)
    if (temToken && String(conta.ml_user_id) !== shopId) throw new Error('Esta conta já está conectada a outra loja. Nada foi alterado.')
    // 4) apelido único na empresa (os pedidos são separados pelo apelido da conta)
    const { data: mesmos } = await sb.from('ml_accounts').select('id').eq('empresa_id', empresaId).eq('nickname', conta.nickname)
    if ((mesmos || []).some((m) => String(m.id) !== String(accountId))) throw new Error('Já existe outra conta com o mesmo nome nesta empresa: renomeie antes de conectar.')
    // 5) troca o code pelos tokens COM AS CREDENCIAIS DO APP2
    const path = '/api/v2/auth/token/get'
    const timestamp = Math.floor(Date.now() / 1000)
    const sign = appsShopee.assinar(app2, path, timestamp)
    const { data: tok } = await axios.post(`${app2.host}${path}?partner_id=${app2.partnerId}&timestamp=${timestamp}&sign=${sign}`,
      { code, shop_id: Number(shopId), partner_id: Number(app2.partnerId) })
    if (!tok || tok.error) throw new Error(`${tok && tok.error}: ${tok && tok.message}`)
    const tokens = { access_token: tok.access_token, refresh_token: tok.refresh_token, expires_at: new Date(Date.now() + tok.expire_in * 1000).toISOString() }
    const payload = { ml_user_id: shopId, shopee_partner_id: String(app2.partnerId), active: true, ...(cofre.modo() === 'cofre' ? {} : cofre.camposConta(tokens)) }
    const { data: feitas, error: eU } = await sb.from('ml_accounts').update(payload).eq('id', accountId).eq('empresa_id', empresaId).eq('platform', 'shopee').eq('shopee_app', 'app2').select('id')
    if (eU) throw new Error(eU.message)
    if (!feitas || !feitas.length) throw new Error('Conta não encontrada nesta empresa')
    if (cofre.modo() !== 'legado') {
      const gravado = await cofre.gravar({ id: accountId, ml_user_id: shopId, platform: 'shopee', empresa_id: empresaId }, tokens)
      if (gravado.pendente || gravado.protegendo) return erro('Conexão pendente: o cofre de tokens não confirmou a gravação. Tente de novo em alguns minutos.')
    }
    console.log(`✅ [Shopee app2] loja ${shopId} conectada (conta ${accountId})`)
    res.redirect(`${ERP_URL}?shopee_connected=true&shop_id=${shopId}`)
  } catch (e) {
    console.error('Shopee app2 auth error:', e.response?.data || e.message)
    erro(e.message)
  }
})

// ETAPA 0: a renovação passa pelo cofre — uma por conta de cada vez (também entre instâncias), sempre com o
// refresh_token mais recente; o token novo é gravado conforme TOKENS_MODO (nunca em ml_accounts no modo cofre).
async function refreshShopeeToken(account, opcoes = {}) {
  // a renovação usa SEMPRE o app que autorizou a loja (principal: exatamente como antes; app2: credenciais do app2)
  const app = appsShopee.appDe(account)
  if (!app || !app.habilitado) { console.log(`⏸️ [Shopee] loja ${account.ml_user_id}: aplicativo ${account.shopee_app || 'principal'} desligado — token não renovado`); return null }
  try {
    return await cofre.renovar({ ...account, platform: 'shopee' }, async (atual) => {
      const path = '/api/v2/auth/access_token/get'
      const timestamp = Math.floor(Date.now() / 1000)
      const sign = appsShopee.assinar(app, path, timestamp)
      let data
      try {
        ({ data } = await axios.post(
          `${app.host}${path}?partner_id=${app.partnerId}&timestamp=${timestamp}&sign=${sign}`,
          { refresh_token: atual.refresh_token, shop_id: Number(account.ml_user_id), partner_id: Number(app.partnerId) }
        ))
      } catch (e) {
        const st = e.response && e.response.status
        if (st >= 400 && st < 500 && st !== 429) e.recusado = true
        throw e
      }
      // a Shopee responde a recusa no corpo (campo error): conta como recusa (2 seguidas → conta pede reconexão)
      if (data.error) throw Object.assign(new Error(`${data.error}: ${data.message}`), { recusado: true })
      console.log(`🔑 [Shopee] Token renovado: loja ${account.ml_user_id}`)
      return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: new Date(Date.now() + data.expire_in * 1000).toISOString() }
    }, opcoes)
  } catch (e) {
    console.error(`❌ [Shopee] FALHA ao renovar token da loja ${account.ml_user_id}:`, e.response?.data || e.message)
    return (await cofre.obter(account)).access_token
  }
}

async function getShopeeToken(account) {
  if (!shopeeLiberada(account)) return null // loja de app desligado: nenhum token é usado
  const t = await cofre.obter(account)
  if (!t.expires_at) return t.access_token // mesma regra do original (conta bloqueada: obter devolve token nulo)
  if (new Date(t.expires_at) < new Date(Date.now() + 5 * 60 * 1000)) {
    return await refreshShopeeToken(account, { forcado: false })
  }
  return t.access_token
}

// Renova os tokens da Shopee automaticamente antes de vencerem (o access_token dura só algumas horas)
cron.schedule('*/10 * * * *', rotinas.agendada('token-shopee', async () => {
  const { data: contas } = await sb.from('ml_accounts').select('*').eq('platform', 'shopee').eq('active', true)
  for (const acc of (contas || [])) {
    if (!shopeeLiberada(acc)) continue // app desligado: não renova (a loja do outro app segue normal)
    if (await cofre.temToken(acc)) await getShopeeToken(acc)
  }
}, { limiteMs: LIMITE_ROTINA.tokenShopee }))

// ── Sincronização de pedidos da Shopee ──────────────────────────────
// Busca pedidos dos últimos 15 dias por vez (limite da API da Shopee), pega os detalhes em lote
// e classifica o tipo de envio: FBS (Fulfillment by Shopee) = equivalente ao FULL do ML, senão NORMAL.
// Busca os valores financeiros REAIS do pedido (comissão, taxa de serviço, frete suportado pelo vendedor, valor líquido recebido)
// Nunca inventa porcentagem fixa — usa exatamente o que a Shopee devolve pra esse pedido específico.
async function getShopeeEscrowDetail(account, orderSn, token, signal) {
  try {
    const shopId = Number(account.ml_user_id)
    const path = '/api/v2/payment/get_escrow_detail'
    const timestamp = Math.floor(Date.now() / 1000)
    const sign = shopeeSignConta(account, path, timestamp, token, shopId)
    const { data } = await axios.get(`${shopeeHostDe(account)}${path}`, {
      params: {
        partner_id: shopeePartnerDe(account),
        timestamp,
        sign,
        shop_id: shopId,
        access_token: token,
        order_sn: orderSn
      },
      signal // revisão 03/12: cancelável quando a rotina de pedidos passa do limite
    })
    if (data.error) {
      console.error(`[Shopee] get_escrow_detail erro (${orderSn}):`, data.error, data.message)
      return null
    }
    const inc = data.response?.order_income
    if (!inc) return null

    // Soma tudo que a Shopee de fato descontou como taxa/comissão
    const saleFee = (inc.commission_fee || 0) + (inc.service_fee || 0) + (inc.seller_transaction_fee || 0)
    // Frete que sobrou pro vendedor pagar de verdade (frete real menos o que o comprador pagou menos o subsídio da Shopee)
    const freteVendedor = Math.max(0, (inc.actual_shipping_fee || 0) - (inc.buyer_paid_shipping_fee || 0) - (inc.shopee_shipping_rebate || 0))
    // Valor líquido que realmente cai na conta do vendedor
    const valorLiquido = inc.escrow_amount != null ? inc.escrow_amount : null

    // frete que o comprador pagou (vai na nota e paga imposto — SQL 63)
    const freteCliente = inc.buyer_paid_shipping_fee != null ? Number(inc.buyer_paid_shipping_fee) : null

    return { saleFee, freteVendedor, valorLiquido, freteCliente }
  } catch (e) {
    console.error(`[Shopee] Erro get_escrow_detail (${orderSn}):`, e.response?.data || e.message)
    return null
  }
}

// Busca o código de rastreamento do pedido — só fica disponível depois que a Shopee (ou o vendedor)
// processa o envio, então pode não vir nada ainda na primeira tentativa (normal, tentamos de novo depois)
async function getShopeeTrackingNumber(account, orderSn, token, signal) {
  try {
    const shopId = Number(account.ml_user_id)
    const path = '/api/v2/logistics/get_tracking_number'
    const timestamp = Math.floor(Date.now() / 1000)
    const sign = shopeeSignConta(account, path, timestamp, token, shopId)
    const { data } = await axios.get(`${shopeeHostDe(account)}${path}`, {
      params: {
        partner_id: shopeePartnerDe(account),
        timestamp,
        sign,
        shop_id: shopId,
        access_token: token,
        order_sn: orderSn
      },
      signal // revisão 03/12: cancelável quando a rotina de pedidos passa do limite
    })
    // 🔎 DEBUG TEMPORÁRIO — mostra a resposta crua da Shopee, pra ver o formato real que ela usa
    console.log(`🔎 [Shopee Rastreio DEBUG] ${orderSn} — resposta completa:`, JSON.stringify(data))

    if (data.error) {
      console.log(`⚠️ [Shopee Rastreio] ${orderSn}: ${data.error} — ${data.message}`)
      return null
    }
    if (!data.response?.tracking_number) {
      console.log(`ℹ️ [Shopee Rastreio] ${orderSn}: resposta ok, mas ainda sem tracking_number (pedido não processado pra envio ainda)`)
    }
    return data.response?.tracking_number || null
  } catch (e) {
    console.log(`❌ [Shopee Rastreio] Erro de conexão ${orderSn}: ${e.response?.data ? JSON.stringify(e.response.data) : e.message}`)
    return null
  }
}

// ── ETAPA 3 (02/12/2026): "estes pedidos já existem no TMP10?" em LOTE ─────────────────────────────────────────────
// Antes: 1 consulta ao banco POR PEDIDO varrido (até ~1.000 por conta ML e 1 por pedido Shopee a cada 2 min).
// Agora: 1 consulta por PÁGINA (até 50 pedidos, o tamanho da página do ML e da Shopee). Mesmo filtro, mesmas colunas.
// Mesmo resultado da consulta antiga (.maybeSingle()): 1 linha → existe; 0 linhas → não existe; 2+ linhas → tratado
// como "não encontrado" (era o que acontecia antes, porque maybeSingle dá erro com 2 linhas).
// Se a consulta em lote falhar, devolve null e o chamador volta para a consulta individual antiga (nada se perde).
async function pedidosExistentesEmLote(ids, campos, empresaId) {
  const lista = [...new Set((ids || []).map((x) => String(x)))]
  if (!lista.length) return new Map()
  let q = sb.from('ml_orders').select(campos).in('ml_order_id', lista)
  if (empresaId !== undefined) q = q.eq('empresa_id', empresaId)
  const { data, error } = await q
  if (error) { console.error(`[PEDIDOS] consulta em lote falhou (${error.message}) — usando a consulta individual nesta página`); return null }
  const porId = new Map()
  for (const r of (data || [])) { const k = String(r.ml_order_id); porId.set(k, porId.has(k) ? 'ambiguo' : r) }
  return porId
}
const doLote = (mapa, id) => { const r = mapa.get(String(id)); return r && r !== 'ambiguo' ? r : null }

// ── FOTO DA VARIAÇÃO nos pedidos da Shopee (03/12/2026) ──────────────────────────────────────────────────────────
// A Shopee guarda a imagem da variação na OPÇÃO do 1º nível de variação (ex.: a cor), e cada modelo aponta para as suas
// opções pelo tier_index (v2.product.get_model_list: tier_variation[].option_list[].image.image_url + model[].tier_index).
// O vínculo é feito SEMPRE pelos identificadores (item_id + model_id → tier_index) — nunca pelo nome ou pela posição
// do texto da variação. Só LEITURA na Shopee. Nada aqui mexe em estoque, vínculo, quantidade ou na baixa.
async function getShopeeModelos(account, itemId, token, signal) {
  try {
    const shopId = Number(account.ml_user_id)
    const path = '/api/v2/product/get_model_list'
    const timestamp = Math.floor(Date.now() / 1000)
    const sign = shopeeSignConta(account, path, timestamp, token, shopId)
    const { data } = await axios.get(`${shopeeHostDe(account)}${path}`, {
      params: { partner_id: shopeePartnerDe(account), timestamp, sign, shop_id: shopId, access_token: token, item_id: itemId },
      timeout: 15000, signal
    })
    if (!data || data.error) { console.log(`⚠️ [Shopee] variações do anúncio ${itemId} indisponíveis: ${(data && (data.message || data.error)) || 'sem resposta'}`); return null }
    const tiers = Array.isArray(data.response?.tier_variation) ? data.response.tier_variation : []
    const porModelo = new Map()
    for (const m of (data.response?.model || [])) {
      if (m == null || m.model_id == null) continue
      const idx = Array.isArray(m.tier_index) ? m.tier_index : []
      const atributos = idx.map((op, t) => {
        const opcao = tiers[t] && Array.isArray(tiers[t].option_list) ? tiers[t].option_list[op] : null
        return opcao ? { nome: String(tiers[t].name || '').trim(), valor: String(opcao.option || '').trim() } : null
      }).filter((a) => a && a.valor)
      // imagem: só a da opção do 1º nível (é onde a Shopee guarda a imagem da variação)
      const opcao1 = idx.length && tiers[0] && Array.isArray(tiers[0].option_list) ? tiers[0].option_list[idx[0]] : null
      const imagem = opcao1 && opcao1.image && opcao1.image.image_url ? String(opcao1.image.image_url) : null
      porModelo.set(String(m.model_id), { atributos, imagem, model_sku: m.model_sku ? String(m.model_sku).trim() : null })
    }
    return porModelo
  } catch (e) {
    console.log(`⚠️ [Shopee] variações do anúncio ${itemId} indisponíveis: ${e.message}`)
    return null
  }
}

// Acrescenta aos itens de um pedido NOVO os dados da variação comprada (só campos NOVOS; sku, name, qty, ml_item_id e
// thumbnail continuam exatamente como antes — são eles que a baixa de estoque usa):
//   model_id · variacao (texto da Shopee) · variacao_atributos [{ nome, valor }] · foto_variacao ·
//   sku_estoque (o SKU que a baixa usa no estoque central — mesmo cálculo da baixa, inclusive agrupamento) ·
//   sku_estoque_pendente (o item cai em pendência de agrupamento: a baixa não acontece automaticamente).
// Qualquer falha aqui só deixa o item sem os campos novos (a tela usa a foto do SKU ou a do anúncio, como antes).
async function enriquecerItensShopee(account, itemList, items, token, ctx) {
  for (let i = 0; i < items.length; i++) {
    const origem = itemList[i] || {}; const it = items[i]
    try {
      const modelId = origem.model_id !== undefined && origem.model_id !== null && String(origem.model_id) !== '0' ? String(origem.model_id) : null
      it.model_id = modelId
      it.variacao = origem.model_name ? String(origem.model_name) : null
      it.variacao_atributos = []
      it.foto_variacao = null
      if (modelId && origem.item_id) {
        const chave = String(origem.item_id)
        if (!ctx.modelos.has(chave)) ctx.modelos.set(chave, await getShopeeModelos(account, origem.item_id, token, ctx.signal))
        const mapa = ctx.modelos.get(chave)
        const m = mapa ? mapa.get(modelId) : null
        if (m) { it.variacao_atributos = m.atributos; it.foto_variacao = m.imagem }
      }
    } catch (e) { console.log(`⚠️ [Shopee] variação do item ${origem.item_id} não lida: ${e.message}`) }
    try {
      if (account.empresa_id) {
        if (ctx.grupos === undefined) ctx.grupos = await estoque.grupos.carregar(account.empresa_id)
        const r = ctx.grupos.resolverVenda('shopee', it)
        it.sku_estoque = r.sku || null
        it.sku_estoque_pendente = !!r.pendencia
      }
    } catch (e) { ctx.grupos = null; console.log(`⚠️ [Shopee] SKU do estoque central do item ${it.sku} não calculado: ${e.message}`) }
  }
}

async function syncShopeeOrders(account, { signal } = {}) {
  try {
    if (!shopeeLiberada(account)) return 0 // app desligado: a loja não é sincronizada (as outras seguem)
    if (!(await cofre.temToken(account))) return 0
    const token = await getShopeeToken(account)
    const shopId = Number(account.ml_user_id)
    let totalNew = 0
    const ctxVariacoes = { modelos: new Map(), grupos: undefined, signal } // 1 consulta de variações por anúncio por ciclo

    // A Shopee só deixa buscar 15 dias por chamada — busca em 2 janelas pra cobrir os últimos 30 dias
    const agora = Math.floor(Date.now() / 1000)
    const janelas = [
      { from: agora - 15 * 24 * 60 * 60, to: agora },
      { from: agora - 30 * 24 * 60 * 60, to: agora - 15 * 24 * 60 * 60 }
    ]

    for (const janela of janelas) {
      if (signal && signal.aborted) break // cancelamento pedido: ponto seguro (nada pela metade)
      let cursor = ''
      let hasMore = true

      while (hasMore) {
        if (signal && signal.aborted) break
        const path = '/api/v2/order/get_order_list'
        const timestamp = Math.floor(Date.now() / 1000)
        const sign = shopeeSignConta(account, path, timestamp, token, shopId)
        let data
        try {
          const resp = await axios.get(`${shopeeHostDe(account)}${path}`, {
            params: {
              partner_id: shopeePartnerDe(account),
              timestamp,
              sign,
              shop_id: shopId,
              access_token: token,
              time_range_field: 'create_time',
              time_from: janela.from,
              time_to: janela.to,
              page_size: 50,
              cursor
            },
            timeout: 20000,
            signal
          })
          data = resp.data
        } catch (e) {
          console.error(`[Shopee] Erro get_order_list (${account.nickname}):`, e.response?.data || e.message)
          break
        }
        if (data.error) {
          console.error(`[Shopee] get_order_list retornou erro (${account.nickname}):`, data.error, data.message)
          break
        }

        const orderList = data.response?.order_list || []
        if (orderList.length === 0) { hasMore = false; break }

        // Busca os detalhes em lote (até 50 por chamada)
        const orderSns = orderList.map(o => o.order_sn)
        const pathDetail = '/api/v2/order/get_order_detail'
        const timestampDetail = Math.floor(Date.now() / 1000)
        const signDetail = shopeeSignConta(account, pathDetail, timestampDetail, token, shopId)
        let detailData
        try {
          const respDetail = await axios.get(`${shopeeHostDe(account)}${pathDetail}`, {
            params: {
              partner_id: shopeePartnerDe(account),
              timestamp: timestampDetail,
              sign: signDetail,
              shop_id: shopId,
              access_token: token,
              order_sn_list: orderSns.join(','),
              response_optional_fields: 'buyer_username,item_list,total_amount,fulfillment_flag,shipping_carrier,order_status,create_time'
            },
            timeout: 20000,
            signal
          })
          detailData = respDetail.data
        } catch (e) {
          console.error(`[Shopee] Erro get_order_detail (${account.nickname}):`, e.response?.data || e.message)
          detailData = null
        }

        // ETAPA 3: 1 consulta para a página inteira (antes: 1 por pedido)
        const pedidosDaPagina = detailData?.response?.order_list || []
        const existentesShopee = pedidosDaPagina.length
          ? await pedidosExistentesEmLote(pedidosDaPagina.map((o) => o.order_sn), 'id, ml_order_id, tracking_number, platform, empresa_id, status', account.empresa_id)
          : new Map()
        for (const order of pedidosDaPagina) {
          if (signal && signal.aborted) break // ponto seguro: entre um pedido e outro
          try {
            let existing
            if (existentesShopee && existentesShopee.get(String(order.order_sn)) !== 'consultar') existing = doLote(existentesShopee, order.order_sn)
            else ({ data: existing } = await sb.from('ml_orders')
              .select('id, tracking_number, platform, empresa_id, status')
              .eq('ml_order_id', String(order.order_sn))
              .eq('empresa_id', account.empresa_id)
              .maybeSingle())

            // IMPORTANTE: um pedido Shopee pode ser criado antes do rastreio existir.
            // Não podemos simplesmente ignorar pedidos já existentes, porque isso deixaria
            // tracking_number = NULL para sempre e a bipagem da etiqueta não encontraria o pedido.
            // Só consultamos a Shopee novamente quando o pedido existente ainda não tem rastreio.
            if (existing) {
              // Cancelamento Shopee → devolve o estoque (só o que a venda baixou). Liga com ESTOQUE_SHOPEE_CANCELAMENTO=1.
              // PRECISA CONFIRMAR: o valor de order_status de pedido cancelado (padrão 'CANCELLED'; ajuste em SHOPEE_STATUS_CANCELADO).
              // Devolução NÃO é cancelamento: status com RETURN (ex.: TO_RETURN) nunca devolve estoque sozinho, mesmo se configurado.
              const statusCancelado = (process.env.SHOPEE_STATUS_CANCELADO || 'CANCELLED').split(',').map((x) => x.trim()).filter((x) => x && !/RETURN/i.test(x))
              if (process.env.ESTOQUE_SHOPEE_CANCELAMENTO === '1' && existing.platform === 'shopee' && existing.status !== 'cancelado'
                  && statusCancelado.includes(String(order.order_status || ''))) {
                const { error: errCanc } = await sb.from('ml_orders').update({ status: 'cancelado', ml_status: order.order_status, updated_at: new Date().toISOString() })
                  .eq('id', existing.id).eq('empresa_id', account.empresa_id)
                if (!errCanc) {
                  const dev = await estoque.registrarCancelamento({ empresaId: account.empresa_id, plataforma: 'shopee', pedidoId: String(order.order_sn) })
                  console.log(`↩️ [Shopee] pedido ${order.order_sn} cancelado — estoque: ${JSON.stringify(dev)}`)
                }
              }
              if (existing.platform === 'shopee' && !existing.tracking_number) {
                const trackingNumberAtualizado = await getShopeeTrackingNumber(account, order.order_sn, token, signal)
                if (trackingNumberAtualizado) {
                  const { error: trackingUpdateError } = await sb.from('ml_orders')
                    .update({
                      tracking_number: trackingNumberAtualizado,
                      shipping_carrier: order.shipping_carrier || null,
                      updated_at: new Date().toISOString()
                    })
                    .eq('id', existing.id)
                    .eq('empresa_id', account.empresa_id)
                  if (trackingUpdateError) {
                    console.error(`❌ [Shopee] Falha ao salvar rastreio do pedido ${order.order_sn}:`, trackingUpdateError.message)
                  } else {
                    console.log(`📦 [Shopee] Rastreio atualizado no pedido existente ${order.order_sn}: ${trackingNumberAtualizado}`)
                  }
                }
              }
              continue
            }

            // fulfillment_flag: 'fulfilled_by_shopee' = FBS (equivalente ao FULL do ML), o resto é envio pelo próprio vendedor
            const isFBS = order.fulfillment_flag === 'fulfilled_by_shopee'
            // Shopee Direta = enviado pela transportadora própria da Shopee (Shopee Xpress);
            // Shopee Normal = transportadora terceira (Correios, J&T, etc)
            const carrier = order.shipping_carrier || ''
            const isDiretaShopee = /shopee/i.test(carrier)
            const orderType = isFBS ? 'FULL' : (isDiretaShopee ? 'FLEX' : 'NORMAL') // reaproveita FLEX pra representar "Direta" da Shopee na TV
            const status = isFBS ? 'full_ml' : 'aguardando'

            const items = (order.item_list || []).map(item => ({
              sku: String(item.model_sku || item.item_sku || item.item_id).trim(),
              name: item.item_name,
              qty: item.model_quantity_purchased || 1,
              ml_item_id: item.item_id,
              thumbnail: item.image_info?.image_url || null
            }))
            // 03/12: foto e dados da variação comprada (só campos novos — a baixa continua usando sku/qty/ml_item_id)
            await enriquecerItensShopee(account, order.item_list || [], items, token, ctxVariacoes)

            const totalAmount = order.total_amount || 0

            // Busca os valores financeiros reais desse pedido específico (comissão, taxa, frete do vendedor, valor líquido)
            const escrow = await getShopeeEscrowDetail(account, order.order_sn, token, signal)
            // Busca o rastreamento — só vem se o pedido já foi processado pra envio, senão fica null (tentamos de novo depois)
            const trackingNumber = await getShopeeTrackingNumber(account, order.order_sn, token, signal)
            // cancelado durante as consultas acima: NÃO grava este pedido com dados incompletos — o próximo ciclo importa
            if (signal && signal.aborted) break

            const { error: insertErr } = await sb.from('ml_orders').insert({
              ml_order_id: String(order.order_sn),
              empresa_id: account.empresa_id || null,
              account_nickname: account.nickname,
              platform: 'shopee',
              buyer_name: order.buyer_username || 'Cliente',
              status,
              order_type: orderType,
              shipping_carrier: carrier || null,
              is_fulfillment: isFBS,
              items,
              ml_status: order.order_status || 'UNKNOWN',
              shipment_id: null,
              tracking_number: trackingNumber,
              created_at_ml: order.create_time ? new Date(order.create_time * 1000).toISOString() : new Date().toISOString(),
              total_amount: totalAmount,
              paid_amount: escrow?.valorLiquido != null ? escrow.valorLiquido : totalAmount,
              sale_fee: escrow?.saleFee || 0,
              shipping_cost_ml: escrow?.freteVendedor || 0,
              taxes_amount: 0 // imposto continua sendo configuração interna do TMP10, não vem da Shopee
            })

            // Se realmente inseriu agora (não era duplicado por uma corrida entre sincronizações),
            // desconta o estoque central na hora — não espera o próximo ciclo.
            // Pedidos FULL (fulfillment da própria Shopee) não descontam daqui, porque esse estoque já
            // fica fisicamente no centro de distribuição da Shopee, fora do controle do TMP10.
            // o mesmo pedido repetido nesta página volta a ser conferido no banco (como antes), já com a linha recém-gravada
            if (existentesShopee) existentesShopee.set(String(order.order_sn), 'consultar')
            if (!insertErr && !isFBS) {
              await processarBaixaEstoque(items, account.empresa_id, account, 'shopee', order.order_sn)
            }

            // Auto cadastra produto (só os que o vendedor mesmo envia, igual já fazemos no ML)
            if (!isFBS) {
              for (const item of items) {
                if (item.sku) {
                  await sb.from('products').upsert({
                    sku: String(item.sku),
                    empresa_id: account.empresa_id || null,
                    name: item.name,
                    description: `Shopee - ${account.nickname}`,
                    photo: item.thumbnail || null,
                    active: true,
                    source: 'shopee'
                  }, { onConflict: 'sku', ignoreDuplicates: true })
                }
              }
            }
            totalNew++
          } catch (orderErr) {
            console.error(`  ⚠️ [Shopee] Pedido ${order.order_sn} falhou (${account.nickname}): ${orderErr.message}`)
          }
        }

        cursor = data.response?.next_cursor || ''
        hasMore = data.response?.more === true && !!cursor
        if (hasMore) await new Promise(r => setTimeout(r, 400)) // evita bater no limite de requisições da Shopee
      }
    }

    if (totalNew > 0) console.log(`✅ [Shopee] ${account.nickname}: ${totalNew} novos pedidos`)
    return totalNew
  } catch (e) {
    console.error(`[Shopee] Sync error (${account.nickname}):`, e.response?.data || e.message)
    return 0
  }
}

// ── Token ─────────────────────────────────────────────────────────
// ETAPA 0: renovação pelo cofre (uma por conta, refresh_token mais recente, gravação conforme TOKENS_MODO)
async function refreshToken(account, opcoes = {}) {
  try {
    return await cofre.renovar(account, async (atual) => {
      let data
      try {
        ({ data } = await axios.post('https://api.mercadolibre.com/oauth/token', {
          grant_type: 'refresh_token',
          client_id: ML_CLIENT_ID,
          client_secret: ML_CLIENT_SECRET,
          refresh_token: atual.refresh_token
        }))
      } catch (e) {
        // 400/401 = o ML recusou o refresh_token; "invalid_grant" (padrão OAuth) = definitivo → conta pede reconexão
        const st = e.response && e.response.status
        if (st === 400 || st === 401) { e.recusado = true; e.definitivo = !!(e.response.data && e.response.data.error === 'invalid_grant') }
        throw e
      }
      console.log(`🔑 Token renovado com sucesso: ${account.nickname}`)
      return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: new Date(Date.now() + data.expires_in * 1000).toISOString() }
    }, opcoes)
  } catch (e) {
    console.error(`❌ FALHA ao renovar token de ${account.nickname}: ${e.response?.data ? JSON.stringify(e.response.data) : e.message}`)
    return (await cofre.obter(account)).access_token
  }
}

async function getToken(account) {
  const t = await cofre.obter(account)
  if (!t.expires_at) return t.access_token // mesma regra do original (conta bloqueada: obter devolve token nulo)
  if (new Date(t.expires_at) < new Date(Date.now() + 5 * 60 * 1000)) {
    return await refreshToken(account, { forcado: false })
  }
  return t.access_token
}

// ── Detectar tipo via /shipments/{id} ─────────────────────────────
function isFulfillment(shipment) {
  const logistic = (shipment?.logistic_type || '').toLowerCase()
  const tags     = shipment?.tags || []
  if (logistic === 'fulfillment') return true
  if (tags.includes('meli_fulfillment')) return true
  return false
}

async function detectOrderType(order, token) {
  const tags = order.tags || []
  const shippingLogistic = (order.shipping?.logistic_type || '').toLowerCase()

  if (tags.includes('meli_fulfillment')) return 'FULL'
  if (shippingLogistic === 'fulfillment') return 'FULL'
  if (shippingLogistic === 'self_service') return 'FLEX'
  if (shippingLogistic === 'drop_off') return 'NORMAL'

  const shipmentId = order.shipping?.id
  if (shipmentId && token) {
    try {
      const { data: shipment } = await axios.get(
        `https://api.mercadolibre.com/shipments/${shipmentId}`,
        { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
      )
      const logistic = (shipment.logistic_type || '').toLowerCase()
      console.log(`  Shipment ${shipmentId}: logistic=${logistic} tags=${(shipment.tags||[]).join(',')}`)
      if (isFulfillment(shipment)) return 'FULL'
      if (logistic === 'self_service') return 'FLEX'
      return 'NORMAL'
    } catch (e) {
      console.log(`  Shipment ${shipmentId} lookup failed: ${e.message}`)
    }
  }
  return 'NORMAL'
}

// ── CORREÇÃO v9.0: Buscar custos reais via /orders/{id}/billing_info ──────────
// A API do ML tem um endpoint específico que retorna exatamente o que aparece
// no extrato do vendedor: comissão real, frete real, descontos/bônus de campanha
// ── Frete real via /shipments/{id}/costs — disponível NA HORA, sem esperar o billing_info fechar ──
// senders[].cost é exatamente o que sobra pro vendedor pagar (já descontando o que o comprador cobriu),
// confirmado na documentação oficial do Mercado Livre.
async function getFreteRealML(shipmentId, token) {
  if (!shipmentId || !token) return null
  try {
    const { data } = await axios.get(
      `https://api.mercadolibre.com/shipments/${shipmentId}/costs`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
    )
    const senders = data.senders || []
    const freteVendedor = senders.reduce((s, sender) => s + (sender.cost || 0), 0)
    return freteVendedor
  } catch (e) {
    console.log(`  [Frete real] Erro ao buscar /shipments/${shipmentId}/costs: ${e.message}`)
    return null
  }
}

async function calcCustosReaisML(mlOrderId, token) {
  if (!mlOrderId || !token) return { saleFeeLiquido: 0, freteVendedor: 0, bonusCampanha: 0 }
  try {
    const { data } = await axios.get(
      `https://api.mercadolibre.com/orders/${mlOrderId}/billing_info`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 }
    )

    let saleFeeLiquido = 0
    let freteVendedor = 0
    let bonusCampanha = 0

    const items = data?.items || []
    for (const item of items) {
      const tipo = (item.type || '').toLowerCase()
      const subtipo = (item.subtype || '').toLowerCase()
      const valor = Math.abs(item.amount || 0)

      if (tipo === 'market_fee' || subtipo === 'sale_fee') {
        saleFeeLiquido += valor
      } else if (tipo === 'shipping' || subtipo === 'shipping') {
        if ((item.amount || 0) < 0) {
          freteVendedor += valor // custo para o vendedor (negativo = saída)
        }
      } else if (tipo === 'discount' || subtipo === 'campaign') {
        bonusCampanha += valor // bônus/desconto que o ML devolve
      }
    }

    console.log(`  billing_info ${mlOrderId}: fee=${saleFeeLiquido} frete=${freteVendedor} bonus=${bonusCampanha}`)
    return { saleFeeLiquido, freteVendedor, bonusCampanha }
  } catch (e) {
    console.log(`  billing_info falhou ${mlOrderId}: ${e.message}`)
    // Fallback: calcula pelo paid_amount
    return null
  }
}

// ── Calcular custos via paid_amount (fallback) ─────────────────────
// paid_amount da API do ML = total_amount - comissao - frete + bonus
// Então: total_amount - paid_amount = custos_liquidos_totais
async function calcCustosFallback(order, token) {
  const totalAmount = order.total_amount || 0
  const paidAmountML = order.payments?.[0]?.total_paid_amount || 
                       order.paid_amount || 0

  // Custo total líquido = o que o ML descontou
  const custoTotal = totalAmount - paidAmountML

  // sale_fee da API (soma de todos os itens)
  const saleFeeTot = order.order_items?.reduce((s,i) => s + (i.sale_fee || 0), 0) || 0

  // Frete = custo total - comissão (pode incluir bônus)
  const freteVendedor = Math.max(0, custoTotal - saleFeeTot)

  return { saleFeeLiquido: saleFeeTot, freteVendedor, bonusCampanha: 0 }
}

// ── Estoque Central TMP10 ────────────────────────────────────────────────────────────────────────
// Venda nova (ML ou Shopee, não Full): baixa pelo serviço único (src/estoque/servico.js) — movimento rastreável,
// uma única vez por pedido+SKU, e todos os anúncios vinculados do SKU vão para a fila de sincronização.
async function processarBaixaEstoque(items, empresaId, contaOrigem, plataformaOrigem, pedidoId) {
  if (!pedidoId) { console.error(`[Estoque] venda ${plataformaOrigem} sem número de pedido — estoque NÃO baixado`); return }
  try {
    await estoque.registrarVenda({ empresaId, plataforma: plataformaOrigem, pedidoId: String(pedidoId), itens: items })
  } catch (e) {
    console.error(`[Estoque] falha ao registrar a venda ${plataformaOrigem} ${pedidoId}: ${e.message}`)
  }
}

// ── Sync ──────────────────────────────────────────────────────────
async function syncMLOrders(account, { signal } = {}) {
  try {
    const token = await getToken(account)
    let totalNew = 0

    const dateFrom = new Date()
    dateFrom.setDate(dateFrom.getDate() - 30)
    const dateFromStr = dateFrom.toISOString().slice(0, 19) + '.000-00:00'

    for (const mlStatus of ['paid', 'payment_in_process']) {
      if (signal && signal.aborted) break // cancelamento pedido: ponto seguro (nada pela metade)
      let offset = 0
      let hasMore = true

      while (hasMore) {
        if (signal && signal.aborted) break
        try {
          if (offset > 0) await new Promise(r => setTimeout(r, 400)); // evita bater no limite de requisições do ML
          let data;
          try {
            ({ data } = await axios.get(
              `https://api.mercadolibre.com/orders/search?seller=${account.ml_user_id}&order.status=${mlStatus}&order.date_created.from=${encodeURIComponent(dateFromStr)}&sort=date_desc&limit=50&offset=${offset}`,
              { headers: { Authorization: `Bearer ${token}` }, timeout: 20000, signal }
            ))
          } catch (e429) {
            if (e429.response?.status === 429) {
              // Limite de requisições do ML — espera um pouco e tenta mais uma vez antes de desistir
              await new Promise(r => setTimeout(r, 2000));
              ({ data } = await axios.get(
                `https://api.mercadolibre.com/orders/search?seller=${account.ml_user_id}&order.status=${mlStatus}&order.date_created.from=${encodeURIComponent(dateFromStr)}&sort=date_desc&limit=50&offset=${offset}`,
                { headers: { Authorization: `Bearer ${token}` }, timeout: 20000, signal }
              ))
            } else {
              throw e429;
            }
          }

          const results = data.results || []
          const total = data.paging?.total || 0

          // ETAPA 3: 1 consulta para a página inteira de até 50 pedidos (antes: 1 por pedido)
          const existentesML = results.length ? await pedidosExistentesEmLote(results.map((o) => o.id), 'id, ml_order_id') : new Map()
          for (const order of results) {
            if (signal && signal.aborted) break // ponto seguro: entre um pedido e outro
            try {
              let existing
              if (existentesML && existentesML.get(String(order.id)) !== 'consultar') existing = doLote(existentesML, order.id)
              else ({ data: existing } = await sb.from('ml_orders')
                .select('id').eq('ml_order_id', String(order.id)).maybeSingle())
              if (existing) continue

              const orderType = await detectOrderType(order, token)
              const isFull = orderType === 'FULL'
              const status = isFull ? 'full_ml' : 'aguardando'

              const items = order.order_items.map(item => ({
                sku: String(item.item.seller_sku || item.item.id).trim(),
                name: item.item.title,
                qty: item.quantity,
                ml_item_id: item.item.id,
                thumbnail: item.item.thumbnail
              }))

              // ✅ v9.5: totalAmount declarado corretamente
              const totalAmount = order.total_amount || 0
              const saleFeeTot = order.order_items?.reduce((s,i) => s + (i.sale_fee || 0), 0) || 0
              const taxesAmount = order.taxes?.amount || 0
              const shipmentId = order.shipping?.id ? String(order.shipping.id) : null

              // Busca o rastreio, e o frete real via /shipments/{id}/costs — esse valor já vem certo
              // na hora, sem precisar esperar o billing_info fechar (pode levar horas do lado do ML).
              let trackingNumber = null
              let freteVendedorFallback = 0
              if (shipmentId && token) {
                try {
                  const { data: shipData } = await axios.get(
                    `https://api.mercadolibre.com/shipments/${shipmentId}`,
                    { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
                  )
                  trackingNumber = shipData.tracking_number || null
                  freteVendedorFallback = shipData.shipping_option?.list_cost || shipData.cost?.sender?.cost || 0
                } catch(e) {
                  console.log(`  Erro rastreio ${shipmentId}: ${e.message}`)
                }
              }

              const freteReal = await getFreteRealML(shipmentId, token)
              const saleFeeLiquido = saleFeeTot // a comissão por item já vem certa direto do pedido, sempre foi confiável
              const freteVendedor = freteReal != null ? freteReal : freteVendedorFallback
              const custosConfirmadosAgora = freteReal != null // true assim que o /costs responder — não precisa esperar o billing_info

              const paidAmount = totalAmount - saleFeeLiquido - freteVendedor

              const { error: insertErrML } = await sb.from('ml_orders').insert({
                ml_order_id: String(order.id),
                empresa_id: account.empresa_id || null,
                account_nickname: account.nickname,
                buyer_name: order.buyer?.nickname || order.buyer?.full_name || 'Cliente',
                status,
                order_type: orderType,
                is_fulfillment: isFull,
                items,
                ml_status: mlStatus,
                shipment_id: shipmentId,
                tracking_number: trackingNumber,
                created_at_ml: order.date_created,
                total_amount: totalAmount,
                paid_amount: paidAmount,
                sale_fee: saleFeeLiquido,
                shipping_cost_ml: freteVendedor,
                taxes_amount: taxesAmount,
                custos_confirmados: custosConfirmadosAgora // true assim que o /shipments/costs respondeu certo
              })

              // Se realmente inseriu agora (não era duplicado), desconta o estoque central na hora.
              // Pedidos FULL (fulfillment do próprio ML) não descontam daqui — o estoque físico já está
              // no centro de distribuição do ML, fora do controle direto do TMP10.
              if (existentesML) existentesML.set(String(order.id), 'consultar') // repetido nesta página → confere no banco, como antes
              if (!insertErrML && !isFull) {
                await processarBaixaEstoque(items, account.empresa_id, account, 'mercadolivre', String(order.id))
              }

              // Auto cadastra produto (apenas nao-FULL)
              if (!isFull) {
                for (const item of items) {
                  if (item.sku) {
                    await sb.from('products').upsert({
                      sku: String(item.sku),
                      empresa_id: account.empresa_id || null,
                      name: item.name,
                      description: `ML - ${account.nickname}`,
                      photo: item.thumbnail ? item.thumbnail.replace('-I.jpg', '-O.jpg').replace('http://', 'https://') : null,
                      active: true,
                      source: 'mercadolivre'
                    }, { onConflict: 'sku', ignoreDuplicates: true })
                  }
                }
              }
              totalNew++
            } catch (orderErr) {
              // Um pedido com problema não pode derrubar o lote inteiro — loga e segue pro próximo
              console.error(`  ⚠️ Pedido ${order.id} falhou (${account.nickname}): ${orderErr.message}`)
            }
          }

          if (results.length < 50 || offset + 50 >= total) {
            hasMore = false
          } else {
            offset += 50
            if (offset >= 500) hasMore = false
          }
        } catch (e) {
          console.error(`Erro offset=${offset}:`, e.message)
          hasMore = false
        }
      }
    }

    if (totalNew > 0) console.log(`✅ ${account.nickname}: ${totalNew} novos pedidos`)
    return totalNew
  } catch (e) {
    console.error(`Sync error (${account.nickname}):`, e.response?.data || e.message)
    return 0
  }
}

// revisão 03/12: recebe o AbortSignal da trava (src/rotinas.js). Se o cancelamento for pedido, para entre uma conta e
// outra (e dentro de cada conta, entre um pedido e outro) — nunca entre gravar um pedido e baixar o estoque dele.
async function syncAll({ signal } = {}) {
  const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
  if (!accounts?.length) return
  for (const acc of accounts) {
    pararSeCancelado(signal)
    if (acc.platform === 'shopee') {
      await syncShopeeOrders(acc, { signal })
    } else {
      await syncMLOrders(acc, { signal })
    }
  }
  pararSeCancelado(signal)
}

// ── Reclassificar pedidos ─────────────────────────────────────────
async function reclassifyOrders() {
  const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
  if (!accounts?.length) return

  const { data: orders } = await sb.from('ml_orders')
    .select('id, ml_order_id, shipment_id, order_type, status')
    .in('status', ['aguardando', 'separando', 'conferindo', 'full_ml'])
    .not('shipment_id', 'is', null)
    .limit(100)

  if (!orders?.length) return

  const account = accounts[0]
  const token = await getToken(account)
  let fixed = 0

  for (const order of orders) {
    try {
      const { data: shipment } = await axios.get(
        `https://api.mercadolibre.com/shipments/${order.shipment_id}`,
        { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
      )

      const logistic = (shipment.logistic_type || '').toLowerCase()
      let correctType = 'NORMAL'
      if (isFulfillment(shipment)) correctType = 'FULL'
      else if (logistic === 'self_service') correctType = 'FLEX'

      if (correctType !== order.order_type) {
        const newStatus = correctType === 'FULL' ? 'full_ml' : 'aguardando'
        await sb.from('ml_orders').update({
          order_type: correctType,
          is_fulfillment: correctType === 'FULL',
          status: newStatus,
          updated_at: new Date().toISOString()
        }).eq('id', order.id)
        fixed++
        console.log(`🔄 Reclassificado ${order.ml_order_id}: ${order.order_type} -> ${correctType}`)
      }
    } catch (e) {}
  }

  if (fixed > 0) console.log(`✅ Reclassificados ${fixed} pedidos`)
}

// ── Verificar entregas ────────────────────────────────────────────
// Tenta de novo buscar o rastreamento dos pedidos Shopee que ainda não tinham na primeira sincronização
// (é normal não vir na hora — o rastreio só existe depois que o pedido é processado pra envio)
async function retentarRastreioShopee() {
  try {
    const { data: pendentes } = await sb.from('ml_orders')
      .select('id, ml_order_id, empresa_id, account_nickname, status')
      .eq('platform', 'shopee')
      .is('tracking_number', null)
      .not('status', 'in', '(finalizado,cancelado)')
      .order('created_at_ml', { ascending: true })
      .limit(100)
    if (!pendentes?.length) return

    const { data: contas } = await sb.from('ml_accounts').select('*').eq('platform', 'shopee').eq('active', true)
    // a loja do pedido é achada pelo apelido DENTRO da empresa do pedido (nunca a loja de outra empresa com o mesmo apelido)
    const contaPorNickname = {}
    for (const c of (contas || [])) contaPorNickname[`${c.empresa_id}|${c.nickname}`] = c

    let achados = 0
    for (const pedido of pendentes) {
      const conta = contaPorNickname[`${pedido.empresa_id}|${pedido.account_nickname}`]
      if (!conta || !shopeeLiberada(conta)) continue
      const token = await getShopeeToken(conta)
      const tracking = await getShopeeTrackingNumber(conta, pedido.ml_order_id, token)
      if (tracking) {
        await sb.from('ml_orders').update({ tracking_number: tracking, updated_at: new Date().toISOString() }).eq('id', pedido.id)
        achados++
      }
      await new Promise(r => setTimeout(r, 300))
    }
    if (achados > 0) console.log(`📦 [Shopee] ${achados} rastreamento(s) novo(s) encontrado(s)`)
  } catch (e) {
    console.log('Erro retentarRastreioShopee:', e.message)
  }
}

async function checkDeliveries() {
  const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
  if (!accounts?.length) return

  const { data: orders } = await sb.from('ml_orders')
    .select('id, ml_order_id, shipment_id, status, order_type, tracking_number')
    .in('status', ['embalado', 'aguardando', 'separando', 'conferindo', 'full_ml'])
    .not('shipment_id', 'is', null)
    .limit(100)

  if (!orders?.length) return

  const account = accounts[0]
  const token = await getToken(account)
  let delivered = 0

  for (const order of orders) {
    try {
      const { data: shipment } = await axios.get(
        `https://api.mercadolibre.com/shipments/${order.shipment_id}`,
        { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
      )

      const shipStatus = (shipment.status || '').toLowerCase()
      const entregue = ['delivered', 'delivered_to_neighbor'].includes(shipStatus)

      if (entregue && order.status !== 'finalizado') {
        await sb.from('ml_orders').update({
          status: 'finalizado',
          tracking_number: shipment.tracking_number || order.tracking_number || null,
          updated_at: new Date().toISOString()
        }).eq('id', order.id)
        delivered++
        console.log(`📦 Entregue: ${order.ml_order_id}`)
      }

      if (!order.tracking_number && shipment.tracking_number) {
        await sb.from('ml_orders').update({
          tracking_number: shipment.tracking_number,
          updated_at: new Date().toISOString()
        }).eq('id', order.id)
      }
    } catch (e) {}
  }

  if (delivered > 0) console.log(`✅ ${delivered} pedidos finalizados`)
}

// ── Sync Perguntas ML ─────────────────────────────────────────────
async function syncPerguntas() {
  try {
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
    if (!accounts?.length) return
    let total = 0
    for (const account of accounts) {
      const token = await getToken(account)
      if (!token) continue
      try {
        const { data: resp } = await axios.get(
          `https://api.mercadolibre.com/questions/search?seller_id=${account.ml_user_id}&status=UNANSWERED&limit=20`,
          { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 }
        )
        const perguntas = resp?.questions || []
        for (const p of perguntas) {
          const { data: item } = await axios.get(
            `https://api.mercadolibre.com/items/${p.item_id}?attributes=title`,
            { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
          ).catch(() => ({ data: null }))

          await sb.from('ml_perguntas').upsert({
            pergunta_id: String(p.id),
            account_nickname: account.nickname,
            empresa_id: account.empresa_id || null, // Etapa 0: toda pergunta pertence à empresa da conta
            comprador: p.from?.nickname || 'Cliente',
            texto: p.text,
            item_id: p.item_id,
            item_titulo: item?.title || p.item_id,
            status: 'pendente',
            created_at: p.date_created,
            synced_at: new Date().toISOString()
          }, { onConflict: 'pergunta_id', ignoreDuplicates: false })
          total++
        }
      } catch (e) {
        console.log(`Erro perguntas ${account.nickname}: ${e.message}`)
      }
    }
    if (total > 0) console.log(`💬 ${total} perguntas sincronizadas`)
  } catch (e) {
    console.log('Erro sync perguntas:', e.message)
  }
}

// ── Conferência de estoque (antigo syncEstoqueML) ─────────────────────────────────────────────────
// Só LÊ os anúncios e compara cada um com o número oficial do TMP10. Diferença = UMA divergência por anúncio
// (a contagem sobe; não grava linha nova a cada rodada). Nunca altera o estoque do TMP10.
async function syncEstoqueML() {
  try {
    const r = await estoque.conferirTodas({ plataformas: ['mercadolivre'] })
    console.log(`✅ Conferência de estoque ML: ${JSON.stringify(r)}`)
  } catch (e) {
    console.log('Erro conferência de estoque ML:', e.message)
  }
}
async function conferirEstoqueShopee() {
  try {
    const r = await estoque.conferirTodas({ plataformas: ['shopee'] })
    console.log(`✅ Conferência de estoque Shopee: ${JSON.stringify(r)}`)
  } catch (e) {
    console.log('Erro conferência de estoque Shopee:', e.message)
  }
}

// ── Fatura de Cartão de Crédito ──────────────────────────────────────
// No dia de fechamento, soma tudo que foi gasto no cartão desde o último fechamento
// e gera a Conta a Pagar da fatura sozinha, com o vencimento certo.
// ── Alerta de Conta Vencendo Hoje ────────────────────────────────────
// Roda uma vez por dia, checa quem tem conta a pagar vencendo hoje (ou já vencida sem pagar)
// e manda notificação push pra empresa — o mesmo sino de 3 batidas que já toca nas vendas.
// Texto do aviso (src/financeiro/aviso.js): o mesmo de antes (empresa e valor) + vencimento e identificação do boleto.
const { textoAvisoVencimento } = require('./src/financeiro/aviso')

async function alertarContasVencendoHoje() {
  try {
    const hojeStr = new Date().toISOString().slice(0, 10)
    const { data: contasVencendo } = await sb.from('fin_contas_pagar')
      .select('*') // inclui o nº do boleto/documento quando existe (colunas do SQL 52); sem o SQL 52 funciona igual
      .in('status', ['pendente', 'vencido'])
      .lte('vencimento', hojeStr) // vence hoje ou já venceu e ainda não foi paga

    if (!contasVencendo?.length) return

    // Agrupa por empresa, pra mandar um alerta só (não um por conta)
    const porEmpresa = {}
    for (const c of contasVencendo) {
      if (!porEmpresa[c.empresa_id]) porEmpresa[c.empresa_id] = []
      porEmpresa[c.empresa_id].push(c)
    }

    let empresasAvisadas = 0
    for (const [empresaId, contas] of Object.entries(porEmpresa)) {
      const { data: subs } = await sb.from('push_subscriptions').select('*').eq('empresa_id', empresaId)
      if (!subs?.length) continue

      const totalHoje = contas.reduce((s, c) => s + Number(c.valor), 0)
      const titulo = contas.length === 1 ? '⚠️ Conta vencendo hoje!' : `⚠️ ${contas.length} contas vencendo hoje!`
      const corpo = textoAvisoVencimento(contas, hojeStr, totalHoje)

      await envioPush.enviarParaInscricoes(subs, { title: titulo, body: corpo, tag: 'conta-vencendo' })
      empresasAvisadas++
    }
    if (empresasAvisadas > 0) console.log(`⚠️ Alerta de vencimento enviado pra ${empresasAvisadas} empresa(s)`)
  } catch (e) {
    console.log('Erro alertarContasVencendoHoje:', e.message)
  }
}

async function gerarFaturasCartao() {
  try {
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0)
    const { data: cartoes } = await sb.from('fin_contas')
      .select('*').eq('tipo', 'cartao').eq('ativo', true).not('dia_fechamento', 'is', null)
    if (!cartoes?.length) return

    let geradas = 0
    for (const cartao of cartoes) {
      if (hoje.getDate() < cartao.dia_fechamento) continue // ainda não chegou o dia de fechar

      const periodoAtual = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`
      const { data: jaExiste } = await sb.from('fin_contas_pagar')
        .select('id').eq('cartao_conta_id', cartao.id).eq('periodo_referencia', periodoAtual).maybeSingle()
      if (jaExiste) continue // já fechou esse mês

      // Descobre desde quando somar: desde a última fatura gerada (ou desde sempre, se for a primeira)
      const { data: ultimaFatura } = await sb.from('fin_contas_pagar')
        .select('created_at').eq('cartao_conta_id', cartao.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
      const desde = ultimaFatura?.created_at || '2000-01-01'

      const { data: gastos } = await sb.from('fin_lancamentos')
        .select('valor').eq('conta_id', cartao.id).eq('tipo', 'saida').gte('created_at', desde)
      const totalFatura = (gastos || []).reduce((s, g) => s + Number(g.valor), 0)

      if (totalFatura <= 0) continue // não teve gasto nenhum, não gera fatura vazia

      const vencimento = new Date(hoje.getFullYear(), hoje.getMonth(), cartao.dia_vencimento_fatura || cartao.dia_fechamento)
      if (vencimento < hoje) vencimento.setMonth(vencimento.getMonth() + 1) // se o vencimento já passou nesse mês, é mês que vem

      await sb.from('fin_contas_pagar').insert({
        empresa_id: cartao.empresa_id,
        fornecedor: `Fatura ${cartao.nome}`,
        descricao: `Fatura referente a ${periodoAtual}`,
        valor: totalFatura,
        vencimento: vencimento.toISOString().slice(0, 10),
        categoria: 'Fatura Cartão',
        status: 'pendente',
        cartao_conta_id: cartao.id,
        periodo_referencia: periodoAtual
      })
      geradas++
    }
    if (geradas > 0) console.log(`💳 ${geradas} fatura(s) de cartão gerada(s)`)
  } catch (e) {
    console.log('Erro gerarFaturasCartao:', e.message)
  }
}

// ── Crons ─────────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════
// FATURAMENTO SAAS — cobrança automática dos clientes do TMP10 (por volume de pedidos + armazenamento)
// ═══════════════════════════════════════════════════════════════════

// Tabela de faixas — usar SEMPRE esses valores, nunca somar faixas, só a maior atingida no ciclo.
const FAIXAS_FATURAMENTO = [
  { max: 200,        label: 'Até 200 pedidos',        valor: 129.00, gb: 1 },
  { max: 400,        label: '201 a 400 pedidos',      valor: 199.00, gb: 2 },
  { max: 600,        label: '401 a 600 pedidos',      valor: 279.00, gb: 4 },
  { max: 1000,       label: '601 a 1.000 pedidos',    valor: 399.00, gb: 8 },
  { max: 2000,       label: '1.001 a 2.000 pedidos',  valor: 599.00, gb: 16 },
  { max: 3000,       label: '2.001 a 3.000 pedidos',  valor: 849.00, gb: 24 },
]
const FAIXA_MAXIMA = { label: 'Acima de 3.000 pedidos', valor: 849.00, gb: 35, valorPorPedidoExcedente: 0.20 }
const VALOR_POR_GB_EXCEDENTE = 10.00

// Recebe a MAIOR quantidade de pedidos atingida no ciclo e devolve tudo já calculado —
// faixa, valor do plano, armazenamento incluído, e o excedente de pedidos (só existe acima de 3.000).
function calcularFaixaPedidos(maiorQtdPedidos) {
  for (const faixa of FAIXAS_FATURAMENTO) {
    if (maiorQtdPedidos <= faixa.max) {
      return {
        faixaLabel: faixa.label,
        valorPlano: faixa.valor,
        gbIncluido: faixa.gb,
        pedidosExcedentes: 0,
        valorExcedentePedidos: 0
      }
    }
  }
  // Acima de 3.000 — os primeiros 3.000 continuam incluídos no valor fixo, só o que passar disso é cobrado à parte
  const pedidosExcedentes = maiorQtdPedidos - 3000
  return {
    faixaLabel: FAIXA_MAXIMA.label,
    valorPlano: FAIXA_MAXIMA.valor,
    gbIncluido: FAIXA_MAXIMA.gb,
    pedidosExcedentes,
    valorExcedentePedidos: Math.round(pedidosExcedentes * FAIXA_MAXIMA.valorPorPedidoExcedente * 100) / 100
  }
}

// Calcula o excedente de armazenamento — proporcional, sem arredondar pra cima.
function calcularExcedenteArmazenamento(gbUtilizado, gbIncluido) {
  const excedente = Math.max(0, gbUtilizado - gbIncluido)
  return {
    armazenamentoExcedenteGb: Math.round(excedente * 100) / 100,
    valorExcedenteArmazenamento: Math.round(excedente * VALOR_POR_GB_EXCEDENTE * 100) / 100
  }
}

// Mede o armazenamento em arquivo (fotos, anexos, logo) de uma empresa específica,
// somando o tamanho de tudo que está salvo nas pastas dela no Supabase Storage.
async function medirArquivosEmpresa(empresaId) {
  let bytesArquivos = 0
  const pastas = [`fin-anexos/${empresaId}`, `produtos/${empresaId}`, empresaId]
  for (const pasta of pastas) {
    try {
      const { data: arquivos } = await sb.storage.from('revendas-fotos').list(pasta, { limit: 1000 })
      for (const arq of (arquivos || [])) {
        bytesArquivos += arq.metadata?.size || 0
      }
    } catch (e) { /* pasta pode não existir ainda pra essa empresa, tudo bem */ }
  }
  // Logo é um arquivo único, direto na pasta "logo", nomeado com o próprio empresa_id
  try {
    const { data: logos } = await sb.storage.from('revendas-fotos').list('logo', { limit: 1000 })
    const logoDoCliente = (logos || []).find(f => f.name.startsWith(`${empresaId}.`))
    if (logoDoCliente) bytesArquivos += logoDoCliente.metadata?.size || 0
  } catch (e) {}
  return bytesArquivos / (1024 ** 3) // bytes pra GB
}

// Mede tudo (arquivos + estimativa de banco) de uma empresa e salva no histórico —
// é essa medição que depois vira "o maior armazenamento do ciclo" na hora de fechar a fatura.
async function medirArmazenamentoEmpresa(empresaId) {
  try {
    const gbArquivos = await medirArquivosEmpresa(empresaId)
    const { data: gbBanco } = await sb.rpc('estimar_armazenamento_banco', { p_empresa_id: empresaId })
    const gbBancoNum = gbBanco || 0
    const gbTotal = gbArquivos + gbBancoNum

    await sb.from('armazenamento_historico').insert({
      empresa_id: empresaId,
      data: new Date().toISOString().slice(0, 10),
      gb_arquivos: Math.round(gbArquivos * 100) / 100,
      gb_banco_estimado: Math.round(gbBancoNum * 100) / 100,
      gb_total: Math.round(gbTotal * 100) / 100
    })

    return { gbArquivos, gbBanco: gbBancoNum, gbTotal }
  } catch (e) {
    console.log(`Erro medirArmazenamentoEmpresa ${empresaId}:`, e.message)
    return null
  }
}

// Roda pra todas as empresas — uma vez por dia, sozinho
async function medirArmazenamentoTodasEmpresas() {
  try {
    const { data: empresas } = await sb.from('empresas').select('id').neq('status', 'inativo').neq('plano', 'interno')
    for (const emp of (empresas || [])) {
      await medirArmazenamentoEmpresa(emp.id)
      await new Promise(r => setTimeout(r, 300))
    }
    console.log(`📊 Armazenamento medido pra ${(empresas || []).length} empresa(s)`)
  } catch (e) {
    console.log('Erro medirArmazenamentoTodasEmpresas:', e.message)
  }
}

// Gera a fatura de uma empresa pra um período específico — conta os pedidos reais, pega o maior
// armazenamento medido no período, calcula tudo pela tabela de faixas, e grava.
// Retorna sempre um objeto pro chamador saber exatamente o que aconteceu:
//   { sucesso: true,  criada: true }                        -> fatura gerada agora
//   { sucesso: true,  criada: false, motivo: 'ja_existia' }  -> já existia fatura pra esse período, não duplicou
//   { sucesso: false, erro: '...' }                          -> algo falhou de verdade, NADA foi gravado
async function gerarFatura(empresaId, periodoInicio, periodoFim) {
  try {
    // Empresa CANCELADA não recebe fatura nova (decisão do V4 final). Faturas antigas continuam como estão.
    const { data: empresaGerar, error: empresaGerarErr } = await sb.from('empresas').select('status').eq('id', empresaId).maybeSingle()
    if (empresaGerarErr) {
      console.log(`❌ [Faturamento] Erro ao ler a empresa ${empresaId} antes de gerar fatura:`, empresaGerarErr.message)
      return { sucesso: false, erro: empresaGerarErr.message }
    }
    if (empresaGerar && empresaGerar.status === 'cancelado') {
      console.log(`⚠️ [Faturamento] Empresa ${empresaId} está CANCELADA — nenhuma fatura nova gerada.`)
      return { sucesso: true, criada: false, motivo: 'empresa_cancelada' }
    }
    // Proteção contra duplicidade — se já existe fatura pra esse empresa_id + período exato,
    // não insere outra nem altera a existente.
    const { data: faturaExistente, error: checagemErr } = await sb.from('faturas')
      .select('id')
      .eq('empresa_id', empresaId)
      .eq('periodo_inicio', periodoInicio)
      .eq('periodo_fim', periodoFim)
      .maybeSingle()

    if (checagemErr) {
      console.log(`❌ [Faturamento] Erro ao checar fatura existente (empresa ${empresaId}, ${periodoInicio} a ${periodoFim}):`, checagemErr.message)
      return { sucesso: false, erro: checagemErr.message }
    }
    if (faturaExistente) {
      console.log(`⚠️ [Faturamento] Fatura já existe pra empresa ${empresaId} no período ${periodoInicio} a ${periodoFim} (id ${faturaExistente.id}) — não vou duplicar.`)
      return { sucesso: true, criada: false, motivo: 'ja_existia' }
    }

    const { count: pedidosNoPeriodo, error: countErr } = await sb.from('ml_orders')
      .select('*', { count: 'exact', head: true })
      .eq('empresa_id', empresaId)
      .gte('created_at_ml', periodoInicio)
      .lte('created_at_ml', periodoFim + 'T23:59:59')
      .neq('status', 'cancelado')

    if (countErr) {
      console.log(`❌ [Faturamento] Erro ao contar pedidos (empresa ${empresaId}, ${periodoInicio} a ${periodoFim}):`, countErr.message)
      return { sucesso: false, erro: countErr.message }
    }

    const { faixaLabel, valorPlano, gbIncluido, pedidosExcedentes, valorExcedentePedidos } = calcularFaixaPedidos(pedidosNoPeriodo || 0)

    // Maior armazenamento medido durante o período (não o de hoje, o PICO do ciclo inteiro)
    const { data: medicoes, error: medicoesErr } = await sb.from('armazenamento_historico')
      .select('gb_total')
      .eq('empresa_id', empresaId)
      .gte('data', periodoInicio)
      .lte('data', periodoFim)
      .order('gb_total', { ascending: false })
      .limit(1)

    if (medicoesErr) {
      console.log(`❌ [Faturamento] Erro ao buscar armazenamento (empresa ${empresaId}, ${periodoInicio} a ${periodoFim}):`, medicoesErr.message)
      return { sucesso: false, erro: medicoesErr.message }
    }
    const maiorArmazenamento = medicoes?.[0]?.gb_total || 0

    const { armazenamentoExcedenteGb, valorExcedenteArmazenamento } = calcularExcedenteArmazenamento(maiorArmazenamento, gbIncluido)
    const valorTotal = Math.round((valorPlano + valorExcedentePedidos + valorExcedenteArmazenamento) * 100) / 100

    const { error: insertErr } = await sb.from('faturas').insert({
      empresa_id: empresaId,
      periodo_inicio: periodoInicio,
      periodo_fim: periodoFim,
      pedidos_no_periodo: pedidosNoPeriodo || 0,
      faixa_pedidos: faixaLabel,
      valor_plano: valorPlano,
      pedidos_excedentes: pedidosExcedentes,
      valor_excedente_pedidos: valorExcedentePedidos,
      armazenamento_gb_maior: maiorArmazenamento,
      armazenamento_incluido_gb: gbIncluido,
      armazenamento_excedente_gb: armazenamentoExcedenteGb,
      valor_excedente_armazenamento: valorExcedenteArmazenamento,
      valor_total: valorTotal,
      vencimento: periodoFim, // o vencimento é o próprio dia do fechamento, como combinado
      status: 'em_aberto'
    })

    if (insertErr) {
      console.log(`❌ [Faturamento] Erro ao gravar fatura (empresa ${empresaId}, ${periodoInicio} a ${periodoFim}):`, insertErr.message)
      return { sucesso: false, erro: insertErr.message }
    }

    console.log(`💰 [Faturamento] Fatura gerada — empresa ${empresaId}: R$ ${valorTotal} (${pedidosNoPeriodo} pedidos, ${maiorArmazenamento}GB)`)
    return { sucesso: true, criada: true }
  } catch (e) {
    console.log(`❌ [Faturamento] Erro inesperado em gerarFatura (empresa ${empresaId}, ${periodoInicio} a ${periodoFim}):`, e.message)
    return { sucesso: false, erro: e.message }
  }
}

// Roda todo dia — decide, pra cada empresa, se é hora de fechar o ciclo dela.
// 1ª vez: 30 dias depois do fim do trial (e essa data vira o "dia de vencimento" fixo dali pra frente).
// Depois disso: todo mês, no mesmo dia.
async function processarFechamentosDoDia() {
  try {
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0)
    const hojeStr = hoje.toISOString().slice(0, 10)
    const diaHoje = hoje.getDate()

    // Fora da geração: inativo, cancelado (V4 final) e plano interno. Bloqueado continua gerando (o bloqueio é de acesso).
    const { data: empresas } = await sb.from('empresas').select('*').neq('status', 'inativo').neq('status', 'cancelado').neq('plano', 'interno')
    for (const emp of (empresas || [])) {
      try {
        if (!emp.trial_fim) continue // empresa antiga, cadastrada antes de existir esse campo — não sabemos quando começar a contar

        if (!emp.dia_vencimento_fatura) {
          // Ainda não fechou o primeiro ciclo — checa se já passaram os 30 dias desde o fim do trial
          const trialFimData = new Date(emp.trial_fim + 'T00:00:00')
          const primeiroFechamento = new Date(trialFimData)
          primeiroFechamento.setDate(primeiroFechamento.getDate() + 30)

          if (hoje >= primeiroFechamento) {
            const primeiroFechamentoStr = primeiroFechamento.toISOString().slice(0, 10)
            const resultado = await gerarFatura(emp.id, emp.trial_fim, primeiroFechamentoStr)
            if (resultado.sucesso) {
              await sb.from('empresas').update({
                dia_vencimento_fatura: primeiroFechamento.getDate(),
                ultimo_fechamento: primeiroFechamentoStr
              }).eq('id', emp.id)
            } else {
              console.log(`❌ [Fechamento] Empresa ${emp.id}: gerarFatura falhou (${primeiroFechamentoStr}) — NÃO avancei o ciclo. Erro: ${resultado.erro}`)
            }
          }
        } else if (diaHoje === emp.dia_vencimento_fatura && emp.ultimo_fechamento !== hojeStr) {
          // Já tem o ciclo definido — fecha de novo, contando a partir do dia seguinte ao último fechamento
          const periodoInicioData = new Date(emp.ultimo_fechamento + 'T00:00:00')
          periodoInicioData.setDate(periodoInicioData.getDate() + 1)
          const periodoInicioStr = periodoInicioData.toISOString().slice(0, 10)
          const resultado = await gerarFatura(emp.id, periodoInicioStr, hojeStr)
          if (resultado.sucesso) {
            await sb.from('empresas').update({ ultimo_fechamento: hojeStr }).eq('id', emp.id)
          } else {
            console.log(`❌ [Fechamento] Empresa ${emp.id}: gerarFatura falhou (${periodoInicioStr} a ${hojeStr}) — NÃO avancei o ciclo. Erro: ${resultado.erro}`)
          }
        }
      } catch (e) {
        console.log(`Erro fechamento empresa ${emp.id}:`, e.message)
      }
    }
  } catch (e) {
    console.log('Erro processarFechamentosDoDia:', e.message)
  }
}

// ── Contas a Pagar Recorrentes ───────────────────────────────────────
// Toda vez que a data de vencimento (menos a antecedência configurada) chegar,
// gera automaticamente a conta a pagar do mês e já agenda a próxima geração.
async function gerarContasRecorrentes() {
  try {
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0)
    const { data: recorrencias } = await sb.from('fin_recorrencias').select('*').eq('ativo', true)
    if (!recorrencias?.length) return

    let geradas = 0
    for (const r of recorrencias) {
      const proximaGeracao = new Date(r.proxima_geracao + 'T00:00:00')
      const dataLimiteParaGerar = new Date(proximaGeracao)
      dataLimiteParaGerar.setDate(dataLimiteParaGerar.getDate() - (r.antecedencia_dias || 5))

      if (hoje >= dataLimiteParaGerar) {
        // Evita gerar duplicado se já existe uma conta a pagar dessa recorrência com esse vencimento
        const vencimentoStr = r.proxima_geracao
        const { data: jaExiste } = await sb.from('fin_contas_pagar')
          .select('id').eq('recorrencia_id', r.id).eq('vencimento', vencimentoStr).maybeSingle()

        if (!jaExiste) {
          await sb.from('fin_contas_pagar').insert({
            empresa_id: r.empresa_id,
            fornecedor: r.fornecedor,
            descricao: r.descricao,
            valor: r.valor,
            vencimento: vencimentoStr,
            categoria: r.categoria,
            conta_id: r.conta_id,
            status: 'pendente',
            recorrente: true,
            recorrencia_id: r.id
          })
          geradas++
        }

        // Agenda a próxima geração pro mesmo dia do mês seguinte
        const proximoMes = new Date(proximaGeracao)
        proximoMes.setMonth(proximoMes.getMonth() + 1)
        await sb.from('fin_recorrencias').update({
          proxima_geracao: proximoMes.toISOString().slice(0, 10)
        }).eq('id', r.id)
      }
    }
    if (geradas > 0) console.log(`🔁 ${geradas} conta(s) a pagar recorrente(s) gerada(s)`)
  } catch (e) {
    console.log('Erro gerarContasRecorrentes:', e.message)
  }
}

// ETAPA 2 (02/12/2026): mesmas rotinas, mesmos horários — cada uma agora com trava (não se sobrepõe a si mesma)
cron.schedule('*/2 * * * *', rotinas.agendada('pedidos', syncAll, { limiteMs: LIMITE_ROTINA.pedidos }))
cron.schedule('*/30 * * * *', rotinas.agendada('conferencia-estoque-ml', syncEstoqueML, { limiteMs: LIMITE_ROTINA.conferenciaML }))
cron.schedule('20 */2 * * *', rotinas.agendada('conferencia-estoque-shopee', conferirEstoqueShopee, { limiteMs: LIMITE_ROTINA.conferenciaShopee }))
// fila de sincronização de estoque: a cada minuto (além do disparo imediato depois de cada movimento)
cron.schedule('* * * * *', rotinas.agendada('fila-estoque', async () => {
  try { await estoque.processarMovimentosPendentes(); await estoque.processarFila({ limite: 30 }) } catch (e) { console.log('[ESTOQUE] fila:', e.message) }
}, { limiteMs: LIMITE_ROTINA.fila }))
cron.schedule('*/15 * * * *', rotinas.agendada('entregas', checkDeliveries, { limiteMs: LIMITE_ROTINA.entregas }))
cron.schedule('*/5 * * * *', rotinas.agendada('rastreio-shopee', retentarRastreioShopee, { limiteMs: LIMITE_ROTINA.rastreio }))
cron.schedule('*/5 * * * *', rotinas.agendada('perguntas', syncPerguntas, { limiteMs: LIMITE_ROTINA.perguntas }))
cron.schedule('*/10 * * * *', rotinas.agendada('custos-recentes', recalcularPedidosRecentesAutomatico, { limiteMs: LIMITE_ROTINA.custos }))
cron.schedule('0 */6 * * *', rotinas.agendada('contas-recorrentes', gerarContasRecorrentes, { limiteMs: LIMITE_ROTINA.financeiro }))
cron.schedule('0 */6 * * *', rotinas.agendada('faturas-cartao', gerarFaturasCartao, { limiteMs: LIMITE_ROTINA.financeiro }))
cron.schedule('0 8 * * *', rotinas.agendada('alerta-vencimento', alertarContasVencendoHoje, { limiteMs: LIMITE_ROTINA.diaria }))
cron.schedule('0 3 * * *', rotinas.agendada('medir-armazenamento', medirArmazenamentoTodasEmpresas, { limiteMs: LIMITE_ROTINA.diaria }))
cron.schedule('0 4 * * *', rotinas.agendada('fechamentos', processarFechamentosDoDia, { limiteMs: LIMITE_ROTINA.diaria }))
// Bloqueio/desbloqueio automático por pagamento (06:30 de Brasília, depois dos fechamentos do dia)
cron.schedule('30 6 * * *', rotinas.agendada('assinatura', () => assinatura.verificarAgendado(), { limiteMs: LIMITE_ROTINA.diaria }), { timezone: 'America/Sao_Paulo' })

// ── Webhook ML ────────────────────────────────────────────────────
app.post('/ml/notifications', async (req, res) => {
  res.status(200).json({ ok: true })
  try {
    const { resource, topic, user_id } = req.body
    if (topic !== 'shipments' && topic !== 'orders_v2') return
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
    if (!accounts?.length) return
    // a conta é SEMPRE a do user_id do aviso; sem ela (ou com mais de uma) o aviso é ignorado — nunca usa outra empresa
    const doUsuario = accounts.filter(a => a.platform !== 'shopee' && String(a.ml_user_id) === String(user_id))
    if (doUsuario.length !== 1) { console.log(`Webhook ML: user_id ${user_id} sem conta única ativa (${doUsuario.length}) — ignorado`); return }
    const account = doUsuario[0]
    const token = await getToken(account)

    if (topic === 'shipments' && resource) {
      const shipmentId = resource.split('/').pop()
      if (!shipmentId) return
      const { data: shipment } = await axios.get(
        `https://api.mercadolibre.com/shipments/${shipmentId}`,
        { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
      )
      if ((shipment.status || '').toLowerCase() === 'delivered') {
        const { data: order } = await sb.from('ml_orders')
          .select('id, ml_order_id, status')
          .eq('shipment_id', String(shipmentId))
          .maybeSingle()
        if (order && order.status !== 'finalizado') {
          await sb.from('ml_orders').update({
            status: 'finalizado',
            tracking_number: shipment.tracking_number || null,
            updated_at: new Date().toISOString()
          }).eq('id', order.id)
          console.log(`🎉 Webhook: pedido ${order.ml_order_id} finalizado`)
        }
      }
    }

    if (topic === 'orders_v2' && resource) {
      const orderId = resource.split('/').pop()
      const { data: mlOrder } = await axios.get(
        `https://api.mercadolibre.com/orders/${orderId}`,
        { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
      )
      if (mlOrder.status === 'cancelled') {
        const { data: order } = await sb.from('ml_orders')
          .select('id, status, empresa_id')
          .eq('ml_order_id', String(orderId))
          .eq('empresa_id', account.empresa_id)
          .maybeSingle()
        if (order && !['finalizado', 'cancelado'].includes(order.status)) {
          const { error: errCanc } = await sb.from('ml_orders').update({
            status: 'cancelado',
            updated_at: new Date().toISOString()
          }).eq('id', order.id)
          // devolve SÓ o que a venda baixou pelo fluxo oficial (uma única vez, mesmo com aviso repetido)
          if (!errCanc) {
            const dev = await estoque.registrarCancelamento({ empresaId: account.empresa_id, plataforma: 'mercadolivre', pedidoId: String(orderId) })
            console.log(`↩️ Webhook: pedido ${orderId} cancelado — estoque: ${JSON.stringify(dev)}`)
          }
        }
      }
    }
  } catch (e) {
    console.error('Webhook error:', e.message)
  }
})

// ── Endpoints ─────────────────────────────────────────────────────
app.post('/api/sync-perguntas', guarda.sessaoOuToken, async (req, res) => {
  res.json({ ok: true })
  rotinas.manual('perguntas', syncPerguntas, { limiteMs: LIMITE_ROTINA.perguntas }).catch((e) => console.log('Erro sync perguntas:', e.message))
})

app.post('/api/pergunta-respondida/:id', guarda.sessaoOperacional, async (req, res) => {
  // só a pergunta da empresa de quem está logado
  const { error } = await sb.from('ml_perguntas').update({
    status: 'respondido',
    respondido_at: new Date().toISOString()
  }).eq('pergunta_id', req.params.id).eq('empresa_id', req.empresaId)
  if (error) return res.status(500).json({ ok: false, error: 'Não foi possível marcar a pergunta.' })
  res.json({ ok: true })
})

app.post('/api/check-deliveries', guarda.sessaoOuToken, async (req, res) => {
  await rotinas.manual('entregas', checkDeliveries, { limiteMs: LIMITE_ROTINA.entregas })
  res.json({ ok: true })
})

app.get('/api/shopee/check-tracking', guarda.sessaoOuToken, async (req, res) => {
  await rotinas.manual('rastreio-shopee', retentarRastreioShopee, { limiteMs: LIMITE_ROTINA.rastreio })
  res.json({ ok: true })
})

app.post('/api/shopee/check-tracking', guarda.sessaoOuToken, async (req, res) => {
  await rotinas.manual('rastreio-shopee', retentarRastreioShopee, { limiteMs: LIMITE_ROTINA.rastreio })
  res.json({ ok: true })
})

// ── 03/12 — OPCIONAL: completar foto/variação dos pedidos Shopee AINDA NÃO ENVIADOS importados antes da correção ──
// Só roda quando um ADMIN da empresa chamar (nunca sozinho). Só ACRESCENTA campos novos aos itens (model_id, variacao,
// variacao_atributos, foto_variacao, sku_estoque, sku_estoque_pendente). Nunca muda sku, nome, quantidade, preço,
// status ou rastreio, e nunca mexe em estoque. Confere item a item com a Shopee (item_id + SKU + quantidade): se
// qualquer item não bater, aquele pedido NÃO é alterado. Pedidos Full/FBS ficam como estão.
const CAMPOS_BASE_ITEM = ['sku', 'name', 'qty', 'ml_item_id', 'thumbnail']
async function completarFotosVariacaoShopee(empresaId) {
  const r = { verificados: 0, atualizados: 0, ja_completos: 0, fbs_nao_alterados: 0, divergentes: 0, nao_encontrados: 0, erros: 0 }
  const { data: contas, error: eC } = await sb.from('ml_accounts').select('*').eq('empresa_id', empresaId).eq('platform', 'shopee').eq('active', true)
  if (eC) throw new Error(eC.message)
  const { data: pedidos, error: eP } = await sb.from('ml_orders').select('id, ml_order_id, account_nickname, items, is_fulfillment')
    .eq('empresa_id', empresaId).eq('platform', 'shopee').in('status', ['aguardando', 'separando', 'conferindo', 'embalado']).limit(1000)
  if (eP) throw new Error(eP.message)
  const pendentes = []
  for (const o of (pedidos || [])) {
    r.verificados++
    const itens = Array.isArray(o.items) ? o.items : []
    if (o.is_fulfillment === true) { r.fbs_nao_alterados++; continue }
    if (!itens.length || itens.every((i) => i && Object.prototype.hasOwnProperty.call(i, 'model_id'))) { r.ja_completos++; continue }
    pendentes.push(o)
  }
  for (const conta of (contas || [])) {
    const daConta = pendentes.filter((o) => o.account_nickname === conta.nickname)
    if (!daConta.length || !shopeeLiberada(conta) || !(await cofre.temToken(conta))) continue
    const token = await getShopeeToken(conta); const shopId = Number(conta.ml_user_id)
    const ctx = { modelos: new Map(), grupos: undefined, signal: undefined }
    for (let i = 0; i < daConta.length; i += 50) {
      const lote = daConta.slice(i, i + 50)
      let detalhes = []
      try {
        const path = '/api/v2/order/get_order_detail'; const timestamp = Math.floor(Date.now() / 1000)
        const { data } = await axios.get(`${shopeeHostDe(conta)}${path}`, { params: { partner_id: shopeePartnerDe(conta), timestamp, sign: shopeeSignConta(conta, path, timestamp, token, shopId), shop_id: shopId,
          access_token: token, order_sn_list: lote.map((o) => o.ml_order_id).join(','), response_optional_fields: 'item_list' }, timeout: 20000 })
        if (data && data.error) throw new Error(data.message || data.error)
        detalhes = data?.response?.order_list || []
      } catch (e) { r.erros += lote.length; console.log(`⚠️ [Shopee] completar fotos (${conta.nickname}): ${e.message}`); continue }
      for (const o of lote) {
        const det = detalhes.find((d) => String(d.order_sn) === String(o.ml_order_id))
        if (!det) { r.nao_encontrados++; continue }
        const lista = det.item_list || []; const itens = o.items
        const confere = lista.length === itens.length && lista.every((d, k) => String(d.item_id) === String(itens[k].ml_item_id)
          && String(d.model_sku || d.item_sku || d.item_id).trim() === String(itens[k].sku) && Number(d.model_quantity_purchased || 1) === Number(itens[k].qty))
        if (!confere) { r.divergentes++; console.log(`⚠️ [Shopee] pedido ${o.ml_order_id}: itens não batem com a Shopee — NÃO alterado`); continue }
        const novos = itens.map((x) => ({ ...x }))
        await enriquecerItensShopee(conta, lista, novos, token, ctx)
        // garantia: os campos que a baixa e as telas usam continuam idênticos
        if (!novos.every((x, k) => CAMPOS_BASE_ITEM.every((c) => JSON.stringify(x[c]) === JSON.stringify(itens[k][c])))) { r.erros++; continue }
        const { error } = await sb.from('ml_orders').update({ items: novos }).eq('id', o.id).eq('empresa_id', empresaId)
        if (error) { r.erros++; console.log(`⚠️ [Shopee] pedido ${o.ml_order_id}: ${error.message}`) } else r.atualizados++
      }
    }
  }
  console.log(`🖼️ [Shopee] completar foto da variação (empresa ${empresaId}): ${JSON.stringify(r)} — nada de estoque alterado`)
  return r
}
app.post('/api/shopee/completar-fotos-variacao', guarda.sessaoAdmin, async (req, res) => {
  try { res.json({ ok: true, resultado: await rotinas.manual('completar-fotos-shopee-' + req.empresaId, () => completarFotosVariacaoShopee(req.empresaId), { limiteMs: 30 * MIN }) }) }
  catch (e) { res.status(500).json({ ok: false, error: e.message }) }
})

app.post('/api/fin/gerar-recorrencias', exigirAdmin, async (req, res) => {
  await rotinas.manual('contas-recorrentes', gerarContasRecorrentes, { limiteMs: LIMITE_ROTINA.financeiro })
  res.json({ ok: true })
})

app.post('/api/fin/gerar-faturas', exigirAdmin, async (req, res) => {
  await rotinas.manual('faturas-cartao', gerarFaturasCartao, { limiteMs: LIMITE_ROTINA.financeiro })
  res.json({ ok: true })
})

app.post('/api/fin/alertar-vencimento', exigirAdmin, async (req, res) => {
  await rotinas.manual('alerta-vencimento', alertarContasVencendoHoje, { limiteMs: LIMITE_ROTINA.diaria })
  res.json({ ok: true })
})

app.get('/api/faturamento/medir-armazenamento/:empresaId', exigirAdmin, async (req, res) => {
  const resultado = await medirArmazenamentoEmpresa(req.params.empresaId)
  if (!resultado) return res.status(500).json({ ok: false, error: 'Não consegui medir — confere se o empresa_id existe' })
  res.json({ ok: true, ...resultado })
})

app.get('/api/faturamento/medir-todas', exigirAdmin, async (req, res) => {
  rotinas.manual('medir-armazenamento', medirArmazenamentoTodasEmpresas, { limiteMs: LIMITE_ROTINA.diaria }).catch((e) => console.log('Erro medição:', e.message)) // não aguarda — roda em segundo plano, pode demorar se tiver muita empresa
  res.json({ ok: true, message: 'Medição iniciada em segundo plano pra todas as empresas.' })
})

app.get('/api/faturamento/processar-fechamentos', exigirAdmin, async (req, res) => {
  await rotinas.manual('fechamentos', processarFechamentosDoDia, { limiteMs: LIMITE_ROTINA.diaria })
  res.json({ ok: true, message: 'Fechamentos processados. Confere a tabela faturas.' })
})

// Gera uma fatura manual pra uma empresa/período específico — útil pra testar sem esperar a data certa
app.get('/api/faturamento/gerar-fatura/:empresaId', exigirAdmin, async (req, res) => {
  try {
    const { periodoInicio, periodoFim } = req.query
    if (!periodoInicio || !periodoFim) {
      return res.status(400).json({ ok: false, error: 'Manda ?periodoInicio=YYYY-MM-DD&periodoFim=YYYY-MM-DD na URL' })
    }
    await gerarFatura(req.params.empresaId, periodoInicio, periodoFim)
    res.json({ ok: true, message: 'Fatura gerada, confere a tabela faturas.' })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// Consulta o ciclo de faturamento ATUAL de uma empresa (pedidos já feitos, faixa, valor) SEM gerar fatura
// e sem gravar nada em nenhuma tabela — é só leitura. Não chama gerarFatura() nem mexe nela; tem sua
// própria query de contagem (mesmos filtros que gerarFatura usa) pra zero risco de afetar o faturamento real.
// Situação do ciclo de faturamento de uma empresa — SÓ LEITURA. Usada pela rota de manutenção (token de admin)
// e pela rota do Super Admin (/api/superadmin/ciclo/:empresaId). Devolve { http, json }.
async function calcularStatusFaturamento(empresaId) {
  const resposta = (http, json) => ({ http, json })
  try {

    const { data: empresa, error: empresaErr } = await sb.from('empresas')
      .select('id, trial_fim, dia_vencimento_fatura, ultimo_fechamento')
      .eq('id', empresaId)
      .maybeSingle()

    if (empresaErr) return resposta(500, { ok: false, error: empresaErr.message })
    if (!empresa) return resposta(404, { ok: false, error: 'Empresa não encontrada' })

    const hojeStr = new Date().toISOString().slice(0, 10)

    // Sem trial_fim = empresa nunca entrou no fluxo de fechamento automático (processarFechamentosDoDia
    // ignora essas empresas), então não dá pra determinar período nenhum.
    if (!empresa.trial_fim) {
      return resposta(200, {
        ok: true,
        empresaId,
        cicloDefinido: false,
        mensagem: 'Ciclo de faturamento ainda não definido para essa empresa (sem trial_fim cadastrado).',
        periodoInicio: null,
        periodoFim: null,
        pedidosNoPeriodo: null,
        faixaAtual: null,
        valorPlanoAtual: null,
        pedidosParaProximaFaixa: null,
        proximaFaixa: null
      })
    }

    // Mesmas regras de período que processarFechamentosDoDia() usa pra decidir o ciclo — só que aqui
    // é uma leitura do estado atual, sem fechar nada e sem gravar nada.
    let periodoInicio
    let cicloProvisorio = false
    const periodoFim = hojeStr

    if (empresa.dia_vencimento_fatura && empresa.ultimo_fechamento) {
      // Já fechou pelo menos uma vez — ciclo atual começa no dia seguinte ao último fechamento
      const inicioData = new Date(empresa.ultimo_fechamento + 'T00:00:00')
      inicioData.setDate(inicioData.getDate() + 1)
      periodoInicio = inicioData.toISOString().slice(0, 10)
    } else {
      // Ainda não fechou o primeiro ciclo — mostra o provisório desde o fim do trial
      periodoInicio = empresa.trial_fim
      cicloProvisorio = true
    }

    // Contagem própria, só leitura — mesmos filtros que gerarFatura() usa (empresa_id + created_at_ml
    // no período + exclui cancelado), sem chamar nem alterar a função original. ML e Shopee já somam
    // juntos automaticamente porque os dois ficam na mesma tabela ml_orders.
    const { count: pedidosNoPeriodo, error: countErr } = await sb.from('ml_orders')
      .select('*', { count: 'exact', head: true })
      .eq('empresa_id', empresaId)
      .gte('created_at_ml', periodoInicio)
      .lte('created_at_ml', periodoFim + 'T23:59:59')
      .neq('status', 'cancelado')

    if (countErr) return resposta(500, { ok: false, error: countErr.message })

    const qtd = pedidosNoPeriodo || 0

    // Acha a faixa atual e a próxima — lê FAIXAS_FATURAMENTO/FAIXA_MAXIMA, não altera nenhuma das duas.
    let faixaAtual, valorPlanoAtual, pedidosParaProximaFaixa, proximaFaixa
    const idxFaixa = FAIXAS_FATURAMENTO.findIndex(f => qtd <= f.max)

    if (idxFaixa !== -1) {
      const faixa = FAIXAS_FATURAMENTO[idxFaixa]
      faixaAtual = faixa.label
      valorPlanoAtual = faixa.valor
      pedidosParaProximaFaixa = faixa.max + 1 - qtd
      const proxima = FAIXAS_FATURAMENTO[idxFaixa + 1] || FAIXA_MAXIMA
      proximaFaixa = proxima.label
    } else {
      // Acima de 3.000 — já está na faixa máxima, não existe "próxima faixa"
      faixaAtual = FAIXA_MAXIMA.label
      valorPlanoAtual = FAIXA_MAXIMA.valor
      pedidosParaProximaFaixa = 0
      proximaFaixa = null
    }

    return resposta(200, {
      ok: true,
      empresaId,
      cicloDefinido: true,
      cicloProvisorio,
      periodoInicio,
      periodoFim,
      pedidosNoPeriodo: qtd,
      faixaAtual,
      valorPlanoAtual,
      pedidosParaProximaFaixa,
      proximaFaixa
    })
  } catch (e) {
    return resposta(500, { ok: false, error: e.message })
  }
}

app.get('/api/faturamento/status/:empresaId', exigirAdmin, async (req, res) => {
  const r = await calcularStatusFaturamento(req.params.empresaId)
  res.status(r.http).json(r.json)
})

// Rota de teste segura — SÓ verifica se já existe fatura pro período informado. Não cria, não altera,
// não apaga nada. Serve pra conferir manualmente a proteção contra duplicidade de gerarFatura().
app.get('/api/faturamento/verificar-fatura/:empresaId', exigirAdmin, async (req, res) => {
  try {
    const { empresaId } = req.params
    const { periodoInicio, periodoFim } = req.query
    if (!periodoInicio || !periodoFim) {
      return res.status(400).json({ ok: false, error: 'Manda ?periodoInicio=YYYY-MM-DD&periodoFim=YYYY-MM-DD na URL' })
    }

    const { data: fatura, error } = await sb.from('faturas')
      .select('id, status, valor_total, pedidos_no_periodo')
      .eq('empresa_id', empresaId)
      .eq('periodo_inicio', periodoInicio)
      .eq('periodo_fim', periodoFim)
      .maybeSingle()

    if (error) return res.status(500).json({ ok: false, error: error.message })

    res.json({
      ok: true,
      empresaId,
      periodoInicio,
      periodoFim,
      existeFatura: !!fatura,
      faturaId: fatura?.id || null,
      status: fatura?.status || null,
      valorTotal: fatura?.valor_total ?? null,
      pedidosNoPeriodo: fatura?.pedidos_no_periodo ?? null
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.post('/api/sync-estoque', guarda.sessaoOuToken, async (req, res) => {
  // com sessão: confere SÓ a empresa da sessão (ML + Shopee); com o token da plataforma: todas as empresas (ML)
  if (req.viaTokenAdmin) { res.json({ ok: true }); return rotinas.manual('conferencia-estoque-ml', syncEstoqueML, { limiteMs: LIMITE_ROTINA.conferenciaML }) }
  const t = estoque.iniciarConferencia(req.empresaId, { registrar: true })
  res.json({ ok: true, conferencia: { rodando: t.rodando, iniciado_em: t.iniciado_em } })
})

// ✅ v9.0: Recalcular custos usando billing_info (correto) + fallback paid_amount
// Recalcula automaticamente pedidos recentes que sincronizaram com taxa zerada
// (comum: ML ainda não tinha fechado a comissão no momento da sincronização inicial)
async function recalcularPedidosRecentesAutomatico() {
  try {
    const desde = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString() // últimas 48h — o ML às vezes demora mais que 12h pra fechar o billing_info
    const { data: orders } = await sb.from('ml_orders')
      .select('id, ml_order_id, shipment_id, sale_fee, total_amount, account_nickname, tracking_number')
      .eq('custos_confirmados', false) // pega tanto quem ainda não tem comissão quanto quem só tem o frete provisório
      .eq('platform', 'mercadolivre')
      .gt('created_at_ml', desde)
      .not('status', 'in', '(cancelado)')
      .limit(50)

    if (!orders?.length) return

    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
    const tokenMap = {}
    for (const acc of accounts || []) tokenMap[acc.nickname] = await getToken(acc)

    let corrigidos = 0
    for (const order of orders) {
      try {
        const orderToken = tokenMap[order.account_nickname]
        if (!orderToken) continue

        const { data: mlOrder } = await axios.get(
          `https://api.mercadolibre.com/orders/${order.ml_order_id}`,
          { headers: { Authorization: `Bearer ${orderToken}` }, timeout: 8000 }
        )
        const saleFeeTot = mlOrder.order_items?.reduce((s,i) => s + (i.sale_fee || 0), 0) || 0
        if (saleFeeTot === 0) continue // ML ainda não fechou, tenta de novo no próximo ciclo

        const totalAmount = mlOrder.total_amount || order.total_amount
        const taxesAmount = mlOrder.taxes?.amount || 0

        let freteVendedorFallback = 0
        let trackingNumber = order.tracking_number
        if (order.shipment_id) {
          try {
            const { data: shipData } = await axios.get(
              `https://api.mercadolibre.com/shipments/${order.shipment_id}`,
              { headers: { Authorization: `Bearer ${orderToken}` }, timeout: 5000 }
            )
            freteVendedorFallback = shipData.shipping_option?.list_cost || shipData.cost?.sender?.cost || 0
            trackingNumber = shipData.tracking_number || trackingNumber
          } catch(e) {}
        }

        const freteReal = await getFreteRealML(order.shipment_id, orderToken)
        const saleFeeReal = saleFeeTot
        const freteVendedor = freteReal != null ? freteReal : freteVendedorFallback

        await sb.from('ml_orders').update({
          sale_fee: saleFeeReal,
          shipping_cost_ml: freteVendedor,
          paid_amount: totalAmount - saleFeeReal - freteVendedor,
          taxes_amount: taxesAmount,
          total_amount: totalAmount,
          tracking_number: trackingNumber,
          custos_confirmados: freteReal != null
        }).eq('id', order.id)
        corrigidos++
        await new Promise(r => setTimeout(r, 400))
      } catch (e) {
        console.log(`  Erro recalc automático ${order.ml_order_id}: ${e.message}`)
      }
    }
    if (corrigidos > 0) console.log(`💰 ${corrigidos} pedido(s) tiveram taxa/frete/rastreio corrigidos automaticamente`)
  } catch (e) {
    console.log('Erro recalcularPedidosRecentesAutomatico:', e.message)
  }
}

// ── Corrigir TODO o histórico de pedidos ML (não só os recentes) ─────────────
// Roda em segundo plano, um por um, respeitando o limite de requisições do ML.
let recalcularTodosStatus = { running: false, total: 0, processados: 0, corrigidos: 0, jaEstavamCertos: 0, erros: 0, iniciadoEm: null, terminadoEm: null }

async function rodarRecalcularTodoHistorico() {
  recalcularTodosStatus = { running: true, total: 0, processados: 0, corrigidos: 0, jaEstavamCertos: 0, erros: 0, iniciadoEm: new Date().toISOString(), terminadoEm: null }
  try {
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true).eq('platform', 'mercadolivre')
    const tokenMap = {}
    for (const acc of accounts || []) tokenMap[acc.nickname] = await getToken(acc)

    // Pega todos os pedidos ML não cancelados, em lotes, pra não estourar memória
    let offset = 0
    const lote = 100
    let todosOsPedidos = []
    while (true) {
      const { data: pedidos } = await sb.from('ml_orders')
        .select('id, ml_order_id, shipment_id, sale_fee, shipping_cost_ml, total_amount, account_nickname, tracking_number, custos_confirmados')
        .eq('platform', 'mercadolivre')
        .not('status', 'in', '(cancelado)')
        .not('shipment_id', 'is', null)
        .range(offset, offset + lote - 1)
      if (!pedidos?.length) break
      todosOsPedidos = todosOsPedidos.concat(pedidos)
      offset += lote
      if (pedidos.length < lote) break
    }

    recalcularTodosStatus.total = todosOsPedidos.length
    console.log(`🔄 [Recalcular TODOS] ${todosOsPedidos.length} pedidos ML pra conferir`)

    for (const order of todosOsPedidos) {
      try {
        const token = tokenMap[order.account_nickname]
        if (!token) { recalcularTodosStatus.erros++; recalcularTodosStatus.processados++; continue }

        const freteReal = await getFreteRealML(order.shipment_id, token)
        recalcularTodosStatus.processados++

        if (freteReal == null) {
          recalcularTodosStatus.erros++
          await new Promise(r => setTimeout(r, 250))
          continue
        }

        // Só grava se o valor realmente mudou (evita escrita desnecessária em pedido que já estava certo)
        const diferenca = Math.abs((order.shipping_cost_ml || 0) - freteReal)
        if (diferenca < 0.01 && order.custos_confirmados) {
          recalcularTodosStatus.jaEstavamCertos++
        } else {
          const novoPaidAmount = (order.total_amount || 0) - (order.sale_fee || 0) - freteReal
          await sb.from('ml_orders').update({
            shipping_cost_ml: freteReal,
            paid_amount: novoPaidAmount,
            custos_confirmados: true,
            updated_at: new Date().toISOString()
          }).eq('id', order.id)
          recalcularTodosStatus.corrigidos++
        }

        await new Promise(r => setTimeout(r, 250)) // não bater no limite de requisições do ML
      } catch (e) {
        recalcularTodosStatus.erros++
        console.log(`  Erro no pedido ${order.ml_order_id}: ${e.message}`)
      }
    }
  } catch (e) {
    console.log('Erro rodarRecalcularTodoHistorico:', e.message)
  } finally {
    recalcularTodosStatus.running = false
    recalcularTodosStatus.terminadoEm = new Date().toISOString()
    console.log(`✅ [Recalcular TODOS] Terminou: ${recalcularTodosStatus.corrigidos} corrigidos, ${recalcularTodosStatus.jaEstavamCertos} já estavam certos, ${recalcularTodosStatus.erros} erros`)
  }
}

app.all('/api/recalcular-todo-historico', exigirAdmin, (req, res) => {
  if (recalcularTodosStatus.running) {
    return res.json({ ok: true, message: 'Já está rodando, confere o progresso em /api/recalcular-todo-historico/status', status: recalcularTodosStatus })
  }
  rodarRecalcularTodoHistorico() // não aguarda — roda em segundo plano
  res.json({ ok: true, message: 'Iniciado em segundo plano. Isso pode levar alguns minutos dependendo de quantos pedidos você tem. Confere o progresso em /api/recalcular-todo-historico/status' })
})

app.get('/api/recalcular-todo-historico/status', exigirAdmin, (req, res) => {
  res.json(recalcularTodosStatus)
})

async function recalcularUmPedido(mlOrderId) {
  const { data: order } = await sb.from('ml_orders').select('*').eq('ml_order_id', mlOrderId).maybeSingle()
  if (!order) return { ok: false, error: 'Pedido não encontrado no nosso banco' }

  const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
  const account = accounts?.find(a => a.nickname === order.account_nickname)
  if (!account) return { ok: false, error: 'Conta ML não encontrada' }
  const token = await getToken(account)

  const { data: mlOrder } = await axios.get(
    `https://api.mercadolibre.com/orders/${mlOrderId}`,
    { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 }
  )
  const saleFeeReal = mlOrder.order_items?.reduce((s,i) => s + (i.sale_fee || 0), 0) || 0
  const totalAmount = mlOrder.total_amount || order.total_amount
  const taxesAmount = mlOrder.taxes?.amount || 0

  console.log(`🔎 [Recalcular 1 pedido] ${mlOrderId} — buscando /shipments/${order.shipment_id}/costs...`)
  const freteReal = await getFreteRealML(order.shipment_id, token)
  console.log(`🔎 [Recalcular 1 pedido] ${mlOrderId} — frete real:`, freteReal)

  if (freteReal == null) {
    return { ok: false, error: 'Não consegui buscar o frete real do shipment (pode não existir shipment_id ainda)', order_atual: order }
  }

  const paidAmount = totalAmount - saleFeeReal - freteReal

  await sb.from('ml_orders').update({
    sale_fee: saleFeeReal,
    shipping_cost_ml: freteReal,
    paid_amount: paidAmount,
    taxes_amount: taxesAmount,
    total_amount: totalAmount,
    custos_confirmados: true,
    updated_at: new Date().toISOString()
  }).eq('id', order.id)

  return { ok: true, mlOrderId, antes: { sale_fee: order.sale_fee, shipping_cost_ml: order.shipping_cost_ml, paid_amount: order.paid_amount }, depois: { sale_fee: saleFeeReal, shipping_cost_ml: freteReal, paid_amount: paidAmount } }
}

app.get('/api/recalcular-um/:mlOrderId', exigirAdmin, async (req, res) => {
  try {
    const resultado = await recalcularUmPedido(req.params.mlOrderId)
    res.json(resultado)
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.post('/api/recalcular-um/:mlOrderId', exigirAdmin, async (req, res) => {
  try {
    const resultado = await recalcularUmPedido(req.params.mlOrderId)
    res.json(resultado)
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.post('/api/recalcular-custos', guarda.sessaoOuToken, async (req, res) => {
  const offset = parseInt(req.query.offset || '0')
  const limit = 30
  res.json({ ok: true, message: `Recalculando custos v9 (offset=${offset})...` })
  ;(async () => {
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
    if (!accounts?.length) return

    // ✅ v9.4: Mapeia token por nickname de conta
    const tokenMap = {}
    for (const acc of accounts) {
      tokenMap[acc.nickname] = await getToken(acc)
    }
    const tokenDefault = tokenMap[accounts[0].nickname]

    const { data: orders } = await sb.from('ml_orders')
      .select('id, ml_order_id, shipment_id, sale_fee, shipping_cost_ml, total_amount, paid_amount, account_nickname')
      .not('status', 'in', '(cancelado)')
      .order('created_at_ml', { ascending: false })
      .range(offset, offset + limit - 1)

    if (!orders?.length) {
      console.log('✅ Nenhum pedido para recalcular neste offset')
      return
    }

    console.log(`🔄 Recalculando ${orders.length} pedidos (offset=${offset})`)
    let fixed = 0

    for (const order of orders) {
      try {
        // Usa token da conta correta para cada pedido
        const orderToken = tokenMap[order.account_nickname] || tokenDefault

        // Busca dados atualizados do ML
        const { data: mlOrder } = await axios.get(
          `https://api.mercadolibre.com/orders/${order.ml_order_id}`,
          { headers: { Authorization: `Bearer ${orderToken}` }, timeout: 8000 }
        )
        const totalAmount = mlOrder.total_amount || order.total_amount
        const saleFeeTot = mlOrder.order_items?.reduce((s,i) => s + (i.sale_fee || 0), 0) || order.sale_fee || 0
        const taxesAmountNew = mlOrder.taxes?.amount || 0

        // Busca o frete real via /shipments/{id}/costs — já vem certo na hora, sem esperar billing_info
        let freteVendedorFallback = 0
        const shipmentIdRecalc = order.shipment_id
        if (shipmentIdRecalc) {
          try {
            const { data: shipData } = await axios.get(
              `https://api.mercadolibre.com/shipments/${shipmentIdRecalc}`,
              { headers: { Authorization: `Bearer ${orderToken}` }, timeout: 5000 }
            )
            freteVendedorFallback = shipData.shipping_option?.list_cost || shipData.cost?.sender?.cost || 0
          } catch(e) {
            console.log(`  Erro frete recalc ${shipmentIdRecalc}: ${e.message}`)
          }
        }

        const freteReal = await getFreteRealML(shipmentIdRecalc, orderToken)
        const saleFeeLiquido = saleFeeTot
        const freteVendedor = freteReal != null ? freteReal : freteVendedorFallback
        const paidAmount = totalAmount - saleFeeLiquido - freteVendedor
        const taxesAmount = mlOrder.taxes?.amount || 0

        await sb.from('ml_orders').update({
          sale_fee: saleFeeLiquido,
          shipping_cost_ml: freteVendedor,
          paid_amount: paidAmount,
          taxes_amount: taxesAmount,
          total_amount: totalAmount,
          custos_confirmados: freteReal != null,
          updated_at: new Date().toISOString()
        }).eq('id', order.id)
        fixed++
        console.log(`✅ ${order.ml_order_id}: fee=${saleFeeLiquido} frete=${freteVendedor} paid=${paidAmount}`)
        await new Promise(r => setTimeout(r, 600))
      } catch (e) {
        console.log(`❌ Erro em ${order.ml_order_id}: ${e.message}`)
      }
    }
    console.log(`✅ Recalculado: ${fixed}/${orders.length} pedidos (offset=${offset})`)
  })()
})

app.post('/api/reclassify', exigirAdmin, async (req, res) => {
  await rotinas.manual('reclassificar', reclassifyOrders, { limiteMs: LIMITE_ROTINA.reclassificar })
  res.json({ ok: true })
})

app.post('/api/reclassify-all', guarda.sessaoOuToken, async (req, res) => {
  res.json({ ok: true, message: 'Reclassificação em massa iniciada...' })
  ;(async () => {
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)
    if (!accounts?.length) return
    const { data: orders } = await sb.from('ml_orders')
      .select('id, ml_order_id, shipment_id, order_type, status')
      .in('status', ['aguardando', 'separando', 'conferindo', 'full_ml', 'embalado'])
      .not('shipment_id', 'is', null)
    if (!orders?.length) return
    const token = await getToken(accounts[0])
    let fixed = 0
    for (const order of orders) {
      try {
        const { data: shipment } = await axios.get(
          `https://api.mercadolibre.com/shipments/${order.shipment_id}`,
          { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
        )
        const logistic = (shipment.logistic_type || '').toLowerCase()
        let correctType = 'NORMAL'
        if (isFulfillment(shipment)) correctType = 'FULL'
        else if (logistic === 'self_service') correctType = 'FLEX'
        if (correctType !== order.order_type) {
          await sb.from('ml_orders').update({
            order_type: correctType,
            is_fulfillment: correctType === 'FULL',
            status: correctType === 'FULL' ? 'full_ml' : 'aguardando',
            updated_at: new Date().toISOString()
          }).eq('id', order.id)
          fixed++
        }
        await new Promise(r => setTimeout(r, 200))
      } catch (e) {}
    }
    console.log(`✅ Reclassificação: ${fixed} corrigidos de ${orders.length}`)
  })()
})

let backfillStatus = { running: false, corrigidos: 0, erros: 0, total: 0, terminadoEm: null }

async function rodarBackfillTracking() {
  backfillStatus = { running: true, corrigidos: 0, erros: 0, total: 0, terminadoEm: null }
  try {
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true)

    for (const account of accounts || []) {
      const token = await getToken(account)
      const { data: orders } = await sb.from('ml_orders')
        .select('id, shipment_id')
        .eq('empresa_id', account.empresa_id)
        .is('tracking_number', null)
        .not('shipment_id', 'is', null)
        .limit(500)

      backfillStatus.total += (orders || []).length

      for (const order of orders || []) {
        try {
          const { data: shipData } = await axios.get(
            `https://api.mercadolibre.com/shipments/${order.shipment_id}`,
            { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
          )
          if (shipData.tracking_number) {
            await sb.from('ml_orders').update({ tracking_number: shipData.tracking_number }).eq('id', order.id)
            backfillStatus.corrigidos++
          }
        } catch (e) {
          backfillStatus.erros++
        }
      }
    }
  } catch (e) {
    console.log('Erro no backfill:', e.message)
  } finally {
    backfillStatus.running = false
    backfillStatus.terminadoEm = new Date().toISOString()
  }
}

app.all('/api/backfill-tracking', exigirAdmin, (req, res) => {
  if (backfillStatus.running) {
    return res.json({ ok: true, message: 'Já está rodando, confere o progresso em /api/backfill-tracking/status', status: backfillStatus })
  }
  rodarBackfillTracking() // não aguarda — roda em segundo plano
  res.json({ ok: true, message: 'Iniciado em segundo plano. Confere o progresso em /api/backfill-tracking/status' })
})

app.get('/api/backfill-tracking/status', exigirAdmin, (req, res) => {
  res.json(backfillStatus)
})

app.get('/', (req, res) => res.json({
  status: '🚀 TMP10 Backend v9.5 — bugs sync corrigidos',
  uptime: Math.floor(process.uptime()) + 's',
  sync_interval: '2 minutos',
  delivery_check: '15 minutos'
}))

app.get('/api/ml/accounts', exigirAdmin, async (req, res) => {
  const { empresa_id } = req.query
  if (!empresa_id) {
    return res.status(400).json({ error: 'empresa_id é obrigatório' })
  }
  const { data } = await sb.from('ml_accounts').select('id,nickname,active,created_at').eq('active', true).eq('empresa_id', empresa_id)
  res.json(data || [])
})

app.get('/api/orders', exigirAdmin, async (req, res) => {
  const { status, type, limit = 500 } = req.query
  let q = sb.from('ml_orders').select('*').order('created_at_ml', { ascending: false }).limit(Number(limit))
  if (status) q = q.eq('status', status)
  if (type) q = q.eq('order_type', type)
  const { data } = await q
  res.json(data || [])
})

app.patch('/api/orders/:id', exigirAdmin, async (req, res) => {
  const { data } = await sb.from('ml_orders').update({
    ...req.body,
    updated_at: new Date().toISOString()
  }).eq('id', req.params.id).select().single()
  res.json(data)
})

// total de pedidos: com sessão, SÓ da empresa de quem chamou (antes contava todas as empresas)
async function totalPedidos(req) {
  let q = sb.from('ml_orders').select('*', { count: 'exact', head: true })
  if (!req.viaTokenAdmin) q = q.eq('empresa_id', req.empresaId)
  const { count } = await q
  return count
}
// ETAPA 2: o botão "Sincronizar" usa a MESMA trava do cron — se a sincronização já estiver rodando, espera ela terminar
app.get('/api/sync', guarda.sessaoOuToken, async (req, res) => {
  await rotinas.manual('pedidos', syncAll, { limiteMs: LIMITE_ROTINA.pedidos })
  res.json({ ok: true, total: await totalPedidos(req) })
})

app.post('/api/sync', guarda.sessaoOuToken, async (req, res) => {
  await rotinas.manual('pedidos', syncAll, { limiteMs: LIMITE_ROTINA.pedidos })
  res.json({ ok: true, total: await totalPedidos(req) })
})

app.get('/api/stats', exigirAdmin, async (req, res) => {
  const { data } = await sb.from('ml_orders').select('status,order_type')
  res.json({
    aguardando: data?.filter(o => o.status === 'aguardando').length || 0,
    separando:  data?.filter(o => o.status === 'separando').length  || 0,
    embalado:   data?.filter(o => o.status === 'embalado').length   || 0,
    conferindo: data?.filter(o => o.status === 'conferindo').length || 0,
    finalizado: data?.filter(o => o.status === 'finalizado').length || 0,
    erro:       data?.filter(o => o.status === 'erro').length       || 0,
    full_ml:    data?.filter(o => o.order_type === 'FULL').length   || 0,
    flex:       data?.filter(o => o.order_type === 'FLEX').length   || 0,
    normal:     data?.filter(o => o.order_type === 'NORMAL').length || 0,
    total:      data?.length || 0
  })
})

// Importação: produto que JÁ existe só atualiza nome/foto/ativo/origem (o estoque oficial do TMP10 não muda);
// produto NOVO nasce SEM estoque oficial (estoque_atual = null) e fica marcado "importacao_pendente_contagem" até a
// contagem física (Diagnóstico → Revisar contagem, ou a quantidade no agrupamento). REGRA DEFINITIVA: a quantidade
// anunciada no Mercado Livre/Shopee NUNCA vira estoque físico do TMP10 — nem na importação. Sem estoque oficial, nenhum
// envio sai para os anúncios desse produto.
async function salvarProdutoImportado(dados, quantidadeAnunciada) {
  if (!dados.empresa_id || !dados.sku) return
  const { data: existentes, error } = await sb.from('products').select('id').eq('empresa_id', dados.empresa_id).eq('sku', dados.sku).limit(2)
  if (error) throw new Error(error.message)
  if (existentes && existentes.length) {
    await sb.from('products').update({ name: dados.name, photo: dados.photo, active: dados.active, source: dados.source })
      .eq('empresa_id', dados.empresa_id).eq('sku', dados.sku)
    return
  }
  const numero = Number(quantidadeAnunciada) || 0
  const { error: errIns } = await sb.from('products').insert({ ...dados, estoque_atual: null })
  if (errIns) throw new Error(errIns.message)
  const { error: errMarca } = await sb.from('estoque_movimentos').insert({ empresa_id: dados.empresa_id, sku: dados.sku, tipo: 'registro', quantidade: 0,
    origem: 'importacao_pendente_contagem', aplicado: false, observacao: numero >= 999 ? 'quantidade_preenchimento' : 'quantidade_anunciada_nao_e_estoque_fisico',
    referencia: `importacao_pendente:${dados.sku}`,
    motivo: `Importado de ${dados.source || 'anúncio'} (o anúncio mostrava ${numero}) — a quantidade anunciada não vira estoque físico: estoque oficial pendente de contagem`.slice(0, 300),
    processo: 'importacao-produtos' })
  if (errMarca && errMarca.code !== '23505') console.log(`⚠️ [ESTOQUE] não marcou ${dados.sku} como pendente de contagem: ${errMarca.message}`)
  console.log(`📦 [ESTOQUE] produto novo ${dados.sku} importado SEM estoque oficial (o anúncio mostrava ${numero}) — pendente de contagem física`)
}

let importStatus = { running: false, imported: 0, linked: 0, produtos_com_estoque_somado: 0, contaAtual: null, terminadoEm: null, erro: null }

async function rodarImportProducts(empresa_id) {
  importStatus = { running: true, imported: 0, linked: 0, produtos_com_estoque_somado: 0, contaAtual: null, terminadoEm: null, erro: null }
  try {
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true).eq('empresa_id', empresa_id)

    for (const acc of accounts || []) {
      importStatus.contaAtual = acc.nickname
      try {
        const token = await getToken(acc)
        let scrollId = null
        let allIds = []

        // Busca TODOS os anúncios ativos da conta (não só os 100 primeiros)
        do {
          const url = scrollId
            ? `https://api.mercadolibre.com/users/${acc.ml_user_id}/items/search?search_type=scan&scroll_id=${scrollId}`
            : `https://api.mercadolibre.com/users/${acc.ml_user_id}/items/search?search_type=scan`
          const { data } = await axios.get(url, { headers: { Authorization: `Bearer ${token}` } })
          allIds = allIds.concat(data.results || [])
          scrollId = data.scroll_id
          if (!data.results?.length) break
        } while (scrollId && allIds.length < 2000)

        // Busca detalhes em lotes de 20 — GET /items/bulk?ids= (09/12/2026: o multiget /items?ids= foi descontinuado pelo ML)
        for (let i = 0; i < allIds.length; i += 20) {
          const batchIds = allIds.slice(i, i + 20)
          try {
            const { data: items } = await axios.get(urlItensML(batchIds), { headers: { Authorization: `Bearer ${token}` } })
            for (const entry of entradasItensML(items)) {
              if (entry.codigo !== 200 || !entry.corpo || !entry.corpo.id) continue
              const item = entry.corpo
              const skuAttr = (item.attributes || []).find(a => a.id === 'SELLER_SKU')
              const skuReal = skuAttr?.value_name || item.seller_custom_field || null
              const sku = String(skuReal || item.id).trim()

              await salvarProdutoImportado({
                sku,
                empresa_id: acc.empresa_id || null,
                name: item.title,
                photo: item.thumbnail ? item.thumbnail.replace('-I.jpg', '-O.jpg').replace('http://', 'https://') : null,
                active: true,
                source: 'mercadolivre'
              }, item.available_quantity || 0)
              importStatus.imported++

              await sb.from('product_ml_links').upsert({
                empresa_id: acc.empresa_id || null,
                sku,
                account_nickname: acc.nickname,
                ml_item_id: String(item.id),
                ml_user_id: acc.ml_user_id,
                quantity: item.available_quantity || 0,
                updated_at: new Date().toISOString()
              }, { onConflict: 'account_nickname,ml_item_id' })
              importStatus.linked++
            }
          } catch (e) {
            console.log(`Erro lote import (${acc.nickname}): ${e.message}`)
          }
          await new Promise(r => setTimeout(r, 300))
        }
      } catch (e) {
        console.log(`Erro import-products (${acc.nickname}): ${e.message}`)
      }
    }

    // O estoque oficial é o do TMP10: a importação NÃO soma nem sobrescreve o estoque de produto que já existe
    // (antes somava as contas — o mesmo SKU em 2 contas dobrava). Produto NOVO começa com o número do anúncio.
    importStatus.produtos_com_estoque_somado = 0
  } catch (e) {
    importStatus.erro = e.message
    console.log('Erro import-products:', e.message)
  } finally {
    importStatus.running = false
    importStatus.contaAtual = null
    importStatus.terminadoEm = new Date().toISOString()
  }
}

// empresa da importação = empresa da SESSÃO (o empresa_id enviado pelo navegador é ignorado).
// Só com X-Admin-Token (ferramenta da plataforma) o empresa_id do corpo é aceito.
let importEmpresaML = null
function statusDaEmpresa(status, empresaDona, req) {
  if (req.viaTokenAdmin || empresaDona === req.empresaId) return status
  // importação de OUTRA empresa: não mostra nada dela
  return { running: false, imported: 0, linked: 0, contaAtual: null, terminadoEm: null, erro: null, outra_importacao_em_andamento: !!status.running }
}
app.post('/api/ml/import-products', guarda.sessaoOuToken, (req, res) => {
  const empresa_id = req.viaTokenAdmin ? (req.body && req.body.empresa_id) : req.empresaId
  if (!empresa_id) {
    return res.status(400).json({ ok: false, error: 'empresa_id é obrigatório — não é permitido importar sem saber de qual empresa é o pedido.' })
  }
  if (importStatus.running) {
    if (importEmpresaML !== empresa_id && !req.viaTokenAdmin) return res.json({ ok: true, message: 'Outra importação está em andamento. Tente de novo em alguns minutos.', status: statusDaEmpresa(importStatus, importEmpresaML, req) })
    return res.json({ ok: true, message: 'Já está rodando, confere o progresso em /api/ml/import-products/status', status: importStatus })
  }
  importEmpresaML = empresa_id
  rodarImportProducts(empresa_id) // não aguarda — roda em segundo plano
  res.json({ ok: true, message: 'Importação iniciada em segundo plano. Isso pode levar alguns minutos.' })
})

app.get('/api/ml/import-products/status', guarda.sessaoOuToken, (req, res) => {
  res.json(statusDaEmpresa(importStatus, importEmpresaML, req))
})

// ── Importar Produtos da Shopee ──────────────────────────────────────
// Traz TODOS os anúncios da loja de uma vez (mesmo sem venda ainda), igual já fazemos com o ML.
// Também popula o product_shopee_links (SKU ↔ item_id ↔ model_id), necessário pra empurrar estoque de volta pra Shopee.
let importStatusShopee = { running: false, imported: 0, linked: 0, contaAtual: null, terminadoEm: null, erro: null }

async function rodarImportProductsShopee(empresa_id) {
  importStatusShopee = { running: true, imported: 0, linked: 0, contaAtual: null, terminadoEm: null, erro: null }
  try {
    const { data: accounts } = await sb.from('ml_accounts').select('*').eq('active', true).eq('empresa_id', empresa_id).eq('platform', 'shopee')

    for (const acc of accounts || []) {
      if (!shopeeLiberada(acc)) continue // app desligado: não importa desta loja
      importStatusShopee.contaAtual = acc.nickname
      try {
        const token = await getShopeeToken(acc)
        const shopId = Number(acc.ml_user_id)
        let offset = 0
        let allItemIds = []
        let hasMore = true

        // Busca todos os item_id ativos da loja
        while (hasMore) {
          const path = '/api/v2/product/get_item_list'
          const timestamp = Math.floor(Date.now() / 1000)
          const sign = shopeeSignConta(acc, path, timestamp, token, shopId)
          const { data } = await axios.get(`${shopeeHostDe(acc)}${path}`, {
            params: {
              partner_id: shopeePartnerDe(acc),
              timestamp,
              sign,
              shop_id: shopId,
              access_token: token,
              offset,
              page_size: 50,
              item_status: 'NORMAL'
            }
          })
          const items = data.response?.item || []
          allItemIds = allItemIds.concat(items.map(i => i.item_id))
          hasMore = data.response?.has_next_page === true
          offset += 50
          if (allItemIds.length >= 3000) hasMore = false
          await new Promise(r => setTimeout(r, 300))
        }

        // Busca detalhes em lotes de 20
        for (let i = 0; i < allItemIds.length; i += 20) {
          const batchIds = allItemIds.slice(i, i + 20)
          try {
            const pathDetail = '/api/v2/product/get_item_base_info'
            const timestampDetail = Math.floor(Date.now() / 1000)
            const signDetail = shopeeSignConta(acc, pathDetail, timestampDetail, token, shopId)
            const { data: detailData } = await axios.get(`${shopeeHostDe(acc)}${pathDetail}`, {
              params: {
                partner_id: shopeePartnerDe(acc),
                timestamp: timestampDetail,
                sign: signDetail,
                shop_id: shopId,
                access_token: token,
                item_id_list: batchIds.join(',')
              }
            })

            for (const item of (detailData.response?.item_list || [])) {
              // Tenta buscar as variações (model) desse item — se não tiver nenhuma, usa o item direto
              let modelos = []
              let tiersModelo = []
              try {
                const pathModel = '/api/v2/product/get_model_list'
                const timestampModel = Math.floor(Date.now() / 1000)
                const signModel = shopeeSignConta(acc, pathModel, timestampModel, token, shopId)
                const { data: modelData } = await axios.get(`${shopeeHostDe(acc)}${pathModel}`, {
                  params: {
                    partner_id: shopeePartnerDe(acc),
                    timestamp: timestampModel,
                    sign: signModel,
                    shop_id: shopId,
                    access_token: token,
                    item_id: item.item_id
                  }
                })
                modelos = modelData.response?.model || []
                tiersModelo = Array.isArray(modelData.response?.tier_variation) ? modelData.response.tier_variation : []
              } catch (e) { /* item sem variação, segue sem modelo */ }

              const imagem = item.image?.image_url_list?.[0] || null

              if (modelos.length > 0) {
                // Produto com variações — um SKU por variação
                for (const modelo of modelos) {
                  const sku = String(modelo.model_sku || `${item.item_id}-${modelo.model_id}`).trim()
                  const estoque = modelo.stock_info_v2?.summary_info?.total_available_stock || 0
                  // 03/12: foto da VARIAÇÃO (opção do 1º nível apontada pelo tier_index do modelo); sem ela, a do anúncio
                  const opcao1 = Array.isArray(modelo.tier_index) && modelo.tier_index.length && tiersModelo[0] && Array.isArray(tiersModelo[0].option_list) ? tiersModelo[0].option_list[modelo.tier_index[0]] : null
                  const imagemVariacao = opcao1 && opcao1.image && opcao1.image.image_url ? String(opcao1.image.image_url) : null
                  await salvarProdutoImportado({
                    sku,
                    empresa_id,
                    name: `${item.item_name} - ${modelo.model_name || ''}`.trim(),
                    photo: imagemVariacao || imagem,
                    active: true,
                    source: 'shopee'
                  }, estoque)
                  importStatusShopee.imported++

                  await sb.from('product_shopee_links').upsert({
                    empresa_id,
                    sku,
                    shop_id: String(shopId),
                    item_id: item.item_id,
                    model_id: modelo.model_id,
                    quantity: estoque
                  }, { onConflict: 'empresa_id,sku,shop_id' })
                  importStatusShopee.linked++
                }
              } else {
                // Produto simples, sem variação
                const sku = String(item.item_sku || item.item_id).trim()
                const estoque = item.stock_info_v2?.summary_info?.total_available_stock || 0
                await salvarProdutoImportado({
                  sku,
                  empresa_id,
                  name: item.item_name,
                  photo: imagem,
                  active: true,
                  source: 'shopee'
                }, estoque)
                importStatusShopee.imported++

                await sb.from('product_shopee_links').upsert({
                  empresa_id,
                  sku,
                  shop_id: String(shopId),
                  item_id: item.item_id,
                  model_id: null,
                  quantity: estoque
                }, { onConflict: 'empresa_id,sku,shop_id' })
                importStatusShopee.linked++
              }
            }
          } catch (e) {
            console.log(`Erro lote import Shopee (${acc.nickname}): ${e.response?.data ? JSON.stringify(e.response.data) : e.message}`)
          }
          await new Promise(r => setTimeout(r, 400))
        }
      } catch (e) {
        console.log(`Erro import-products Shopee (${acc.nickname}): ${e.message}`)
      }
    }
  } catch (e) {
    importStatusShopee.erro = e.message
    console.log('Erro import-products Shopee:', e.message)
  } finally {
    importStatusShopee.running = false
    importStatusShopee.contaAtual = null
    importStatusShopee.terminadoEm = new Date().toISOString()
  }
}

let importEmpresaShopee = null
app.post('/api/shopee/import-products', guarda.sessaoOuToken, (req, res) => {
  const empresa_id = req.viaTokenAdmin ? (req.body && req.body.empresa_id) : req.empresaId
  if (!empresa_id) {
    return res.status(400).json({ ok: false, error: 'empresa_id é obrigatório' })
  }
  if (importStatusShopee.running) {
    if (importEmpresaShopee !== empresa_id && !req.viaTokenAdmin) return res.json({ ok: true, message: 'Outra importação está em andamento. Tente de novo em alguns minutos.', status: statusDaEmpresa(importStatusShopee, importEmpresaShopee, req) })
    return res.json({ ok: true, message: 'Já está rodando, confere o progresso em /api/shopee/import-products/status', status: importStatusShopee })
  }
  importEmpresaShopee = empresa_id
  rodarImportProductsShopee(empresa_id)
  res.json({ ok: true, message: 'Importação iniciada em segundo plano. Isso pode levar alguns minutos.' })
})

app.get('/api/shopee/import-products/status', guarda.sessaoOuToken, (req, res) => {
  res.json(statusDaEmpresa(importStatusShopee, importEmpresaShopee, req))
})

const PORT = process.env.PORT || 3001
app.listen(PORT, () => {
  console.log(`🚀 TMP10 v9.5 porta ${PORT}`)
  // Diagnóstico seguro da Shopee — mostra só tamanho e se tinha espaço/quebra de linha sobrando, nunca o conteúdo
  const rawId = process.env.SHOPEE_PARTNER_ID || ''
  const rawKey = process.env.SHOPEE_PARTNER_KEY || ''
  console.log(`🔍 [Shopee] Partner ID: ${SHOPEE_PARTNER_ID ? SHOPEE_PARTNER_ID.length + ' caracteres' : 'NÃO CONFIGURADO'}${rawId !== SHOPEE_PARTNER_ID ? ' ⚠️ tinha espaço/quebra de linha sobrando (já removido automaticamente)' : ''}`)
  console.log(`🔍 [Shopee] Partner Key: ${SHOPEE_PARTNER_KEY ? SHOPEE_PARTNER_KEY.length + ' caracteres' : 'NÃO CONFIGURADO'}${rawKey !== SHOPEE_PARTNER_KEY ? ' ⚠️ tinha espaço/quebra de linha sobrando (já removido automaticamente)' : ''}`)
  console.log(`🔍 [Shopee] aplicativos: ${appsShopee.situacao().map((a) => `${a.app}=${a.habilitado ? 'ligado' : (a.configurado ? 'desligado' : 'sem credenciais')}${a.sandbox ? ' (sandbox)' : ''}`).join(' · ')}`)
  // ETAPA 2: o disparo inicial usa a mesma trava (antes, ele e o cron do minuto par podiam rodar juntos)
  setTimeout(rotinas.agendada('pedidos', syncAll, { limiteMs: LIMITE_ROTINA.pedidos }), 3000)
  setTimeout(rotinas.agendada('reclassificar', reclassifyOrders, { limiteMs: LIMITE_ROTINA.reclassificar }), 10000)
  setTimeout(rotinas.agendada('entregas', checkDeliveries, { limiteMs: LIMITE_ROTINA.entregas }), 20000)
})

// ── ETAPA 0 — cofre de tokens: pendências (só no modo cofre) e administração (X-Admin-Token; nenhuma rota devolve token)
// Reconciliação a cada minuto (modos duplo/cofre): pendências desta instância + proteção da tabela + pendências
// perdidas de outras instâncias — tudo a partir do BANCO (funciona depois de reiniciar). No modo legado não faz nada.
cron.schedule('* * * * *', rotinas.agendada('cofre-reconciliar', async () => {
  const r = await cofre.reconciliar()
  const p = r.pendencias_locais || {}
  if (p.gravados || p.ainda_pendentes || r.linhas_protegidas || r.linhas_ainda_expostas || r.pendencias_perdidas)
    console.log(`🔐 [COFRE] reconciliação: pendências gravadas ${p.gravados || 0}, ainda pendentes ${p.ainda_pendentes || 0}, linhas protegidas ${r.linhas_protegidas}, ainda expostas ${r.linhas_ainda_expostas}, pendências perdidas → reconectar ${r.pendencias_perdidas}`)
}, { limiteMs: 2 * MIN }))
setTimeout(() => { cofre.reconciliar().catch((e) => console.error(`[COFRE] reconciliação inicial: ${e.message}`)) }, 5000)
const { paginaCofre } = require('./src/seguranca/paginaCofre')
app.get('/seguranca/cofre', (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(paginaCofre()) })
const rotaCofre = (fn) => async (req, res) => {
  try { res.json({ ok: true, modo: cofre.modo(), ...(await fn(req)) }) } catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }) }
}
const exigirConfirmacao = (req) => { if (!req.body || req.body.confirmar !== true) throw Object.assign(new Error('Envie {"confirmar": true}.'), { status: 400 }) }
app.get('/api/seguranca/tokens/status', exigirAdmin, rotaCofre(async () => cofre.status()))
app.post('/api/seguranca/tokens/migrar', exigirAdmin, rotaCofre(async (req) => { exigirConfirmacao(req); return { resultado: await cofre.migrar({ contaId: req.body.conta_id || null }) } }))
app.post('/api/seguranca/tokens/limpar-legado', exigirAdmin, rotaCofre(async (req) => { exigirConfirmacao(req); return { resultado: await cofre.limparLegado() } }))
app.post('/api/seguranca/tokens/restaurar-legado', exigirAdmin, rotaCofre(async (req) => { exigirConfirmacao(req); return { resultado: await cofre.restaurarLegado() } }))
app.post('/api/seguranca/tokens/recifrar', exigirAdmin, rotaCofre(async (req) => { exigirConfirmacao(req); return { resultado: await cofre.recifrar() } }))
// ETAPA 0.10 — migração conta por conta (src/seguranca/migracaoTokens.js): plano, pré-verificação, migrar, pós-verificação,
// reverter e histórico. Só modo duplo, só contas de TOKENS_CONTAS_COFRE, só com {"confirmar": true}; nenhuma rota devolve token.
const { criarMigracaoTokens } = require('./src/seguranca/migracaoTokens')
const { criarRotasMigracaoTokens } = require('./src/seguranca/rotasMigracao')
app.use(criarRotasMigracaoTokens({ migracao: criarMigracaoTokens({ sb, cofre, instancia: process.env.RAILWAY_REPLICA_ID || undefined }), exigirAdmin }))

// ── ETAPA 1 — Central de Comandos (src/comandos/) — DESLIGADA por padrão (COMANDOS_HABILITADO=1 só depois dos SQL 41 e 44)
// Só as empresas de COMANDOS_EMPRESAS_PILOTO. Consultas leem o TMP10; alterações só em SIMULAÇÃO (nada vai ao marketplace).
const { criarRotasComandos } = require('./src/comandos/rotas')
// serviços compartilhados pelas DUAS Centrais (a de Promoções registra aqui o executor do lote, usado na aprovação)
const servicosCentral = { inteligencia: inteligencia.servico }
app.use(criarRotasComandos({ sb, env: process.env, servicos: servicosCentral, envioPush, cron, rotinas,
  criarClienteLogin: () => createClient(CONFIG.SUPABASE_URL, SUPABASE_PUBLIC_KEY || CONFIG.SUPABASE_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, realtime: { transport: ws } }) }).router)
// ── ETAPA 1 — testemunha externa da auditoria (DESLIGADA por padrão; TESTEMUNHA_HABILITADA=1 só depois dos SQL 41 e 44)
require('./src/comandos/integracaoTestemunha').instalarTestemunha({ app, cron, rotinas, sb, axios, exigirAdmin, envioPush,
  env: process.env, instancia: process.env.RAILWAY_REPLICA_ID || undefined })

// ── CENTRAL DE PROMOÇÕES (src/promocoes/) — DESLIGADA por padrão (PROMOCOES_HABILITADO=1 só depois do SQL 50)
// Mesmas empresas da Central de Comandos; ATIVAR passa pela Central (PIN de OUTRA pessoa + Testemunha).
// Envio REAL ao Mercado Livre só com PROMOCOES_EXECUCAO_REAL=1 E a ação 'promocoes.ativar' em modo "ativo" na Central;
// fora disso, a aprovação termina em SIMULAÇÃO (nada é enviado).
const { criarRotasPromocoes } = require('./src/promocoes/rotas')
app.use(criarRotasPromocoes({ sb, env: process.env, http: axios, getToken, urlItensML, entradasItensML,
  servicos: servicosCentral, envioPush, cron, rotinas }))

// ── CENTRAL SHOPEE (src/shopee/central/) — anúncios, preços, promoções e estoque da Shopee, página /shopee-central
// (abre pelo botão "Shopee" da Central de Promoções). Mesmas empresas e papéis. Desligar: SHOPEE_CENTRAL_HABILITADO=0
// Só envia depois de o administrador conferir e confirmar; tudo fica em shopee_alteracoes (SQL 60).
const { criarRotasShopeeCentral } = require('./src/shopee/central/rotas')
app.use(criarRotasShopeeCentral({ sb, env: process.env, shopee: shopeeCliente, estoque, liberada: shopeeLiberada, http: axios, cron, rotinas }))

// ── CONTAS A PAGAR: leitura de fotos/PDFs de boletos e notas (src/financeiro/) — só LÊ e devolve a proposta;
// a gravação é feita pelo ERP, depois da confirmação da pessoa, pela função do banco fin_cadastrar_compra (SQL 52).
// IA só com ANTHROPIC_API_KEY; sem ela, lê de graça o código de barras / linha digitável / texto do PDF.
const { criarRotasFinanceiroDocumentos } = require('./src/financeiro/rotas')
app.use(criarRotasFinanceiroDocumentos({ sb, http: axios, env: process.env }))

// ── COBRANÇAS DO MERCADO LIVRE — Etapa A: DIAGNÓSTICO SÓ DE LEITURA (src/financeiro/cobrancasML.js)
// Só consultas GET na API oficial (faturamento e reclamações) + leitura de ml_accounts/ml_orders. Não grava nada,
// não altera nada no Mercado Livre e não mexe em lucro/relatórios. Só administrador. Desligar: COBRANCAS_ML_HABILITADO=0
const { criarRotasCobrancasML } = require('./src/financeiro/cobrancasML')
app.use(criarRotasCobrancasML({ sb, http: axios, getToken, env: process.env }))

// ── CAIXA DAS LOJAS — Etapa 1: teste de LEITURA do saldo das contas (src/financeiro/saldos.js). Não grava nem move dinheiro.
// Só administrador. Desligar: CAIXA_LOJAS_HABILITADO=0
const { criarRotasSaldos } = require('./src/financeiro/saldos')
app.use(criarRotasSaldos({ sb, http: axios, getToken, shopee: shopeeCliente, env: process.env }))
// Etapa 2: o caixa (src/financeiro/caixa.js + SQL 62). Lê o que cada loja liberou a cada 30 min; sai só com Paguei/Retirei.
const { criarRotasCaixa } = require('./src/financeiro/caixa')
const caixaLojas = criarRotasCaixa({ sb, http: axios, getToken, shopee: shopeeCliente, env: process.env })
app.use(caixaLojas.router)
if (String(process.env.CAIXA_LOJAS_HABILITADO || '1') !== '0') {
  cron.schedule('12,42 * * * *', rotinas.agendada('caixa-lojas', ({ signal }) => caixaLojas.atualizarTodas({ signal }), { limiteMs: 20 * 60 * 1000 }), { timezone: 'America/Sao_Paulo' })
}

// ── IMPOSTO DO FRETE PAGO PELO CLIENTE (src/financeiro/impostoFrete.js + SQL 63)
// A cada 10 min completa as vendas novas com o frete que o cliente pagou (só leitura no ML e na Shopee). Desligar: IMPOSTO_FRETE_HABILITADO=0
const { criarRotasImpostoFrete } = require('./src/financeiro/impostoFrete')
const impostoFrete = criarRotasImpostoFrete({ sb, http: axios, getToken, escrowShopee: getShopeeEscrowDetail })
app.use(impostoFrete.router)
if (String(process.env.IMPOSTO_FRETE_HABILITADO || '1') !== '0') {
  cron.schedule('3-59/10 * * * *', rotinas.agendada('frete-do-cliente', ({ signal }) => impostoFrete.completar({ signal }), { limiteMs: 8 * 60 * 1000 }), { timezone: 'America/Sao_Paulo' })
}

// ── DEVOLUÇÕES E CANCELAMENTOS DO MERCADO LIVRE — Etapa B (src/financeiro/devolucoesML.js + SQL 57)
// Lê na API oficial (só GET) as reclamações/devoluções dos últimos 60 dias e grava 1 linha por pedido em ml_devolucoes,
// marcando a venda como ANULADA quando o pedido foi cancelado ou o reembolso foi total. Não mexe em ml_orders, estoque,
// lucro nem DRE (Etapa C). Roda às 6h40 e 18h40 (Brasília) e pelo botão do administrador. Desligar: DEVOLUCOES_ML_HABILITADO=0
const { criarRotasDevolucoesML } = require('./src/financeiro/devolucoesML')
const devolucoesML = criarRotasDevolucoesML({ sb, http: axios, getToken, env: process.env })
app.use(devolucoesML.router)
if (String(process.env.DEVOLUCOES_ML_HABILITADO || '1') !== '0') {
  cron.schedule('40 6,18 * * *', rotinas.agendada('devolucoes-ml', ({ signal }) => devolucoesML.sincronizarTodas({ signal }), { limiteMs: 30 * 60 * 1000 }), { timezone: 'America/Sao_Paulo' })
}

// Exportado só para os testes automáticos (test/). Não muda o funcionamento do servidor.
module.exports = app
