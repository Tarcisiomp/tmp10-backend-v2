// ETAPA 1 — Testemunha externa: testes com a cadeia e o recibo GERADOS PELO POSTGRESQL (fixture exportada pelo
// sql/testes/cenarios-etapa1.sql). Rodar: node --test test/*.test.js  (não usa banco nem internet; e-mail/push simulados).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const T = require('../src/comandos/testemunha')
const FIX = require(path.join(__dirname, 'fixtures', 'auditoria-gerada-pelo-postgres.json'))
const A = '11111111-1111-1111-1111-111111111111'
const copia = () => JSON.parse(JSON.stringify(FIX))

// "caixa de e-mail" do Tarcisio: o que foi ENVIADO no dia do recibo nº 1 (texto completo da mensagem)
function caixaDeEmail() {
  const recibo = FIX.recibos[0]
  return [T.montarMensagem(recibo, 'TMP10 - Operação Interna').texto]
}
const recebidos = (caixa) => caixa.map(T.lerReciboDaMensagem)

test('T-EXT-0 — paridade JS × PostgreSQL: o hash calculado aqui é IDÊNTICO ao gravado pelo banco (eventos e recibo)', () => {
  assert.equal(FIX.eventos.length, 4); assert.equal(FIX.recibos.length, 1)
  for (const e of FIX.eventos) assert.equal(T.hashEvento(e), e.hash, `evento ${e.id}`)
  assert.equal(T.hashRecibo(FIX.recibos[0]), FIX.recibos[0].hash_recibo)
})

test('T-EXT-1 — banco íntegro + recibo recebido → conferência íntegra', () => {
  const r = T.conferirComRecibosExternos({ empresaId: A, eventos: FIX.eventos, recibosBanco: FIX.recibos, recibosRecebidos: recebidos(caixaDeEmail()) })
  assert.deepEqual(r, { integra: true, problemas: [] })
})

test('T-EXT-2 — o dono apaga o recibo enviado do banco → detectado', () => {
  const d = copia(); d.recibos = []
  const r = T.conferirComRecibosExternos({ empresaId: A, eventos: d.eventos, recibosBanco: d.recibos, recibosRecebidos: recebidos(caixaDeEmail()) })
  assert.equal(r.integra, false); assert.ok(r.problemas.some((x) => /ENVIADO mas não existe mais/.test(x)))
})

test('T-EXT-3 — o dono apaga o fim da cadeia e RECALCULA o recibo no banco (o SQL 43 sozinho não vê) → detectado', () => {
  const d = copia()
  const ultimoDoRecibo = d.recibos[0].ultimo_evento_id // ids vêm do PostgreSQL (não fixos): usa as posições
  d.eventos = d.eventos.slice(0, 2)
  const falso = { ...d.recibos[0], ultimo_evento_id: d.eventos[1].id, ultimo_hash: d.eventos[1].hash, eventos: 2 }
  falso.hash_recibo = T.hashRecibo(falso) // recibo "perfeito" refeito no banco
  d.recibos = [falso]
  const r = T.conferirComRecibosExternos({ empresaId: A, eventos: d.eventos, recibosBanco: d.recibos, recibosRecebidos: recebidos(caixaDeEmail()) })
  assert.equal(r.integra, false)
  assert.ok(r.problemas.some((x) => /DIFERENTE do enviado \(substituído\)/.test(x)))
  assert.ok(r.problemas.some((x) => x.includes(`evento ${ultimoDoRecibo} não existe mais`)))
})

test('T-EXT-4 — o dono apaga a cadeia INTEIRA e todos os recibos (o SQL 43 diz "íntegra") → detectado', () => {
  const r = T.conferirComRecibosExternos({ empresaId: A, eventos: [], recibosBanco: [], recibosRecebidos: recebidos(caixaDeEmail()) })
  assert.equal(r.integra, false)
  assert.ok(r.problemas.some((x) => /não existe mais no banco/.test(x)))
  assert.ok(r.problemas.some((x) => /eram 3 evento\(s\) até ali, agora são 0/.test(x)))
})

test('T-EXT-5 — o dono recalcula a cadeia inteira com conteúdo alterado → detectado (hash do evento ≠ recibo enviado)', () => {
  const d = copia()
  let ant = 'inicio'
  for (const e of d.eventos) { if (e.id === d.eventos[1].id) e.dados_txt = '{"n": "adulterado"}'; e.hash_anterior = ant; e.hash = T.hashEvento(e); ant = e.hash }
  const falso = { ...d.recibos[0], ultimo_hash: d.eventos.find((e) => e.id === d.recibos[0].ultimo_evento_id).hash }; falso.hash_recibo = T.hashRecibo(falso); d.recibos = [falso]
  const internamente = T.conferirComRecibosExternos({ empresaId: A, eventos: d.eventos, recibosBanco: d.recibos, recibosRecebidos: [] })
  assert.equal(internamente.integra, true, 'sem o recibo externo, a adulteração passaria (limite documentado)')
  const r = T.conferirComRecibosExternos({ empresaId: A, eventos: d.eventos, recibosBanco: d.recibos, recibosRecebidos: recebidos(caixaDeEmail()) })
  assert.equal(r.integra, false); assert.ok(r.problemas.some((x) => /outro hash \(cadeia recalculada\)/.test(x)))
})

test('T-EXT-6 — o recibo RECEBIDO não pode ser trocado em silêncio: e-mail editado é acusado; recibo faltando gera lacuna', () => {
  const editado = T.lerReciboDaMensagem(caixaDeEmail()[0]); editado.eventos = 2
  const r1 = T.conferirComRecibosExternos({ empresaId: A, eventos: FIX.eventos, recibosBanco: FIX.recibos, recibosRecebidos: [editado] })
  assert.ok(r1.problemas.some((x) => /mensagem adulterada/.test(x)))
  const r2recibo = { ...FIX.recibos[0], numero: 2, hash_recibo_anterior: 'x' }; r2recibo.hash_recibo = T.hashRecibo(r2recibo)
  const r2 = T.conferirComRecibosExternos({ empresaId: A, eventos: FIX.eventos, recibosBanco: FIX.recibos, recibosRecebidos: [r2recibo] })
  assert.ok(r2.problemas.some((x) => /falta o nº 1 \(lacuna\)/.test(x)))
})

test('T-EXT-7 — rotina diária: emite no banco e ENVIA por e-mail (Brevo) e push; mensagem sem segredo; falha de todos os canais = CRÍTICO', async () => {
  const enviados = []
  const sb = { rpc: async (nome, args) => (nome === 'tmp10_cmd_emitir_recibo' && args.p_empresa === A ? { data: FIX.recibos[0], error: null } : { data: null, error: { message: 'x' } }) }
  const axios = { post: async (url, corpo, op) => { enviados.push({ url, corpo, op }); return { data: { messageId: 'm1' } } } }
  const email = async (msg) => T.enviarEmailBrevo({ axios, apiKey: 'chave-teste', remetente: 'auditoria@tmp10.com.br', destinatario: 'dono@exemplo.com', assunto: msg.assunto, texto: msg.texto })
  const push = async (msg) => { enviados.push({ push: msg.push }); return { canal: 'push' } }
  const r = await T.rotinaDiaria({ sb, empresas: [{ id: A, nome_empresa: 'TMP10 - Operação Interna' }], canais: [email, push] })
  assert.equal(r[0].ok, true); assert.equal(r[0].envios.length, 2)
  assert.equal(enviados[0].url, 'https://api.brevo.com/v3/smtp/email')
  assert.deepEqual(T.lerReciboDaMensagem(enviados[0].corpo.textContent).hash_recibo, FIX.recibos[0].hash_recibo, 'o e-mail leva o recibo completo')
  assert.ok(!/access_token|refresh_token|senha|pin|api-key/i.test(enviados[0].corpo.textContent))
  const logs = []
  const falha = async () => { throw new Error('fora do ar') }
  const r2 = await T.rotinaDiaria({ sb, empresas: [{ id: A }], canais: [falha], log: (m) => logs.push(m) })
  assert.equal(r2[0].ok, false); assert.ok(logs.some((l) => /CRÍTICO/.test(l)))
})
