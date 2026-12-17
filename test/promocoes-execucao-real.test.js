// CENTRAL DE PROMOÇÕES — EXECUÇÃO REAL (envio do lote aprovado ao Mercado Livre, simulado no teste) e entrada direta pelo ERP.
'use strict'
const { test, after } = require('node:test')
// Estes testes cobrem o MECANISMO de prejuízo confirmado com limites configurados (o padrão da v7 é 0 = nenhum prejuízo).
process.env.PROMOCOES_PREJUIZO_MAX_ITEM_PCT = process.env.PROMOCOES_PREJUIZO_MAX_ITEM_PCT || '10'
process.env.PROMOCOES_PREJUIZO_MAX_LOTE = process.env.PROMOCOES_PREJUIZO_MAX_LOTE || '200'
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { registro, envTeste, chamar } = require('./helpers')

const EA = '0a000000-0000-4000-8000-00000000000a', EB = '0b000000-0000-4000-8000-00000000000b'
const U = { admA: 'a1000000-0000-4000-8000-000000000001', funA: 'a1000000-0000-4000-8000-000000000002', vendA: 'a1000000-0000-4000-8000-000000000003', admB: 'b1000000-0000-4000-8000-000000000001' }
const CONTA_A = 'ca000000-0000-4000-8000-00000000000a', CONTA_B = 'cb000000-0000-4000-8000-00000000000b', SHOPEE_A = 'cc000000-0000-4000-8000-00000000000c'
const SEGREDO_A = 'APP_USR-TOKEN-DA-CONTA-A-0123456789', SEGREDO_B = 'APP_USR-TOKEN-DA-CONTA-B-9876543210'
const SENHA = 'senha-de-login-forte-1', PIN_ADM = '482915', PIN_FUN = '730264'
const N = 1200 // anúncios da conta A (mais de 100, várias páginas)

envTeste({ COMANDOS_HABILITADO: '1', COMANDOS_EMPRESAS_PILOTO: `${EA},${EB}`, PROMOCOES_HABILITADO: '1', PROMOCOES_PAUSA_MS: '0', ESTOQUE_ENVIO_HABILITADO: '0',
  PROMOCOES_EXECUCAO_REAL: '1', PROMOCOES_EXEC_PAUSA_MS: '0', PROMOCOES_RETOMAR_MS: '-1' })
registro.idUuid = ['comandos', 'promocoes_lotes', 'promocoes_rascunhos', 'promocoes_sincronizacoes']
registro.unicos = { comandos: [['empresa_id', 'chave_idempotencia']], comandos_aprovacoes: [['comando_id']], comandos_itens: [['referencia']], aprovacao_pins: [['usuario_id']],
  promocoes_lote_itens: [['lote_id', 'item_id']], promocoes_rascunhos: [['empresa_id', 'conta_id', 'usuario_id']] }
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex')
registro.ganchos = {
  'comandos.update': (q) => { if (q.payload && 'previa' in q.payload) q.payload.previa_hash = q.payload.previa ? sha(JSON.stringify(q.payload.previa)) : null },
  'comandos.insert': (q) => { q.payload.criado_em = new Date().toISOString() }
}
// mesmas funções atômicas do PIN do SQL 41 (iguais às do teste da Central)
const linhaPin = (a) => registro.db.aprovacao_pins.find((p) => p.usuario_id === a.p_usuario && p.empresa_id === a.p_empresa)
const bloq = (l) => !!(l.bloqueado_ate && Date.parse(l.bloqueado_ate) > Date.now())
registro.rpc = {
  tmp10_cmd_pin_ler: (a) => { const l = linhaPin(a); return { data: l ? [{ pin_hash: l.pin_hash, bloqueado: bloq(l), bloqueado_ate: bloq(l) ? l.bloqueado_ate : null, tentativas_falhas: l.tentativas_falhas || 0 }] : [], error: null } },
  tmp10_cmd_pin_falha: (a) => { const l = linhaPin(a); if (!l) return { data: null, error: { code: 'P0001', message: 'x' } }; l.tentativas_falhas = (l.tentativas_falhas || 0) + 1; return { data: [{ tentativas: l.tentativas_falhas, bloqueado: false, bloqueado_ate: null }], error: null } },
  tmp10_cmd_pin_sucesso: (a) => { const l = linhaPin(a); if (!l) return { data: false, error: null }; l.tentativas_falhas = 0; return { data: true, error: null } }
}

// ── catálogo simulado do ML (anúncio i) ──
const id = (i) => `MLB${String(1000000 + i)}`
const iDe = (item) => Number(String(item).slice(3)) - 1000000
const preco = (i) => (i === 7 ? 50 : 100)
function promocoesML(i) {
  if (i === 3) return [{ id: 'P-MLB900', type: 'MARKETPLACE_CAMPAIGN', status: 'started', price: 80, original_price: 100, meli_percentage: 5, seller_percentage: 15, name: 'Cofinanciada' }]
  if (i === 4) return [{ id: 'P-MLB901', type: 'PRICE_MATCHING_MELI_ALL', status: 'started', price: 90, original_price: 100, meli_percentage: 10, seller_percentage: 0 }]
  if (i % 5 === 0) return [{ id: 'PD-' + i, type: 'PRICE_DISCOUNT', status: 'started', price: 95, original_price: 100 }]
  if (i % 7 === 0) return [{ id: 'P-MLB1', type: 'DEAL', status: 'candidate', price: 0, original_price: 100, name: 'Natal', min_discounted_price: 70, max_discounted_price: 95 }]
  if (i % 13 === 0) return [{ id: 'PD-old-' + i, type: 'PRICE_DISCOUNT', status: 'finished', price: 90, original_price: 100 }]
  return []
}
const chamadasML = [], postsML = []
let falharPost = {}, aplicadoNoML = new Set()
const conflitoNaConsulta = new Set(), quedaNaConsulta = new Set()
registro.axiosGet = async (url, op) => {
  const auth = op && op.headers && op.headers.Authorization
  chamadasML.push({ url, auth })
  const contaA = auth === 'Bearer ' + SEGREDO_A
  if (!contaA && auth !== 'Bearer ' + SEGREDO_B) throw Object.assign(new Error('401'), { response: { status: 401, data: { message: 'invalid token' } } })
  const u = new URL(url)
  if (/\/users\/\d+\/items\/search$/.test(u.pathname)) {
    if (!contaA) return { data: { results: ['MLB9000001'], scroll_id: null } } // conta B: 1 anúncio
    const pg = Number(u.searchParams.get('scroll_id') || 0)
    const res = Array.from({ length: Math.max(0, Math.min(100, N - pg * 100)) }, (_, k) => id(pg * 100 + k + 1))
    return { data: { results: res, scroll_id: res.length ? String(pg + 1) : null } }
  }
  if (u.pathname === '/items/bulk') {
    return { data: u.searchParams.get('ids').split(',').map((it) => {
      if (it === 'MLB9000001') return { id: it, status_code: 200, body: { id: it, title: 'Anúncio da OUTRA empresa', price: 100, status: 'active', category_id: 'MLB1', listing_type_id: 'gold_special', available_quantity: 1, shipping: { free_shipping: false }, attributes: [] } }
      const i = iDe(it)
      return { id: it, status_code: 200, body: { id: it, title: `Telinha ralo modelo ${String(i).padStart(4, '0')}`, price: preco(i), status: i % 17 === 0 ? 'paused' : 'active', category_id: i % 2 ? 'MLB5672' : 'MLB1499',
        listing_type_id: 'gold_special', available_quantity: i % 50, shipping: { free_shipping: i % 2 === 1 }, attributes: [{ id: 'SELLER_SKU', value_name: `SKU-${i}` }, { id: 'BRAND', value_name: i % 3 ? 'UNIPRIME' : 'GENERICA' }] } }
    }) }
  }
  const mPromo = u.pathname.match(/^\/seller-promotions\/items\/(MLB\d+)$/)
  if (mPromo) {
    if (mPromo[1] === 'MLB9000001') return { data: [] }
    if (conflitoNaConsulta.has(mPromo[1])) throw Object.assign(new Error('409'), { response: { status: 409, data: { message: 'conflict' } } })
    if (quedaNaConsulta.has(mPromo[1])) throw Object.assign(new Error('503'), { response: { status: 503, data: { message: 'unavailable' } } })
    const i = iDe(mPromo[1])
    const lista = promocoesML(i)
    if (aplicadoNoML.has(mPromo[1])) lista.push({ id: 'PD-novo', type: 'PRICE_DISCOUNT', status: 'started', price: aplicadoNoML.preco[mPromo[1]], original_price: preco(i) })
    return { data: lista }
  }
  if (/^\/seller-promotions\/users\/\d+$/.test(u.pathname)) return { data: { results: [{ id: 'P-MLB1', type: 'DEAL', status: 'started', name: 'Natal', start_date: '2026-12-16T00:00:00Z', finish_date: '2026-12-26T00:00:00Z', deadline_date: '2026-12-20T00:00:00Z' }] } }
  if (u.pathname === '/sites/MLB/listing_prices') {
    const p = Number(u.searchParams.get('price'))
    return { data: [{ listing_type_id: u.searchParams.get('listing_type_id'), sale_fee_amount: 0, sale_fee_details: { percentage_fee: 12, fixed_fee: p < 79 ? 6.5 : 0, financing_add_on_fee: 0 } }] }
  }
  if (/^\/users\/\d+\/shipping_options\/free$/.test(u.pathname)) return { data: { coverage: { all_country: { list_cost: 20, currency_id: 'BRL' } } } }
  throw Object.assign(new Error('rota ML não simulada: ' + u.pathname), { response: { status: 404, data: { message: 'not found' } } })
}
aplicadoNoML.preco = {}
const putsML = []
registro.axiosPut = async (url) => { putsML.push(url); throw new Error('PUT bloqueado no teste') }
registro.axiosPost = async (url, corpo, op) => {
  if (!/seller-promotions\/items/.test(url)) return Promise.reject(new Error('rede bloqueada no teste'))
  const item = url.match(/items\/(MLB\d+)/)[1]
  postsML.push({ item, corpo, auth: op && op.headers && op.headers.Authorization })
  const f = falharPost[item]
  if (f === 'incerto') { delete falharPost[item]; aplicadoNoML.add(item); aplicadoNoML.preco[item] = corpo.deal_price; throw Object.assign(new Error('502'), { response: { status: 502, data: { message: 'bad gateway' } } }) }
  if (f === 'credibilidade') throw Object.assign(new Error('400'), { response: { status: 400, data: { key: 'error_credibility_price', message: 'The price is not credible.' } } })
  aplicadoNoML.add(item); aplicadoNoML.preco[item] = corpo.deal_price
  return { data: { price: corpo.deal_price, original_price: preco(iDe(item)) } }
}

const usuario = (uid, empresa, role, extra = {}) => ({ id: uid, empresa_id: empresa, role, active: true, is_vendedor_externo: false, name: 'U ' + uid.slice(-2), auth_id: 'auth-' + uid, email: `${uid.slice(-2)}${empresa.slice(1, 2)}@x.com`, ...extra })
function banco() {
  const links = [], prods = []
  for (let i = 1; i <= 40; i++) { // custos cadastrados para os anúncios 1..40 (o resto fica "sem custo" → indisponível)
    links.push({ empresa_id: EA, sku: `SKU-${i}`, account_nickname: 'TARCISIO', ml_item_id: id(i) })
    prods.push({ id: 'p' + i, empresa_id: EA, sku: `SKU-${i}`, name: 'Telinha ' + i, custo_produto: i === 9 ? 85 : 30, custo_embalagem: 2, custo_saquinho: 0.5, custo_frete: 0, custo_outros: 1 })
  }
  links.push({ empresa_id: EB, sku: `SKU-1`, account_nickname: 'OUTRA', ml_item_id: 'MLB9000001' })
  prods.push({ id: 'pb', empresa_id: EB, sku: 'SKU-1', custo_produto: 1 })
  registro.db = {
    empresas: [{ id: EA, nome_empresa: 'Tarcisio', status: 'ativo' }, { id: EB, nome_empresa: 'Outra', status: 'ativo' }],
    users: [usuario(U.admA, EA, 'admin'), usuario(U.funA, EA, 'employee'), usuario(U.vendA, EA, 'vendedor', { is_vendedor_externo: true }), usuario(U.admB, EB, 'admin')],
    ml_accounts: [{ id: CONTA_A, empresa_id: EA, nickname: 'TARCISIO', ml_user_id: '111', platform: 'mercadolivre', active: true, access_token: SEGREDO_A, refresh_token: SEGREDO_A },
      { id: SHOPEE_A, empresa_id: EA, nickname: 'LOJA SHOPEE', ml_user_id: '555', platform: 'shopee', active: true, access_token: SEGREDO_A, refresh_token: SEGREDO_A },
      { id: CONTA_B, empresa_id: EB, nickname: 'OUTRA', ml_user_id: '222', platform: 'mercadolivre', active: true, access_token: SEGREDO_B, refresh_token: SEGREDO_B }],
    product_ml_links: links, products: prods, config_financeiro: [{ empresa_id: EA, imposto_global: 6 }],
    comandos: [], comandos_itens: [], comandos_eventos: [], comandos_config: [], comandos_empresa: [], permissoes_usuario: [], comandos_aprovacoes: [], aprovacao_pins: [], alertas: [],
    promocoes_anuncios: [], promocoes_sincronizacoes: [], promocoes_rascunhos: [], promocoes_selecao: [], promocoes_lotes: [], promocoes_lote_itens: []
  }
  registro.auth.tokens = {}; registro.auth.emails = {}
  for (const x of registro.db.users) { registro.auth.tokens['tok-' + x.id] = x.auth_id; registro.auth.emails[x.auth_id] = x.email }
}
banco()
const app = require('../server')
after(() => setTimeout(() => process.exit(0), 50))

const respostas = []
async function api(quem, metodo, caminho, body) {
  const r = await chamar(app, metodo, caminho, { headers: quem ? { authorization: 'Bearer tok-' + quem } : {}, body })
  respostas.push(r.texto)
  let j = null; try { j = JSON.parse(r.texto) } catch (e) { /* html */ }
  return { status: r.status, j, texto: r.texto }
}
const P = (c) => `/api/promocoes/contas/${c}`
const esperarAte = async (fn, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 25)) } }
const sel = (cid) => registro.db.promocoes_selecao.filter((s) => s.conta_id === cid)

const ITENS = [1, 2, 6, 8, 11] // aprovados com 10% (o 2 vai ser recusado pelo ML: "preço não crível")
const rotasPromo = () => app._router.stack.map((c) => c.handle).find((h) => h && h.ml && h.servico)
const cmd = (cid) => registro.db.comandos.find((c) => c.id === cid)
const custo = (n, v) => { registro.db.products.find((p) => p.sku === `SKU-${n}`).custo_produto = v }
async function preparar(itens = ITENS, quem = U.admA) {
  await api(quem, 'POST', P(CONTA_A) + '/selecao', { acao: 'limpar' })
  await api(quem, 'POST', P(CONTA_A) + '/selecao', { acao: 'adicionar', ids: itens.map(id) })
  const r = await api(quem, 'POST', P(CONTA_A) + '/lotes'); assert.equal(r.status, 202, r.texto)
  const lote = r.j.lote.id
  const s = await esperarAte(async () => { const x = await api(quem, 'GET', `/api/promocoes/lotes/${lote}`); return x.j.lote.estado !== 'preparando' ? x.j : null })
  return { lote, situacao: s }
}
async function confirmar(lote, extra = {}, quem = U.admA) {
  const s = await api(quem, 'GET', `/api/promocoes/lotes/${lote}`)
  return api(quem, 'POST', `/api/promocoes/lotes/${lote}/confirmar`, { confirmar: true, itens_hash: s.j.lote.itens_hash, aceito_prejuizo: false, ...extra })
}
const fimDoPedido = (cid, ms = 30000) => esperarAte(async () => { const c = cmd(cid); return c && !['executando', 'aprovado', 'previa_pronta'].includes(c.estado) ? c : null }, ms)

test('R0 — preparação: anúncios e desconto. NENHUM PIN e NENHUMA permissão cadastrada para pedir/confirmar', async () => {
  const s = await api(U.admA, 'POST', P(CONTA_A) + '/sincronizar'); assert.equal(s.status, 202)
  await esperarAte(async () => { const r = await api(U.admA, 'GET', P(CONTA_A) + '/sincronizacao'); return r.j.sincronizacao && r.j.sincronizacao.estado === 'concluida' }, 60000)
  await api(U.admA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 10 })
  assert.equal(registro.db.aprovacao_pins.length, 0); assert.equal(registro.db.permissoes_usuario.filter((p) => /^promocoes\./.test(p.permissao)).length, 0)
})

test('R1 — modo padrão SIMULAÇÃO: confirmar não envia nada; a tela avisa', async () => {
  const antes = postsML.length
  const { lote } = await preparar()
  assert.equal((await api(U.admA, 'GET', '/api/promocoes/execucao')).j.execucao, 'simulacao')
  const r = await confirmar(lote)
  assert.equal(r.status, 200, r.texto); assert.equal(r.j.comando.estado, 'simulado')
  assert.equal((await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)).j.lote.estado, 'simulado')
  assert.equal(postsML.length, antes, 'nada enviado')
  // o admin ganhou a permissão de ATIVAR sozinho (sem PIN); 'promocoes.aprovar' não existe mais
  assert.ok(registro.db.permissoes_usuario.some((p) => p.usuario_id === U.admA && p.permissao === 'promocoes.ativar' && p.permitido === true))
  const perms = await api(U.admA, 'GET', '/api/comandos/permissoes')
  assert.ok(!perms.j.permissoes.includes('promocoes.aprovar'), 'a permissão de aprovar promoções deixou de existir')
})

test('R2 — modo "ativo" (configuração única do admin na Central): só para "Ativar promoções"', async () => {
  await api(U.admA, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: PIN_ADM }) // PIN só do ADMIN, para mudar a CONFIGURAÇÃO (uma vez)
  const fun = await api(U.funA, 'PUT', '/api/comandos/config', { acao: 'promocoes.ativar', modo: 'ativo', pin: PIN_FUN }); assert.equal(fun.status, 403)
  const outra = await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'estoque.ajustar', modo: 'ativo', pin: PIN_ADM }); assert.equal(outra.status, 400)
  const ok = await api(U.admA, 'PUT', '/api/comandos/config', { acao: 'promocoes.ativar', modo: 'ativo', pin: PIN_ADM }); assert.equal(ok.status, 200, ok.texto)
  assert.equal((await api(U.admA, 'GET', '/api/promocoes/execucao')).j.execucao, 'real')
})

test('R3 — FLUXO NORMAL real: preparar → confirmar (um clique, sem PIN, sem 2ª pessoa) → envia cada anúncio UMA vez → PARCIAL (1 recusado pelo ML)', async () => {
  const antes = postsML.length
  falharPost = { [id(2)]: 'credibilidade' }
  const { lote } = await preparar()
  const r = await confirmar(lote)
  assert.equal(r.status, 202, r.texto); assert.equal(r.j.comando.estado, 'executando')
  const fim = await fimDoPedido(r.j.comando.id)
  assert.equal(fim.estado, 'parcial'); assert.equal(fim.resumo_resultado.ativados, 4); assert.equal(fim.resumo_resultado.rejeitados, 1)
  assert.equal(fim.usuario_id, U.admA, 'auditoria: quem confirmou'); assert.equal(fim.exige_aprovacao, false); assert.ok(!fim.aprovado_por, 'ninguém aprovou')
  const enviados = postsML.slice(antes)
  assert.deepEqual(enviados.map((p) => p.item).sort(), ITENS.map(id).sort(), 'cada anúncio enviado uma vez')
  const L = registro.db.promocoes_lotes.find((l) => l.id === lote)
  for (const p of enviados) { assert.equal(p.corpo.promotion_type, 'PRICE_DISCOUNT'); assert.equal(p.corpo.deal_price, 90); assert.equal(p.corpo.start_date, `${L.inicio}T00:00:00`); assert.equal(p.corpo.finish_date, `${L.fim}T23:59:59`); assert.equal(p.auth, 'Bearer ' + SEGREDO_A) }
  const s = await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)
  assert.equal(s.j.lote.estado, 'parcial'); assert.equal(s.j.contagem.ativado, 4); assert.equal(s.j.contagem.rejeitado, 1)
  assert.deepEqual(registro.db.promocoes_lote_itens.find((x) => x.lote_id === lote && x.item_id === id(1)).resposta, { price: 90, original_price: 100 }, 'auditoria: resultado de cada anúncio')
  const ev = registro.db.comandos_eventos.filter((e) => e.comando_id === r.j.comando.id).map((e) => e.tipo)
  assert.deepEqual(ev, ['criado', 'validado', 'previa', 'execucao_iniciada', 'parcial'])
  assert.equal(registro.db.comandos_aprovacoes.length, 0, 'nenhuma aprovação'); assert.equal(putsML.length, 0, 'preço-base nunca alterado')
  falharPost = {}
})

test('R4 — ALERTA DE PREJUÍZO: mostra valores e motivo; sem confirmar o prejuízo NADA é enviado; confirmado → envia', async () => {
  falharPost = {}; aplicadoNoML.clear(); aplicadoNoML.preco = {}
  custo(8, 74.8); custo(12, 74.8) // R$ 90 − 10,80 − 5,40 − 74,80 − 3,50 = −4,50 (5% do preço: dentro do limite de 10%)
  const antes = postsML.length
  const { lote, situacao } = await preparar([1, 8, 12])
  assert.equal(situacao.lote.estado, 'pronto'); assert.equal(situacao.lote.totais.prejuizo_autorizado, 2); assert.equal(situacao.lote.totais.prejuizo_total, 9)
  const a = await confirmar(lote)
  assert.equal(a.status, 409); assert.equal(a.j.pede_confirmacao_prejuizo, true); assert.equal(a.j.prejuizo.total, 9); assert.equal(a.j.prejuizo.quantidade, 2)
  assert.deepEqual(a.j.prejuizo.itens.map((i) => [i.anuncio, i.lucro, i.custo, i.preco_promocional]), [[id(8), -4.5, 74.8, 90], [id(12), -4.5, 74.8, 90]])
  assert.match(a.j.prejuizo.itens[0].motivo, /não cobre custo, taxas, frete e impostos/)
  assert.equal(postsML.length, antes); assert.equal(registro.db.comandos.filter((c) => c.parametros && c.parametros.lote_id === lote).length, 0, 'nada registrado nem enviado')
  const ok = await confirmar(lote, { aceito_prejuizo: true })
  assert.equal(ok.status, 202, ok.texto)
  const fim = await fimDoPedido(ok.j.comando.id)
  assert.equal(fim.estado, 'concluido'); assert.equal(fim.resumo_resultado.ativados, 3)
  assert.deepEqual(fim.parametros, { lote_id: lote, itens_hash: fim.previa.lote.itens_hash, aceito_prejuizo: 'sim' }, 'auditoria: prejuízo aceito por quem confirmou')
  assert.equal(fim.previa.confirmacao.prejuizo_total, 9)
  assert.deepEqual(postsML.slice(antes).map((p) => p.item).sort(), [1, 8, 12].map(id).sort())
  custo(8, 30); custo(12, 30)
})

test('R5 — BLOQUEIO pelo limite: acima do limite POR ANÚNCIO fica fora sempre; acima do limite DO LOTE a confirmação é recusada (mesmo aceitando o prejuízo)', async () => {
  aplicadoNoML.clear(); aplicadoNoML.preco = {}
  const antes = postsML.length
  // por anúncio: prejuízo de R$ 19,70 (21,9% do preço) > limite de 10%
  custo(8, 90)
  const p1 = await preparar([8])
  assert.equal(p1.situacao.lote.estado, 'sem_itens'); assert.equal(p1.situacao.lote.totais.fora_limite, 1)
  assert.match(registro.db.promocoes_lote_itens.find((x) => x.lote_id === p1.lote && x.item_id === id(8)).motivo, /acima do limite máximo de 10% por anúncio/)
  const c1 = await api(U.admA, 'POST', `/api/promocoes/lotes/${p1.lote}/confirmar`, { confirmar: true, itens_hash: p1.situacao.lote.itens_hash, aceito_prejuizo: true })
  assert.equal(c1.status, 409, 'lote sem itens não confirma')
  // no lote: dois anúncios de −R$ 4,50 (cada um dentro do limite) somam R$ 9,00 > limite do lote de R$ 5,00
  custo(8, 74.8); custo(12, 74.8)
  process.env.PROMOCOES_PREJUIZO_MAX_LOTE = '5'
  try {
    const p2 = await preparar([1, 8, 12])
    assert.match(p2.situacao.lote.totais.bloqueio_lote, /prejuízo somado do lote \(R\$ 9,00\) passa do limite máximo de R\$ 5,00/)
    const c2 = await confirmar(p2.lote, { aceito_prejuizo: true })
    assert.equal(c2.status, 409); assert.equal(c2.j.bloqueado, true); assert.match(c2.j.error, /passa do limite máximo de R\$ 5,00/)
    assert.equal(registro.db.comandos.filter((c) => c.parametros && c.parametros.lote_id === p2.lote).length, 0)
    assert.equal(postsML.length, antes, 'nada enviado')
    // defesa em profundidade: mesmo com o pedido forjado, a prévia da Central recusa pelo limite do lote
    const { ACOES } = require('../src/comandos/catalogo'); const { createClient } = require('@supabase/supabase-js')
    const L = registro.db.promocoes_lotes.find((l) => l.id === p2.lote)
    await assert.rejects(ACOES['promocoes.ativar'].previa({ sb: createClient(), empresaId: EA, parametros: { lote_id: L.id, itens_hash: L.itens_hash, aceito_prejuizo: 'sim' } }), /passa do limite máximo de R\$ 5,00/)
    await api(U.admA, 'POST', `/api/promocoes/lotes/${p2.lote}/cancelar`)
  } finally { process.env.PROMOCOES_PREJUIZO_MAX_LOTE = '200'; custo(8, 30); custo(12, 30) }
})

test('R6 — NADA é enviado sem confirmação explícita: lote pronto parado, corpo sem "confirmar", impressão digital errada', async () => {
  const antes = postsML.length, cmdAntes = registro.db.comandos.length
  const { lote } = await preparar()
  await new Promise((r) => setTimeout(r, 300))
  assert.equal((await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)).j.lote.estado, 'pronto', 'fica esperando a confirmação')
  assert.equal((await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/confirmar`, {})).status, 400)
  assert.equal((await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/confirmar`, { confirmar: 'sim', itens_hash: 'x' })).status, 400)
  assert.equal((await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/confirmar`, { confirmar: true, itens_hash: 'e'.repeat(64) })).status, 409)
  assert.equal((await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/enviar`)).status, 410)
  // lote adulterado entre a tela e o clique: a impressão digital não bate → nada vai
  const s = await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)
  registro.db.promocoes_lote_itens.find((x) => x.lote_id === lote && x.estado === 'incluido').preco_promocional = 50
  const adulterado = await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/confirmar`, { confirmar: true, itens_hash: s.j.lote.itens_hash })
  assert.equal(adulterado.status, 409); assert.match(adulterado.j.error, /O lote mudou/)
  assert.equal(postsML.length, antes); assert.equal(registro.db.comandos.length, cmdAntes, 'nenhum pedido criado')
  await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/cancelar`)
})

test('R7 — FUNCIONÁRIO com a permissão de ativar confirma sozinho (sem PIN e sem aprovador)', async () => {
  aplicadoNoML.clear(); aplicadoNoML.preco = {}
  const g = await api(U.admA, 'PUT', '/api/comandos/permissoes', { usuario_id: U.funA, permissao: 'promocoes.ativar', permitido: true, pin: PIN_ADM })
  assert.equal(g.status, 200)
  await api(U.funA, 'PUT', P(CONTA_A) + '/rascunho', { desconto_geral: 10 }) // o rascunho é de cada usuário
  const { lote } = await preparar([1, 6], U.funA)
  const r = await confirmar(lote, {}, U.funA)
  assert.equal(r.status, 202, r.texto)
  const fim = await fimDoPedido(r.j.comando.id); assert.equal(fim.estado, 'concluido'); assert.equal(fim.usuario_id, U.funA)
  assert.ok(!registro.db.aprovacao_pins.some((p) => p.usuario_id === U.funA), 'o funcionário nunca cadastrou PIN')
})

test('R8 — PAUSAR no meio do envio: para antes do próximo anúncio, o resto fica pendente; RETOMAR termina sem duplicar', async () => {
  aplicadoNoML.clear(); aplicadoNoML.preco = {}
  const original = registro.axiosPost
  let soltar; const portao = new Promise((r) => { soltar = r })
  registro.axiosPost = async (...a) => { await portao; return original(...a) }
  const antes = postsML.length
  try {
    const { lote } = await preparar([1, 2, 6, 8, 11, 12])
    const r = await confirmar(lote); assert.equal(r.status, 202)
    await esperarAte(async () => registro.db.promocoes_lote_itens.some((x) => x.lote_id === lote && x.estado === 'enviando'))
    const pz = await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/pausar`); assert.equal(pz.status, 200, JSON.stringify(pz.j))
    await new Promise((res) => setTimeout(res, 1700)) // a pausa vale a partir da próxima conferência (até 1,5 s)
    soltar()
    await esperarAte(async () => !registro.db.promocoes_lote_itens.some((x) => x.lote_id === lote && x.estado === 'enviando'))
    await new Promise((res) => setTimeout(res, 200))
    const emPausa = await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)
    assert.equal(emPausa.j.lote.estado, 'executando'); assert.equal(emPausa.j.lote.pausado, true)
    const pend = emPausa.j.contagem.pendente; assert.ok(pend > 0, 'o que faltava ficou pendente')
    assert.equal(postsML.length - antes, 6 - pend, 'só os que já estavam a caminho foram enviados')
    assert.equal(cmd(r.j.comando.id).estado, 'executando')
    assert.deepEqual(await rotasPromo().servico.lotesEmExecucao(), [], 'pausado não é retomado sozinho')
    const rt = await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/retomar`); assert.equal(rt.status, 202)
    const fim = await fimDoPedido(r.j.comando.id); assert.equal(fim.estado, 'concluido'); assert.equal(fim.resumo_resultado.ativados, 6)
    const enviados = postsML.slice(antes).map((p) => p.item); assert.equal(enviados.length, 6); assert.equal(new Set(enviados).size, 6, 'nenhum envio duplicado')
    assert.ok(registro.db.promocoes_lotes.find((l) => l.id === lote).totais.pausa_anterior, 'auditoria da pausa e da retomada')
  } finally { registro.axiosPost = original }
})

test('R9 — servidor SEM permissão de execução real: modo ativo, confirmação aceita mas nada é enviado (pedido encerrado)', async () => {
  const sv = rotasPromo().servicos.promocoes, original = sv.execucaoRealLigada
  sv.execucaoRealLigada = () => false
  try {
    // anúncio 1 sem desconto próprio de testes anteriores (com um desconto próprio ATIVO ele fica inelegível — regra de 17/12/2026)
    aplicadoNoML.clear(); aplicadoNoML.preco = {}
    const antes = postsML.length
    const { lote } = await preparar([1])
    const r = await confirmar(lote)
    assert.equal(r.status, 409); assert.equal(r.j.comando.estado, 'cancelado'); assert.match(r.j.comando.erro, /Execução real não está liberada/)
    assert.equal(postsML.length, antes)
    assert.equal((await api(U.admA, 'GET', `/api/promocoes/lotes/${lote}`)).j.lote.estado, 'cancelado')
  } finally { sv.execucaoRealLigada = original }
})

test('R10 — retomada depois de queda do servidor: não reenvia o que já está no ML', async () => {
  falharPost = {}; aplicadoNoML.clear(); aplicadoNoML.preco = {}
  const antes = postsML.length
  const { lote } = await preparar([1, 6, 11])
  const L = registro.db.promocoes_lotes.find((l) => l.id === lote)
  // simula a queda: pedido já 'executando', lote 'executando', um anúncio "enviando" cujo desconto JÁ foi aplicado no ML
  const c = { id: crypto.randomUUID(), empresa_id: EA, usuario_id: U.admA, origem: 'navegador', acao: 'promocoes.ativar', parametros: { lote_id: lote, itens_hash: L.itens_hash, aceito_prejuizo: 'nao' },
    estado: 'executando', risco: 'marketplace', exige_aprovacao: false, chave_idempotencia: 'promocoes-lote-' + lote, criado_em: new Date().toISOString() }
  registro.db.comandos.push(c); L.estado = 'executando'; L.comando_id = c.id
  const itens = registro.db.promocoes_lote_itens.filter((x) => x.lote_id === lote && x.estado === 'incluido')
  itens.forEach((x) => { x.estado = 'pendente' }); itens[0].estado = 'enviando'; aplicadoNoML.add(itens[0].item_id); aplicadoNoML.preco[itens[0].item_id] = Number(itens[0].preco_promocional)
  const r = await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/retomar`); assert.equal(r.status, 202, r.texto)
  const fim = await fimDoPedido(c.id); assert.equal(fim.estado, 'concluido')
  const enviados = postsML.slice(antes).map((p) => p.item)
  assert.ok(!enviados.includes(itens[0].item_id)); assert.equal(enviados.length, 2)
})

test('V7-A — anúncio com 409 do ML na conferência SAI do lote; os outros seguem e são enviados (antes travava o lote inteiro)', async () => {
  falharPost = {}; aplicadoNoML.clear(); aplicadoNoML.preco = {}
  const antes = postsML.length
  const { lote } = await preparar([1, 6, 11])
  conflitoNaConsulta.add(id(6))
  try {
    const r = await confirmar(lote)
    assert.equal(r.status, 202, r.texto); assert.deepEqual(r.j.excluidos.map((x) => x.item_id), [id(6)])
    const fim = await fimDoPedido(r.j.comando.id); assert.equal(fim.estado, 'concluido')
    const enviados = postsML.slice(antes).map((p) => p.item).sort()
    assert.deepEqual(enviados, [id(1), id(11)].sort(), 'o anúncio com 409 não foi enviado; os outros sim')
    const x = registro.db.promocoes_lote_itens.find((i) => i.lote_id === lote && i.item_id === id(6))
    assert.equal(x.estado, 'fora_dados'); assert.match(x.motivo, /respondeu 409/)
  } finally { conflitoNaConsulta.clear() }
})

test('V7-B — falha GERAL do ML (5xx) na conferência continua sem enviar nada e sem cancelar o lote', async () => {
  falharPost = {}; aplicadoNoML.clear(); aplicadoNoML.preco = {}
  const antes = postsML.length
  const { lote } = await preparar([1, 6, 11])
  quedaNaConsulta.add(id(6))
  try {
    const r = await confirmar(lote)
    assert.equal(r.status, 503, r.texto); assert.equal(postsML.length, antes, 'nada enviado')
    assert.equal(registro.db.promocoes_lotes.find((l) => l.id === lote).estado, 'pronto')
    assert.equal(registro.db.promocoes_lote_itens.filter((i) => i.lote_id === lote && i.estado === 'incluido').length, 3, 'ninguém saiu do lote')
  } finally { quedaNaConsulta.clear(); await api(U.admA, 'POST', `/api/promocoes/lotes/${lote}/cancelar`) }
})

test('V7-C — recusa do ML por credibilidade vira mensagem clara no anúncio', async () => {
  falharPost = { [id(1)]: 'credibilidade' }; aplicadoNoML.clear(); aplicadoNoML.preco = {}
  const { lote } = await preparar([1, 11])
  const r = await confirmar(lote); assert.equal(r.status, 202, r.texto)
  await fimDoPedido(r.j.comando.id)
  const x = registro.db.promocoes_lote_itens.find((i) => i.lote_id === lote && i.item_id === id(1))
  assert.equal(x.estado, 'rejeitado'); assert.match(x.erro, /pede um desconto MAIOR/); assert.match(x.erro, /\[ML: /)
  falharPost = {}
})

test('R11 — página: entrada direta pelo ERP; sem "digite ASSUMO O PREJUIZO"; envio só pelo botão Confirmar', async () => {
  const r = await chamar(app, 'GET', '/promocoes', {})
  assert.equal(r.status, 200)
  assert.match(r.texto, /var ORIGENS_ERP=\["https:\/\/sistema\.tmp10\.com\.br","https:\/\/roaring-pixie-c02520\.netlify\.app"\]/)
  assert.match(r.texto, /e\.source!==window\.opener/)
  assert.ok(!/ASSUMO O PREJUIZO/.test(r.texto), 'sem frase digitada')
  assert.ok(!/\/enviar'/.test(r.texto), 'a tela não chama mais o envio automático')
  assert.match(r.texto, /\/confirmar',\{confirmar:true,itens_hash:l\.itens_hash,aceito_prejuizo:/)
  assert.match(r.texto, /Estou ciente do prejuízo/); assert.match(r.texto, /Pausar envio/)
})
