// TMP10 — Contas a Pagar: regras EXATAS de boleto, código de barras e CNPJ (sem IA, sem custo).
//
// Tudo aqui é cálculo determinístico, com os dígitos verificadores oficiais (Febraban / Receita Federal).
// Quando um número não confere, a função NÃO inventa: devolve { valido: false, motivo } para a conferência manual.
//
//   Boleto bancário  → linha digitável de 47 números ou código de barras de 44 (começa com o código do banco)
//   Arrecadação      → contas de consumo / tributos: linha de 48 números ou código de 44 que começa com 8
//
// Fator de vencimento: contado desde 07/10/1997. Chegou a 9999 em 21/02/2025 e RECOMEÇOU em 1000 no dia 22/02/2025.
// Por isso um mesmo fator pode ser de duas datas; usamos a mais próxima da data de hoje (regra da Febraban).
'use strict'

const BASE_ANTIGA = Date.UTC(1997, 9, 7) // 07/10/1997
const BASE_NOVA = Date.UTC(2025, 1, 22) - 1000 * 86400000 // fator 1000 = 22/02/2025
const DIA = 86400000

function digitos(s) { return String(s === null || s === undefined ? '' : s).replace(/\D/g, '') }
function isoDeMs(ms) { return new Date(ms).toISOString().slice(0, 10) }

// ── dígitos verificadores ──
function mod10(num) {
  let soma = 0, peso = 2
  for (let i = num.length - 1; i >= 0; i--) {
    let p = Number(num[i]) * peso
    if (p > 9) p = Math.floor(p / 10) + (p % 10)
    soma += p
    peso = peso === 2 ? 1 : 2
  }
  const r = soma % 10
  return r === 0 ? 0 : 10 - r
}
// módulo 11 do código de barras bancário (resto 0, 1 ou 10 → 1)
function mod11Banco(num) {
  let soma = 0, peso = 2
  for (let i = num.length - 1; i >= 0; i--) { soma += Number(num[i]) * peso; peso = peso === 9 ? 2 : peso + 1 }
  const dv = 11 - (soma % 11)
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv
}
// módulo 11 da arrecadação (resto 0 ou 1 → 0; resto 10 → 1)
function mod11Arrecadacao(num) {
  let soma = 0, peso = 2
  for (let i = num.length - 1; i >= 0; i--) { soma += Number(num[i]) * peso; peso = peso === 9 ? 2 : peso + 1 }
  const r = soma % 11
  if (r === 0 || r === 1) return 0
  if (r === 10) return 1
  return 11 - r
}

// fator → data (escolhe, entre as duas possíveis, a mais próxima de hoje)
function vencimentoDoFator(fator, hoje = new Date()) {
  const f = Number(fator)
  if (!Number.isInteger(f) || f <= 0) return null // 0000 = boleto sem vencimento definido
  const ref = Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate())
  const candidatos = [BASE_ANTIGA + f * DIA]
  if (f >= 1000) candidatos.push(BASE_NOVA + f * DIA)
  candidatos.sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref))
  return isoDeMs(candidatos[0])
}

// ── boleto bancário ──
function barrasDaLinhaBancaria(l) {
  return l.slice(0, 4) + l.slice(32, 33) + l.slice(33, 47) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31)
}
function linhaDasBarrasBancaria(b) {
  const c1 = b.slice(0, 4) + b.slice(19, 24), c2 = b.slice(24, 34), c3 = b.slice(34, 44)
  return c1 + mod10(c1) + c2 + mod10(c2) + c3 + mod10(c3) + b.slice(4, 5) + b.slice(5, 19)
}
function lerBancario(barras, hoje) {
  if (mod11Banco(barras.slice(0, 4) + barras.slice(5)) !== Number(barras[4])) return { valido: false, tipo: 'bancario', motivo: 'dígito verificador do código de barras não confere' }
  const fator = barras.slice(5, 9), centavos = Number(barras.slice(9, 19))
  return {
    valido: true, tipo: 'bancario', codigo_barras: barras, linha_digitavel: linhaDasBarrasBancaria(barras), banco: barras.slice(0, 3),
    valor: centavos > 0 ? centavos / 100 : null, vencimento: vencimentoDoFator(fator, hoje)
  }
}

// ── arrecadação (concessionárias, tributos) ──
function lerArrecadacao(barras, linhaInformada) {
  const id = barras[2]
  const usa10 = id === '6' || id === '7'
  if (!usa10 && id !== '8' && id !== '9') return { valido: false, tipo: 'arrecadacao', motivo: 'código de arrecadação com identificador de valor desconhecido' }
  const dvCalc = usa10 ? mod10(barras.slice(0, 3) + barras.slice(4)) : mod11Arrecadacao(barras.slice(0, 3) + barras.slice(4))
  if (dvCalc !== Number(barras[3])) return { valido: false, tipo: 'arrecadacao', motivo: 'dígito verificador do código de barras não confere' }
  const blocos = [0, 1, 2, 3].map((i) => barras.slice(i * 11, i * 11 + 11))
  const linha = linhaInformada || blocos.map((bl) => bl + (usa10 ? mod10(bl) : mod11Arrecadacao(bl))).join('')
  const efetivo = id === '6' || id === '8' // 7 e 9 = valor de referência (não é o valor a pagar)
  const centavos = Number(barras.slice(4, 15))
  return { valido: true, tipo: 'arrecadacao', codigo_barras: barras, linha_digitavel: linha, valor: efetivo && centavos > 0 ? centavos / 100 : null, vencimento: null }
}

// Entrada: linha digitável (47 ou 48) OU código de barras (44), com ou sem pontos/espaços.
function lerCodigoBoleto(entrada, hoje = new Date()) {
  const d = digitos(entrada)
  if (!d) return { valido: false, motivo: 'sem código do boleto' }
  if (d.length === 47) {
    if (d[0] === '8') return { valido: false, motivo: 'linha digitável com 47 números não pode começar com 8' }
    const campos = [[d.slice(0, 9), d[9]], [d.slice(10, 20), d[20]], [d.slice(21, 31), d[31]]]
    for (let i = 0; i < 3; i++) if (mod10(campos[i][0]) !== Number(campos[i][1])) return { valido: false, tipo: 'bancario', motivo: `campo ${i + 1} da linha digitável não confere (número lido errado?)` }
    return lerBancario(barrasDaLinhaBancaria(d), hoje)
  }
  if (d.length === 48) {
    if (d[0] !== '8') return { valido: false, motivo: 'linha de arrecadação (48 números) deve começar com 8' }
    const usa10 = d[2] === '6' || d[2] === '7'
    const blocos = [0, 1, 2, 3].map((i) => d.slice(i * 12, i * 12 + 11))
    for (let i = 0; i < 4; i++) {
      const dv = usa10 ? mod10(blocos[i]) : mod11Arrecadacao(blocos[i])
      if (dv !== Number(d[i * 12 + 11])) return { valido: false, tipo: 'arrecadacao', motivo: `bloco ${i + 1} da linha não confere (número lido errado?)` }
    }
    return lerArrecadacao(blocos.join(''), d)
  }
  if (d.length === 44) return d[0] === '8' ? lerArrecadacao(d) : lerBancario(d, hoje)
  return { valido: false, motivo: `código com ${d.length} números (boleto tem 44, 47 ou 48)` }
}

// ── CNPJ (numérico e o novo alfanumérico, válido desde julho de 2026) ──
function normalizarCnpj(s) { return String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '') }
function cnpjValido(s) {
  const c = normalizarCnpj(s)
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false
  const val = (ch) => ch.charCodeAt(0) - 48
  const dv = (base) => {
    let soma = 0, peso = 2
    for (let i = base.length - 1; i >= 0; i--) { soma += val(base[i]) * peso; peso = peso === 9 ? 2 : peso + 1 }
    const r = soma % 11
    return r < 2 ? 0 : 11 - r
  }
  const d1 = dv(c.slice(0, 12)), d2 = dv(c.slice(0, 12) + d1)
  return d1 === Number(c[12]) && d2 === Number(c[13])
}
function formatarCnpj(s) {
  const c = normalizarCnpj(s)
  return c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c
}

// ── valores e datas escritos ──
function lerValor(v) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null
  let s = String(v).replace(/[^\d.,-]/g, '')
  if (!s) return null
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.') // 1.234,56 → 1234.56
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}
function lerData(v) {
  if (!v) return null
  const s = String(v).trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  let a, me, d
  if (m) { a = +m[1]; me = +m[2]; d = +m[3] } else {
    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/)
    if (!m) return null
    d = +m[1]; me = +m[2]; a = +m[3]; if (a < 100) a += 2000
  }
  const dt = new Date(Date.UTC(a, me - 1, d))
  if (dt.getUTCFullYear() !== a || dt.getUTCMonth() !== me - 1 || dt.getUTCDate() !== d || a < 2000 || a > 2100) return null
  return isoDeMs(dt.getTime())
}

// ── pistas lidas de graça no navegador (texto do PDF e códigos de barras da foto) ──
const RE_LINHA_BANCARIA = /\b(\d{5})[.\s]?(\d{5})\s+(\d{5})[.\s]?(\d{6})\s+(\d{5})[.\s]?(\d{6})\s+(\d)\s+(\d{14})\b/g
const RE_LINHA_ARRECADACAO = /\b8\d{10}[\s-]?\d\s+\d{11}[\s-]?\d\s+\d{11}[\s-]?\d\s+\d{11}[\s-]?\d\b/g
const RE_CNPJ = /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g
function codigosNoTexto(texto) {
  const t = String(texto || '')
  const achados = []
  for (const re of [RE_LINHA_BANCARIA, RE_LINHA_ARRECADACAO]) for (const m of t.matchAll(re)) achados.push(digitos(m[0]))
  // linha "colada" sem espaços (47/48 números seguidos)
  for (const m of t.matchAll(/\b\d{47,48}\b/g)) achados.push(m[0])
  return [...new Set(achados)]
}
function cnpjsNoTexto(texto) {
  return [...new Set([...String(texto || '').matchAll(RE_CNPJ)].map((m) => normalizarCnpj(m[0])).filter(cnpjValido))]
}

module.exports = { digitos, mod10, mod11Banco, mod11Arrecadacao, vencimentoDoFator, lerCodigoBoleto, linhaDasBarrasBancaria, barrasDaLinhaBancaria,
  normalizarCnpj, cnpjValido, formatarCnpj, lerValor, lerData, codigosNoTexto, cnpjsNoTexto }
