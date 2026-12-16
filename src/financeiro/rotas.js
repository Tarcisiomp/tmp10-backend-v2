// TMP10 — Contas a Pagar: rota de LEITURA de fotos/PDFs de boletos e notas fiscais.
//
// Esta rota só LÊ e devolve uma proposta para a tela de conferência. Ela NÃO grava nenhuma conta:
// a gravação acontece só quando a pessoa confirma na tela, pela função do banco fin_cadastrar_compra (SQL 52),
// que roda com as regras de segurança da própria empresa (RLS) e barra boleto repetido.
//
// Segurança: sessão do Supabase → usuário ativo → empresa DA SESSÃO (nunca do navegador) → empresa com acesso →
// vendedor externo não entra. Os arquivos ficam na pasta privada "fin-documentos", dentro da pasta da empresa;
// um caminho de outra empresa é recusado.
'use strict'

const express = require('express')
const { criarAutenticar } = require('../auth/sessao')
const { criarLeitura } = require('./leitura')

const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado']
const BUCKET = 'fin-documentos'
const MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']
const MAX_ARQUIVOS = 20
const MAX_BYTES_IA = 10 * 1024 * 1024
const LIMITE_HORA = 120 // arquivos lidos pela IA por empresa por hora (protege o custo)

function caminhoDaEmpresa(path, empresaId) {
  const p = String(path || '')
  return p.startsWith(`${empresaId}/`) && !p.includes('..') && !p.includes('//') && p.length < 400 && !/[\\\s]/.test(p)
}

function criarRotasFinanceiroDocumentos({ sb, http, env = process.env, log = console.log, agora = () => new Date() }) {
  const router = express.Router()
  const habilitada = String(env.FIN_DOCUMENTOS_HABILITADO || '1') !== '0'
  const leitura = criarLeitura({ http, env, log, agora })
  const autenticar = criarAutenticar({ sb, log })
  const usoPorEmpresa = new Map() // empresa → [timestamps]

  router.use('/api/financeiro/documentos', (req, res, next) => {
    if (!habilitada) return res.status(503).json({ ok: false, error: 'A leitura de boletos por foto está desligada neste servidor.' })
    next()
  })
  async function empresaComAcesso(req, res, next) {
    try {
      const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data || EMPRESA_SEM_ACESSO.includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
      next()
    } catch (e) { log(`[FIN-DOCS] não foi possível conferir a empresa ${req.empresaId}`); res.status(500).json({ ok: false, error: 'Não foi possível verificar seu acesso agora.' }) }
  }
  function papel(req, res, next) {
    if (!req.usuario || req.usuario.is_vendedor_externo) return res.status(403).json({ ok: false, error: 'Seu usuário não pode usar o financeiro.' })
    next()
  }
  const base = [autenticar, empresaComAcesso, papel]

  // situação da leitura (a tela mostra se a IA está ligada)
  router.get('/api/financeiro/documentos/situacao', ...base, (req, res) => res.json({ ok: true, ia_ligada: leitura.iaLigada }))

  router.post('/api/financeiro/documentos/ler', ...base, async (req, res) => {
    const empresaId = req.empresaId
    try {
      const lista = Array.isArray(req.body && req.body.arquivos) ? req.body.arquivos : []
      if (!lista.length) return res.status(400).json({ ok: false, error: 'Envie pelo menos um arquivo.' })
      if (lista.length > MAX_ARQUIVOS) return res.status(400).json({ ok: false, error: `Envie no máximo ${MAX_ARQUIVOS} arquivos por vez.` })
      const arquivos = []
      for (const a of lista) {
        const mime = String(a && a.mime || '').toLowerCase()
        if (!caminhoDaEmpresa(a && a.path, empresaId) || (a.leitura_path && !caminhoDaEmpresa(a.leitura_path, empresaId))) {
          log(`[FIN-DOCS] caminho recusado (empresa ${empresaId})`)
          return res.status(403).json({ ok: false, error: 'Arquivo fora da pasta da sua empresa.' })
        }
        if (!MIMES.includes(mime)) return res.status(400).json({ ok: false, error: `Tipo de arquivo não aceito (${mime || 'desconhecido'}). Use foto (JPG/PNG) ou PDF.` })
        const p = a.pistas || {}
        arquivos.push({ path: a.path, leitura_path: a.leitura_path || null, mime, leitura_mime: a.leitura_path ? 'image/jpeg' : mime, nome: String(a.nome || 'arquivo').slice(0, 120),
          pistas: { texto: String(p.texto || '').slice(0, 200000), codigos: (Array.isArray(p.codigos) ? p.codigos : []).slice(0, 20).map((c) => String(c).slice(0, 60)) } })
      }

      if (leitura.iaLigada) {
        const agoraMs = agora().getTime()
        const uso = (usoPorEmpresa.get(empresaId) || []).filter((t) => agoraMs - t < 3600000)
        if (uso.length + arquivos.length > LIMITE_HORA) return res.status(429).json({ ok: false, error: 'Limite de leituras por hora atingido. Tente de novo mais tarde.' })
        arquivos.forEach(() => uso.push(agoraMs)); usoPorEmpresa.set(empresaId, uso)
      }

      const entradas = []
      for (const arq of arquivos) {
        const ent = { arquivo: { path: arq.path, nome: arq.nome, mime: arq.mime }, pistas: arq.pistas, ia: null, erroIa: null, semIa: !leitura.iaLigada }
        if (leitura.iaLigada) {
          try {
            const caminho = arq.leitura_path || arq.path
            const { data: blob, error } = await sb.storage.from(BUCKET).download(caminho)
            if (error || !blob) throw Object.assign(new Error('Não encontrei o arquivo enviado. Envie de novo.'), { status: 404 })
            const buf = Buffer.from(await blob.arrayBuffer())
            if (buf.length > MAX_BYTES_IA) throw Object.assign(new Error('Arquivo grande demais para a leitura (máx. 10 MB).'), { status: 413 })
            ent.ia = await leitura.lerComIA({ base64: buf.toString('base64'), mime: arq.leitura_mime })
          } catch (e) { ent.erroIa = e.message || 'não foi possível ler' }
        }
        entradas.push(ent)
      }
      const proposta = leitura.montarProposta(entradas)

      // fornecedor já cadastrado? (pelo CNPJ; sem CNPJ, pelo nome igual)
      proposta.fornecedor.existente = null
      if (proposta.fornecedor.cnpj || proposta.fornecedor.nome) {
        let q = sb.from('fin_fornecedores').select('id, nome, cnpj').eq('empresa_id', empresaId)
        q = proposta.fornecedor.cnpj ? q.eq('cnpj', proposta.fornecedor.cnpj) : q.ilike('nome', proposta.fornecedor.nome.replace(/[%_\\]/g, ''))
        const { data, error } = await q.limit(1)
        if (error) throw Object.assign(new Error('O banco ainda não tem as tabelas da leitura de boletos (rode o SQL 52).'), { status: 503 })
        if (data && data[0]) proposta.fornecedor.existente = data[0]
      }
      // boletos já cadastrados (mesmo código de barras) → aparecem marcados e NÃO serão gravados de novo
      const codigos = proposta.boletos.map((b) => b.codigo_barras).filter(Boolean)
      if (codigos.length) {
        const { data, error } = await sb.from('fin_contas_pagar').select('id, fornecedor, valor, vencimento, status, codigo_barras').eq('empresa_id', empresaId).in('codigo_barras', codigos)
        if (error) throw Object.assign(new Error('O banco ainda não tem as tabelas da leitura de boletos (rode o SQL 52).'), { status: 503 })
        const ja = new Map((data || []).map((c) => [c.codigo_barras, c]))
        for (const b of proposta.boletos) {
          const c = b.codigo_barras && ja.get(b.codigo_barras)
          if (c) { b.ja_cadastrado = { id: c.id, fornecedor: c.fornecedor, vencimento: c.vencimento, status: c.status }; b.duvidas.unshift(`Este boleto JÁ está cadastrado (${c.fornecedor}, vence ${String(c.vencimento).split('-').reverse().join('/')}, ${c.status}): não será gravado de novo.`) }
        }
      }
      log(`[FIN-DOCS] leitura (empresa ${empresaId}): ${arquivos.length} arquivo(s), ${proposta.boletos.length} boleto(s), nota: ${proposta.nota ? 'sim' : 'não'}, IA: ${leitura.iaLigada ? 'sim' : 'não'}`)
      res.json({ ok: true, ia_ligada: leitura.iaLigada, proposta })
    } catch (e) {
      const st = e.status || 500
      if (st >= 500 && st !== 503) log(`[FIN-DOCS] erro na leitura (empresa ${empresaId}): ${e.message}`)
      res.status(st).json({ ok: false, error: st >= 500 && st !== 503 ? 'Não foi possível ler os documentos agora. Tente de novo.' : e.message })
    }
  })
  return router
}

module.exports = { criarRotasFinanceiroDocumentos, caminhoDaEmpresa, BUCKET }
