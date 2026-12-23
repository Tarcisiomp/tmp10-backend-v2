// CENTRAL DE PROMOÇÕES — OFERTA RELÂMPAGO AUTOMÁTICA (src/promocoes/relampago.js).
// Banco e Mercado Livre SIMULADOS em memória: nada acessa a internet nem o banco de produção.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarRelampago, precoDaOferta, estoqueAReservar, dentroDaJanela, inicioDoDiaBrasilia } = require('../src/promocoes/relampago')
const { calcularNoPreco } = require('../src/promocoes/calculo')

// ── banco simulado (só o que o módulo usa) ──
function criarBanco(unicos = {}, { sql55 = true } = {}) {
  const db = { promocoes_relampago_config: [], promocoes_relampago_adesoes: [] }
  let seq = 0
  function q(tabela) {
    const f = []; let acao = 'select', payload = null, opcoes = {}
    const api = {}
    for (const m of ['select', 'eq', 'in', 'gte', 'gt', 'order', 'limit', 'range']) api[m] = (...a) => { if (!(m === 'select' && acao !== 'select')) f.push([m, ...a]); return api }
    api.insert = (p) => { acao = 'insert'; payload = p; return api }
    api.update = (p) => { acao = 'update'; payload = p; return api }
    api.upsert = (p, o) => { acao = 'upsert'; payload = p; opcoes = o || {}; return api }
    const filtrar = (linhas) => linhas.filter((r) => f.every(([m, c, v]) => (m === 'eq' ? r[c] === v : m === 'in' ? v.includes(r[c]) : m === 'gte' ? r[c] >= v : m === 'gt' ? r[c] > v : true)))
    const exec = () => {
      const linhas = db[tabela] || (db[tabela] = [])
      if (acao === 'insert') {
        const novos = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ id: 'id-' + (++seq), ...r }))
        // mesmas regras do banco real (SQL 54 + 55) para as adesões
        if (tabela === 'promocoes_relampago_adesoes') for (const n of novos) {
          const ruim = !/^MLB[0-9]{5,15}$/.test(n.item_id) || !(n.preco_oferta > 0) || n.lucro_previsto === null || n.lucro_previsto < 0 || n.margem_prevista === null || n.margem_prevista < 0 ||
            (n.estoque_reservado !== null && n.estoque_reservado !== undefined && !(n.estoque_reservado >= 1 && n.estoque_reservado <= 10000)) ||
            (!sql55 && (n.estoque_reservado === null || n.estoque_reservado === undefined)) || !['automatico', 'manual'].includes(n.origem) || !['simulado', 'enviando', 'ativado', 'recusado', 'erro'].includes(n.estado)
          if (ruim) return { data: null, error: { code: '23514', message: 'violates check constraint' } }
        }
        for (const n of novos) for (const [cols, onde] of (unicos[tabela] || [])) if (onde(n) && linhas.some((x) => onde(x) && cols.every((c) => x[c] === n[c]))) return { data: null, error: { code: '23505', message: 'duplicate' } }
        linhas.push(...novos); return { data: novos, error: null }
      }
      if (acao === 'upsert') {
        const cols = String(opcoes.onConflict || 'id').split(',')
        for (const n of (Array.isArray(payload) ? payload : [payload])) { const e = linhas.find((r) => cols.every((c) => r[c] === n[c])); if (e) Object.assign(e, n); else linhas.push({ ...n }) }
        return { data: payload, error: null }
      }
      const alvo = filtrar(linhas)
      if (acao === 'update') { alvo.forEach((r) => Object.assign(r, payload)); return { data: alvo, error: null } }
      return { data: alvo.map((r) => ({ ...r })), error: null }
    }
    api.maybeSingle = () => Promise.resolve(exec()).then((r) => ({ ...r, data: Array.isArray(r.data) ? r.data[0] || null : r.data }))
    api.then = (ok, falha) => Promise.resolve(exec()).then(ok, falha)
    return api
  }
  return { db, sb: { from: q } }
}

// ── Mercado Livre simulado ──
const EMP = 'e0000000-0000-4000-8000-000000000001', CONTA = 'c0000000-0000-4000-8000-000000000001'
const conta = { id: CONTA, empresa_id: EMP, nickname: 'ADAO', ml_user_id: '123' }
// anúncio: preço, estoque, custo do produto, faixa da oferta, mínimo de estoque, situação
const CATALOGO = {
  MLB1000001: { preco: 39.99, estoque: 9999, custo: 2, faixa: [7.97, 36], estMin: 5 }, // lucro alto (~40%)
  MLB1000002: { preco: 49.99, estoque: 20, custo: 22, faixa: [10, 45], estMin: 5 }, // margem ~5% → fora (mínima 10%)
  MLB1000003: { preco: 49.99, estoque: 20, custo: 40, faixa: [10, 45], estMin: 5 }, // prejuízo → fora
  MLB1000004: { preco: 39.99, estoque: 20, custo: null, faixa: [7.97, 36], estMin: 5 }, // sem custo → fora
  MLB1000005: { preco: 39.99, estoque: 3, custo: 2, faixa: [7.97, 36], estMin: 5 }, // estoque abaixo do mínimo → fora
  MLB1000006: { preco: 39.99, estoque: 50, custo: 2, faixa: [7.97, 36], estMin: 5, jaNaOferta: true }, // já na oferta
  MLB1000007: { preco: 69.99, estoque: 40, custo: 26.2, faixa: [10, 63], estMin: 5 }, // margem ~12% → ENTRA (de 10% a 15%)
  // já vendendo com outro desconto (R$ 206,99) e oferta calculada no preço original (R$ 229,99 → R$ 207): NÃO entra
  MLB1000008: { preco: 206.99, original: 229.99, estoque: 50, custo: 16, faixa: [46, 207], estMin: 5 }
}
function criarML({ falhaPost = {} } = {}) {
  const posts = []
  const ml = {
    esperar: async () => {},
    campanhasDaConta: async () => ({ results: [{ id: 'LGH-MLB1000', type: 'LIGHTNING', status: 'started' }, { id: 'P-MLB9', type: 'DEAL' }] }),
    itensDaCampanha: async (c, id, tipo, { searchAfter }) => {
      if (tipo === 'DEAL') return { results: [], paging: {} } // campanha DEAL sem convidados neste cenário
      assert.equal(tipo, 'LIGHTNING')
      const ids = Object.keys(CATALOGO)
      return searchAfter ? { results: ids.slice(4).map((i) => ({ id: i })), paging: {} } : { results: ids.slice(0, 4).map((i) => ({ id: i })), paging: { searchAfter: 'p2' } }
    },
    detalhes: async (c, ids) => ids.map((i) => ({ id: i, title: 'Anúncio ' + i, price: CATALOGO[i].preco, original_price: CATALOGO[i].original || null, status: 'active', category_id: 'MLB1', listing_type_id: 'gold_special', available_quantity: CATALOGO[i].estoque, shipping: { free_shipping: false } })),
    promocoesDoItem: async (c, i) => {
      const a = CATALOGO[i]
      if (a.jaNaOferta || ml.aplicados.has(i)) return [{ id: 'LGH-MLB1000', type: 'LIGHTNING', status: 'started', price: a.faixa[1], original_price: a.preco }]
      return [{ id: 'LGH-MLB1000', type: 'LIGHTNING', status: 'candidate', original_price: a.original || a.preco, min_discounted_price: a.faixa[0], max_discounted_price: a.faixa[1], stock: { min: a.estMin, max: 500 }, start_date: '2026-12-18T10:00:00', finish_date: '2026-12-18T16:00:00' }]
    },
    participarRelampago: async (c, i, corpo) => {
      posts.push({ item: i, ...corpo })
      if (falhaPost[i]) throw Object.assign(new Error(falhaPost[i].msg), { status: falhaPost[i].status, respostaML: { message: falhaPost[i].msg } })
      ml.aplicados.add(i)
      return { price: corpo.preco, original_price: CATALOGO[i].preco }
    },
    aplicados: new Set()
  }
  return { ml, posts }
}
function criarServicoFalso() {
  return {
    atualizarEspelhoDosItens: async () => 0,
    apoio: {
      contaML: async (e, c) => { if (e !== EMP || c !== CONTA) throw Object.assign(new Error('Conta não encontrada nesta empresa.'), { status: 404 }); return conta },
      impostoDaEmpresa: async () => 17,
      produtosPorItem: async (e, c, ids) => new Map(ids.filter((i) => CATALOGO[i].custo !== null).map((i) => [i, { sku: 'SKU-' + i, custo_produto: CATALOGO[i].custo, custo_embalagem: 0.3, custo_saquinho: 0, custo_frete: 0, custo_outros: 0 }])),
      tarifa: async () => ({ percentual: 16.5, fixa: 0, adicional: 0 }),
      freteDaLoja: async () => ({ valor: 6.95, origem: 'piso' })
    }
  }
}
const ADMIN = { id: 'u-admin', role: 'admin' }
const UNICOS = { promocoes_relampago_adesoes: [[['conta_id', 'item_id', 'oferta_id'], (r) => ['enviando', 'ativado'].includes(r.estado)]] }
function montar({ real = false, falhaPost, agora = () => Date.parse('2026-12-17T15:00:00Z') } = {}) {
  const { db, sb } = criarBanco(UNICOS)
  const { ml, posts } = criarML({ falhaPost })
  const logs = []
  const r = criarRelampago({ sb, ml, servico: criarServicoFalso(), log: (m) => logs.push(m), agora, execucaoReal: () => real, pausaMs: 0 })
  return { r, db, ml, posts, logs }
}
const porItem = (lista) => Object.fromEntries(lista.map((a) => [a.item_id, a]))

test('R1 — faixa de preço, estoque a reservar, janela de horário', () => {
  assert.deepEqual(precoDaOferta({ preco_min: 7.97, preco_max: 33.24 }), { preco: 33.24, faixa: [7.97, 33.24] }, 'o MAIOR preço da faixa (menor desconto)')
  assert.deepEqual(precoDaOferta({ preco_min: 40.5, preco_max: 12 }).preco, 40.5, 'faixa invertida pela documentação: vale o maior')
  assert.equal(precoDaOferta({ preco_sugerido: 19.999 }).preco, 19.99, 'centavos para baixo')
  assert.equal(estoqueAReservar({ disponivel: 9999, estoqueMax: 100, ofertaMin: 5, ofertaMax: null }).estoque, 100, 'até 100 unidades')
  assert.equal(estoqueAReservar({ disponivel: 37, estoqueMax: 100, ofertaMin: 5, ofertaMax: null }).estoque, 37, 'com menos, o que tiver')
  assert.equal(estoqueAReservar({ disponivel: 500, estoqueMax: 100, ofertaMin: 5, ofertaMax: 60 }).estoque, 60, 'nunca acima do máximo da oferta')
  assert.match(estoqueAReservar({ disponivel: 3, estoqueMax: 100, ofertaMin: 5 }).motivo, /abaixo do mínimo que o ML pede/)
  assert.match(estoqueAReservar({ disponivel: 0, estoqueMax: 100, ofertaMin: null }).motivo, /sem estoque/)
  assert.equal(dentroDaJanela(Date.parse('2026-12-17T09:59:00Z')), false, '06:59 de Brasília: fora')
  assert.equal(dentroDaJanela(Date.parse('2026-12-17T10:00:00Z')), true, '07:00: dentro')
  assert.equal(dentroDaJanela(Date.parse('2026-12-18T02:00:00Z')), true, '23:00: dentro (última rodada)')
  assert.equal(dentroDaJanela(Date.parse('2026-12-18T02:30:00Z')), false, '23:30: fora')
  assert.equal(inicioDoDiaBrasilia(Date.parse('2026-12-18T01:00:00Z')), '2026-12-17T03:00:00.000Z', '22h do dia 17 em Brasília → dia 17')
})

test('R2 — cálculo no preço da oferta (mesma fórmula da Central)', () => {
  const k = calcularNoPreco({ precoOriginal: 39.99, precoFinal: 36, produto: { custo_produto: 2, custo_embalagem: 0.3 }, impostoPct: 17, tarifa: { percentual: 16.5, fixa: 0, adicional: 0 }, frete: { valor: 6.95 } })
  assert.equal(k.comissao, 5.94); assert.equal(k.impostos, 6.12); assert.equal(k.lucro, 14.69); assert.equal(k.margem_pct, 40.81); assert.equal(k.desconto_pct, 9.98)
  const semImposto = calcularNoPreco({ precoOriginal: 39.99, precoFinal: 36, produto: { custo_produto: 2 }, impostoPct: null, tarifa: { percentual: 16.5 }, frete: { valor: 6.95 } })
  assert.equal(semImposto.situacao, 'indisponivel'); assert.equal(semImposto.lucro, null)
  const naoMenor = calcularNoPreco({ precoOriginal: 30, precoFinal: 30, produto: { custo_produto: 2 }, impostoPct: 17, tarifa: { percentual: 16.5 }, frete: { valor: 0 } })
  assert.ok(naoMenor.pendencias.some((p) => /não é menor/.test(p)))
})

test('R3 — SIMULAÇÃO: só entra quem dá lucro com margem ≥ 10%; nada vai ao ML; simulação registrada uma vez', async () => {
  const { r, db, posts } = montar({ real: false })
  const { resumo, avaliados } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'manual', usuario: ADMIN })
  const a = porItem(avaliados)
  assert.equal(posts.length, 0, 'NENHUM envio ao Mercado Livre')
  assert.equal(a.MLB1000001.situacao, 'simulado'); assert.equal(a.MLB1000001.preco_oferta, 36); assert.equal(a.MLB1000001.estoque, 100)
  assert.equal(a.MLB1000007.situacao, 'simulado', 'margem entre 10% e 15% também entra'); assert.ok(a.MLB1000007.margem_pct >= 10 && a.MLB1000007.margem_pct < 15, String(a.MLB1000007.margem_pct))
  assert.equal(a.MLB1000002.situacao, 'bloqueado'); assert.match(a.MLB1000002.motivo, /abaixo da mínima de 10%/)
  assert.equal(a.MLB1000003.situacao, 'bloqueado'); assert.match(a.MLB1000003.motivo, /prejuízo|abaixo da mínima/)
  assert.equal(a.MLB1000004.situacao, 'bloqueado'); assert.match(a.MLB1000004.motivo, /custo do produto não cadastrado/)
  assert.equal(a.MLB1000005.situacao, 'bloqueado'); assert.match(a.MLB1000005.motivo, /abaixo do mínimo que o ML pede/)
  assert.equal(a.MLB1000006.situacao, 'ja_na_oferta')
  assert.equal(a.MLB1000008.situacao, 'bloqueado'); assert.match(a.MLB1000008.motivo, /não é menor que o preço de venda atual \(R\$ 206.99\)/)
  assert.equal(resumo.convites, 8); assert.equal(resumo.simulados, 2); assert.equal(resumo.real, false)
  assert.equal(db.promocoes_relampago_adesoes.length, 2); assert.ok(db.promocoes_relampago_adesoes.every((x) => x.estado === 'simulado' && x.lucro_previsto >= 0))
  // segunda rodada: não registra de novo
  await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(db.promocoes_relampago_adesoes.length, 2, 'simulação não enche o histórico')
  const cfg = db.promocoes_relampago_config[0]
  assert.equal(cfg.ligado, false, 'rodar manualmente não liga o automático'); assert.equal(cfg.ultima_avaliacao.length, 8)
})

test('R4 — ENVIO REAL: corpo da API correto, maior lucro primeiro, não reenvia na rodada seguinte', async () => {
  const { r, db, posts } = montar({ real: true })
  const { resumo } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'manual', usuario: ADMIN })
  assert.equal(resumo.ativados, 2)
  assert.deepEqual(posts.map((p) => p.item), ['MLB1000001', 'MLB1000007'], 'maior lucro primeiro')
  assert.deepEqual(posts[0], { item: 'MLB1000001', preco: 36, estoque: 100 })
  assert.deepEqual(posts[1], { item: 'MLB1000007', preco: 63, estoque: 40 }, 'estoque: o que tiver (40)')
  const ativ = db.promocoes_relampago_adesoes.filter((x) => x.estado === 'ativado')
  assert.equal(ativ.length, 2); assert.equal(ativ[0].oferta_id, 'LGH-MLB1000@2026-12-17', 'o código da Relâmpago é guardado com o dia'); assert.equal(ativ[0].origem, 'manual'); assert.equal(ativ[0].usuario_id, 'u-admin')
  const r2 = await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.length, 2, 'rodada seguinte não envia de novo'); assert.equal(r2.resumo.ja_feitos, 2)
})

test('R5 — limites: por rodada e por dia', async () => {
  const { r, db, posts } = montar({ real: true })
  db.promocoes_relampago_config.push({ empresa_id: EMP, conta_id: CONTA, ligado: true, pausado: false, margem_minima: 10, estoque_max: 100, limite_rodada: 1, limite_dia: 100 })
  const { avaliados } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.length, 1); assert.equal(posts[0].item, 'MLB1000001')
  assert.equal(porItem(avaliados).MLB1000007.situacao, 'aprovado_fora_limite')
  db.promocoes_relampago_config[0].limite_rodada = 10; db.promocoes_relampago_config[0].limite_dia = 1
  const s = await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.length, 1, 'limite do dia (1) já usado'); assert.equal(s.resumo.fora_limite, 1)
})

test('R6 — recusa do ML e erro incerto ficam registrados; erro incerto não é reenviado às cegas', async () => {
  const { r, db, posts, ml } = montar({ real: true, falhaPost: { MLB1000001: { status: 400, msg: 'Item not allowed' }, MLB1000007: { status: 502, msg: 'bad gateway' } } })
  const { resumo } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(resumo.recusados, 1); assert.equal(resumo.erros, 1); assert.equal(posts.length, 2)
  const rec = db.promocoes_relampago_adesoes.find((x) => x.item_id === 'MLB1000001'), err = db.promocoes_relampago_adesoes.find((x) => x.item_id === 'MLB1000007')
  assert.equal(rec.estado, 'recusado'); assert.match(rec.erro, /Item not allowed/); assert.equal(err.estado, 'erro')
  // o 502 na verdade ativou no ML: a próxima rodada vê "já na oferta" ao vivo e NÃO reenvia
  ml.aplicados.add('MLB1000007')
  const s2 = await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.filter((p) => p.item === 'MLB1000007').length, 1)
  // o recusado (400) não é mandado de novo na rodada seguinte (nas próximas 24 h)
  assert.equal(posts.filter((p) => p.item === 'MLB1000001').length, 1)
  assert.match(porItem(s2.avaliados).MLB1000001.motivo, /recusou este anúncio nesta oferta nas últimas 24 h/)
})

test('R7 — configuração: validação, pausa e automático só nas contas ligadas, no horário', async () => {
  const { r, db, posts } = montar({ real: true })
  await assert.rejects(r.salvarConfig(EMP, ADMIN, CONTA, { margem_minima: -5 }), /Valor inválido/)
  await assert.rejects(r.salvarConfig(EMP, ADMIN, CONTA, { estoque_max: 0 }), /Valor inválido/)
  await assert.rejects(r.salvarConfig(EMP, ADMIN, CONTA, { ligado: 'sim' }), /verdadeiro ou falso/)
  await assert.rejects(r.salvarConfig('e9999999-0000-4000-8000-000000000009', ADMIN, CONTA, { ligado: true }), /não encontrada/)
  // desligada: o automático não roda
  assert.deepEqual(await r.rodadaAutomatica(), { contas: 0 })
  const c = await r.salvarConfig(EMP, ADMIN, CONTA, { ligado: true, margem_minima: 10, estoque_max: 100 })
  assert.equal(c.ligado, true); assert.equal(c.margem_minima, 10); assert.equal(c.estoque_max, 100); assert.equal(c.margem_alvo, 15)
  await r.salvarConfig(EMP, ADMIN, CONTA, { pausado: true })
  await assert.rejects(r.rodada(EMP, CONTA, { enviar: true, origem: 'manual' }), /PAUSADA/)
  assert.deepEqual(await r.rodadaAutomatica(), { contas: 0 }, 'pausada: não roda')
  await r.salvarConfig(EMP, ADMIN, CONTA, { pausado: false })
  assert.deepEqual(await r.rodadaAutomatica(), { contas: 1 })
  assert.equal(posts.length, 2)
  assert.equal(db.promocoes_relampago_adesoes.every((x) => x.origem === 'automatico'), true)
  // fora do horário: nada
  const fora = montar({ real: true, agora: () => Date.parse('2026-12-17T08:00:00Z') }) // 05:00 em Brasília
  fora.db.promocoes_relampago_config.push({ empresa_id: EMP, conta_id: CONTA, ligado: true, pausado: false })
  assert.deepEqual(await fora.r.rodadaAutomatica({ janela: { inicio: 7, fim: 23 } }), { fora_do_horario: true }); assert.equal(fora.posts.length, 0)
  // sem janela (o agendador de 1h/13h/17h decide o horário): roda às 05:00 também
  assert.deepEqual(await fora.r.rodadaAutomatica(), { contas: 1 }, 'sem janela: roda em qualquer horário que o agendador chamar')
})

test('R8 — só avaliar nunca envia, mesmo com o envio real ligado', async () => {
  const { r, posts, db } = montar({ real: true })
  const { resumo } = await r.rodada(EMP, CONTA, { enviar: false, origem: 'avaliacao' })
  assert.equal(posts.length, 0); assert.equal(db.promocoes_relampago_adesoes.length, 0); assert.equal(resumo.aprovados, 2)
})

// ── campanhas do ML (DEAL, SMART, SELLER_CAMPAIGN, SMART_LIGHTNING) ───────────────────────────────────────
function montarCampanhas({ tipos, real = true, sql55 = true, naoConfiavel = null, custo1 = 20 } = {}) {
  const { db, sb } = criarBanco(UNICOS, { sql55 })
  const posts = []
  // MLB2000001: R$ 100, custo 20 — convidado para DEAL (faixa 50–90), SMART (R$ 85, ML paga 5%) e campanha da loja (faixa 40–95)
  // MLB2000002: R$ 100, custo 70 — DEAL a R$ 90 dá prejuízo → fica fora
  // MLB2000003: R$ 60, custo 10, estoque 30 — SMART_LIGHTNING R$ 50, estoque 5–200 → reserva 30
  const ANUNCIOS = {
    MLB2000001: { preco: 100, custo: custo1, estoque: 50, promos: [
      { id: 'P-DEAL1', name: 'Natal', type: 'DEAL', status: 'candidate', original_price: 100, min_discounted_price: 50, max_discounted_price: 90 },
      { id: 'P-SMART1', name: 'Top', type: 'SMART', status: 'candidate', original_price: 100, price: 85, meli_percentage: 5, seller_percentage: 10, offer_id: 'CANDIDATE-MLB2000001-1' },
      { id: 'C-LOJA1', name: 'Parados 90d', type: 'SELLER_CAMPAIGN', status: 'candidate', original_price: 100, min_discounted_price: 40, max_discounted_price: 95 },
      { id: null, type: 'PRICE_DISCOUNT', status: 'candidate', original_price: 100, min_discounted_price: 10, max_discounted_price: 95 }] },
    MLB2000002: { preco: 100, custo: 70, estoque: 50, promos: [{ id: 'P-DEAL1', name: 'Natal', type: 'DEAL', status: 'candidate', original_price: 100, min_discounted_price: 50, max_discounted_price: 90 }] },
    MLB2000003: { preco: 60, custo: 10, estoque: 30, promos: [{ id: 'P-SL1', name: 'Relâmpago ML', type: 'SMART_LIGHTNING', status: 'candidate', original_price: 60, price: 50, meli_percentage: 2, seller_percentage: 14.67, offer_id: 'CANDIDATE-MLB2000003-9', stock: { min: 5, max: 200 } }] }
  }
  const ativos = new Map()
  const ml = {
    esperar: async () => {},
    campanhasDaConta: async () => ({ results: [{ id: 'P-DEAL1', type: 'DEAL', status: 'started' }, { id: 'P-SMART1', type: 'SMART', status: 'started' }, { id: 'C-LOJA1', type: 'SELLER_CAMPAIGN', status: 'started' }, { id: 'P-SL1', type: 'SMART_LIGHTNING', status: 'started' }, { id: 'P-VELHA', type: 'DEAL', status: 'finished' }] }),
    itensDaCampanha: async (c, id) => {
      assert.notEqual(id, 'P-VELHA', 'campanha encerrada não é lida')
      return { results: Object.keys(ANUNCIOS).filter((i) => ANUNCIOS[i].promos.some((p) => p.id === id)).map((i) => ({ id: i })), paging: {} }
    },
    detalhes: async (c, ids) => ids.map((i) => ({ id: i, title: 'Anúncio ' + i, price: ANUNCIOS[i].preco, status: 'active', category_id: 'MLB1', listing_type_id: 'gold_special', available_quantity: ANUNCIOS[i].estoque, shipping: { free_shipping: false } })),
    promocoesDoItem: async (c, i) => ANUNCIOS[i].promos.map((p) => (ativos.has(`${i}|${p.id}`) ? { ...p, status: 'started' } : p)),
    participarCampanha: async (c, i, corpo) => { posts.push({ item: i, ...corpo }); if (naoConfiavel && naoConfiavel(i, corpo.preco)) { const e = new Error('Errors: ERROR_CREDIBILITY_DISCOUNTED_PRICE - The discounted price is not credible.'); e.status = 400; throw e } ativos.set(`${i}|${corpo.promocaoId}`, true); return { price: corpo.preco, original_price: ANUNCIOS[i].preco } },
    participarRelampago: async () => { throw new Error('não deveria chamar Relâmpago aqui') }
  }
  const servico = criarServicoFalso()
  servico.apoio.produtosPorItem = async (e, c, ids) => new Map(ids.map((i) => [i, { sku: 'SKU-' + i, custo_produto: ANUNCIOS[i].custo, custo_embalagem: 0.3 }]))
  const r = criarRelampago({ sb, ml, servico, log: () => {}, agora: () => Date.parse('2026-12-17T15:00:00Z'), execucaoReal: () => real, pausaMs: 0, ...(tipos ? { tipos } : {}) })
  return { r, db, posts }
}

test('R9 — campanhas: DEAL e campanha da loja no maior preço da faixa, SMART pelo offer_id com o aporte do ML, SMART_LIGHTNING com estoque; prejuízo fica fora', async () => {
  const { r, db, posts } = montarCampanhas()
  const { resumo, avaliados } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'manual', usuario: ADMIN })
  const ach = (item, tipo) => avaliados.find((a) => a.item_id === item && a.tipo === tipo)
  assert.equal(ach('MLB2000001', 'DEAL').situacao, 'ativado'); assert.equal(ach('MLB2000001', 'DEAL').preco_oferta, 90)
  assert.equal(ach('MLB2000001', 'SELLER_CAMPAIGN').preco_oferta, 95, 'campanha da loja: o maior preço aceito')
  assert.equal(ach('MLB2000001', 'SMART').preco_oferta, 85)
  assert.equal(ach('MLB2000002', 'DEAL').situacao, 'bloqueado'); assert.match(ach('MLB2000002', 'DEAL').motivo, /prejuízo|abaixo da mínima/)
  assert.equal(ach('MLB2000003', 'SMART_LIGHTNING').estoque, 30)
  assert.ok(!avaliados.some((a) => a.tipo === 'PRICE_DISCOUNT'), 'desconto próprio não é automático')
  const p = Object.fromEntries(posts.map((x) => [x.item + '|' + x.tipo, x]))
  assert.deepEqual(p['MLB2000001|DEAL'], { item: 'MLB2000001', promocaoId: 'P-DEAL1', tipo: 'DEAL', preco: 90, ofertaId: null, estoque: null })
  assert.deepEqual(p['MLB2000001|SELLER_CAMPAIGN'], { item: 'MLB2000001', promocaoId: 'C-LOJA1', tipo: 'SELLER_CAMPAIGN', preco: 95, ofertaId: null, estoque: null })
  assert.deepEqual(p['MLB2000001|SMART'], { item: 'MLB2000001', promocaoId: 'P-SMART1', tipo: 'SMART', preco: null, ofertaId: 'CANDIDATE-MLB2000001-1', estoque: null })
  assert.deepEqual(p['MLB2000003|SMART_LIGHTNING'], { item: 'MLB2000003', promocaoId: 'P-SL1', tipo: 'SMART_LIGHTNING', preco: null, ofertaId: 'CANDIDATE-MLB2000003-9', estoque: 30 })
  assert.equal(posts.length, 4); assert.equal(resumo.ativados, 4)
  // aporte do ML (5% de R$ 100 = R$ 5) entra como receita no SMART
  assert.equal(db.promocoes_relampago_adesoes.find((x) => x.calculo.tipo === 'SMART').calculo.aporte_marketplace, 5)
  // o tipo fica registrado na adesão
  assert.deepEqual(db.promocoes_relampago_adesoes.map((x) => x.calculo.tipo).sort(), ['DEAL', 'SELLER_CAMPAIGN', 'SMART', 'SMART_LIGHTNING'])
  assert.equal(resumo.por_tipo.DEAL.ativados, 1); assert.equal(resumo.por_tipo.DEAL.avaliados, 2)
  // rodada seguinte: nada é reenviado
  await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.length, 4, 'não reenvia')
  const h = await r.historico(EMP, CONTA)
  assert.ok(h.every((x) => x.tipo && x.tipo_nome && !('calculo' in x)))
})

test('R10 — tipos liberados: só os escolhidos', async () => {
  const { r, posts } = montarCampanhas({ tipos: 'DEAL' })
  const { avaliados } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'manual' })
  assert.ok(avaliados.filter((a) => a.tipo).every((a) => a.tipo === 'DEAL'))
  assert.deepEqual(posts.map((x) => x.tipo), ['DEAL'])
})

test('R11 — banco recusa o registro (ex.: SQL 55 não aplicado): nada é enviado, a rodada continua e guarda o resumo', async () => {
  const { r, db, posts } = montarCampanhas({ sql55: false })
  const { resumo, avaliados } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'manual' })
  // só o SMART_LIGHTNING (tem estoque) registra e entra; as campanhas sem estoque ficam como erro, sem envio
  assert.deepEqual(posts.map((x) => x.tipo), ['SMART_LIGHTNING'])
  assert.equal(resumo.ativados, 1); assert.equal(resumo.erros, 3)
  assert.ok(avaliados.filter((a) => a.situacao === 'erro').every((a) => /nada enviado ao ML/.test(a.motivo)))
  assert.ok(db.promocoes_relampago_config[0].ultima_rodada, 'resumo guardado')
})

test('R12 — escolha manual: lista a campanha, entra só nos escolhidos com lucro, prejuízo fica fora, aparece como ativado', async () => {
  const { r, posts } = montarCampanhas()
  await r.rodada(EMP, CONTA, { enviar: false, origem: 'avaliacao' })
  const antes = await r.convidadosDaCampanha(EMP, CONTA, { campanhaId: 'P-DEAL1', tipo: 'DEAL' })
  assert.deepEqual(antes.itens.map((x) => [x.item_id, x.situacao]), [['MLB2000001', 'aprovado'], ['MLB2000002', 'bloqueado']])
  assert.equal(posts.length, 0, 'listar não envia nada')
  const { resultado } = await r.entrarManual(EMP, ADMIN, CONTA, { campanhaId: 'P-DEAL1', tipo: 'DEAL', itens: ['MLB2000001', 'MLB2000002'] })
  assert.deepEqual(resultado.map((x) => [x.item_id, x.estado]), [['MLB2000001', 'ativado'], ['MLB2000002', 'bloqueado']])
  assert.deepEqual(posts.map((x) => [x.item, x.tipo, x.promocaoId]), [['MLB2000001', 'DEAL', 'P-DEAL1']], 'só a campanha escolhida, só o anúncio com lucro')
  const depois = await r.convidadosDaCampanha(EMP, CONTA, { campanhaId: 'P-DEAL1', tipo: 'DEAL' })
  assert.equal(depois.itens.find((x) => x.item_id === 'MLB2000001').situacao, 'ativado')
  assert.match(depois.itens.find((x) => x.item_id === 'MLB2000001').motivo, /escolha manual/)
  // de novo: não reenvia
  const { resultado: r2 } = await r.entrarManual(EMP, ADMIN, CONTA, { campanhaId: 'P-DEAL1', tipo: 'DEAL', itens: ['MLB2000001'] })
  assert.equal(r2[0].estado, 'ja_na_oferta'); assert.equal(posts.length, 1)
  await assert.rejects(r.entrarManual(EMP, ADMIN, CONTA, { campanhaId: 'X', tipo: 'PRICE_DISCOUNT', itens: ['MLB2000001'] }), /não pode ser escolhido/)
  await assert.rejects(r.entrarManual(EMP, ADMIN, CONTA, { campanhaId: 'P-DEAL1', tipo: 'DEAL', itens: [] }), /pelo menos um/)
})

test('R13 — preço "não confiável": tenta o próximo preço com lucro (plano B) e para antes da margem mínima', async () => {
  // DEAL do MLB2000001 (R$ 100, custo 20): o ML recusa R$ 90 e R$ 85, aceita R$ 80
  const { r, db, posts } = montarCampanhas({ tipos: 'DEAL', naoConfiavel: (i, preco) => i === 'MLB2000001' && preco > 80 })
  const { avaliados } = await r.rodada(EMP, CONTA, { enviar: true, origem: 'manual' })
  assert.deepEqual(posts.filter((x) => x.item === 'MLB2000001').map((x) => x.preco), [90, 85, 80])
  const a = db.promocoes_relampago_adesoes.find((x) => x.item_id === 'MLB2000001')
  assert.equal(a.estado, 'ativado'); assert.equal(a.preco_oferta, 80); assert.ok(a.margem_prevista >= 10)
  assert.deepEqual(a.resposta.plano_b, { recusado: 90, aceito: 80 })
  assert.equal(avaliados.find((x) => x.item_id === 'MLB2000001').situacao, 'ativado')
})

test('R14 — plano B nunca desce abaixo da margem mínima: fica recusado sem nova tentativa', async () => {
  // custo 42: a R$ 90 sobra ~11,8% (entra na regra); a R$ 85 sobraria ~8,6% (< 10%) → o plano B não tenta
  const { r, db, posts } = montarCampanhas({ tipos: 'DEAL', custo1: 42, naoConfiavel: (i) => i === 'MLB2000001' })
  await r.rodada(EMP, CONTA, { enviar: true, origem: 'manual' })
  assert.deepEqual(posts.filter((x) => x.item === 'MLB2000001').map((x) => x.preco), [90], 'só a primeira tentativa')
  const a = db.promocoes_relampago_adesoes.find((x) => x.item_id === 'MLB2000001')
  assert.equal(a.estado, 'recusado'); assert.match(a.erro, /CREDIBILITY/); assert.equal(a.preco_oferta, 90)
})

test('R-REENTRADA — a Relâmpago acabou: no mesmo dia não repete; no dia seguinte entra de novo (o ML usa o mesmo código)', async () => {
  let t = Date.parse('2026-12-17T15:00:00Z')
  const { r, db, ml, posts } = montar({ real: true, agora: () => t })
  // adesão antiga, gravada antes da correção (sem o dia): não pode travar o anúncio para sempre
  db.promocoes_relampago_adesoes = [{ id: 'velha', empresa_id: EMP, conta_id: CONTA, item_id: 'MLB1000007', oferta_id: 'LGH-MLB1000', estado: 'ativado', criado_em: '2026-12-16T15:00:00.000Z' }]
  await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.deepEqual(posts.map((p) => p.item), ['MLB1000001', 'MLB1000007'])
  // oferta ainda ativa no ML no dia seguinte: não envia
  t = Date.parse('2026-12-18T04:00:00Z')
  await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.length, 2, 'com a oferta ativa não reenvia')
  // acabou e o ML convidou de novo
  ml.aplicados.clear()
  await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.length, 4, 'entrou de novo na oferta do dia seguinte')
  ml.aplicados.clear()
  t = Date.parse('2026-12-18T16:00:00Z')
  await r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' })
  assert.equal(posts.length, 4, 'no mesmo dia não repete')
  assert.ok((await r.historico(EMP, CONTA)).every((x) => x.oferta_id === 'LGH-MLB1000'), 'a tela continua mostrando o código do ML')
})

// ORDEM DE LUCRO: um anúncio, várias campanhas DEAL com preços diferentes
function cenarioOrdem({ ofertas, ativas = [], recusar = [], margem_minima = 5 }) {
  const m = montar({ real: true })
  const id = 'MLB1000001' // R$ 39,99
  m.ml.campanhasDaConta = async () => ({ results: ofertas.map((o) => ({ id: o.id, type: 'DEAL', status: 'started' })) })
  m.ml.itensDaCampanha = async () => ({ results: [{ id }], paging: {} })
  m.ml.promocoesDoItem = async () => [...ativas, ...ofertas.map((o) => ({ id: o.id, name: o.id, type: 'DEAL', status: 'candidate', original_price: 39.99, min_discounted_price: o.preco, max_discounted_price: o.preco }))]
  const envios = []
  m.ml.participarCampanha = async (c, i, x) => { envios.push(x.promocaoId); if (recusar.includes(x.promocaoId)) throw Object.assign(new Error('recusado'), { status: 400, respostaML: {} }); return { price: x.preco } }
  m.db.promocoes_relampago_config = [{ empresa_id: EMP, conta_id: CONTA, ligado: true, pausado: false, margem_minima, margem_alvo: 15, estoque_max: 100, limite_rodada: 200, limite_dia: 600 }]
  return { ...m, envios, rodar: () => m.r.rodada(EMP, CONTA, { enviar: true, origem: 'automatico' }) }
}
// lucro = 0,665 x preço - 9,25 -> 36: 40,8% | 17: 12,1% | 16: 8,7% | 15: 4,8%
test('R-ORDEM 1 — com opção de lucro maior, a de margem baixa não entra', async () => {
  const c = cenarioOrdem({ ofertas: [{ id: 'P-BAIXA', preco: 16 }, { id: 'P-BOA', preco: 36 }] })
  const { avaliados } = await c.rodar()
  assert.deepEqual(c.envios, ['P-BOA'])
  assert.match(avaliados.find((a) => a.oferta_id === 'P-BAIXA').motivo, /lucro maior/)
})
test('R-ORDEM 2 — sem opção melhor: entra só na de maior lucro entre as de reserva; abaixo de 5% nunca', async () => {
  const c = cenarioOrdem({ ofertas: [{ id: 'P-8', preco: 16 }, { id: 'P-12', preco: 17 }, { id: 'P-4', preco: 15 }] })
  await c.rodar(); assert.deepEqual(c.envios, ['P-12'])
  const d = cenarioOrdem({ ofertas: [{ id: 'P-8', preco: 16 }] }); await d.rodar(); assert.deepEqual(d.envios, ['P-8'])
  const e = cenarioOrdem({ ofertas: [{ id: 'P-4', preco: 15 }, { id: 'P-PREJ', preco: 12 }] }); await e.rodar(); assert.deepEqual(e.envios, [])
})
test('R-ORDEM 3 — já tem promoção: a de reserva não entra, a de margem no alvo entra', async () => {
  const ativas = [{ id: 'P-ATIVA', type: 'SELLER_CAMPAIGN', status: 'started', price: 38 }]
  const c = cenarioOrdem({ ativas, ofertas: [{ id: 'P-12', preco: 17 }] }); await c.rodar(); assert.deepEqual(c.envios, [])
  const d = cenarioOrdem({ ativas, ofertas: [{ id: 'P-BOA', preco: 36 }] }); await d.rodar(); assert.deepEqual(d.envios, ['P-BOA'])
})
test('R-ORDEM 4 — o ML recusou a melhor: a reserva cobre, para não ficar sem promoção', async () => {
  const c = cenarioOrdem({ recusar: ['P-BOA'], ofertas: [{ id: 'P-BOA', preco: 36 }, { id: 'P-8', preco: 16 }] })
  await c.rodar(); assert.deepEqual(c.envios, ['P-BOA', 'P-8'])
})

test('a rodada das campanhas não apaga o que foi salvo durante ela (desconto automático e anúncios parados)', async () => {
  const { r, db, ml } = montar({ real: true })
  await r.salvarConfig(EMP, ADMIN, CONTA, { ligado: true })
  const ler = ml.promocoesDoItem // salvo por outra tela bem no meio da rodada
  ml.promocoesDoItem = async (...a) => { db.promocoes_relampago_config[0].ultima_rodada = { desconto_proprio: { a: 1 }, parados: { ligado: true, ads_pct: 17 } }; return ler(...a) }
  await r.rodada(EMP, CONTA, { enviar: false, origem: 'avaliacao' })
  const u = db.promocoes_relampago_config[0].ultima_rodada
  assert.deepEqual(u.parados, { ligado: true, ads_pct: 17 }); assert.deepEqual(u.desconto_proprio, { a: 1 }); assert.ok(u.em)
})
