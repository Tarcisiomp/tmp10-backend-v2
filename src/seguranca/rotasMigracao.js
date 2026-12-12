// ETAPA 0.10 — Rotas de administração da migração conta por conta (X-Admin-Token). NENHUMA rota devolve token.
//   GET  /api/seguranca/tokens/migracao/plano                                   → contas por empresa/plataforma + ordem
//   GET  /api/seguranca/tokens/migracao/conta/:id/pre-verificacao?empresa_id=&apelido=   (somente leitura)
//   POST /api/seguranca/tokens/migracao/conta/:id/migrar     {confirmar:true, empresa_id, apelido}
//   GET  /api/seguranca/tokens/migracao/conta/:id/pos-verificacao?empresa_id=           (somente leitura)
//   POST /api/seguranca/tokens/migracao/conta/:id/reverter   {confirmar:true, empresa_id, apelido, motivo}
//   GET  /api/seguranca/tokens/migracao/conta/:id/historico                      → auditoria (sem token)
// Não existe rota "migrar todas": a migração é sempre de UMA conta, identificada por id + empresa_id + apelido.
const express = require('express')

function criarRotasMigracaoTokens({ migracao, exigirAdmin }) {
  if (!migracao || !exigirAdmin) throw new Error('criarRotasMigracaoTokens: migracao e exigirAdmin são obrigatórios')
  const r = express.Router()
  const base = '/api/seguranca/tokens/migracao'
  const responder = (fn) => async (req, res) => {
    res.set('Cache-Control', 'no-store')
    try { res.json({ ok: true, ...(await fn(req)) }) } catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }) }
  }
  const confirmar = (req) => {
    if (!req.body || req.body.confirmar !== true) throw Object.assign(new Error('Envie {"confirmar": true}.'), { status: 400 })
    if (Array.isArray(req.body.conta_id) || Array.isArray(req.body.contas)) throw Object.assign(new Error('A migração é de UMA conta por vez.'), { status: 400 })
  }
  const id = (req) => {
    const v = String(req.params.id || '')
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw Object.assign(new Error('conta_id inválido.'), { status: 400 })
    return v
  }
  r.get(`${base}/plano`, exigirAdmin, responder(async () => ({ plano: await migracao.plano() })))
  r.get(`${base}/conta/:id/pre-verificacao`, exigirAdmin, responder(async (req) => ({ pre_verificacao: await migracao.preVerificar({ contaId: id(req), empresaId: req.query.empresa_id, apelido: req.query.apelido }) })))
  r.post(`${base}/conta/:id/migrar`, exigirAdmin, responder(async (req) => { confirmar(req); return { migracao: await migracao.migrarConta({ contaId: id(req), empresaId: req.body.empresa_id, apelido: req.body.apelido }) } }))
  r.get(`${base}/conta/:id/pos-verificacao`, exigirAdmin, responder(async (req) => ({ pos_verificacao: await migracao.posVerificar({ contaId: id(req), empresaId: req.query.empresa_id }) })))
  r.post(`${base}/conta/:id/reverter`, exigirAdmin, responder(async (req) => { confirmar(req); return { reversao: await migracao.reverterConta({ contaId: id(req), empresaId: req.body.empresa_id, apelido: req.body.apelido, motivo: req.body.motivo }) } }))
  r.get(`${base}/conta/:id/historico`, exigirAdmin, responder(async (req) => ({ historico: await migracao.historico(id(req)) })))
  return r
}

module.exports = { criarRotasMigracaoTokens }
