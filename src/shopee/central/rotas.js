// CENTRAL SHOPEE — rotas (/api/shopee-central/*) e página /shopee-central.
// Mesma guarda da Central de Promoções: sessão → usuário ativo → empresa da sessão com acesso → empresa liberada → papel.
// Ver = quem usa a Central. Enviar qualquer coisa à Shopee = só administrador.
'use strict'
const path = require('path')
const express = require('express')
const { criarAutenticar } = require('../../auth/sessao')
const { papelPodeUsar } = require('../../comandos/permissoes')
const { criarServicoShopee } = require('./servico')
const { pagina } = require('./pagina')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function criarRotasShopeeCentral({ sb, env = process.env, shopee, estoque, liberada, http, log = console.log, agora, esperar, cron, rotinas }) {
  const router = express.Router(), ligada = String(env.SHOPEE_CENTRAL_HABILITADO || '1') !== '0'
  const piloto = String(env.COMANDOS_EMPRESAS_PILOTO || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => UUID.test(s))
  const s = criarServicoShopee({ sb, shopee, estoque, liberada, http, log, ...(agora ? { agora } : {}), ...(esperar ? { esperar } : {}) })
  const autoLigado = !!cron && ligada && String(env.SHOPEE_PROMO_AUTO || '1') !== '0'
  const nao = (res, st, m) => res.status(st).json({ ok: false, error: m })
  router.get('/shopee-central', (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(pagina({ ligada })) })
  router.get('/shopee-central/tela.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('application/javascript'); res.sendFile(path.join(__dirname, 'navegador.js')) })
  const guarda = [(req, res, next) => (ligada ? next() : nao(res, 503, 'A Central Shopee está desligada neste servidor.')), criarAutenticar({ sb, log }),
    async (req, res, next) => { try { const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle(); if (error) throw error; if (!data || ['bloqueado', 'inativo', 'cancelado'].includes(data.status)) return nao(res, 403, 'O acesso da sua empresa ao TMP10 está suspenso.')
      if (!piloto.includes(String(req.empresaId).toLowerCase())) return nao(res, 403, 'A Central Shopee ainda não está liberada para a sua empresa.'); if (!papelPodeUsar(req.usuario)) return nao(res, 403, 'Seu usuário não pode usar a Central Shopee.'); next() } catch (e) { nao(res, 500, 'Não foi possível verificar seu acesso agora.') } }]
  const admin = (req, res, next) => (req.usuario.role === 'admin' && !req.usuario.is_vendedor_externo ? next() : nao(res, 403, 'Só um administrador pode enviar mudanças para a Shopee.'))
  const r = (fn) => async (req, res) => {
    try { res.json({ ok: true, ...(await fn(req)) }) } catch (e) {
      const daShopee = !e.status && e.tipo && e.categoria, st = e.status || (daShopee ? 409 : 500); if (st >= 500) log(`[SHOPEE-CENTRAL] ${req.method} ${req.path}: ${e.message}`)
      res.status(st).json({ ok: false, error: st === 500 && !e.status ? 'Não foi possível concluir agora. Tente de novo em instantes.' : daShopee ? `A Shopee respondeu: ${e.message}` : e.message, ...(e.conferir_de_novo ? { conferir_de_novo: true } : {}), ...(e.ja_existe ? { ja_existe: e.ja_existe } : {}) })
    }
  }
  const p = '/api/shopee-central', c = `${p}/lojas/:conta`, b = (q) => q.body || {}, u = (q) => [q.empresaId, q.usuario, q.params.conta], v = (q) => [q.empresaId, q.params.conta]
  router.get(`${p}/lojas`, ...guarda, r(async (q) => ({ lojas: await s.contas(q.empresaId), pode_enviar: q.usuario.role === 'admin' && !q.usuario.is_vendedor_externo, estoque_ligado: env.ESTOQUE_SHOPEE_ENVIO_HABILITADO === '1' })))
  router.post(`${c}/atualizar`, ...guarda, r(async (q) => ({ situacao: await s.atualizar(...v(q)) })))
  router.get(`${c}/anuncios`, ...guarda, r((q) => s.lista(...v(q))))
  router.get(`${c}/anuncios/:item`, ...guarda, r((q) => s.abrir(...v(q), q.params.item)))
  router.post(`${c}/anuncios/:item/conferir`, ...guarda, admin, r((q) => s.editarConferir(...v(q), q.params.item, b(q))))
  router.post(`${c}/anuncios/:item/aplicar`, ...guarda, admin, r((q) => s.editarAplicar(...u(q), q.params.item, b(q))))
  router.post(`${c}/anuncios/:item/sku`, ...guarda, admin, r((q) => s.trocarSku(...u(q), q.params.item, b(q))))
  router.post(`${c}/promocoes-do-anuncio`, ...guarda, admin, r((q) => s.promocoesDe(...v(q), b(q))))
  router.post(`${c}/promocao/conferir`, ...guarda, r((q) => s.promoConferir(...v(q), b(q))))
  router.post(`${c}/promocao/aplicar`, ...guarda, admin, r((q) => s.promoAplicar(...u(q), b(q))))
  router.post(`${c}/promocao/tirar`, ...guarda, admin, r((q) => s.promoTirar(...u(q), b(q))))
  router.get(`${c}/promocao-automatica`, ...guarda, r(async (q) => ({ ...(await s.autoLer(...v(q))), agendado: autoLigado })))
  router.put(`${c}/promocao-automatica`, ...guarda, admin, r((q) => s.autoSalvar(...u(q), b(q))))
  router.post(`${c}/promocao-automatica/rodar`, ...guarda, admin, r((q) => s.autoIniciar(...u(q))))
  router.get(`${c}/promocao/:id`, ...guarda, r((q) => s.promoItens(...v(q), q.params.id)))
  router.post(`${c}/preco/conferir`, ...guarda, r((q) => s.precoConferir(...v(q), b(q))))
  router.post(`${c}/preco/aplicar`, ...guarda, admin, r((q) => s.precoAplicar(...u(q), b(q))))
  router.post(`${c}/novo/categorias`, ...guarda, admin, r((q) => s.categorias(...v(q), b(q))))
  router.post(`${c}/novo/conferir`, ...guarda, admin, r((q) => s.novoConferir(...v(q), b(q))))
  router.post(`${c}/novo/criar`, ...guarda, admin, r((q) => s.novoCriar(...u(q), b(q))))
  router.post(`${c}/vincular`, ...guarda, admin, r((q) => s.vincular(...u(q), b(q))))
  router.post(`${c}/foto`, ...guarda, admin, express.raw({ type: ['image/jpeg', 'image/png'], limit: '10mb' }), r((q) => s.enviarFoto(...v(q), q.body)))
  router.get(`${c}/historico`, ...guarda, r((q) => s.historico(...v(q))))
  // Todo dia às 3h (Brasília), só nas lojas ligadas na tela. SHOPEE_PROMO_AUTO=0 desliga; SHOPEE_PROMO_AUTO_HORARIO muda o horário (cron).
  if (autoLigado) { const h = String(env.SHOPEE_PROMO_AUTO_HORARIO || '0 3 * * *').trim(), t = (o) => s.autoTodas({ signal: o && o.signal }); cron.schedule(h, rotinas && rotinas.agendada ? rotinas.agendada('shopee-promo-auto', t, { limiteMs: 90 * 60 * 1000 }) : () => t().catch((e) => log(`[SHOPEE-CENTRAL] ${e.message}`)), { timezone: 'America/Sao_Paulo' }) }
  return Object.assign(router, { servico: s })
}
module.exports = { criarRotasShopeeCentral }
