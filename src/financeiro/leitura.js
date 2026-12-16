// TMP10 — Contas a Pagar: leitura de fotos e PDFs de notas fiscais e boletos.
//
// Ordem de confiança (nada é inventado):
//   1. Código de barras / linha digitável com dígito verificador CONFERIDO → valor e vencimento EXATOS (regra da Febraban).
//   2. O que a IA leu da imagem (nome da empresa, CNPJ, nº da nota, valores) → sempre passa pela conferência.
//   3. O que não deu para ler fica vazio e marcado como "conferir" — a pessoa completa na tela antes de gravar.
//
// A IA (Claude, da Anthropic) só é usada se o servidor tiver ANTHROPIC_API_KEY. Sem a chave, a leitura continua
// funcionando com as pistas grátis (texto do PDF e código de barras lido pela câmera), e o resto fica para a conferência.
'use strict'

const { lerCodigoBoleto, normalizarCnpj, cnpjValido, formatarCnpj, lerValor, lerData, codigosNoTexto, cnpjsNoTexto, digitos } = require('./boleto')

const URL_IA = 'https://api.anthropic.com/v1/messages'
const MODELO_PADRAO = 'claude-sonnet-5-5'

const INSTRUCAO = `Você lê documentos fiscais brasileiros (boleto bancário, conta de consumo, DANFE / nota fiscal) para um sistema de contas a pagar.
Responda SOMENTE com um JSON válido, sem texto antes ou depois, neste formato:
{"documentos":[{"tipo":"boleto"|"nota_fiscal"|"outro",
 "fornecedor_nome":string|null, "cnpj":string|null,
 "numero_nota":string|null, "valor_nota":number|null, "data_emissao":"AAAA-MM-DD"|null,
 "boletos":[{"beneficiario":string|null, "cnpj_beneficiario":string|null, "linha_digitavel":string|null, "valor":number|null, "vencimento":"AAAA-MM-DD"|null, "numero_documento":string|null, "nosso_numero":string|null}],
 "duvidas":[string]}]}
Regras OBRIGATÓRIAS:
- NUNCA invente nem complete dados. Se uma informação estiver ilegível, cortada, borrada ou ausente, use null e explique em "duvidas".
- Copie a linha digitável EXATAMENTE como impressa (todos os números, na ordem). Se faltar ou estiver ilegível qualquer número, use null.
- No boleto, o fornecedor é o BENEFICIÁRIO (quem recebe), não o pagador/sacado. Na nota fiscal, é o EMITENTE.
- Uma imagem pode ter vários documentos (ex.: vários boletos na mesma foto ou páginas do PDF): liste cada um.
- Uma nota fiscal pode ter duplicatas/parcelas impressas: NÃO as transforme em boletos; boletos só se houver boleto de verdade.
- Valores em número com ponto decimal (ex.: 1500.00). Datas no formato AAAA-MM-DD.`

function criarLeitura({ http, env = process.env, log = console.log, agora = () => new Date() }) {
  const chave = env.ANTHROPIC_API_KEY || ''
  const modelo = env.FIN_IA_MODELO || MODELO_PADRAO
  const iaLigada = !!chave

  // envia UM arquivo à IA e devolve a lista de documentos lidos (ou lança erro com mensagem clara)
  async function lerComIA({ base64, mime }) {
    const bloco = mime === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
      : { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } }
    let r
    try {
      r = await http.post(URL_IA, {
        model: modelo, max_tokens: 4000, temperature: 0, system: INSTRUCAO,
        messages: [{ role: 'user', content: [bloco, { type: 'text', text: 'Leia este documento e responda só com o JSON pedido.' }] }]
      }, { headers: { 'x-api-key': chave, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, timeout: 90000 })
    } catch (e) {
      const st = e && e.response && e.response.status
      log(`[FIN-DOCS] IA respondeu ${st || 'sem resposta'}: ${String(e && e.response && e.response.data && JSON.stringify(e.response.data) || e.message).slice(0, 300)}`)
      const err = new Error(st === 401 ? 'A chave da IA está inválida (ANTHROPIC_API_KEY).' : st === 429 ? 'A IA está ocupada agora. Tente de novo em 1 minuto.' : 'A IA não conseguiu ler este arquivo agora.')
      err.status = 502
      throw err
    }
    const texto = ((r && r.data && r.data.content) || []).filter((c) => c.type === 'text').map((c) => c.text).join('')
    const json = extrairJson(texto)
    if (!json || !Array.isArray(json.documentos)) { const err = new Error('A IA devolveu uma leitura incompleta deste arquivo.'); err.status = 502; throw err }
    return json.documentos
  }

  return { iaLigada, modelo, lerComIA, montarProposta: (entradas, opcoes) => montarProposta(entradas, { hoje: agora(), ...opcoes }) }
}

function extrairJson(texto) {
  const s = String(texto || '')
  const i = s.indexOf('{'), f = s.lastIndexOf('}')
  if (i < 0 || f <= i) return null
  try { return JSON.parse(s.slice(i, f + 1)) } catch (e) { return null }
}

const txt = (v, max = 200) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().slice(0, max))

// Junta o que foi lido de cada arquivo numa proposta de cadastro para a tela de conferência.
// entradas: [{ arquivo: {path, nome, mime}, ia: [documentos da IA] | null, erroIa: string|null, pistas: {texto, codigos} }]
function montarProposta(entradas, { hoje = new Date() } = {}) {
  const boletos = [], notas = [], avisos = []
  const fornecedores = [] // candidatos {nome, cnpj, origem}

  for (const ent of entradas) {
    const arq = ent.arquivo
    if (ent.erroIa) avisos.push(`${arq.nome}: ${ent.erroIa}`)
    const pistas = ent.pistas || {}
    const codigosGratis = [...new Set([...(pistas.codigos || []).map(digitos), ...codigosNoTexto(pistas.texto)])].filter((c) => [44, 47, 48].includes(c.length))
    for (const c of cnpjsNoTexto(pistas.texto)) fornecedores.push({ nome: null, cnpj: c, origem: 'texto' })
    const docsIa = Array.isArray(ent.ia) ? ent.ia : []
    const usados = new Set()

    for (const d of docsIa) {
      const tipo = d && d.tipo
      const nomeDoc = txt(d.fornecedor_nome), cnpjDoc = cnpjValido(d.cnpj) ? normalizarCnpj(d.cnpj) : null
      if (nomeDoc || cnpjDoc) fornecedores.push({ nome: nomeDoc, cnpj: cnpjDoc, origem: tipo === 'nota_fiscal' ? 'nota' : 'boleto' })
      if (d.cnpj && !cnpjDoc) avisos.push(`${arq.nome}: o CNPJ lido (${txt(d.cnpj, 30)}) não confere — conferir.`)
      if (tipo === 'nota_fiscal') {
        notas.push({ arquivo: arq.path, nome_arquivo: arq.nome, numero: txt(d.numero_nota, 30), valor: lerValor(d.valor_nota), emissao: lerData(d.data_emissao),
          fornecedor_nome: nomeDoc, cnpj: cnpjDoc, duvidas: (d.duvidas || []).map((x) => txt(x, 200)).filter(Boolean) })
      }
      for (const bIa of (Array.isArray(d.boletos) ? d.boletos : [])) {
        const linhaIa = digitos(bIa.linha_digitavel)
        // se a IA leu uma linha que não confere, tenta um código lido de graça (câmera / texto do PDF) que confira
        let cod = linhaIa ? lerCodigoBoleto(linhaIa, hoje) : null
        if ((!cod || !cod.valido) && codigosGratis.length) {
          for (const c of codigosGratis) { const k = lerCodigoBoleto(c, hoje); if (k.valido && !usados.has(k.codigo_barras)) { cod = k; break } }
        }
        if (cod && cod.valido) usados.add(cod.codigo_barras)
        const cnpjBen = cnpjValido(bIa.cnpj_beneficiario) ? normalizarCnpj(bIa.cnpj_beneficiario) : null
        if (txt(bIa.beneficiario) || cnpjBen) fornecedores.push({ nome: txt(bIa.beneficiario), cnpj: cnpjBen, origem: 'boleto' })
        boletos.push(montarBoleto({ arq, cod, valorIa: lerValor(bIa.valor), vencIa: lerData(bIa.vencimento), numero: txt(bIa.numero_documento, 60) || txt(bIa.nosso_numero, 60),
          linhaIa, duvidasIa: (d.duvidas || []).map((x) => txt(x, 200)).filter(Boolean) }))
      }
    }
    // códigos lidos de graça que a IA não usou (ou leitura sem IA): cada um vira um boleto
    for (const c of codigosGratis) {
      const k = lerCodigoBoleto(c, hoje)
      if (!k.valido || usados.has(k.codigo_barras)) continue
      usados.add(k.codigo_barras)
      boletos.push(montarBoleto({ arq, cod: k, valorIa: null, vencIa: null, numero: null, linhaIa: null, duvidasIa: [] }))
    }
    if (!docsIa.length && !codigosGratis.length) {
      avisos.push(ent.semIa ? `${arq.nome}: sem a IA ligada, não deu para ler esta imagem — preencha na conferência.` : `${arq.nome}: nenhum boleto ou nota encontrado neste arquivo — confira.`)
    }
  }

  // o mesmo boleto enviado duas vezes (ex.: foto e PDF) → fica um só
  const vistos = new Map()
  for (const b of boletos) {
    if (!b.codigo_barras) continue
    if (vistos.has(b.codigo_barras)) { b.repetido_no_envio = true; b.duvidas.push('Este boleto apareceu mais de uma vez nos arquivos enviados: será cadastrado uma vez só.') } else vistos.set(b.codigo_barras, b)
  }
  const fornecedor = escolherFornecedor(fornecedores)
  if (!fornecedor.nome) avisos.push('Não deu para ler o nome da empresa: preencha na conferência.')
  if (fornecedor.cnpjs_diferentes) avisos.push('Os documentos têm CNPJs diferentes: confira se são mesmo da mesma empresa.')
  const nota = notas[0] || null
  if (notas.length > 1) avisos.push(`Vieram ${notas.length} notas fiscais: só a primeira foi vinculada — confira.`)
  const unicos = boletos.filter((b) => !b.repetido_no_envio)
  const totalBoletos = Math.round(unicos.reduce((s, b) => s + (b.valor || 0), 0) * 100) / 100
  if (nota && nota.valor && unicos.length && Math.abs(totalBoletos - nota.valor) > 0.009) avisos.push(`A soma dos boletos (R$ ${totalBoletos.toFixed(2)}) é diferente do valor da nota (R$ ${nota.valor.toFixed(2)}) — confira se falta algum boleto.`)
  return { fornecedor: { nome: fornecedor.nome, cnpj: fornecedor.cnpj, cnpj_formatado: fornecedor.cnpj ? formatarCnpj(fornecedor.cnpj) : null }, nota, notas_extras: notas.slice(1),
    boletos, total_boletos: totalBoletos, avisos }
}

function montarBoleto({ arq, cod, valorIa, vencIa, numero, linhaIa, duvidasIa }) {
  // com o código CONFERIDO, as dúvidas da IA sobre a linha/código já estão resolvidas (as outras continuam)
  const duvidas = cod && cod.valido ? duvidasIa.filter((d) => !/linha|c[óo]digo|barras/i.test(d)) : [...duvidasIa]
  let valor = null, vencimento = null, conferido = false
  if (cod && cod.valido) {
    conferido = true
    valor = cod.valor !== null ? cod.valor : valorIa
    vencimento = cod.vencimento || vencIa
    if (cod.valor === null) duvidas.push(cod.tipo === 'arrecadacao' ? 'Conta de consumo/tributo: o valor não vem no código — confira.' : 'O boleto não traz o valor no código — confira.')
    if (cod.valor !== null && valorIa !== null && Math.abs(cod.valor - valorIa) > 0.009) duvidas.push(`O valor impresso lido (R$ ${valorIa.toFixed(2)}) é diferente do valor do código (R$ ${cod.valor.toFixed(2)}): usado o do código — confira.`)
    if (!cod.vencimento && !vencIa) duvidas.push('Vencimento não encontrado — preencha.')
    else if (!cod.vencimento) duvidas.push('O vencimento veio da leitura da imagem (não está no código) — confira.')
    if (cod.vencimento && vencIa && cod.vencimento !== vencIa) duvidas.push(`O vencimento impresso lido (${vencIa}) é diferente do código (${cod.vencimento}): usado o do código — confira.`)
  } else {
    valor = valorIa; vencimento = vencIa
    duvidas.push(linhaIa ? `A linha digitável lida não confere (${cod && cod.motivo ? cod.motivo : 'número errado'}) — confira o código no papel.` : 'Código de barras / linha digitável não lido — confira.')
    if (valor === null) duvidas.push('Valor não lido — preencha.')
    if (!vencimento) duvidas.push('Vencimento não lido — preencha.')
  }
  return { arquivo: arq.path, nome_arquivo: arq.nome, valor, vencimento, numero, conferido_pelo_codigo: conferido,
    tipo_codigo: cod && cod.valido ? cod.tipo : null, codigo_barras: cod && cod.valido ? cod.codigo_barras : null,
    linha_digitavel: cod && cod.valido ? cod.linha_digitavel : (linhaIa || null), duvidas }
}

// o fornecedor é o que mais aparece (prioridade: CNPJ válido; nome da nota antes do boleto)
function escolherFornecedor(lista) {
  const cnpjs = [...new Set(lista.map((f) => f.cnpj).filter(Boolean))]
  const conta = new Map()
  for (const f of lista) if (f.cnpj) conta.set(f.cnpj, (conta.get(f.cnpj) || 0) + (f.origem === 'nota' ? 2 : 1))
  const cnpj = [...conta.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null
  const comNome = lista.filter((f) => f.nome && (!cnpj || !f.cnpj || f.cnpj === cnpj))
  const nome = (comNome.find((f) => f.origem === 'nota') || comNome[0] || {}).nome || null
  return { nome, cnpj, cnpjs_diferentes: cnpjs.length > 1 }
}

module.exports = { criarLeitura, montarProposta, extrairJson, INSTRUCAO, MODELO_PADRAO }
