// Contas a Pagar — leitura de boletos e notas por foto/PDF (src/financeiro/). Nada aqui chama a IA de verdade nem o Supabase.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const b = require('../src/financeiro/boleto')
const { montarProposta, extrairJson } = require('../src/financeiro/leitura')
const { criarRotasFinanceiroDocumentos, caminhoDaEmpresa } = require('../src/financeiro/rotas')

const HOJE = new Date('2026-12-16T12:00:00Z')
// gera um boleto bancário VÁLIDO (mesma regra da Febraban) para os testes
function boleto(valor, venc, livre, banco = '341') {
  const f = Math.round((Date.parse(venc) - Date.UTC(2025, 1, 22)) / 864e5) + 1000
  const s = banco + '9' + String(f).padStart(4, '0') + String(Math.round(valor * 100)).padStart(10, '0') + livre
  const barras = s.slice(0, 4) + b.mod11Banco(s) + s.slice(4)
  return { barras, linha: b.linhaDasBarrasBancaria(barras) }
}
const fmtLinha = (l) => `${l.slice(0, 5)}.${l.slice(5, 10)} ${l.slice(10, 15)}.${l.slice(15, 21)} ${l.slice(21, 26)}.${l.slice(26, 32)} ${l[32]} ${l.slice(33)}`
const B1 = boleto(500, '2027-12-23', '1111111111111111111111111')
const B2 = boleto(500, '2027-12-29', '2222222222222222222222222')
const B3 = boleto(500, '2028-01-23', '3333333333333333333333333')

// ── regras exatas ──
test('linha digitável: valor e vencimento exatos, com a virada do fator de 2025', () => {
  const r = b.lerCodigoBoleto(fmtLinha(B1.linha), HOJE)
  assert.equal(r.valido, true); assert.equal(r.valor, 500); assert.equal(r.vencimento, '2027-12-23'); assert.equal(r.codigo_barras, B1.barras)
  assert.deepEqual(b.lerCodigoBoleto(B1.barras, HOJE), r, 'código de barras (44) dá o mesmo resultado da linha (47)')
  assert.equal(b.vencimentoDoFator(1000, HOJE), '2025-02-22'); assert.equal(b.vencimentoDoFator(9999, new Date('2024-06-01')), '2025-02-21')
  assert.equal(b.vencimentoDoFator(0, HOJE), null)
})
test('linha com UM número errado é recusada (não inventa)', () => {
  for (const pos of [3, 15, 27, 40]) {
    const l = B2.linha.split(''); l[pos] = String((Number(l[pos]) + 1) % 10)
    const r = b.lerCodigoBoleto(l.join(''), HOJE)
    assert.equal(r.valido, false, `posição ${pos}`); assert.ok(r.motivo)
  }
  assert.equal(b.lerCodigoBoleto('123', HOJE).valido, false)
})
test('conta de consumo (arrecadação, 48 números) valida os 4 blocos e o valor', () => {
  const corpo = '826' // 8 = arrecadação, 2 = segmento, 6 = valor efetivo (módulo 10)
  const resto = String(15790).padStart(11, '0') + '00010000002026121512345678901'
  const sem = corpo + resto
  const barras = sem.slice(0, 3) + b.mod10(sem) + sem.slice(3)
  const r = b.lerCodigoBoleto(barras, HOJE)
  assert.equal(r.valido, true); assert.equal(r.tipo, 'arrecadacao'); assert.equal(r.valor, 157.9); assert.equal(r.vencimento, null)
  assert.equal(b.lerCodigoBoleto(r.linha_digitavel, HOJE).valor, 157.9)
})
test('CNPJ: numérico e alfanumérico conferidos; valores e datas em português', () => {
  assert.equal(b.cnpjValido('11.222.333/0001-81'), true); assert.equal(b.cnpjValido('11.222.333/0001-80'), false); assert.equal(b.cnpjValido('11111111111111'), false)
  assert.equal(b.cnpjValido('12.ABC.345/01DE-35'), true)
  assert.equal(b.lerValor('R$ 1.500,00'), 1500); assert.equal(b.lerValor('0,00'), null); assert.equal(b.lerData('29/12/2027'), '2027-12-29'); assert.equal(b.lerData('30/02/2027'), null)
  assert.deepEqual(b.codigosNoTexto(`Pague até ... ${fmtLinha(B3.linha)} Beneficiário`), [B3.linha])
})

// ── montagem da proposta (o que aparece na conferência) ──
const arq = (n, tipo = 'image/jpeg') => ({ path: `E1/2026-12/${n}`, nome: n, mime: tipo })
test('TESTE 1 — leitura de UM boleto: empresa, valor e vencimento; o código manda no valor', () => {
  const p = montarProposta([{ arquivo: arq('b.jpg'), ia: [{ tipo: 'boleto', fornecedor_nome: 'EMPRESA TMP', cnpj: '11.222.333/0001-81', boletos: [{ beneficiario: 'EMPRESA TMP', linha_digitavel: fmtLinha(B1.linha), valor: 500, vencimento: '2027-12-23', numero_documento: '123' }] }] }], { hoje: HOJE })
  assert.equal(p.fornecedor.nome, 'EMPRESA TMP'); assert.equal(p.fornecedor.cnpj, '11222333000181')
  assert.equal(p.boletos.length, 1)
  const x = p.boletos[0]
  assert.equal(x.valor, 500); assert.equal(x.vencimento, '2027-12-23'); assert.equal(x.conferido_pelo_codigo, true); assert.deepEqual(x.duvidas, []); assert.equal(x.numero, '123')
})
test('TESTE 2 — três boletos da mesma empresa (vários arquivos) somam R$ 1.500,00', () => {
  const ent = [B1, B2, B3].map((bo, i) => ({ arquivo: arq(`b${i}.jpg`), ia: [{ tipo: 'boleto', fornecedor_nome: 'EMPRESA TMP', cnpj: '11222333000181', boletos: [{ linha_digitavel: bo.linha, valor: 500 }] }] }))
  const p = montarProposta(ent, { hoje: HOJE })
  assert.equal(p.boletos.length, 3); assert.equal(p.total_boletos, 1500)
  assert.deepEqual(p.boletos.map((x) => x.vencimento), ['2027-12-23', '2027-12-29', '2028-01-23'])
})
test('TESTE 3 — nota fiscal vinculada aos boletos; aviso se a soma não bate com a nota', () => {
  const nota = { arquivo: arq('nf.pdf', 'application/pdf'), ia: [{ tipo: 'nota_fiscal', fornecedor_nome: 'EMPRESA TMP LTDA', cnpj: '11222333000181', numero_nota: '4521', valor_nota: 1500 }] }
  const bols = [B1, B2, B3].map((bo, i) => ({ arquivo: arq(`b${i}.jpg`), ia: [{ tipo: 'boleto', boletos: [{ beneficiario: 'EMPRESA TMP', linha_digitavel: bo.linha }] }] }))
  const p = montarProposta([nota, ...bols], { hoje: HOJE })
  assert.equal(p.nota.numero, '4521'); assert.equal(p.nota.valor, 1500); assert.equal(p.nota.arquivo, 'E1/2026-12/nf.pdf')
  assert.equal(p.fornecedor.nome, 'EMPRESA TMP LTDA', 'nome da nota tem prioridade'); assert.equal(p.boletos.length, 3)
  assert.ok(!p.avisos.some((a) => /soma dos boletos/.test(a)))
  const p2 = montarProposta([nota, ...bols.slice(0, 2)], { hoje: HOJE })
  assert.ok(p2.avisos.some((a) => /soma dos boletos \(R\$ 1000\.00\) é diferente do valor da nota/.test(a)))
})
test('ilegível ou duvidoso: NÃO inventa — fica vazio e marcado para conferir', () => {
  const l = B1.linha.split(''); l[20] = String((Number(l[20]) + 3) % 10)
  const p = montarProposta([{ arquivo: arq('ruim.jpg'), ia: [{ tipo: 'boleto', fornecedor_nome: null, boletos: [{ linha_digitavel: l.join(''), valor: null, vencimento: null }], duvidas: ['foto tremida'] }] }], { hoje: HOJE })
  const x = p.boletos[0]
  assert.equal(x.valor, null); assert.equal(x.vencimento, null); assert.equal(x.conferido_pelo_codigo, false); assert.equal(x.codigo_barras, null)
  assert.ok(x.duvidas.some((d) => /não confere/.test(d))); assert.ok(x.duvidas.includes('foto tremida'))
  assert.ok(p.avisos.some((a) => /nome da empresa/.test(a)))
})
test('valor impresso diferente do código: usa o código e avisa', () => {
  const p = montarProposta([{ arquivo: arq('b.jpg'), ia: [{ tipo: 'boleto', fornecedor_nome: 'X', boletos: [{ linha_digitavel: B1.linha, valor: 5000, vencimento: '2027-12-24' }] }] }], { hoje: HOJE })
  const x = p.boletos[0]
  assert.equal(x.valor, 500); assert.equal(x.vencimento, '2027-12-23'); assert.equal(x.duvidas.length, 2)
})
test('sem IA: lê de graça a linha do PDF e o código de barras da câmera', () => {
  const p = montarProposta([
    { arquivo: arq('b.pdf', 'application/pdf'), semIa: true, pistas: { texto: `EMPRESA TMP CNPJ 11.222.333/0001-81 ${fmtLinha(B1.linha)}` } },
    { arquivo: arq('c.jpg'), semIa: true, pistas: { codigos: [B2.barras] } },
    { arquivo: arq('d.jpg'), semIa: true, pistas: {} }], { hoje: HOJE })
  assert.equal(p.boletos.length, 2); assert.equal(p.fornecedor.cnpj, '11222333000181'); assert.equal(p.fornecedor.nome, null)
  assert.ok(p.avisos.some((a) => /d\.jpg: sem a IA ligada/.test(a)))
})
test('a IA leu errado mas a câmera leu o código certo: usa o código conferido', () => {
  const p = montarProposta([{ arquivo: arq('b.jpg'), pistas: { codigos: [B2.barras] }, ia: [{ tipo: 'boleto', fornecedor_nome: 'X', boletos: [{ linha_digitavel: '1234', valor: 500 }] }] }], { hoje: HOJE })
  assert.equal(p.boletos.length, 1); assert.equal(p.boletos[0].codigo_barras, B2.barras); assert.equal(p.boletos[0].vencimento, '2027-12-29')
})
test('TESTE 5 (parte 1) — o mesmo boleto enviado 2 vezes (foto + PDF) fica marcado como repetido', () => {
  const p = montarProposta([
    { arquivo: arq('b.jpg'), ia: [{ tipo: 'boleto', fornecedor_nome: 'X', boletos: [{ linha_digitavel: B1.linha }] }] },
    { arquivo: arq('b.pdf', 'application/pdf'), ia: [{ tipo: 'boleto', fornecedor_nome: 'X', boletos: [{ linha_digitavel: B1.barras }] }] }], { hoje: HOJE })
  assert.equal(p.boletos.length, 2); assert.equal(p.boletos[1].repetido_no_envio, true); assert.equal(p.total_boletos, 500)
})
test('resposta da IA com texto em volta ainda é lida; lixo é recusado', () => {
  assert.deepEqual(extrairJson('Aqui está:\n{"documentos":[]}\nfim'), { documentos: [] }); assert.equal(extrairJson('não sei'), null)
})

// ── rota (segurança, fornecedor existente/novo, duplicidade no banco, IA) ──
function servidor({ iaResposta, semChave = false, fornecedores = [], contas = [], usuario = {} } = {}) {
  const chamadasIa = [], baixados = []
  const tabelas = { fin_fornecedores: fornecedores, fin_contas_pagar: contas, empresas: [{ id: 'E1', status: 'ativo' }, { id: 'E2', status: 'ativo' }],
    users: [{ id: 'u1', auth_id: 'auth-1', active: true, empresa_id: 'E1', role: 'admin', ...usuario }, { id: 'u2', auth_id: 'auth-2', active: true, empresa_id: 'E2', role: 'admin' }] }
  function consulta(nome) {
    const f = []; let lim = null
    const q = {
      select() { return q }, eq(c, v) { f.push((r) => r[c] === v); return q }, in(c, vs) { f.push((r) => vs.includes(r[c])); return q },
      ilike(c, v) { f.push((r) => String(r[c]).toLowerCase() === String(v).toLowerCase()); return q }, limit(n) { lim = n; return q },
      maybeSingle() { const d = (tabelas[nome] || []).filter((r) => f.every((g) => g(r))); return Promise.resolve({ data: d[0] || null, error: null }) },
      then(ok, ko) { let d = (tabelas[nome] || []).filter((r) => f.every((g) => g(r))); if (lim) d = d.slice(0, lim); return Promise.resolve({ data: d, error: null }).then(ok, ko) }
    }
    return q
  }
  const sb = {
    auth: { getUser: async (t) => ({ data: { user: t === 'tok-1' ? { id: 'auth-1' } : t === 'tok-2' ? { id: 'auth-2' } : null }, error: null }) },
    from: consulta,
    storage: { from: () => ({ download: async (p) => { baixados.push(p); return { data: new Blob([Buffer.from('imagem-falsa')]), error: null } } }) }
  }
  const http = { post: async (url, corpo, opc) => { chamadasIa.push({ url, corpo, opc }); return { data: { content: [{ type: 'text', text: JSON.stringify(iaResposta || { documentos: [] }) }] } } } }
  const app = express(); app.use(express.json())
  app.use(criarRotasFinanceiroDocumentos({ sb, http, env: semChave ? {} : { ANTHROPIC_API_KEY: 'chave-teste' }, log: () => {}, agora: () => HOJE }))
  return new Promise((res) => { const s = app.listen(0, () => res({ url: `http://127.0.0.1:${s.address().port}`, fechar: () => s.close(), chamadasIa, baixados })) })
}
const post = (url, corpo, tok = 'tok-1') => fetch(url + '/api/financeiro/documentos/ler', { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(corpo) }).then(async (r) => ({ status: r.status, j: await r.json() }))
const iaTres = { documentos: [{ tipo: 'nota_fiscal', fornecedor_nome: 'EMPRESA TMP', cnpj: '11222333000181', numero_nota: '4521', valor_nota: 1500 }, { tipo: 'boleto', fornecedor_nome: 'EMPRESA TMP', cnpj: '11222333000181', boletos: [B1, B2, B3].map((x) => ({ linha_digitavel: x.linha, valor: 500 })) }] }

test('TESTE 4 — fornecedor EXISTENTE é achado pelo CNPJ; fornecedor NOVO vem sem cadastro', async () => {
  let s = await servidor({ iaResposta: iaTres, fornecedores: [{ id: 'F1', empresa_id: 'E1', nome: 'Empresa TMP (cadastro)', cnpj: '11222333000181' }, { id: 'F9', empresa_id: 'E2', nome: 'de outra empresa', cnpj: '11222333000181' }] })
  try {
    const r = await post(s.url, { arquivos: [{ path: 'E1/2026-12/tudo.jpg', leitura_path: 'E1/2026-12/tudo-leitura.jpg', mime: 'image/jpeg', nome: 'tudo.jpg' }] })
    assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.j.proposta.fornecedor.existente.id, 'F1')
    assert.equal(r.j.proposta.boletos.length, 3); assert.equal(r.j.proposta.nota.numero, '4521')
    assert.deepEqual(s.baixados, ['E1/2026-12/tudo-leitura.jpg'], 'a IA lê a cópia reduzida; o original fica guardado')
    const env = s.chamadasIa[0]; assert.equal(env.opc.headers['x-api-key'], 'chave-teste'); assert.equal(env.corpo.temperature, 0); assert.equal(env.corpo.messages[0].content[0].type, 'image')
  } finally { s.fechar() }
  s = await servidor({ iaResposta: iaTres })
  try { const r = await post(s.url, { arquivos: [{ path: 'E1/x.pdf', mime: 'application/pdf', nome: 'x.pdf' }] }); assert.equal(r.j.proposta.fornecedor.existente, null); assert.equal(s.chamadasIa[0].corpo.messages[0].content[0].type, 'document') } finally { s.fechar() }
})
test('TESTE 5 (parte 2) — boleto JÁ cadastrado no banco volta marcado (não será gravado de novo); outra empresa não conta', async () => {
  const s = await servidor({ iaResposta: iaTres, contas: [{ id: 'C1', empresa_id: 'E1', fornecedor: 'EMPRESA TMP', valor: 500, vencimento: '2027-12-29', status: 'pendente', codigo_barras: B2.barras },
    { id: 'C2', empresa_id: 'E2', fornecedor: 'outra', valor: 500, vencimento: '2027-12-23', status: 'pendente', codigo_barras: B1.barras }] })
  try {
    const r = await post(s.url, { arquivos: [{ path: 'E1/a.jpg', mime: 'image/jpeg', nome: 'a.jpg' }] })
    const marcados = r.j.proposta.boletos.filter((x) => x.ja_cadastrado)
    assert.equal(marcados.length, 1); assert.equal(marcados[0].codigo_barras, B2.barras); assert.match(marcados[0].duvidas[0], /JÁ está cadastrado/)
  } finally { s.fechar() }
})
test('TESTE 9 — isolamento: arquivo de outra empresa, sem login, vendedor externo e tipo estranho são recusados', async () => {
  let s = await servidor({ iaResposta: iaTres })
  try {
    assert.equal((await post(s.url, { arquivos: [{ path: 'E2/2026-12/dela.jpg', mime: 'image/jpeg' }] })).status, 403)
    assert.equal((await post(s.url, { arquivos: [{ path: 'E1/a.jpg', leitura_path: 'E2/b.jpg', mime: 'image/jpeg' }] })).status, 403)
    assert.equal((await post(s.url, { arquivos: [{ path: 'E1/../E2/a.jpg', mime: 'image/jpeg' }] })).status, 403)
    assert.equal((await post(s.url, { arquivos: [{ path: 'E1/a.jpg', mime: 'image/jpeg' }] }, null)).status, 401)
    assert.equal((await post(s.url, { arquivos: [{ path: 'E1/a.exe', mime: 'application/x-msdownload' }] })).status, 400)
    assert.equal((await post(s.url, { arquivos: [] })).status, 400)
    assert.equal(s.chamadasIa.length, 0, 'nada foi enviado à IA')
    const r2 = await post(s.url, { arquivos: [{ path: 'E2/x.jpg', mime: 'image/jpeg' }] }, 'tok-2'); assert.equal(r2.status, 200, 'a empresa 2 lê a própria pasta')
  } finally { s.fechar() }
  s = await servidor({ usuario: { is_vendedor_externo: true } })
  try { assert.equal((await post(s.url, { arquivos: [{ path: 'E1/a.jpg', mime: 'image/jpeg' }] })).status, 403) } finally { s.fechar() }
  assert.equal(caminhoDaEmpresa('E1/2026-12/a.jpg', 'E1'), true); assert.equal(caminhoDaEmpresa('E10/a.jpg', 'E1'), false)
})
test('sem chave da IA: a rota funciona com as pistas grátis e não chama a IA', async () => {
  const s = await servidor({ semChave: true })
  try {
    const r = await post(s.url, { arquivos: [{ path: 'E1/b.pdf', mime: 'application/pdf', nome: 'b.pdf', pistas: { texto: fmtLinha(B1.linha) } }] })
    assert.equal(r.status, 200); assert.equal(r.j.ia_ligada, false); assert.equal(r.j.proposta.boletos[0].valor, 500); assert.equal(s.chamadasIa.length, 0)
  } finally { s.fechar() }
})

test('TESTE 7 — aviso de vencimento: o mesmo aviso, agora com vencimento e nº do boleto', () => {
  const { textoAvisoVencimento } = require('../src/financeiro/aviso')
  assert.equal(textoAvisoVencimento([{ fornecedor: 'EMPRESA TMP', valor: 500, vencimento: '2027-12-23', numero_boleto: '123', documento: 'NF 4521 - Boleto 1/3' }], '2027-12-23', 500),
    'EMPRESA TMP — R$ 500.00 — vence hoje (23/12/2027) — boleto nº 123')
  assert.equal(textoAvisoVencimento([{ fornecedor: 'Conta antiga', valor: 120, vencimento: '2027-12-20' }], '2027-12-23', 120), 'Conta antiga — R$ 120.00 — venceu em 20/12/2027')
  assert.equal(textoAvisoVencimento([{ fornecedor: 'A', valor: 500, vencimento: '2027-12-23', numero_boleto: '1' }, { fornecedor: 'B', valor: 80, vencimento: '2027-12-21' }], '2027-12-23', 580),
    'Total de R$ 580.00 — A R$ 500.00 (23/12/2027, nº 1); B R$ 80.00 (21/12/2027)')
})

test('pedido grande (texto de PDF enorme): a tela encurta antes; o servidor também corta o texto recebido', async () => {
  const s = await servidor({ semChave: true })
  try {
    const texto = 'x'.repeat(60000) + ' ' + fmtLinha(B1.linha)
    const r = await post(s.url, { arquivos: [{ path: 'E1/b.pdf', mime: 'application/pdf', nome: 'b.pdf', pistas: { texto: fmtLinha(B2.linha) + ' ' + texto.slice(0, 20000) } }] })
    assert.equal(r.status, 200); assert.equal(r.j.proposta.boletos[0].vencimento, '2027-12-29')
  } finally { s.fechar() }
})
