// TMP10 — Shopee: QUAL APLICATIVO (Partner ID + Partner Key + endereço) atende cada loja.
//
// Cada loja Shopee é uma linha em ml_accounts. A coluna ml_accounts.shopee_app (SQL 53) diz qual app a autorizou:
//   • vazia (null / ausente)  → app PRINCIPAL: SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY / SHOPEE_HOST.
//                               É a integração que já existe — valores, assinatura e endereço IDÊNTICOS aos de antes.
//   • 'app2'                  → app NOVO: SHOPEE_APP2_PARTNER_ID / SHOPEE_APP2_PARTNER_KEY / SHOPEE_APP2_HOST.
//                               Só funciona com SHOPEE_APP2_HABILITADO=1 (desligar = a loja do app2 para por completo,
//                               sem tocar na principal).
//   • qualquer outro valor    → nenhum app (falha fechada: a loja não é chamada, nada é renovado).
//
// Regra de ouro: autorização, renovação e TODAS as chamadas de uma loja usam SEMPRE o app que autorizou aquela loja.
'use strict'
const crypto = require('crypto')

const HOST_PRODUCAO = 'https://partner.shopeemobile.com'
const HOST_SANDBOX = 'https://partner.test-stable.shopeemobile.com'

function criarAppsShopee(env = process.env) {
  const limpo = (v) => String(v || '').trim()
  const principal = Object.freeze({
    nome: 'principal',
    partnerId: limpo(env.SHOPEE_PARTNER_ID),
    chave: limpo(env.SHOPEE_PARTNER_KEY),
    host: env.SHOPEE_HOST || HOST_SANDBOX, // mesmo padrão de antes (server.js)
    habilitado: true
  })
  const p2 = limpo(env.SHOPEE_APP2_PARTNER_ID), k2 = limpo(env.SHOPEE_APP2_PARTNER_KEY)
  const app2 = Object.freeze({
    nome: 'app2',
    partnerId: p2,
    chave: k2,
    host: limpo(env.SHOPEE_APP2_HOST) || HOST_PRODUCAO,
    habilitado: String(env.SHOPEE_APP2_HABILITADO || '0').trim() === '1' && !!p2 && !!k2
  })
  const apps = { principal, app2 }

  // app da loja (linha de ml_accounts). Linha sem a coluna (antes do SQL 53) = principal, como sempre foi.
  function appDe(conta) {
    const n = conta && conta.shopee_app
    if (n === null || n === undefined || n === '') return principal
    return n === 'app2' ? app2 : null
  }
  // a loja pode ser chamada agora? (principal: sempre; app2: só ligado e configurado)
  function liberada(conta) { const a = appDe(conta); return !!a && a.habilitado }
  // assinatura HMAC-SHA256 da Shopee com o app indicado (mesma fórmula de sempre)
  function assinar(app, path, timestamp, accessToken = '', shopId = '') {
    const base = `${app.partnerId}${path}${timestamp}${accessToken}${shopId}`
    return crypto.createHmac('sha256', app.chave).update(base).digest('hex')
  }
  // resumo SEM segredo (para log e diagnóstico)
  function situacao() {
    return Object.values(apps).map((a) => ({ app: a.nome, configurado: !!(a.partnerId && a.chave), habilitado: a.habilitado, sandbox: /test-stable/i.test(a.host) }))
  }
  return { apps, principal, app2, appDe, liberada, assinar, situacao }
}

module.exports = { criarAppsShopee, HOST_PRODUCAO, HOST_SANDBOX }
