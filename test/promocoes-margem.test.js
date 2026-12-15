// CENTRAL DE PROMOÇÕES — proteção de MARGEM MÍNIMA e CUSTO CADASTRADO (testes obrigatórios 1 a 12).
// Servidor inteiro, banco em memória e Mercado Livre SIMULADO. Nada acessa produção.
// Números escolhidos para dar margens exatas: preço R$ 100, desconto 10% → R$ 90; comissão 10% (R$ 9), sem taxa fixa,
// sem frete, imposto 0% → repasse R$ 81. Custo 67,50 → lucro 13,50 = 15%; custo 75,06 → 5,94 = 6,6%; custo 72 → 9 = 10%.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { registro, envTeste, chamar } = require('./helpers')
const { calcularItem, avaliarBloqueio, recalcularComCustosAtuais } = require('../src/promocoes/calculo')

const EA = '0a000000-0000-4000-8000-00000000000a'
const ADM = 'a1000000-0000-4000-8000-000000000001', FUN = 'a1000000-0000-4000-8000-000000000002'
const CONTA = 'ca000000-0000-4000-8000-00000000000a'
const SEGREDO = 'APP_USR-TOKEN-CONTA-MARGEM-0123456789'
const SENHA = 'senha-de-login-forte-1', PIN_ADM = '482915', PIN_FUN = '730264'
const N = 150
const SEM_CUSTO = 'Bloqueado: custo do produto não cadastrado.'

envTeste({ COMANDOS_HABILITADO: '1', COMANDOS_EMPRESAS_PILOTO: EA, PROMOCOES_HABILITADO: '1', PROMOCOES_PAUSA_MS: '0', ESTOQUE_ENVIO_HABILITADO: '0' })
registro.idUuid = ['comandos', 'promocoes_lotes', 'promocoes_rascunhos', 'promocoes_sincronizacoes']
registro.unicos = { comandos: [['empresa_id', 'chave_idempotencia']], comandos_aprovacoes: [['comando_id']], comandos_itens: [['referencia']], aprovacao_pins: [['usuario_id']],
  promocoes_lote_itens: [['lote_id', 'item_id']], promocoes_rascunhos: [['empresa_id', 'conta_id', 'usuario_id']] }
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex')
registro.ganchos = {
  'comandos.update': (q) => { if (q.payload && 'previa' in q.payload) q.payload.previa_hash = q.payload.previa ? sha(JSON.stringify(q.payload.previa)) : null },
  'comandos.insert': (q) => { q.payload.criado_em = new Date().toISOString() }
}
const linhaPin = (a) => registro.db.aprovacao_pins.find((p) => p.usuario_id === a.p_usuario && p.empresa_id === a.p_empresa)
registro.rpc = {
  tmp10_cmd_pin_ler: (a) => { const l = linhaPin(a); return { data: l ? [{ pin_hash: l.pin_hash, bloqueado: false, bloqueado_ate: null, tentativas_falhas: l.tentativas_falhas || 0 }] : [], error: null } },
  tmp10_cmd_pin_falha: (a) => { const l = linhaPin(a); if (!l) return { data: null, error: { code: 'P0001', message: 'x' } }; l.tentativas_falhas = (l.tentativas_falhas || 0) + 1; return { data: [{ tentativas: l.tentativas_falhas, bloqueado: false, bloqueado_ate: null }], error: null } },
  tmp10_cmd_pin_sucesso: (a) => { const l = linhaPin(a); if (!l) return { data: false, error: null }; l.tentativas_falhas = 0; return { data: true, error: null } }
}

const id = (i) => `MLB${String(2000000 + i)}`
const iDe = (item) => Number(String(item).slice(3)) - 2000000
const precoML = {} // preço atual no "Mercado Livre" (muda no teste 9)
const statusML = {}, freteML = {}, promosML = {} // status, frete grátis (custo) e promoções no "ML" (mudam nos testes 9d–9h)
let falharDetalhes = false
const postsML = []
registro.axiosGet = async (url, op) => {
  if (!op || !op.headers || op.headers.Authorization !== 'Bearer ' + SEGREDO) throw Object.assign(new Error('401'), { response: { status: 401, data: {} } })
  const u = new URL(url)
  if (/\/items\/search$/.test(u.pathname)) {
    const pg = Number(u.searchParams.get('scroll_id') || 0)
    const res = Array.from({ length: Math.max(0, Math.min(100, N - pg * 100)) }, (_, k) => id(pg * 100 + k + 1))
    return { data: { results: res, scroll_id: res.length ? String(pg + 1) : null } }
  }
  if (u.pathname === '/items/bulk') {
    if (falharDetalhes) throw Object.assign(new Error('503'), { response: { status: 503, data: { message: 'indisponível' } } })
    return { data: u.searchParams.get('ids').split(',').map((it) => ({ id: it, status_code: 200, body: { id: it, title: `Produto ${String(iDe(it)).padStart(4, '0')}`,
      price: precoML[it] || 100, status: statusML[it] || 'active', category_id: 'MLB1', listing_type_id: 'gold_special', available_quantity: 10, shipping: { free_shipping: freteML[it] !== undefined }, attributes: [{ id: 'SELLER_SKU', value_name: `S-${iDe(it)}` }] } })) }
  }
  if (/^\/seller-promotions\/items\//.test(u.pathname)) return { data: promosML[u.pathname.split('/').pop()] || [] }
  if (/\/shipping_options\/free$/.test(u.pathname)) return { data: { coverage: { all_country: { list_cost: freteML[u.searchParams.get('item_id')] } } } }
  if (u.pathname === '/sites/MLB/listing_prices') return { data: [{ listing_type_id: 'gold_special', sale_fee_details: { percentage_fee: 10, fixed_fee: 0, financing_add_on_fee: 0 } }] }
  throw Object.assign(new Error('não simulado ' + u.pathname), { response: { status: 404, data: {} } })
}
registro.axiosPost = async (url, corpo) => { postsML.push({ url, corpo }); return { data: { price: corpo.deal_price } } }

function custoDe(i) {
  if (i === 1) return 67.5; if (i === 2) return 75.06; if (i === 3) return 72; if (i === 4) return 0; if (i === 6) return null; if (i === 7) return 85
  return i % 10 === 0 ? 75.06 : 67.5
}
const usuario = (uid, role) => ({ id: uid, empresa_id: EA, role, active: true, is_vendedor_externo: false, name: 'U' + uid.slice(-1), auth_id: 'auth-' + uid, email: uid.slice(-2) + '@m.com' })
const links = [], prods = []
for (let i = 1; i <= N; i++) {
  if (i === 5) continue // anúncio 5: sem produto vinculado
  links.push({ empresa_id: EA, sku: `S-${i}`, account_nickname: 'PILOTO', ml_item_id: id(i) })
  prods.push({ id: 'p' + i, empresa_id: EA, sku: `S-${i}`, custo_produto: custoDe(i), custo_embalagem: 0, custo_saquinho: 0, custo_frete: 0, custo_outros: 0 })
}
registro.db = {
  empresas: [{ id: EA, status: 'ativo' }], users: [usuario(ADM, 'admin'), usuario(FUN, 'employee')],
  ml_accounts: [{ id: CONTA, empresa_id: EA, nickname: 'PILOTO', ml_user_id: '333', platform: 'mercadolivre', active: true, access_token: SEGREDO, refresh_token: SEGREDO }],
  product_ml_links: links, products: prods, config_financeiro: [{ empresa_id: EA, imposto_global: 0 }],
  comandos: [], comandos_itens: [], comandos_eventos: [], comandos_config: [], comandos_empresa: [], permissoes_usuario: [], comandos_aprovacoes: [], aprovacao_pins: [], alertas: [],
  promocoes_anuncios: [], promocoes_sincronizacoes: [], promocoes_rascunhos: [], promocoes_selecao: [], promocoes_lotes: [], promocoes_lote_itens: []
}
registro.auth.tokens = {}; registro.auth.emails = {}
for (const x of registro.db.users) { registro.auth.tokens['tok-' + x.id] = x.auth_id; registro.auth.emails[x.auth_id] = x.email }
const app = require('../server')
after(() => setTimeout(() => process.exit(0), 50))

async function api(quem, metodo, caminho, body) {
  const r = await chamar(app, metodo, caminho, { headers: { authorization: 'Bearer tok-' + quem }, body })
  let j = null; try { j = JSON.parse(r.texto) } catch (e) { /* */ }
  return { status: r.status, j }
}
const P = `/api/promocoes/contas/${CONTA}`
const esperarAte = async (fn, ms = 30000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 20)) } }
const itensDoLote = (lote) => Object.fromEntries(registro.db.promocoes_lote_itens.filter((x) => x.lote_id === lote).map((x) => [x.item_id, x]))
async function preparar() {
  const r = await api(ADM, 'POST', P + '/lotes')
  assert.equal(r.status, 202, JSON.stringify(r.j))
  const fim = await esperarAte(async () => { const s = await api(ADM, 'GET', `/api/promocoes/lotes/${r.j.lote.id}`); return s.j.lote.estado !== 'preparando' ? s.j : null })
  return fim
}
async function limparLoteAberto() {
  for (const l of registro.db.promocoes_lotes) if (['pronto', 'sem_itens', 'preparando', 'aguardando_aprovacao', 'executando'].includes(l.estado)) l.estado = 'cancelado'
}
async function selecionarSo(ids) {
  await api(ADM, 'POST', P + '/selecao', { acao: 'limpar' })
  return api(ADM, 'POST', P + '/selecao', { acao: 'adicionar', ids })
}

// ═════════ regra única (unidade) ═════════
const calc = (custo, min) => calcularItem({ precoOriginal: 100, descontoPct: 10, produto: custo === undefined ? null : { custo_produto: custo }, impostoPct: 0, tarifa: { percentual: 10, fixa: 0 }, frete: { valor: 0 }, margemMinimaPct: min })
test('1 — margem 15% com mínima 10%: APROVADO', () => {
  const k = calc(67.5, 10); assert.equal(k.margem_pct, 15); assert.deepEqual(avaliarBloqueio(k, { margemMinimaPct: 10 }), { aprovado: true, bloqueio: null, motivo: null })
})
test('2 — margem 6,6% com mínima 10%: BLOQUEADO, com o motivo', () => {
  const k = calc(75.06, 10); assert.equal(k.margem_pct, 6.6)
  const av = avaliarBloqueio(k, { margemMinimaPct: 10 }); assert.equal(av.aprovado, false); assert.equal(av.bloqueio, 'margem_minima')
  assert.equal(av.motivo, 'Bloqueado: margem de 6,6% abaixo da mínima de 10%.')
})
test('3 — margem EXATAMENTE 10% com mínima 10%: APROVADO (regra: margem ≥ mínima)', () => {
  const k = calc(72, 10); assert.equal(k.margem_pct, 10); assert.equal(avaliarBloqueio(k, { margemMinimaPct: 10 }).aprovado, true)
})
test('4 — sem custo (zero, vazio, negativo ou sem produto vinculado): BLOQUEADO "custo do produto não cadastrado"; nunca estimado', () => {
  for (const custo of [0, null, -5, '', undefined]) {
    const k = calc(custo, 10)
    assert.equal(k.lucro, null, 'sem lucro inventado'); assert.equal(k.custo_produto, null)
    const av = avaliarBloqueio(k, { margemMinimaPct: 10 }); assert.equal(av.bloqueio, 'sem_custo')
    assert.ok(av.motivo.startsWith(SEM_CUSTO), av.motivo)
  }
  assert.equal(avaliarBloqueio(calc(undefined, 10)).motivo, SEM_CUSTO + ' Anúncio sem produto vinculado no TMP10.')
})
test('autorização de prejuízo NÃO libera a margem mínima; sem mínima configurada, continua valendo como antes', () => {
  const k = calc(85, 10) // lucro −4, margem −4,44%
  assert.equal(avaliarBloqueio(k, { margemMinimaPct: 10, prejuizoAutorizado: true }).bloqueio, 'margem_minima')
  assert.equal(avaliarBloqueio(k, { margemMinimaPct: null, prejuizoAutorizado: false }).bloqueio, 'prejuizo')
  assert.equal(avaliarBloqueio(k, { margemMinimaPct: null, prejuizoAutorizado: true }).aprovado, true)
})
test('recalcular com custos atuais usa a MESMA fórmula (sem divergência tela × servidor)', () => {
  const k = calc(67.5, 10)
  assert.deepEqual(recalcularComCustosAtuais(k, { produto: { custo_produto: 67.5 }, impostoPct: 0, margemMinimaPct: 10 }).lucro, k.lucro)
  assert.equal(recalcularComCustosAtuais(k, { produto: { custo_produto: 80 }, impostoPct: 0, margemMinimaPct: 10 }).lucro, 1)
  assert.equal(recalcularComCustosAtuais(k, { produto: { custo_produto: 0 }, impostoPct: 0 }).custo_ausente, true)
})

// ═════════ servidor ═════════
test('preparação: sincroniza a conta, permissões e PIN pela Central (mecanismo existente), mínima 10% e desconto 10%', async () => {
  await api(ADM, 'POST', P + '/sincronizar')
  await esperarAte(async () => { const r = await api(ADM, 'GET', P + '/sincronizacao'); return r.j.sincronizacao && r.j.sincronizacao.estado === 'concluida' })
  assert.equal(registro.db.promocoes_anuncios.length, N)
  await api(ADM, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: PIN_ADM })
  await api(FUN, 'PUT', '/api/comandos/pin', { senha: SENHA, pin: PIN_FUN })
  for (const [quem, perm] of [[ADM, 'promocoes.ativar'], [FUN, 'promocoes.aprovar']]) assert.equal((await api(ADM, 'PUT', '/api/comandos/permissoes', { usuario_id: quem, permissao: perm, permitido: true, pin: PIN_ADM })).status, 200)
  const r = await api(ADM, 'PUT', P + '/rascunho', { desconto_geral: 10, margem_minima: 10 })
  assert.equal(r.j.rascunho.margem_minima, 10)
})

test('1–4 no SERVIDOR (cálculo da tela): aprovado/bloqueado e motivo vêm do servidor', async () => {
  await selecionarSo([1, 2, 3, 4, 5, 6, 7].map(id))
  const c = await api(ADM, 'POST', P + '/calcular', { item_ids: [1, 2, 3, 4, 5, 6, 7].map(id) })
  const m = Object.fromEntries(c.j.itens.map((i) => [iDe(i.item_id), i]))
  assert.equal(m[1].aprovado, true); assert.equal(m[1].calculo.margem_pct, 15)
  assert.equal(m[2].bloqueio, 'margem_minima'); assert.equal(m[2].motivo_bloqueio, 'Bloqueado: margem de 6,6% abaixo da mínima de 10%.')
  assert.equal(m[3].aprovado, true); assert.equal(m[3].calculo.margem_pct, 10)
  for (const n of [4, 5, 6]) { assert.equal(m[n].bloqueio, 'sem_custo', 'anúncio ' + n); assert.ok(m[n].motivo_bloqueio.startsWith(SEM_CUSTO)) }
  assert.equal(m[7].bloqueio, 'margem_minima', 'prejuízo também fica abaixo da mínima')
})

test('validação já na SELEÇÃO: o servidor informa quantos selecionados estão sem custo (a seleção é mantida)', async () => {
  const r = await selecionarSo([1, 4, 5, 6].map(id))
  assert.equal(r.j.selecionados, 4); assert.equal(r.j.validacao.bloqueados_sem_custo, 3); assert.match(r.j.validacao.aviso, /custo do produto não cadastrado/)
})

test('5 — selecionado INDIVIDUALMENTE abaixo da margem: bloqueado no lote', async () => {
  await limparLoteAberto(); await selecionarSo([id(2)])
  const l = await preparar()
  assert.equal(l.lote.estado, 'sem_itens'); assert.equal(l.lote.totais.fora_margem, 1); assert.equal(l.lote.totais.incluidos, 0)
  assert.equal(itensDoLote(l.lote.id)[id(2)].motivo, 'Bloqueado: margem de 6,6% abaixo da mínima de 10%.')
})

let LOTE_PAGINA = null
test('6 e 10 — selecionado POR PÁGINA: lote misto, válidos aprovados e inválidos bloqueados com motivo', async () => {
  await limparLoteAberto()
  const pg = await api(ADM, 'GET', P + '/anuncios?pagina=1&por_pagina=50')
  await selecionarSo(pg.j.anuncios.map((a) => a.item_id)) // a "página" do jeito que a tela envia
  const tela = await api(ADM, 'POST', P + '/calcular', { item_ids: pg.j.anuncios.map((a) => a.item_id) })
  const aprovadosNaTela = tela.j.itens.filter((i) => i.aprovado).map((i) => i.item_id).sort()
  const l = await preparar(); LOTE_PAGINA = l.lote.id
  const incluidosNoLote = Object.values(itensDoLote(l.lote.id)).filter((x) => x.estado === 'incluido').map((x) => x.item_id).sort()
  assert.deepEqual(incluidosNoLote, aprovadosNaTela, 'tela e servidor decidem igual')
  for (const i of tela.j.itens.filter((x) => x.aprovado)) assert.equal(itensDoLote(l.lote.id)[i.item_id].calculo.lucro, i.calculo.lucro, 'mesmo lucro na tela e no lote')
  const t = l.lote.totais, it = itensDoLote(l.lote.id)
  assert.equal(t.selecionados, 50)
  assert.equal(t.fora_margem, 7, 'anúncios 2, 7 (prejuízo abaixo da mínima), 10, 20, 30, 40, 50')
  assert.equal(t.fora_custo, 3, 'anúncios 4, 5 e 6'); assert.equal(t.incluidos, 40)
  for (const n of [2, 10, 20, 30, 40, 50]) { assert.equal(it[id(n)].estado, 'fora_prejuizo'); assert.equal(it[id(n)].motivo, 'Bloqueado: margem de 6,6% abaixo da mínima de 10%.') }
  for (const n of [4, 6]) assert.equal(it[id(n)].motivo, SEM_CUSTO)
  assert.equal(it[id(5)].motivo, SEM_CUSTO + ' Anúncio sem produto vinculado no TMP10.')
  assert.equal(it[id(1)].estado, 'incluido'); assert.equal(it[id(3)].estado, 'incluido', '10% exato entra')
  // nenhum incluído deixa de passar na regra única
  for (const x of Object.values(it).filter((x) => x.estado === 'incluido')) assert.equal(avaliarBloqueio(x.calculo, { margemMinimaPct: 10, prejuizoAutorizado: x.prejuizo_autorizado }).aprovado, true)
})

test('7 — seleção EM MASSA (todos do filtro): todos os abaixo da margem e sem custo bloqueados', async () => {
  await limparLoteAberto()
  await api(ADM, 'POST', P + '/selecao', { acao: 'limpar' })
  const s = await api(ADM, 'POST', P + '/selecao', { acao: 'adicionar', filtro: { filtro: 'todos' } })
  assert.equal(s.j.selecionados, N)
  const l = await preparar(), t = l.lote.totais
  assert.equal(t.fora_margem, 17, 'anúncio 2, anúncio 7 (prejuízo abaixo da mínima) e os 15 múltiplos de 10')
  assert.equal(t.fora_custo, 3); assert.equal(t.incluidos, N - 17 - 3)
})

test('8 — dados alterados no navegador não contornam a regra: o servidor ignora e recalcula', async () => {
  await limparLoteAberto(); await selecionarSo([id(2), id(7)])
  const r = await api(ADM, 'PUT', P + '/anuncios/' + id(2), { desconto: 10, calculo: { lucro: 999, margem_pct: 50 }, margem_pct: 50, custo_produto: 1, aprovado: true, bloqueio: null, prejuizo_autorizado: true, autorizado_por: ADM, margem_minima: 0 })
  assert.equal(r.status, 200); assert.equal(r.j.item.aprovado, false); assert.equal(r.j.item.bloqueio, 'margem_minima'); assert.equal(r.j.item.calculo.margem_pct, 6.6)
  const linha = registro.db.promocoes_selecao.find((x) => x.item_id === id(2))
  assert.deepEqual(Object.keys(linha).filter((k) => k !== 'id' /* id gerado pelo banco simulado */).sort(), ['autorizado_em', 'autorizado_por', 'conta_id', 'desconto_individual', 'empresa_id', 'item_id', 'prejuizo_autorizado', 'rascunho_id'].sort())
  assert.equal(linha.prejuizo_autorizado, false, 'autorização só com a frase de confirmação')
  // autorização de prejuízo legítima (com a frase) também não passa da margem mínima
  await api(ADM, 'PUT', P + '/anuncios/' + id(7), { autorizar_prejuizo: true, confirmacao: 'ASSUMO O PREJUIZO' })
  assert.equal(registro.db.promocoes_selecao.find((x) => x.item_id === id(7)).prejuizo_autorizado, true)
  // corpo forjado no ATIVAR é ignorado
  const fake = await api(ADM, 'POST', P + '/lotes', { itens: [{ item_id: id(2), aprovado: true, estado: 'incluido' }], margem_minima: 0, forcar: true })
  assert.equal(fake.status, 202)
  const fim = await esperarAte(async () => { const s = await api(ADM, 'GET', `/api/promocoes/lotes/${fake.j.lote.id}`); return s.j.lote.estado !== 'preparando' ? s.j : null })
  assert.equal(fim.lote.estado, 'sem_itens'); assert.equal(fim.lote.totais.fora_margem, 2)
  assert.match(itensDoLote(fake.j.lote.id)[id(7)].motivo, /abaixo da mínima de 10%/)
})

test('9a — PREÇO mudou no ML depois da seleção: o lote usa o preço ATUAL e revalida', async () => {
  await limparLoteAberto(); await selecionarSo([id(1)])
  precoML[id(1)] = 80 // espelho ainda diz R$ 100
  const l = await preparar(), x = itensDoLote(l.lote.id)[id(1)]
  assert.equal(x.preco_original, 80); assert.equal(x.preco_promocional, 72); assert.equal(x.estado, 'fora_prejuizo'); assert.match(x.motivo, /abaixo da mínima/)
  delete precoML[id(1)]
})

test('9b — CUSTO mudou depois de preparar: a revalidação final no servidor recusa o envio, cancela o lote e mantém a seleção', async () => {
  await limparLoteAberto(); await selecionarSo([id(1), id(3)])
  const l = await preparar(); assert.equal(l.lote.estado, 'pronto'); assert.equal(l.lote.totais.incluidos, 2)
  registro.db.products.find((p) => p.sku === 'S-3').custo_produto = 80 // 10% → abaixo da mínima
  const env = await api(ADM, 'POST', `/api/promocoes/lotes/${l.lote.id}/enviar`)
  assert.equal(env.status, 409); assert.match(env.j.error, /Lote desatualizado/)
  assert.ok(env.j.problemas.some((p) => p.startsWith(id(3)) && /abaixo da mínima/.test(p)))
  assert.equal(registro.db.promocoes_lotes.find((x) => x.id === l.lote.id).estado, 'cancelado')
  assert.equal(registro.db.comandos.filter((c) => c.parametros && c.parametros.lote_id === l.lote.id).length, 0, 'nada chegou à Central')
  assert.equal(registro.db.promocoes_selecao.filter((x) => x.conta_id === CONTA).length, 2, 'seleção mantida')
  registro.db.products.find((p) => p.sku === 'S-3').custo_produto = 72
  // custo APAGADO depois de preparar também é pego
  const l2 = await preparar()
  registro.db.products.find((p) => p.sku === 'S-1').custo_produto = 0
  const env2 = await api(ADM, 'POST', `/api/promocoes/lotes/${l2.lote.id}/enviar`)
  assert.equal(env2.status, 409); assert.ok(env2.j.problemas.some((p) => p.includes(SEM_CUSTO)))
  registro.db.products.find((p) => p.sku === 'S-1').custo_produto = 67.5
})

test('9c — MARGEM MÍNIMA mudou depois de preparar: envio recusado até preparar de novo', async () => {
  await limparLoteAberto(); await selecionarSo([id(1), id(3)])
  const l = await preparar(); assert.equal(l.lote.estado, 'pronto')
  await api(ADM, 'PUT', P + '/rascunho', { margem_minima: 12 })
  const env = await api(ADM, 'POST', `/api/promocoes/lotes/${l.lote.id}/enviar`)
  assert.equal(env.status, 409); assert.ok(env.j.problemas.some((p) => /margem mínima mudou/.test(p)))
  await api(ADM, 'PUT', P + '/rascunho', { margem_minima: 10 })
})

let LOTE_OK = null, CMD = null
test('11 e 12 — sem duplicar lote nem aprovação; fluxo da Central intacto (PIN de outra pessoa, SIMULADO)', async () => {
  await limparLoteAberto(); await selecionarSo([id(1), id(2), id(3), id(4)])
  const l = await preparar(); LOTE_OK = l.lote.id
  assert.equal(l.lote.totais.incluidos, 2)
  const dup = await api(ADM, 'POST', P + '/lotes'); assert.equal(dup.status, 409); assert.equal(dup.j.lote_id, LOTE_OK)
  const e1 = await api(ADM, 'POST', `/api/promocoes/lotes/${LOTE_OK}/enviar`)
  assert.equal(e1.status, 202); CMD = e1.j.comando; assert.equal(CMD.estado, 'aguardando_aprovacao')
  assert.match(CMD.previa.resumo, /Desconto próprio em 2 anúncio/); assert.match(CMD.previa.resumo, /1 abaixo da margem mínima/); assert.match(CMD.previa.resumo, /1 sem custo cadastrado/)
  const e2 = await api(ADM, 'POST', `/api/promocoes/lotes/${LOTE_OK}/enviar`)
  assert.equal(e2.j.comando.id, CMD.id, 'mesmo pedido'); assert.equal(registro.db.comandos.filter((c) => c.parametros && c.parametros.lote_id === LOTE_OK).length, 1)
  assert.equal((await api(ADM, 'POST', `/api/comandos/${CMD.id}/aprovar`, { pin: PIN_ADM, previa_hash: CMD.previa_hash })).status, 403, 'quem pediu não aprova')
  const ap = await api(FUN, 'POST', `/api/comandos/${CMD.id}/aprovar`, { pin: PIN_FUN, previa_hash: CMD.previa_hash })
  assert.equal(ap.status, 200); assert.equal(ap.j.comando.estado, 'simulado')
  const ap2 = await api(FUN, 'POST', `/api/comandos/${CMD.id}/aprovar`, { pin: PIN_FUN, previa_hash: CMD.previa_hash })
  assert.notEqual(ap2.status, 200, 'segunda aprovação recusada')
  assert.equal(registro.db.comandos_aprovacoes.filter((a) => a.comando_id === CMD.id).length, 1)
  const s = await api(ADM, 'GET', `/api/promocoes/lotes/${LOTE_OK}`)
  assert.equal(s.j.lote.estado, 'simulado'); assert.equal(s.j.contagem.simulado, 2)
  assert.equal(postsML.length, 0, 'nada enviado ao Mercado Livre')
})

test('defesa em profundidade: item bloqueado gravado direto no banco é recusado pela prévia da Central e pelo executor', async () => {
  const { ACOES } = require('../src/comandos/catalogo')
  const { createClient } = require('@supabase/supabase-js')
  const sb = createClient()
  // lote "pronto" com um item incluído que NÃO passa na regra (simula dado mexido por fora do sistema)
  const L = { id: crypto.randomUUID(), empresa_id: EA, conta_id: CONTA, estado: 'pronto', inicio: '2099-01-01', fim: '2099-01-05', margem_minima: 10, totais: {}, itens_hash: 'x' }
  registro.db.promocoes_lotes.push(L)
  const ruim = calc(75.06, 10)
  registro.db.promocoes_lote_itens.push({ lote_id: L.id, empresa_id: EA, conta_id: CONTA, item_id: id(2), preco_original: 100, desconto_pct: 10, preco_promocional: 90, calculo: ruim, prejuizo_autorizado: true, estado: 'incluido' })
  await assert.rejects(ACOES['promocoes.ativar'].previa({ sb, empresaId: EA, parametros: { lote_id: L.id } }), /não passa na validação final .*abaixo da mínima/)
  const env = await api(ADM, 'POST', `/api/promocoes/lotes/${L.id}/enviar`)
  assert.equal(env.status, 409)
  // executor: mesmo que o item estivesse "pendente", não é enviado
  const { criarExecutor } = require('../src/promocoes/execucao')
  const rotas = app._router.stack.map((c) => c.handle).find((h) => h && h.ml && h.servico)
  const L2 = { ...L, id: crypto.randomUUID(), estado: 'executando' }
  registro.db.promocoes_lotes.push(L2)
  registro.db.promocoes_lote_itens.push({ lote_id: L2.id, empresa_id: EA, conta_id: CONTA, item_id: id(2), preco_promocional: 90, calculo: ruim, prejuizo_autorizado: true, estado: 'pendente', tentativas: 0 })
  await criarExecutor({ sb, ml: rotas.ml, pausaMs: 0 }).executar(L2, registro.db.ml_accounts[0])
  const it = registro.db.promocoes_lote_itens.find((x) => x.lote_id === L2.id)
  assert.equal(it.estado, 'rejeitado'); assert.match(it.erro, /não enviado — Bloqueado: margem de 6,6%/)
  assert.equal(postsML.length, 0)
})

// ═════════ conferência AO VIVO no Mercado Livre imediatamente antes da Central ═════════
// Cada teste: prepara um lote bom (anúncios 1 e 3), muda algo no "ML" e tenta enviar.
async function loteBomPronto() {
  desfazerML(); await limparLoteAberto(); await selecionarSo([id(1), id(3)])
  const l = await preparar(); assert.equal(l.lote.estado, 'pronto'); assert.equal(l.lote.totais.incluidos, 2)
  const x = itensDoLote(l.lote.id)[id(1)]
  assert.deepEqual([x.calculo.conferencia.preco_ml, x.calculo.conferencia.status_ml, x.calculo.conferencia.frete_gratis, x.calculo.conferencia.situacao_promo], [100, 'active', false, 'sem_promocao'], 'retrato do ML guardado na preparação')
  return l.lote.id
}
function desfazerML() { for (const m of [precoML, statusML, freteML, promosML]) for (const k of Object.keys(m)) delete m[k]; falharDetalhes = false }
async function enviarEsperandoCancelamento(lote, regex) {
  const antes = registro.db.comandos.length
  const env = await api(ADM, 'POST', `/api/promocoes/lotes/${lote}/enviar`)
  assert.equal(env.status, 409, JSON.stringify(env.j)); assert.match(env.j.error, /Lote desatualizado/)
  assert.ok(env.j.problemas.some((p) => regex.test(p)), env.j.problemas.join(' || '))
  assert.equal(registro.db.promocoes_lotes.find((x) => x.id === lote).estado, 'cancelado')
  assert.equal(registro.db.comandos.length, antes, 'nenhum pedido criado na Central')
  assert.equal(registro.db.promocoes_selecao.filter((x) => x.conta_id === CONTA).length, 2, 'seleção mantida')
  return env.j.problemas
}

test('9d — PREÇO mudou no ML entre a preparação e o envio (ainda atende): recalcula, informa e cancela para aprovar os números reais', async () => {
  const lote = await loteBomPronto()
  precoML[id(1)] = 95
  const p = await enviarEsperandoCancelamento(lote, new RegExp(`^${id(1)}: dados mudaram desde a preparação \\(ainda atende às regras\\): preço no ML R\\$ 100 → R\\$ 95`))
  assert.ok(!p.some((x) => x.startsWith(id(3))), 'anúncio 3 não mudou')
  delete precoML[id(1)]
})

test('9e — PREÇO caiu até o promocional: deixa de atender', async () => {
  const lote = await loteBomPronto()
  precoML[id(1)] = 90
  await enviarEsperandoCancelamento(lote, /deixou de atender — o preço atual no ML \(R\$ 90\) não é maior que o preço promocional do lote \(R\$ 90\)/)
  delete precoML[id(1)]
})

test('9f — STATUS mudou (anúncio pausado no ML): deixa de atender, inelegível', async () => {
  const lote = await loteBomPronto()
  statusML[id(3)] = 'paused'
  await enviarEsperandoCancelamento(lote, new RegExp(`^${id(3)}: deixou de atender — anúncio paused no Mercado Livre`))
  delete statusML[id(3)]
})

test('9g — FRETE mudou (passou a ter frete grátis pago pela loja): recalcula lucro e margem e bloqueia pela margem mínima', async () => {
  const lote = await loteBomPronto()
  freteML[id(1)] = 5 // repasse 81 − 5 = 76; lucro 76 − 67,50 = 8,50 → 9,44% < 10%
  await enviarEsperandoCancelamento(lote, new RegExp(`^${id(1)}: deixou de atender — Bloqueado: margem de 9,44% abaixo da mínima de 10%\\.`))
  delete freteML[id(1)]
})

test('9h — CAMPANHA ativada no ML no intervalo: deixa de atender (conflito)', async () => {
  const lote = await loteBomPronto()
  promosML[id(1)] = [{ id: 'P-1', type: 'DEAL', status: 'started', price: 85, original_price: 100 }]
  await enviarEsperandoCancelamento(lote, new RegExp(`^${id(1)}: deixou de atender — entrou em Campanha do Mercado Livre`))
  delete promosML[id(1)]
})

test('9i — ML fora do ar na hora do envio: nada vai para a Central e o lote NÃO é cancelado', async () => {
  const lote = await loteBomPronto()
  falharDetalhes = true
  const antes = registro.db.comandos.length
  const env = await api(ADM, 'POST', `/api/promocoes/lotes/${lote}/enviar`)
  falharDetalhes = false
  assert.equal(env.status, 503); assert.match(env.j.error, /Não foi possível conferir os anúncios no Mercado Livre agora/)
  assert.equal(registro.db.promocoes_lotes.find((x) => x.id === lote).estado, 'pronto'); assert.equal(registro.db.comandos.length, antes)
  // ML de volta e nada mudou: segue para a Central normalmente
  const ok = await api(ADM, 'POST', `/api/promocoes/lotes/${lote}/enviar`)
  assert.equal(ok.status, 202); assert.equal(ok.j.comando.estado, 'aguardando_aprovacao')
  assert.equal(postsML.length, 0, 'nada enviado ao Mercado Livre (simulação)')
})
