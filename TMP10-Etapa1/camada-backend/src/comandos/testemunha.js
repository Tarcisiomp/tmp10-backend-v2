// ETAPA 1 — TESTEMUNHA EXTERNA da auditoria da Central de Comandos.
//
// Por que existe: o banco recusa alterar/apagar a auditoria, mas quem tem acesso de DONO do banco pode desligar os
// gatilhos, apagar o fim da cadeia (ou tudo) e até recalcular os hashes. Nada DENTRO do banco prova o contrário.
// A testemunha tira a prova de dentro do banco: todo dia o backend emite um RECIBO (fim da cadeia: último evento, hash,
// quantidade, encadeado ao recibo anterior) e o ENVIA para fora (e-mail e/ou push). A pessoa guarda o e-mail.
// Depois, conferirComRecibosExternos() compara o banco com os recibos RECEBIDOS: um recibo enviado não pode ser
// substituído ou sumir sem que a conferência acuse.
//
// Os hashes aqui são calculados EXATAMENTE como no SQL (41 e 43): sha256 de concat_ws('|', ...) em UTF-8, com os campos
// de data e JSON no formato texto do PostgreSQL (criado_em::text, dados::text).
const crypto = require('crypto')

const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex')
const MARCA = 'RECIBO-TMP10:'

// eventos/recibos no formato exportado pelo banco (ver sql/testes: dados_txt = dados::text, criado_txt = criado_em::text)
function hashEvento(e) {
  return sha256([e.hash_anterior, String(e.id), e.comando_id, e.empresa_id, e.usuario_id || '', e.tipo, e.dados_txt, e.criado_txt].join('|'))
}
function hashRecibo(r) {
  return sha256([r.hash_recibo_anterior, r.empresa_id, String(r.numero), r.ultimo_evento_id == null ? '' : String(r.ultimo_evento_id),
    r.ultimo_hash, String(r.eventos), r.criado_txt].join('|'))
}

// Mensagem enviada para fora do banco. Leva o recibo COMPLETO (sem nenhum segredo: só ids, contagem e hashes).
function montarMensagem(recibo, nomeEmpresa) {
  const campos = ['empresa_id', 'numero', 'ultimo_evento_id', 'ultimo_hash', 'eventos', 'hash_recibo_anterior', 'hash_recibo', 'criado_txt']
  const dados = Object.fromEntries(campos.map((c) => [c, recibo[c] === undefined ? null : recibo[c]]))
  const assunto = `TMP10 · Recibo de auditoria nº ${recibo.numero} — ${nomeEmpresa || recibo.empresa_id}`
  const texto = [
    `Recibo de auditoria da Central de Comandos TMP10 (${nomeEmpresa || recibo.empresa_id}).`,
    `Nº ${recibo.numero} · ${recibo.eventos} evento(s) · último hash ${String(recibo.ultimo_hash).slice(0, 16)}… · recibo ${String(recibo.hash_recibo).slice(0, 16)}…`,
    'GUARDE este e-mail: ele permite provar que a auditoria não foi alterada nem apagada. Não apague nem edite.',
    '',
    `${MARCA} ${JSON.stringify(dados)}`
  ].join('\n')
  return { assunto, texto, push: { title: `🔐 Recibo de auditoria nº ${recibo.numero}`, body: `${recibo.eventos} evento(s) · ${String(recibo.hash_recibo).slice(0, 12)}…`, tag: `recibo-auditoria-${recibo.numero}` }, dados }
}

// Lê o recibo de volta a partir do texto recebido (e-mail colado na conferência)
function lerReciboDaMensagem(texto) {
  const linha = String(texto || '').split('\n').find((l) => l.startsWith(MARCA))
  if (!linha) return null
  try { return JSON.parse(linha.slice(MARCA.length).trim()) } catch (e) { return null }
}

// E-mail transacional pela API da Brevo (a mesma conta Brevo já usada no SMTP do Supabase Auth). POST /v3/smtp/email.
async function enviarEmailBrevo({ axios, apiKey, remetente, destinatario, assunto, texto }) {
  if (!apiKey || !remetente || !destinatario) throw new Error('e-mail da testemunha não configurado')
  let r
  try {
    r = await axios.post('https://api.brevo.com/v3/smtp/email',
      { sender: { email: remetente, name: 'TMP10 Auditoria' }, to: [{ email: destinatario }], subject: assunto, textContent: texto },
      { headers: { 'api-key': apiKey, 'content-type': 'application/json' }, timeout: 15000 })
  } catch (e) {
    // NUNCA repassa o erro do axios inteiro (ele carrega a config da requisição, com o cabeçalho api-key)
    const status = e && e.response ? e.response.status : null
    const corpo = e && e.response && e.response.data ? JSON.stringify(e.response.data).slice(0, 200) : (e && e.code) || 'sem resposta'
    throw new Error(limparErro(`Brevo recusou (${status || 'rede'}): ${corpo}`, [apiKey]))
  }
  return { canal: 'email', id: r && r.data && r.data.messageId ? r.data.messageId : null }
}

// Remove qualquer coisa com cara de segredo de um texto de erro (antes de logar ou gravar). O banco limpa de novo.
function limparErro(msg, segredos = []) {
  let t = String(msg || '')
  for (const s of segredos) if (s && String(s).length >= 4) t = t.split(String(s)).join('[removido]')
  t = t.replace(/xkeysib-[A-Za-z0-9-]+/g, '[removido]')
       .replace(/(api[-_ ]?key|authorization|bearer|token|senha|password)[^,;}\s]*[\s:="']*[^\s,;}"']+/gi, '$1=[removido]')
  return t.slice(0, 300)
}

// ── FILA PERSISTENTE (SQL 44) ─────────────────────────────────────────────────────────────────────────────────
// emitir(): 1×/dia por empresa. Se ainda há recibo sem aceite, o banco NÃO cria outro (devolve o antigo, que a fila
// reenvia). processarFila(): pega envios vencidos (ou de processo que caiu), envia o MESMO recibo pelo canal e grava o
// resultado. Pode rodar em várias instâncias ao mesmo tempo (o banco reserva cada envio para uma só).
async function emitir({ sb, empresas, canais, log = console.log }) {
  const r = []
  for (const emp of empresas) {
    const { data, error } = await sb.rpc('tmp10_cmd_testemunha_emitir', { p_empresa: emp.id, p_canais: canais })
    const linha = Array.isArray(data) ? data[0] : data
    if (error || !linha) { r.push({ empresa_id: emp.id, ok: false, erro: limparErro(error && error.message) }); continue }
    if (!linha.novo) log(`[TESTEMUNHA] empresa ${emp.id}: recibo nº ${linha.numero} ainda não saiu — nenhum recibo novo até ele ser aceito`)
    r.push({ empresa_id: emp.id, ok: true, numero: linha.numero, novo: !!linha.novo })
  }
  return r
}

async function processarFila({ sb, enviar, dono, nomes = {}, segredos = [], reservaSegundos = 120, limite = 20, log = console.log }) {
  const { data, error } = await sb.rpc('tmp10_cmd_testemunha_pegar', { p_dono: dono, p_reserva_segundos: reservaSegundos, p_limite: limite })
  if (error) throw new Error(`fila da testemunha: ${limparErro(error.message, segredos)}`)
  const r = { pegos: (data || []).length, aceitos: 0, falhas: 0, perdeu_reserva: 0 }
  for (const env of data || []) {
    const msg = montarMensagem(env, nomes[env.empresa_id])
    let ok = false, idExterno = null, erro = null
    try {
      const canal = enviar[env.canal]
      if (!canal) throw new Error(`canal ${env.canal} não configurado`)
      const res = await canal(msg, env)
      ok = true; idExterno = res && res.id ? String(res.id) : null
    } catch (e) { erro = limparErro(e && e.message, segredos) }
    const { data: gravou, error: e2 } = await sb.rpc('tmp10_cmd_testemunha_resultado', { p_recibo: env.recibo_id, p_canal: env.canal, p_dono: dono, p_ok: ok, p_id_externo: idExterno, p_erro: erro })
    if (e2 || gravou === false) { r.perdeu_reserva++; log(`[TESTEMUNHA] recibo nº ${env.numero} (${env.canal}): resultado não gravado (reserva vencida) — será reenviado`); continue }
    if (ok) r.aceitos++
    else { r.falhas++; log(`[TESTEMUNHA] recibo nº ${env.numero} (${env.canal}) tentativa ${env.tentativas} falhou: ${erro}`) }
  }
  return r
}

// Alertas a partir da situação do banco (nada de segredo): recibo sem sair, falhas repetidas, nenhum aceite recente,
// lacuna na numeração. Devolve a lista de textos (o backend grava em "alertas" e avisa por push).
function avaliarSituacao(s, { agora = Date.now(), horasSemAceite = 26, tentativasAlerta = 3 } = {}) {
  const a = []
  if (!s) return ['testemunha: situação indisponível']
  if (Number(s.lacunas_numeracao) > 0) a.push(`testemunha: faltam ${s.lacunas_numeracao} recibo(s) na numeração (recibo apagado?)`)
  if (Number(s.maior_tentativa) >= tentativasAlerta) a.push(`testemunha: recibo sem sair após ${s.maior_tentativa} tentativas (${s.envios_com_falha} envio(s) com falha)`)
  if (Number(s.recibos_sem_aceite) > 0 && s.ultimo_recibo_em && agora - new Date(s.ultimo_recibo_em).getTime() > horasSemAceite * 3600e3)
    a.push(`testemunha: ${s.recibos_sem_aceite} recibo(s) sem aceite há mais de ${horasSemAceite} h`)
  if (s.ultimo_recibo != null && (!s.ultimo_aceito_em || agora - new Date(s.ultimo_aceito_em).getTime() > horasSemAceite * 3600e3))
    a.push(`testemunha: nenhum recibo aceito pelo e-mail/push nas últimas ${horasSemAceite} h`)
  return a
}

// Rotina ANTIGA (sem fila) — mantida só para os testes T-EXT; o backend usa emitir() + processarFila().
async function rotinaDiaria({ sb, empresas, canais, log = console.log }) {
  const resultado = []
  for (const emp of empresas) {
    const { data: recibo, error } = await sb.rpc('tmp10_cmd_emitir_recibo', { p_empresa: emp.id })
    if (error || !recibo) { resultado.push({ empresa_id: emp.id, ok: false, erro: (error && error.message) || 'sem recibo' }); continue }
    const msg = montarMensagem(recibo, emp.nome_empresa)
    const envios = []
    for (const canal of canais) {
      try { envios.push(await canal(msg, emp)) } catch (e) { envios.push({ canal: canal.nome || 'canal', erro: e.message }) }
    }
    const enviado = envios.some((x) => !x.erro)
    if (!enviado) log(`[TESTEMUNHA] CRÍTICO: recibo ${recibo.numero} da empresa ${emp.id} NÃO foi enviado por nenhum canal`)
    resultado.push({ empresa_id: emp.id, numero: recibo.numero, ok: enviado, envios })
  }
  return resultado
}

// CONFERÊNCIA: banco (eventos + recibos, formato exportado) × recibos RECEBIDOS fora do banco (lidos dos e-mails).
// Devolve { integra, problemas[] }. Detecta: recibo enviado que sumiu ou foi trocado no banco; fim da cadeia ou cadeia
// inteira apagados; cadeia recalculada; lacuna ou adulteração nos próprios recibos recebidos.
function conferirComRecibosExternos({ empresaId, eventos, recibosBanco, recibosRecebidos }) {
  const p = []
  const evs = (eventos || []).filter((e) => e.empresa_id === empresaId).sort((a, b) => a.id - b.id)
  const banco = new Map((recibosBanco || []).filter((r) => r.empresa_id === empresaId).map((r) => [Number(r.numero), r]))
  const recebidos = (recibosRecebidos || []).filter((r) => r && r.empresa_id === empresaId).sort((a, b) => a.numero - b.numero)
  // 1) a própria cadeia de eventos
  let anterior = 'inicio'
  for (const e of evs) {
    if (e.hash_anterior !== anterior) p.push(`evento ${e.id}: encadeamento quebrado (evento removido ou fora de ordem)`)
    if (hashEvento(e) !== e.hash) p.push(`evento ${e.id}: conteúdo alterado`)
    anterior = e.hash
  }
  // 2) os recibos RECEBIDOS (fora do banco) — fonte de verdade
  let recAnterior = 'inicio', numAnterior = 0
  for (const r of recebidos) {
    if (hashRecibo(r) !== r.hash_recibo) { p.push(`recibo recebido nº ${r.numero}: conteúdo não confere (mensagem adulterada)`); continue }
    if (r.numero !== numAnterior + 1) p.push(`recibos recebidos: falta o nº ${numAnterior + 1} (lacuna)`)
    else if (r.hash_recibo_anterior !== recAnterior) p.push(`recibo recebido nº ${r.numero}: não encadeia com o anterior`)
    recAnterior = r.hash_recibo; numAnterior = r.numero
    const noBanco = banco.get(Number(r.numero))
    if (!noBanco) p.push(`recibo nº ${r.numero} foi ENVIADO mas não existe mais no banco`)
    else if (noBanco.hash_recibo !== r.hash_recibo) p.push(`recibo nº ${r.numero} no banco é DIFERENTE do enviado (substituído)`)
    // o que o recibo enviado fotografou precisa continuar no banco, idêntico
    const qtd = evs.filter((e) => r.ultimo_evento_id == null || e.id <= Number(r.ultimo_evento_id)).length
    if (r.ultimo_evento_id != null) {
      const ev = evs.find((e) => e.id === Number(r.ultimo_evento_id))
      if (!ev) p.push(`recibo nº ${r.numero}: o evento ${r.ultimo_evento_id} não existe mais (fim da cadeia ou cadeia inteira apagados)`)
      else if (ev.hash !== r.ultimo_hash) p.push(`recibo nº ${r.numero}: o evento ${r.ultimo_evento_id} tem outro hash (cadeia recalculada)`)
    }
    if (qtd !== Number(r.eventos)) p.push(`recibo nº ${r.numero}: eram ${r.eventos} evento(s) até ali, agora são ${qtd}`)
  }
  return { integra: p.length === 0, problemas: [...new Set(p)] }
}

module.exports = { hashEvento, hashRecibo, montarMensagem, lerReciboDaMensagem, enviarEmailBrevo, rotinaDiaria, conferirComRecibosExternos, sha256,
  limparErro, emitir, processarFila, avaliarSituacao }
