// ETAPA 1 — integração da TESTEMUNHA EXTERNA no backend (fila persistente do SQL 44).
//
// DESLIGADA POR PADRÃO. Só liga com TESTEMUNHA_HABILITADA=1, e isso só depois de aplicar os SQL 41 e 44.
// Desligada: não registra rota nem rotina (o servidor fica exatamente como na Etapa 0).
//
// Ligada:
//   • 06:10 (São Paulo) — emite o recibo do dia de cada empresa. Se o anterior ainda não saiu, o banco NÃO cria
//     outro: a fila continua tentando o antigo (um recibo nunca esconde outro).
//   • a cada 5 min e 10 s depois de subir — processa a fila: reenvia o MESMO recibo que falhou ou que ficou preso
//     num processo que caiu (recuperação depois de reiniciar, sem depender de memória).
//   • a cada hora — confere a situação e grava alerta (sem segredo): recibo sem sair, falhas repetidas, nenhum
//     aceite em 26 h, lacuna na numeração.
//   • GET  /api/seguranca/testemunha/situacao  (X-Admin-Token) — situação + alertas, por empresa.
//   • POST /api/seguranca/testemunha/confirmar (X-Admin-Token) — { "texto": "<e-mail do recibo colado>" }:
//     confere o recibo RECEBIDO com o banco. Igual → grava confirmação; diferente → alerta CRÍTICO (divergência).
//
// Variáveis: TESTEMUNHA_HABILITADA=1 · TESTEMUNHA_CANAIS=email[,push] · BREVO_API_KEY · TESTEMUNHA_EMAIL_DE ·
//            TESTEMUNHA_EMAIL_PARA. Nenhuma delas é logada.
const T = require('./testemunha')

function instalarTestemunha({ app, cron, rotinas, sb, axios, exigirAdmin, envioPush, env = process.env, instancia, log = console.log, agora = () => Date.now() }) {
  if (String(env.TESTEMUNHA_HABILITADA || '0') !== '1') {
    log('🧾 [TESTEMUNHA] desligada (TESTEMUNHA_HABILITADA≠1)')
    return { habilitada: false }
  }
  const canais = String(env.TESTEMUNHA_CANAIS || 'email').split(',').map((c) => c.trim()).filter(Boolean)
  const dono = `${instancia || 'backend'}:${process.pid}`
  const segredos = [env.BREVO_API_KEY]
  const faltando = []
  if (canais.includes('email') && !(env.BREVO_API_KEY && env.TESTEMUNHA_EMAIL_DE && env.TESTEMUNHA_EMAIL_PARA)) faltando.push('e-mail (BREVO_API_KEY, TESTEMUNHA_EMAIL_DE, TESTEMUNHA_EMAIL_PARA)')
  if (canais.includes('push') && !envioPush) faltando.push('push')
  if (faltando.length) log(`🧾 [TESTEMUNHA] ATENÇÃO: canal sem configuração: ${faltando.join(', ')} — os recibos ficam na fila até configurar`)

  const enviar = {
    email: async (msg) => T.enviarEmailBrevo({ axios, apiKey: env.BREVO_API_KEY, remetente: env.TESTEMUNHA_EMAIL_DE, destinatario: env.TESTEMUNHA_EMAIL_PARA, assunto: msg.assunto, texto: msg.texto }),
    push: async (msg, env_) => {
      if (!envioPush) throw new Error('push não configurado')
      const r = await envioPush.enviarParaEmpresa(env_.empresa_id, msg.push)
      if (!r || !r.enviados) throw new Error(`push: nenhum aparelho aceitou (${(r && r.falhas) || 0} falha(s))`)
      return { id: `push:${r.enviados}` }
    }
  }

  async function empresas() {
    const { data, error } = await sb.from('empresas').select('id, nome_empresa')
    if (error) throw new Error(T.limparErro(error.message, segredos))
    return data || []
  }
  async function nomes() { return Object.fromEntries((await empresas()).map((e) => [e.id, e.nome_empresa])) }

  async function alertar(empresaId, texto, nivel = 'alto') {
    const agoraIso = new Date(agora()).toISOString()
    try {
      await sb.from('alertas').insert({ empresa_id: empresaId, tipo: 'testemunha', nivel, prioridade: nivel === 'critico' ? 99 : 80,
        titulo: '🧾 Testemunha da auditoria', mensagem: T.limparErro(texto, segredos), entidade: 'testemunha', entidade_id: null,
        dados: {}, chave: `testemunha:${empresaId}:${texto.slice(0, 60)}`, criado_em: agoraIso, atualizado_em: agoraIso, ocorrencias: 1, lido: false, resolvido: false })
    } catch (e) { /* o log abaixo já registrou */ }
    log(`[TESTEMUNHA] ${nivel === 'critico' ? 'CRÍTICO' : 'ALERTA'} empresa ${empresaId}: ${T.limparErro(texto, segredos)}`)
  }

  async function processar() {
    return T.processarFila({ sb, enviar, dono, nomes: await nomes(), segredos, log: (m) => log(T.limparErro(m, segredos)) })
  }
  async function emitirDoDia() {
    const r = await T.emitir({ sb, empresas: await empresas(), canais, log })
    const f = await processar()
    return { emitidos: r, fila: f }
  }
  async function situacao() {
    const out = []
    for (const e of await empresas()) {
      const { data, error } = await sb.rpc('tmp10_cmd_testemunha_situacao', { p_empresa: e.id })
      const s = Array.isArray(data) ? data[0] : data
      out.push({ empresa_id: e.id, empresa: e.nome_empresa, situacao: error ? null : s, alertas: error ? ['testemunha: situação indisponível'] : T.avaliarSituacao(s, { agora: agora() }) })
    }
    return out
  }
  async function conferirSituacao() {
    const s = await situacao()
    for (const x of s) for (const a of x.alertas) await alertar(x.empresa_id, a)
    return s
  }

  cron.schedule('10 6 * * *', rotinas.agendada('testemunha-recibo', emitirDoDia, { limiteMs: 10 * 60e3 }), { timezone: 'America/Sao_Paulo' })
  cron.schedule('*/5 * * * *', rotinas.agendada('testemunha-fila', processar, { limiteMs: 4 * 60e3 }))
  cron.schedule('17 * * * *', rotinas.agendada('testemunha-situacao', conferirSituacao, { limiteMs: 4 * 60e3 }))
  const inicial = setTimeout(() => { processar().catch((e) => log(`[TESTEMUNHA] fila inicial: ${T.limparErro(e.message, segredos)}`)) }, 10000)
  if (inicial && inicial.unref) inicial.unref()

  app.get('/api/seguranca/testemunha/situacao', exigirAdmin, async (req, res) => {
    try { res.json({ ok: true, empresas: await situacao() }) } catch (e) { res.status(500).json({ ok: false, error: T.limparErro(e.message, segredos) }) }
  })
  app.post('/api/seguranca/testemunha/confirmar', exigirAdmin, async (req, res) => {
    try {
      const recibo = T.lerReciboDaMensagem(req.body && req.body.texto)
      if (!recibo) return res.status(400).json({ ok: false, error: 'cole o e-mail inteiro do recibo (linha RECIBO-TMP10:)' })
      if (T.hashRecibo(recibo) !== recibo.hash_recibo) {
        await alertar(recibo.empresa_id, `recibo nº ${recibo.numero} RECEBIDO está adulterado (hash não confere)`, 'critico')
        return res.status(409).json({ ok: false, divergente: true, error: 'o recibo colado foi alterado (hash não confere)' })
      }
      const { data, error } = await sb.rpc('tmp10_cmd_testemunha_confirmar', { p_empresa: recibo.empresa_id, p_numero: recibo.numero, p_hash: recibo.hash_recibo, p_usuario: null })
      if (error) {
        const divergente = /DIVERG/.test(error.message || '')
        if (divergente) await alertar(recibo.empresa_id, T.limparErro(error.message, segredos), 'critico')
        return res.status(divergente ? 409 : 500).json({ ok: false, divergente, error: T.limparErro(error.message, segredos) })
      }
      res.json({ ok: true, confirmado: true, numero: recibo.numero, confirmacao_id: data })
    } catch (e) { res.status(500).json({ ok: false, error: T.limparErro(e.message, segredos) }) }
  })
  log(`🧾 [TESTEMUNHA] ligada — canais: ${canais.join(', ')}`)
  return { habilitada: true, processar, emitirDoDia, situacao, conferirSituacao, dono }
}

module.exports = { instalarTestemunha }
