// ETAPA 0.10 — Migração SEGURA dos tokens dos marketplaces para o cofre, UMA CONTA POR VEZ, com autorização humana.
//
// Princípios (nada aqui roda sozinho — só pelas rotas de administração, com X-Admin-Token e {"confirmar": true}):
//   1. Só no modo duplo (TOKENS_MODO=duplo) e só para contas listadas em TOKENS_CONTAS_COFRE (lista explícita de ids).
//   2. A conta é identificada por TRÊS dados que precisam bater: id + empresa_id + apelido. Nunca em lote.
//   3. Pré-verificação completa ANTES de qualquer gravação (credencial completa, empresa, escopo, cofre, duplicidade).
//   4. Cifra antes de gravar; grava sem apagar nada (o backend nem tem permissão de DELETE no cofre).
//   5. Gravar NÃO é migrar: a conta só vira "migrada" depois da CONFERÊNCIA DE INTEGRIDADE (decifra, access e refresh
//      iguais à tabela, validade igual, chave atual, pacote preso ao id da conta) e da LEITURA PELO obter() OFICIAL.
//      Se a leitura oficial não confirmar, a conta volta na hora a ler da tabela (situação "falhou").
//   6. Idempotente: rodar de novo uma conta migrada só confere (nenhuma gravação). Trava por conta (no processo e no
//      banco) impede duas migrações da mesma conta ao mesmo tempo.
//   7. Auditoria em public.ml_token_migracao_eventos SEM token: só sim/não, contagens, etapas e mensagens limpas.
//      O evento de início é OBRIGATÓRIO: sem auditoria, não migra.
//   8. Qualquer falha → situação "falhou", a conta continua lendo da tabela (modo duplo mantém a tabela atualizada):
//      nenhuma conexão cai e nenhum token se perde.
//   9. Reversão por conta: situação "revertida" → volta a ler da tabela na hora. Se o cofre estiver MAIS NOVO que a
//      tabela (a tabela recusou uma gravação), a credencial do cofre volta para a tabela antes (comparação atômica).
// Nenhuma função devolve token.
const os = require('os')

const MARCADOR = '[protegido-no-cofre]'
const ehReal = (v) => typeof v === 'string' && v.length > 0 && v !== MARCADOR
const TAB = 'ml_token_migracoes'
const EVT = 'ml_token_migracao_eventos'
const TRAVA_MS = 2 * 60 * 1000
const CONTA_PILOTO = 'TARCISIOMORAISPEREIRA'
// 'em_andamento' só é retomada com a trava VENCIDA (backend reiniciou no meio): a condição de trava_ate garante isso
const PODE_INICIAR = ['preparada', 'falhou', 'revertida', 'conferida', 'em_andamento']
const espera = (ms) => new Promise((r) => setTimeout(r, ms))
const erroDe = (msg, etapa, extra = {}) => Object.assign(new Error(msg), { etapa, ...extra })

// Remove de qualquer objeto/texto os valores secretos informados (defesa extra: nada aqui deveria conter token).
function limpar(valor, segredos) {
  const lista = (segredos || []).filter((s) => typeof s === 'string' && s.length >= 6)
  const tirar = (txt) => { let t = String(txt); for (const s of lista) if (t.includes(s)) t = t.split(s).join('[removido]'); return t }
  if (valor === null || valor === undefined) return valor
  if (typeof valor === 'string') return tirar(valor)
  if (typeof valor !== 'object') return valor
  if (Array.isArray(valor)) return valor.map((v) => limpar(v, lista))
  const r = {}
  for (const [ch, v] of Object.entries(valor)) r[ch] = limpar(v, lista)
  return r
}

function criarMigracaoTokens({ sb, cofre, log = console.warn, agora = () => Date.now(), instancia, cifrarFn, esperaMs = 300 } = {}) {
  if (!sb || !cofre) throw new Error('criarMigracaoTokens: sb e cofre são obrigatórios')
  const dono = String(instancia || `${os.hostname()}:${process.pid}`).slice(0, 80)
  const emAndamento = new Map()
  const iso = () => new Date(agora()).toISOString()

  async function lerConta(contaId) {
    const { data, error } = await sb.from('ml_accounts').select('id, nickname, platform, ml_user_id, active, empresa_id, access_token, refresh_token, expires_at, tokens_versao').eq('id', String(contaId)).maybeSingle()
    if (error) throw erroDe(`leitura da conta falhou: ${error.message}`, 'leitura_conta')
    return data || null
  }
  const resumo = (c) => c && ({ id: c.id, apelido: c.nickname, plataforma: c.platform, empresa_id: c.empresa_id, ativa: c.active !== false,
    access_real: ehReal(c.access_token), refresh_real: ehReal(c.refresh_token), validade: c.expires_at || null })
  const segredosDa = (c) => (c ? [c.access_token, c.refresh_token].filter(ehReal) : [])

  async function lerEstado(contaId) {
    const { data, error } = await sb.from(TAB).select('*').eq('ml_account_id', String(contaId)).maybeSingle()
    if (error) throw erroDe(`tabela de controle da migração indisponível: ${error.message}`, 'controle')
    return data || null
  }

  async function auditar(conta, evento, resultado, detalhes = {}, { obrigatorio = false, contaId, empresaId } = {}) {
    const linha = { ml_account_id: String((conta && conta.id) || contaId), empresa_id: (conta && conta.empresa_id) || empresaId || null, evento, resultado,
      detalhes: limpar(detalhes, segredosDa(conta)), executado_por: 'admin (X-Admin-Token)', instancia: dono, criado_em: iso() }
    const { error } = await sb.from(EVT).insert(linha)
    if (error) {
      if (obrigatorio) throw erroDe(`auditoria indisponível: ${error.message}`, 'auditoria')
      log(`[MIGRAÇÃO] CRÍTICO: evento "${evento}" da conta ${linha.ml_account_id} não foi registrado na auditoria: ${error.message}`)
    }
  }

  // ── Plano: todas as contas, por empresa e plataforma, com a ordem sugerida (sem token) ─────────────────────────
  async function plano() {
    const { data: contas, error } = await sb.from('ml_accounts').select('id, nickname, platform, ml_user_id, active, empresa_id, access_token, refresh_token, expires_at')
    if (error) throw new Error(error.message)
    let estados = [], controle = true
    try { const r = await sb.from(TAB).select('ml_account_id, situacao, etapa, atualizado_em'); if (r.error) throw new Error(r.error.message); estados = r.data || [] } catch (e) { controle = false }
    let nomes = {}
    try { const r = await sb.from('empresas').select('id, nome_empresa'); for (const e of r.data || []) nomes[e.id] = e.nome_empresa } catch (e) { /* só informativo */ }
    const sit = Object.fromEntries(estados.map((x) => [String(x.ml_account_id), x]))
    const itens = (contas || []).map((c) => {
      const a = ehReal(c.access_token), r = ehReal(c.refresh_token)
      const s = sit[String(c.id)]
      const acao = s && s.situacao === 'migrada' ? 'ja_migrada' : (a && r ? 'migrar' : (a || r ? 'corrigir_credencial_incompleta (reconectar pelo ERP)' : 'nao_migrar_sem_credencial'))
      return { ...resumo(c), empresa: nomes[c.empresa_id] || null, no_escopo: cofre.noEscopo(String(c.id)), situacao: s ? s.situacao : null, acao }
    })
    const credenciadas = (empresaId) => itens.filter((i) => i.empresa_id === empresaId && i.access_real && i.refresh_real).length
    const migraveis = itens.filter((i) => i.acao === 'migrar' || i.acao === 'ja_migrada')
    // ordem: conta piloto primeiro; depois empresas com MENOS contas operacionais; ML antes de Shopee; apelido
    migraveis.sort((x, y) => (y.apelido === CONTA_PILOTO) - (x.apelido === CONTA_PILOTO) || credenciadas(x.empresa_id) - credenciadas(y.empresa_id)
      || String(x.empresa_id).localeCompare(String(y.empresa_id)) || (x.plataforma === 'shopee') - (y.plataforma === 'shopee') || String(x.apelido).localeCompare(String(y.apelido)))
    const piloto = itens.find((i) => i.apelido === CONTA_PILOTO) || null
    const porEmpresa = {}
    for (const i of itens) {
      const ch = i.empresa_id || 'sem_empresa'
      const g = porEmpresa[ch] || (porEmpresa[ch] = { empresa_id: i.empresa_id, empresa: i.empresa, mercadolivre: [], shopee: [], outras: [] })
      ;(g[i.plataforma === 'mercadolivre' ? 'mercadolivre' : i.plataforma === 'shopee' ? 'shopee' : 'outras']).push(i)
    }
    return {
      modo: cofre.modo(), escopo: cofre.escopoInfo(), tabela_de_controle_disponivel: controle,
      piloto: piloto ? { ...piloto, outras_contas_com_credencial_na_mesma_empresa: credenciadas(piloto.empresa_id) - (piloto.access_real && piloto.refresh_real ? 1 : 0) } : null,
      ordem_sugerida: migraveis.map((i, n) => ({ ordem: n + 1, id: i.id, apelido: i.apelido, plataforma: i.plataforma, empresa: i.empresa, empresa_id: i.empresa_id, situacao: i.situacao })),
      nao_migrar: itens.filter((i) => i.acao !== 'migrar' && i.acao !== 'ja_migrada').map((i) => ({ id: i.id, apelido: i.apelido, plataforma: i.plataforma, empresa: i.empresa, motivo: i.acao })),
      por_empresa: Object.values(porEmpresa),
      totais: { contas: itens.length, com_credencial_completa: itens.filter((i) => i.access_real && i.refresh_real).length,
        credencial_incompleta: itens.filter((i) => i.access_real !== i.refresh_real).length, sem_credencial: itens.filter((i) => !i.access_real && !i.refresh_real).length,
        migradas: itens.filter((i) => i.situacao === 'migrada').length }
    }
  }

  // ── Pré-verificação (somente leitura) ──────────────────────────────────────────────────────────────────────────
  async function preVerificar({ contaId, empresaId, apelido } = {}, { dentroDaMigracao = false } = {}) {
    const v = []
    const item = (id, texto, ok, detalhe = null, bloqueia = true) => { v.push({ id, item: texto, ok: !!ok, bloqueia, detalhe }); return !!ok }
    const esc = cofre.escopoInfo()
    item('V01', 'TOKENS_MODO=duplo (migração conta por conta só no modo duplo)', cofre.modo() === 'duplo', `modo atual: ${cofre.modo()}`)
    item('V02', 'cofre sem erro de configuração e com TOKENS_CHAVE válida', !cofre.bloqueado() && cofre.chaveConfigurada(), cofre.bloqueado() ? cofre.erroConfig() : null)
    item('V03', 'backend exige migração confirmada para ler do cofre', esc.exige_migracao_confirmada)
    item('V04', 'TOKENS_CONTAS_COFRE é uma lista explícita (não "todas")', esc.informado && !esc.todas && !esc.erro, esc.erro || (esc.todas ? '"todas" não é permitido na migração conta por conta' : null))
    let controleOk = true, estado = null
    try { estado = await lerEstado(contaId); const r = await sb.from(EVT).select('id').limit(1); if (r.error) throw new Error(r.error.message) } catch (e) { controleOk = false }
    item('V05', 'tabelas de controle e auditoria da migração disponíveis (SQL 38)', controleOk)
    const conta = contaId ? await lerConta(contaId).catch(() => null) : null
    item('V06', 'conta existe em ml_accounts', !!conta, contaId ? null : 'conta_id não informado')
    if (conta) {
      item('V07', 'empresa informada é a dona da conta', !!empresaId && String(conta.empresa_id) === String(empresaId), empresaId ? null : 'empresa_id não informado')
      item('V08', 'apelido informado confere com a conta', !!apelido && conta.nickname === apelido, apelido ? null : 'apelido não informado')
      item('V09', 'conta está em TOKENS_CONTAS_COFRE', cofre.noEscopo(String(conta.id)))
      item('V10', 'access_token real presente na tabela', ehReal(conta.access_token))
      item('V11', 'refresh_token real presente na tabela (credencial completa)', ehReal(conta.refresh_token))
      let dup = null
      try {
        const { data } = await sb.from('ml_accounts').select('id, empresa_id, platform').eq('ml_user_id', String(conta.ml_user_id))
        dup = (data || []).filter((x) => String(x.id) !== String(conta.id) && (x.platform || 'mercadolivre') === (conta.platform || 'mercadolivre'))
      } catch (e) { dup = null }
      item('V12', 'nenhuma outra linha com o mesmo usuário/loja na mesma plataforma (sem duplicidade nem mistura de empresas)', dup !== null && dup.length === 0, dup && dup.length ? `${dup.length} linha(s) duplicada(s)` : null)
      const conf = await cofre.conferirConta(String(conta.id), conta).catch(() => ({ erro: 'leitura do cofre falhou' }))
      // linha que não decifra com a chave atual (chave trocada/perdida) não bloqueia: ninguém consegue lê-la e a migração
      // a realinha com a chave atual. Erro de LEITURA do banco bloqueia.
      const ilegivel = conf.existe && !conf.decifra
      item('V13', 'linha do cofre ausente ou em estado ok (nunca pendente/reconectar)', conf.erro !== 'leitura do cofre falhou' && (!conf.existe || ilegivel || conf.estado === 'ok'), conf.erro || (conf.existe ? `estado no cofre: ${conf.estado}` : 'sem linha no cofre'))
      item('A04', 'linha antiga do cofre legível com a chave atual (se não for, será realinhada)', !ilegivel, ilegivel ? 'não decifra com TOKENS_CHAVE' : null, false)
      item('V14', 'nenhuma renovação de token em andamento nesta conta', !conf.renovacao_em_andamento)
      const travada = estado && estado.situacao === 'em_andamento' && estado.trava_ate && Date.parse(estado.trava_ate) > agora()
      item('V15', 'nenhuma migração desta conta em andamento', !travada && (dentroDaMigracao || !emAndamento.has(String(conta.id))))
      item('V16', 'registro de controle (se existir) é da mesma empresa', !estado || String(estado.empresa_id) === String(conta.empresa_id))
      item('A01', 'conta ativa', conta.active !== false, null, false)
      item('A02', 'validade do token conhecida', !!conta.expires_at, null, false)
      if (conta.nickname === CONTA_PILOTO) {
        const { data: mesma } = await sb.from('ml_accounts').select('id, access_token, refresh_token').eq('empresa_id', conta.empresa_id)
        const outras = (mesma || []).filter((x) => String(x.id) !== String(conta.id) && (ehReal(x.access_token) || ehReal(x.refresh_token))).length
        item('A03', 'piloto isolado: nenhuma outra conta com credencial na empresa da conta piloto', outras === 0, `${outras} outra(s)`, false)
      }
    }
    const reprovadas = v.filter((x) => x.bloqueia && !x.ok)
    return { apta: reprovadas.length === 0, situacao: estado ? estado.situacao : null, conta: resumo(conta), verificacoes: v, reprovadas: reprovadas.map((x) => x.id) }
  }

  const integra = (c) => !!(c && c.existe && c.decifra && c.access_presente && c.refresh_presente && c.access_igual && c.refresh_igual && c.expires_igual && c.chave_atual && c.aad_vinculado && c.estado === 'ok')
  const soBooleanos = (c) => { const r = {}; for (const ch of ['existe', 'decifra', 'access_presente', 'refresh_presente', 'access_igual', 'refresh_igual', 'expires_igual', 'chave_atual', 'aad_vinculado', 'estado', 'renovacao_em_andamento']) r[ch] = c ? c[ch] : null; return r }

  // leitura pelo mecanismo OFICIAL do backend (o mesmo obter() que webhooks e sincronizações usam)
  async function leituraOficial(contaId) {
    const conta = await lerConta(contaId)
    if (!conta) return { ok: false, fonte: null }
    const t = await cofre.obter(conta)
    const ok = t.fonte === 'cofre' && ehReal(t.access_token) && t.access_token === conta.access_token && t.refresh_token === conta.refresh_token
    return { ok, fonte: t.fonte, le_do_cofre: await cofre.contaLeDoCofre(String(conta.id)) }
  }

  // ── Pós-verificação (somente leitura) ──────────────────────────────────────────────────────────────────────────
  async function posVerificar({ contaId, empresaId } = {}) {
    const v = []
    const item = (id, texto, ok, detalhe = null) => { v.push({ id, item: texto, ok: !!ok, detalhe }); return !!ok }
    const conta = await lerConta(contaId).catch(() => null)
    const estado = await lerEstado(contaId).catch(() => null)
    item('P01', 'conta existe', !!conta)
    item('P02', 'empresa informada é a dona da conta', conta && empresaId && String(conta.empresa_id) === String(empresaId))
    item('P03', 'situação da migração = migrada', estado && estado.situacao === 'migrada', estado ? estado.situacao : 'sem registro')
    item('P04', 'conta em TOKENS_CONTAS_COFRE', conta && cofre.noEscopo(String(conta.id)))
    const conf = conta ? await cofre.conferirConta(String(conta.id), conta).catch(() => null) : null
    item('P05', 'cofre íntegro e IGUAL à tabela (access, refresh, validade, chave, vínculo com a conta, estado ok)', integra(conf), conf ? soBooleanos(conf) : null)
    const lo = conta ? await leituraOficial(conta.id).catch(() => ({ ok: false })) : { ok: false }
    item('P06', 'leitura pelo mecanismo oficial do backend vem do cofre e confere', lo.ok, { fonte: lo.fonte || null })
    let outras = null
    try {
      const { data } = await sb.from(TAB).select('ml_account_id, empresa_id, situacao').eq('situacao', 'migrada')
      outras = (data || []).filter((x) => conta && String(x.empresa_id) !== String(conta.empresa_id)).length
    } catch (e) { outras = null }
    return { ok: v.every((x) => x.ok), conta: resumo(conta), verificacoes: v, informativo: { contas_de_outras_empresas_ja_migradas: outras } }
  }

  // ── Migração de UMA conta ──────────────────────────────────────────────────────────────────────────────────────
  async function migrarConta(args = {}) {
    const id = String(args.contaId || '')
    if (!id) throw Object.assign(new Error('Informe conta_id.'), { status: 400 })
    if (emAndamento.has(id)) return emAndamento.get(id) // mesma conta ao mesmo tempo neste processo: uma execução só
    const p = executarMigracao({ ...args, contaId: id }).finally(() => emAndamento.delete(id))
    emAndamento.set(id, p)
    return p
  }

  async function executarMigracao({ contaId, empresaId, apelido }) {
    if (!empresaId || !apelido) throw Object.assign(new Error('Informe empresa_id e apelido da conta (as três informações precisam bater).'), { status: 400 })
    const pre = await preVerificar({ contaId, empresaId, apelido }, { dentroDaMigracao: true }) // a própria execução não conta como "em andamento"
    // IDEMPOTÊNCIA: conta já migrada → só confere, nada é gravado
    if (pre.situacao === 'migrada') {
      const pos = await posVerificar({ contaId, empresaId })
      await auditar(null, 'reexecucao', pos.ok ? 'ok' : 'falha', { pos_verificacao_ok: pos.ok, reprovadas: pos.verificacoes.filter((x) => !x.ok).map((x) => x.id) }, { contaId, empresaId })
      return { resultado: pos.ok ? 'ja_migrada' : 'migrada_com_divergencia', gravacoes_no_cofre: 0, pos_verificacao: pos }
    }
    if (!pre.apta) {
      if (pre.verificacoes.find((x) => x.id === 'V05' && x.ok)) await auditar(null, 'pre_verificacao', 'recusado', { reprovadas: pre.reprovadas }, { contaId, empresaId })
      return { resultado: 'recusada', motivo: 'pré-verificação reprovada — nada foi gravado', pre_verificacao: pre }
    }
    // TRAVA no banco (uma migração por conta, também entre instâncias)
    const conta0 = await lerConta(contaId)
    const { error: eIns } = await sb.from(TAB).insert({ ml_account_id: contaId, empresa_id: conta0.empresa_id, plataforma: conta0.platform || 'mercadolivre', apelido: conta0.nickname, situacao: 'preparada', criado_em: iso(), atualizado_em: iso() })
    if (eIns && String(eIns.code) !== '23505') return { resultado: 'recusada', motivo: `controle da migração indisponível: ${eIns.message}` }
    const anterior = await lerEstado(contaId)
    const { data: travou, error: eTrava } = await sb.from(TAB).update({ situacao: 'em_andamento', etapa: 'inicio', ultimo_erro: null, trava_ate: new Date(agora() + TRAVA_MS).toISOString(), trava_dono: dono,
      tentativas: (Number(anterior && anterior.tentativas) || 0) + 1, atualizado_em: iso() })
      .eq('ml_account_id', contaId).eq('empresa_id', conta0.empresa_id).in('situacao', PODE_INICIAR).or(`trava_ate.is.null,trava_ate.lt.${iso()}`).select('ml_account_id')
    if (eTrava || !travou || !travou.length) return { resultado: 'recusada', motivo: 'migração desta conta já está em andamento (ou registro de controle de outra empresa)' }
    const doDono = (q) => q.eq('ml_account_id', contaId).eq('trava_dono', dono)
    let etapaAtual = 'auditoria'
    try {
      await auditar(conta0, 'inicio', 'info', { pre_verificacao_ok: true, avisos: pre.verificacoes.filter((x) => !x.bloqueia && !x.ok).map((x) => x.id) }, { obrigatorio: true })
      let conf = null, acao = null, tentativas = 0, versao = null
      for (; tentativas < 3 && !conf; tentativas++) {
        etapaAtual = 'leitura_conta'
        const c = await lerConta(contaId)
        if (!c) throw erroDe('conta desapareceu durante a migração', 'leitura_conta')
        if (String(c.empresa_id) !== String(empresaId)) throw erroDe('a empresa da conta mudou durante a migração', 'empresa')
        if (!(ehReal(c.access_token) && ehReal(c.refresh_token))) throw erroDe('credencial incompleta na tabela (access_token e refresh_token são obrigatórios)', 'credencial')
        etapaAtual = 'gravacao'
        const al = await cofre.alinharParaMigracao(contaId, c, cifrarFn ? { cifrarFn } : {})
        acao = al.acao
        if (acao === 'concorrente') { await espera(esperaMs); continue }
        etapaAtual = 'integridade'
        const c2 = await lerConta(contaId)
        if (!c2 || Number(c2.tokens_versao) !== Number(c.tokens_versao)) { await espera(esperaMs); continue } // renovação no meio: confere de novo
        const r = await cofre.conferirConta(contaId, c2)
        if (!integra(r)) throw erroDe('conferência de integridade reprovada', 'integridade', { conferencia: soBooleanos(r) })
        conf = r; versao = Number(c2.tokens_versao) || 0
      }
      if (!conf) throw erroDe('a conta mudou durante todas as tentativas (renovações seguidas) — tente de novo em instantes', 'concorrencia')
      etapaAtual = 'registro_conferida'
      const { data: c1, error: e1 } = await doDono(sb.from(TAB).update({ situacao: 'conferida', etapa: 'conferida', tokens_versao_conferida: versao, chave_impressao: cofre.impressaoChave(), conferida_em: iso(), atualizado_em: iso() })).eq('situacao', 'em_andamento').select('ml_account_id')
      if (e1 || !c1 || !c1.length) throw erroDe('não foi possível registrar a conferência', 'registro_conferida')
      etapaAtual = 'registro_migrada'
      const { data: m1, error: e2 } = await doDono(sb.from(TAB).update({ situacao: 'migrada', etapa: 'leitura_oficial', migrada_em: iso(), revertida_em: null, atualizado_em: iso() })).eq('situacao', 'conferida').select('ml_account_id')
      if (e2 || !m1 || !m1.length) throw erroDe('não foi possível registrar a migração', 'registro_migrada')
      cofre.esquecerMigracao(contaId)
      etapaAtual = 'leitura_oficial'
      const lo = await leituraOficial(contaId)
      if (!lo.ok) throw erroDe('a leitura pelo mecanismo oficial do backend não confirmou o cofre', 'leitura_oficial', { fonte: lo.fonte })
      await doDono(sb.from(TAB).update({ etapa: 'concluida', trava_ate: null, trava_dono: null, atualizado_em: iso() }))
      await auditar(conta0, 'concluida', 'ok', { acao_no_cofre: acao, tentativas, conferencia: soBooleanos(conf), leitura_oficial: lo.fonte })
      log(`[MIGRAÇÃO] conta ${conta0.nickname} (${contaId}) migrada para o cofre: integridade conferida e leitura oficial confirmada.`)
      return { resultado: 'migrada', acao_no_cofre: acao, tentativas, conferencia: soBooleanos(conf), leitura_oficial: { fonte: lo.fonte } }
    } catch (e) {
      const etapa = e.etapa || etapaAtual
      const motivo = limpar(e.message, segredosDa(conta0))
      // a conta VOLTA (ou continua) lendo da tabela: o modo duplo mantém a tabela atualizada — nada se perde
      const { error: eF } = await doDono(sb.from(TAB).update({ situacao: 'falhou', etapa, ultimo_erro: String(motivo).slice(0, 300), trava_ate: null, trava_dono: null, atualizado_em: iso() }))
      cofre.esquecerMigracao(contaId)
      if (eF) log(`[MIGRAÇÃO] CRÍTICO: conta ${contaId}: falha na etapa ${etapa} e o registro "falhou" não foi gravado (${eF.message}). Confira com a pós-verificação.`)
      await auditar(conta0, 'falha', 'falha', { etapa, motivo, conferencia: e.conferencia || null })
      const leTabela = !(await cofre.contaLeDoCofre(contaId).catch(() => false))
      log(`[MIGRAÇÃO] conta ${conta0.nickname} (${contaId}): migração NÃO concluída (etapa ${etapa}: ${motivo}). A conta continua lendo da tabela: ${leTabela ? 'sim' : 'NÃO — verificar'}.`)
      return { resultado: 'falhou', etapa, motivo, conta_continua_lendo_da_tabela: leTabela }
    }
  }

  // ── Reversão de UMA conta (volta a ler da tabela) ──────────────────────────────────────────────────────────────
  async function reverterConta({ contaId, empresaId, apelido, motivo } = {}) {
    const id = String(contaId || '')
    if (!id || !empresaId || !apelido) throw Object.assign(new Error('Informe conta_id, empresa_id e apelido.'), { status: 400 })
    if (cofre.modo() !== 'duplo') return { resultado: 'recusada', motivo: 'a reversão por conta só funciona com TOKENS_MODO=duplo (no legado nenhuma conta lê do cofre)' }
    if (emAndamento.has(id)) return { resultado: 'recusada', motivo: 'migração desta conta em andamento' }
    const conta = await lerConta(id)
    if (!conta || String(conta.empresa_id) !== String(empresaId) || conta.nickname !== apelido) return { resultado: 'recusada', motivo: 'conta, empresa e apelido não conferem' }
    const estado = await lerEstado(id)
    if (!estado || !['migrada', 'conferida', 'falhou'].includes(estado.situacao)) return { resultado: 'recusada', motivo: `nada a reverter (situação: ${estado ? estado.situacao : 'sem registro'})` }
    let restaurou = false
    if (estado.situacao === 'migrada') {
      const conf = await cofre.conferirConta(id, conta)
      // Cofre legível e DIFERENTE da tabela: qual dos dois é o MAIS NOVO? Toda renovação grava a validade nova nos dois
      // lugares, então a validade MAIOR é a credencial mais nova:
      //   cofre mais novo (a tabela recusou uma gravação) → a credencial do cofre volta para a tabela antes;
      //   tabela mais nova (o cofre recusou uma gravação) → só volta a ler da tabela (NUNCA copia o cofre velho por cima);
      //   não dá para saber (validades iguais ou ausentes) → RECUSA e não mexe em nada (análise humana).
      // Cofre ilegível (chave perdida/trocada), incompleto ou fora do estado ok: ninguém consegue usá-lo → a tabela é
      // a única fonte e voltar para ela é o caminho seguro.
      const cofreUtil = conf.existe && conf.decifra && conf.estado === 'ok' && conf.access_presente && conf.refresh_presente
      const vCofre = conf.cofre_expires_at ? Date.parse(conf.cofre_expires_at) : NaN
      const vTabela = conta.expires_at ? Date.parse(conta.expires_at) : NaN
      if (!integra(conf) && cofreUtil && !(vCofre > vTabela) && !(vTabela > vCofre)) {
        await auditar(conta, 'reversao', 'recusado', { motivo: 'cofre e tabela diferentes e não é possível saber qual é o mais novo', conferencia: soBooleanos(conf) })
        return { resultado: 'recusada', motivo: 'cofre e tabela têm credenciais diferentes e não é possível saber qual é a mais nova (validades iguais ou ausentes) — nada foi alterado; ver PROCEDIMENTO-RECUPERACAO' }
      }
      if (!integra(conf) && cofreUtil && vCofre > vTabela) {
        const r = await cofre.restaurarLinhaDoCofre(id)
        if (!r.restaurada) {
          await auditar(conta, 'reversao', 'recusado', { motivo: `tabela desatualizada e a restauração falhou: ${r.motivo}` })
          return { resultado: 'recusada', motivo: `a tabela está desatualizada e não foi possível trazer a credencial do cofre (${r.motivo}) — a conta continua lendo do cofre` }
        }
        restaurou = true
      }
    }
    const { data, error } = await sb.from(TAB).update({ situacao: 'revertida', etapa: 'revertida', ultimo_erro: limpar(String(motivo || 'reversão pedida pelo administrador'), segredosDa(conta)).slice(0, 300),
      revertida_em: iso(), trava_ate: null, trava_dono: null, atualizado_em: iso() }).eq('ml_account_id', id).eq('situacao', estado.situacao).select('ml_account_id')
    cofre.esquecerMigracao(id)
    if (error || !data || !data.length) return { resultado: 'recusada', motivo: 'a situação mudou durante a reversão — rode de novo' }
    const depois = await lerConta(id)
    const t = await cofre.obter(depois)
    const ok = t.fonte === 'legado' && ehReal(t.access_token) && t.access_token === depois.access_token
    await auditar(conta, 'reversao', ok ? 'ok' : 'falha', { situacao_anterior: estado.situacao, tabela_restaurada_do_cofre: restaurou, conta_le_da_tabela: t.fonte === 'legado', motivo: motivo || null })
    return { resultado: ok ? 'revertida' : 'revertida_com_alerta', situacao_anterior: estado.situacao, tabela_restaurada_do_cofre: restaurou, conta_le_da_tabela: t.fonte === 'legado' }
  }

  async function historico(contaId) {
    const { data, error } = await sb.from(EVT).select('evento, resultado, detalhes, executado_por, instancia, criado_em').eq('ml_account_id', String(contaId)).order('criado_em', { ascending: false }).limit(100)
    if (error) throw new Error(error.message)
    const estado = await lerEstado(contaId).catch(() => null)
    return { situacao: estado ? { situacao: estado.situacao, etapa: estado.etapa, tentativas: estado.tentativas, ultimo_erro: estado.ultimo_erro, conferida_em: estado.conferida_em, migrada_em: estado.migrada_em, revertida_em: estado.revertida_em } : null, eventos: data || [] }
  }

  return { plano, preVerificar, migrarConta, posVerificar, reverterConta, historico }
}

module.exports = { criarMigracaoTokens, limpar, CONTA_PILOTO }
