// EDITAR ANÚNCIO — rotas. Usa a MESMA guarda da Central de Promoções (sessão → usuário ativo → empresa da sessão → piloto → papel).
// Ver = quem usa a Central. Alterar e enviar foto = só administrador. ANUNCIOS_EDICAO=0 no servidor desliga as alterações.
const path = require('path')
const express = require('express')
const { criarServicoAnuncios, criarClienteAnuncios, explicarErro } = require('./servico')
const { criarNovoAnuncio, chaveTitulo } = require('./criar')
const { criarDoZero } = require('./doZero')
const { criarTrocaDeTipo } = require('./tipo')
const { criarTrocaDeSku } = require('./trocarSku')
const { criarAtacado } = require('./atacado')

function instalarAnuncios({ router, base, responder, sb, http, getToken, mlPromo, apoio, env = process.env, log = console.log, agora, esperar }) {
  const ml = criarClienteAnuncios({ http, getToken, ...(esperar ? { esperar } : {}) })
  const s = criarServicoAnuncios({ sb, ml, mlPromo, apoio, log, ...(agora ? { agora } : {}) })
  const novo = criarNovoAnuncio({ sb, ml, apoio, log, explicarErro, ...(agora ? { agora } : {}), ...(esperar ? { esperar } : {}) })
  const zero = criarDoZero({ sb, ml, apoio, chaveTitulo, explicarErro, log, ...(agora ? { agora } : {}), ...(esperar ? { esperar } : {}) })
  const tipo = criarTrocaDeTipo({ sb, ml, mlPromo, apoio, log, explicarErro, ...(agora ? { agora } : {}), ...(esperar ? { esperar } : {}) })
  const sku = criarTrocaDeSku({ sb, ml, apoio, log, explicarErro, ...(agora ? { agora } : {}), ...(esperar ? { esperar } : {}) })
  const atacado = criarAtacado({ sb, ml, mlPromo, apoio, log, explicarErro, ...(agora ? { agora } : {}), ...(esperar ? { esperar } : {}) })
  const ligada = String(env.ANUNCIOS_EDICAO || '1') !== '0'
  const podeAlterar = (req) => {
    if (req.usuario.role !== 'admin' || req.usuario.is_vendedor_externo) throw Object.assign(new Error('Só um administrador pode alterar anúncios.'), { status: 403 })
    if (!ligada) throw Object.assign(new Error('A edição de anúncios está desligada neste servidor (ANUNCIOS_EDICAO=0).'), { status: 503 }) }
  // erro do Mercado Livre numa consulta vira mensagem clara (sem isto sairia "não foi possível concluir")
  const r = (fn) => responder(async (req) => { try { return await fn(req) } catch (e) { if (e && e.doML) throw Object.assign(new Error(`O Mercado Livre respondeu: ${e.message}`), { status: 409 }); throw e } })
  const p = '/api/promocoes/contas/:conta/editar'
  router.get('/promocoes/editor.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('application/javascript'); res.sendFile(path.join(__dirname, 'editor-navegador.js')) })
  router.post(`${p}/foto`, ...base, express.raw({ type: ['image/jpeg', 'image/png'], limit: '10mb' }), r(async (req) => { podeAlterar(req); return s.enviarFoto(req.empresaId, req.params.conta, req.body) }))
  router.get(`${p}/:item`, ...base, r(async (req) => ({ ...(await s.abrir(req.empresaId, req.params.conta, req.params.item)), pode_alterar: ligada && req.usuario.role === 'admin' && !req.usuario.is_vendedor_externo })))
  router.get(`${p}/:item/historico`, ...base, r(async (req) => s.historico(req.empresaId, req.params.conta, req.params.item)))
  router.post(`${p}/:item/calcular`, ...base, r(async (req) => s.calcular(req.empresaId, req.params.conta, req.params.item, (req.body || {}).preco)))
  router.post(`${p}/:item/preparar`, ...base, r(async (req) => { podeAlterar(req); return s.preparar(req.empresaId, req.params.conta, req.params.item, (req.body || {}).alteracoes) }))
  router.post(`${p}/:item/aplicar`, ...base, r(async (req) => { podeAlterar(req); return s.aplicar(req.empresaId, req.usuario, req.params.conta, req.params.item, req.body || {}) }))
  router.post(`${p}/:item/sku`, ...base, r(async (req) => { podeAlterar(req); return sku.trocar(req.empresaId, req.usuario, req.params.conta, req.params.item, req.body || {}) }))
  router.get(`${p}/:item/objetivos`, ...base, r(async (req) => atacado.objetivos(req.empresaId, req.params.conta, req.params.item)))
  router.post(`${p}/:item/atacado/conferir`, ...base, r(async (req) => atacado.conferir(req.empresaId, req.params.conta, req.params.item, req.body || {})))
  router.post(`${p}/:item/atacado`, ...base, r(async (req) => { podeAlterar(req); return atacado.aplicar(req.empresaId, req.usuario, req.params.conta, req.params.item, req.body || {}) }))
  // Premium → Clássico, a conta inteira (a tela envia em blocos)
  router.post('/api/promocoes/contas/:conta/tipo-anuncio/conferir', ...base, r(async (req) => { podeAlterar(req); return tipo.conferir(req.empresaId, req.params.conta) }))
  router.post('/api/promocoes/contas/:conta/tipo-anuncio/trocar', ...base, r(async (req) => { podeAlterar(req); return tipo.trocar(req.empresaId, req.usuario, req.params.conta, req.body || {}) }))
  const modelo = (req) => { if (!/^MLB\d{5,15}$/.test(req.params.item)) throw Object.assign(new Error('Código de anúncio inválido.'), { status: 400 }); return req.params.item }
  router.get(`${p}/:item/dados-produto`, ...base, r(async (req) => novo.dadosDoProduto(req.empresaId, req.params.conta, modelo(req))))
  router.post(`${p}/:item/novo/preparar`, ...base, r(async (req) => { podeAlterar(req); return novo.preparar(req.empresaId, req.params.conta, modelo(req), (req.body || {}).anuncio) }))
  router.post(`${p}/:item/novo/criar`, ...base, r(async (req) => { podeAlterar(req); return { criado: await novo.criar(req.empresaId, req.usuario, req.params.conta, modelo(req), req.body || {}) } }))
  // produto novo, sem anúncio modelo, com variação de cor (doZero.js)
  const z = '/api/promocoes/contas/:conta/anuncio-novo'
  router.post(`${z}/categorias`, ...base, r(async (req) => { podeAlterar(req); return zero.categorias(req.empresaId, req.params.conta, req.body || {}) }))
  router.post(`${z}/preparar`, ...base, r(async (req) => { podeAlterar(req); return zero.preparar(req.empresaId, req.params.conta, (req.body || {}).anuncio) }))
  router.post(`${z}/criar`, ...base, r(async (req) => { podeAlterar(req); return zero.criar(req.empresaId, req.usuario, req.params.conta, req.body || {}) }))
  router.post(`${z}/ligar-estoque`, ...base, r(async (req) => { podeAlterar(req); return zero.ligarEstoque(req.empresaId, req.usuario, req.params.conta, (req.body || {}).itens) }))
  return s
}
module.exports = { instalarAnuncios }
