// ETAPA 0 — Cofre de tokens dos marketplaces (Mercado Livre e Shopee).
//
// Os tokens das contas saem de public.ml_accounts (tabela que o navegador lê) e passam para public.ml_account_tokens,
// que só o backend (service_role) acessa, CRIPTOGRAFADOS com AES-256-GCM. A chave fica SOMENTE na variável
// TOKENS_CHAVE do Railway (nunca no banco, nunca no código, nunca no log).
//
// Modos (variável TOKENS_MODO), para migrar sem perder nenhuma conexão:
//   legado (padrão) → exatamente como antes: tokens lidos e gravados em ml_accounts. O cofre não é usado.
//   duplo           → lê do cofre (conta ainda não migrada: usa ml_accounts) e GRAVA NOS DOIS. Voltar ao legado é seguro.
//   cofre           → lê e grava SÓ no cofre. Em ml_accounts fica apenas o marcador "[protegido-no-cofre]".
//                     NUNCA grava token real em ml_accounts neste modo (nem em emergência).
//
// FALHA FECHADA: com TOKENS_MODO=duplo/cofre e a chave ausente/inválida (ou modo escrito errado), nenhuma operação
//   que depende de token é executada e o log avisa (CRÍTICO). O sistema NÃO volta sozinho para o modo legado.
// PENDÊNCIA: se, no modo cofre, a gravação no cofre falhar logo depois de uma renovação (o ML e a Shopee invalidam o
//   refresh_token antigo), o token novo fica SÓ na memória do backend, as operações daquela conta ficam bloqueadas,
//   é gerado alerta crítico e o backend tenta gravar de novo a cada minuto (e a cada uso). Ver status em /seguranca/cofre.
// RECONEXÃO NECESSÁRIA: se o backend reiniciar com um token pendente (perdido da memória), ou se o marketplace recusar
//   o refresh_token (ML: invalid_grant; qualquer plataforma: 2 recusas seguidas), a conta fica em estado "reconectar":
//   nenhuma operação usa o token velho, alerta crítico, e só uma nova autorização (botão Conectar no ERP) libera.
// RENOVAÇÃO COM TRAVA: uma renovação por conta de cada vez — dentro do processo (mesma promessa) e entre instâncias do
//   Railway (trava com validade gravada na linha do cofre). Quem não pega a trava espera o token novo da outra instância.
// ROTAÇÃO DE CHAVE: TOKENS_CHAVE = nova e TOKENS_CHAVE_ANTERIOR = antiga → rota "recifrar" → depois remove a anterior.
//   A recifragem preserva o estado da conta (pendente/reconectar continuam bloqueadas) e só grava se a linha do cofre
//   não mudou desde a leitura (comparação de atualizado_em) — nunca sobrescreve uma renovação feita no meio.
// RECONCILIAÇÃO (a cada minuto, baseada só no BANCO — funciona depois de reiniciar, sem memória local):
//   • modo cofre: toda credencial real que ainda estiver em ml_accounts é trocada pelo marcador (versão atômica);
//   • pendência de outra instância sem sinal de vida há 5 min → "reconectar" + alerta (o token novo se perdeu).
//
// Nenhuma função deste arquivo devolve token para rota HTTP: status e administração devolvem só contagens e sim/não.
const crypto = require('crypto')
const os = require('os')

const MODOS = ['legado', 'duplo', 'cofre']
const MARCADOR = '[protegido-no-cofre]'
const VERSAO = 'v1'
const TABELA = 'ml_account_tokens'
const MARGEM_RENOVACAO_MS = 5 * 60 * 1000
const TRAVA_MS = 30 * 1000
const RECUSAS_PARA_RECONECTAR = 2
const PENDENCIA_ALHEIA_MS = 5 * 60 * 1000 // pendência marcada por OUTRA instância: espera até 5 min antes de pedir reconexão

const ehReal = (v) => typeof v === 'string' && v.length > 0 && v !== MARCADOR
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

function lerChave(valor) {
  const s = String(valor || '').trim()
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex')
  return null
}
// "Impressão digital" curta da chave (não revela a chave): identifica com qual chave cada linha foi cifrada.
const impressao = (k) => (k ? crypto.createHash('sha256').update(k).digest('hex').slice(0, 12) : null)

// Pacote: v1.<iv>.<tag>.<texto cifrado> (base64url). O id da conta entra como AAD: um token cifrado de uma conta
// não pode ser copiado para outra conta (a decifragem falha).
function cifrar(chave, texto, contaId) {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', chave, iv)
  c.setAAD(Buffer.from(String(contaId)))
  const ct = Buffer.concat([c.update(String(texto), 'utf8'), c.final()])
  return [VERSAO, iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.')
}

function decifrar(chave, pacote, contaId) {
  const [v, iv, tag, ct] = String(pacote || '').split('.')
  if (v !== VERSAO || !iv || !tag || ct === undefined) throw new Error('pacote de token inválido')
  const d = crypto.createDecipheriv('aes-256-gcm', chave, Buffer.from(iv, 'base64url'))
  d.setAAD(Buffer.from(String(contaId)))
  d.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8')
}

function criarCofreTokens({ sb, chave, chaveAnterior, modo, log = console.warn, agora = () => Date.now(), instancia, esperaMs = 500 } = {}) {
  if (!sb) throw new Error('criarCofreTokens: cliente Supabase obrigatório')
  const pedido = String(modo == null ? '' : modo).trim().toLowerCase() || 'legado'
  const k = lerChave(chave)
  const kAnt = lerChave(chaveAnterior)
  const dono = String(instancia || `${os.hostname()}:${process.pid}`).slice(0, 80)
  let erroConfig = null
  if (!MODOS.includes(pedido)) erroConfig = `TOKENS_MODO="${pedido}" inválido (use legado, duplo ou cofre)`
  else if (pedido !== 'legado' && !k) erroConfig = 'TOKENS_CHAVE ausente ou inválida (precisa de 64 caracteres hexadecimais)'
  else if (chaveAnterior && String(chaveAnterior).trim() && !kAnt) erroConfig = 'TOKENS_CHAVE_ANTERIOR inválida (precisa de 64 caracteres hexadecimais)'
  const modoAtual = MODOS.includes(pedido) ? pedido : 'cofre' // modo inválido: trata como cofre bloqueado (falha fechada)
  if (erroConfig) log(`[COFRE] CRÍTICO: ${erroConfig}. Operações que usam token dos marketplaces estão BLOQUEADAS até corrigir a variável no Railway. Para voltar ao funcionamento antigo: TOKENS_MODO=legado.`)
  let ultimoAvisoConfig = 0
  const avisarConfig = () => { if (agora() - ultimoAvisoConfig > 60000) { ultimoAvisoConfig = agora(); log(`[COFRE] CRÍTICO (bloqueado): ${erroConfig}`) } }
  const bloqueado = () => !!erroConfig
  const usaCofre = () => modoAtual !== 'legado'

  // Cache curto em memória (só neste processo): evita uma leitura no banco a cada chamada de API.
  // É limpo a cada gravação; a RENOVAÇÃO sempre relê o banco sem cache (ver renovar), então outra instância que
  // renovou nunca faz esta usar um refresh_token velho.
  const CACHE_MS = 20 * 1000
  const cache = new Map()
  const pendentes = new Map() // contaId → { t, desde, conta } (token novo que o cofre ainda não aceitou)
  const emAndamento = new Map() // renovação em curso neste processo, por conta
  const protegendo = new Set()   // modo cofre: token já no cofre, mas a linha de ml_accounts AINDA tem credencial real → bloqueada

  async function idDaConta(conta) {
    if (conta && conta.id) return String(conta.id)
    if (!conta || !conta.ml_user_id) return null
    let q = sb.from('ml_accounts').select('id').eq('ml_user_id', String(conta.ml_user_id))
    if (conta.platform === 'shopee') q = q.eq('platform', 'shopee')
    const { data, error } = await q.limit(2)
    if (error) throw new Error(`não foi possível localizar a conta: ${error.message}`)
    return data && data.length === 1 ? String(data[0].id) : null
  }

  function abrir(pacote, contaId) {
    if (!pacote) return { texto: null, chave: null }
    try { return { texto: decifrar(k, pacote, contaId), chave: 'atual' } } catch (e) {
      if (kAnt) return { texto: decifrar(kAnt, pacote, contaId), chave: 'anterior' }
      throw e
    }
  }

  async function lerDoCofre(contaId, { usarCache = false } = {}) {
    const emCache = usarCache && cache.get(contaId)
    if (emCache && emCache.ate > agora()) return emCache.t
    const { data, error } = await sb.from(TABELA).select('ml_account_id, access_token_cifrado, refresh_token_cifrado, expires_at, chave_versao, atualizado_em, estado, estado_motivo, estado_em, recusas_renovacao').eq('ml_account_id', contaId).maybeSingle()
    if (error) throw new Error(`leitura do cofre falhou: ${error.message}`)
    if (!data) { cache.delete(contaId); return null }
    const a = abrir(data.access_token_cifrado, contaId)
    const r = abrir(data.refresh_token_cifrado, contaId)
    const t = { access_token: a.texto, refresh_token: r.texto, expires_at: data.expires_at || null, atualizado_em: data.atualizado_em || null,
      chave: a.chave === 'anterior' || r.chave === 'anterior' ? 'anterior' : (a.chave || r.chave),
      estado: data.estado || 'ok', estado_motivo: data.estado_motivo || null, estado_em: data.estado_em || null, recusas: Number(data.recusas_renovacao) || 0 }
    // só conta em estado normal vai para o cache: pendente/reconectar são sempre relidos do banco
    if (usarCache && t.estado === 'ok') cache.set(contaId, { t, ate: agora() + CACHE_MS }); else cache.delete(contaId)
    return t
  }

  async function salvarNoCofre(contaId, t, { soSeNaoExistir = false } = {}) { // grava token NOVO → estado volta a 'ok'
    if (!usaCofre()) return false
    if (bloqueado()) throw new Error(erroConfig)
    if (!contaId) throw new Error('conta sem id — não foi possível gravar no cofre')
    cache.delete(contaId)
    const linha = {
      ml_account_id: contaId,
      access_token_cifrado: ehReal(t.access_token) ? cifrar(k, t.access_token, contaId) : null,
      refresh_token_cifrado: ehReal(t.refresh_token) ? cifrar(k, t.refresh_token, contaId) : null,
      expires_at: t.expires_at || null,
      chave_versao: impressao(k),
      estado: 'ok', estado_motivo: null, recusas_renovacao: 0,
      atualizado_em: new Date(agora()).toISOString()
    }
    // soSeNaoExistir: INSERT (nunca sobrescreve). Usado na migração no primeiro uso: se outra instância já gravou um
    // token (renovação/OAuth mais recente), o token antigo da tabela NÃO substitui o do cofre.
    const { error } = soSeNaoExistir ? await sb.from(TABELA).insert(linha) : await sb.from(TABELA).upsert(linha, { onConflict: 'ml_account_id' })
    if (error && soSeNaoExistir && String(error.code) === '23505') return 'ja_existia'
    if (error) throw new Error(`gravação no cofre falhou: ${error.message}`)
    return true
  }

  // Troca a credencial real da linha de ml_accounts pelo marcador com COMPARAÇÃO ATÔMICA DE VERSÃO: lê tokens_versao
  // (o banco incrementa a cada mudança de token — SQL 33) e só atualiza se a versão ainda for a mesma. O token NUNCA vai
  // em filtro nem em log. Considera access_token E refresh_token (um refresh real isolado também é credencial).
  // Só é chamada no modo cofre, em que o cofre é a fonte oficial: credencial real na linha é sempre antiga ou igual à do
  // cofre (no modo cofre nada grava token real na tabela, e o SQL 33 impede o navegador de gravar).
  // Devolve true só quando CONFIRMA que a linha não tem mais credencial real.
  async function protegerLinha(contaId) {
    for (let tentativa = 0; tentativa < 3; tentativa++) {
      const { data: linha, error } = await sb.from('ml_accounts').select('tokens_versao, access_token, refresh_token').eq('id', contaId).maybeSingle()
      if (error || !linha) return false
      if (!ehReal(linha.access_token) && !ehReal(linha.refresh_token)) { protegendo.delete(contaId); return true }
      const v = Number(linha.tokens_versao) || 0
      const { data: feitas, error: e2 } = await sb.from('ml_accounts')
        .update({ access_token: linha.access_token ? MARCADOR : null, refresh_token: linha.refresh_token ? MARCADOR : null })
        .eq('id', contaId).eq('tokens_versao', v).select('id')
      if (e2) return false
      if (feitas && feitas.length) { protegendo.delete(contaId); return true }
      // a versão mudou entre a leitura e a gravação: relê e tenta de novo (nunca sobrescreve sem comparar)
    }
    return false
  }
  async function linhaLimpa(contaId) {
    const { data, error } = await sb.from('ml_accounts').select('access_token, refresh_token').eq('id', contaId).maybeSingle()
    return !error && !!data && !ehReal(data.access_token) && !ehReal(data.refresh_token)
  }
  // modo cofre: depois de gravar no cofre, só libera se a linha estiver confirmadamente sem credencial real
  async function garantirLinhaProtegida(contaId, conta) {
    if (modoAtual !== 'cofre' || !contaId) return true
    if (await protegerLinha(contaId)) return true
    protegendo.add(contaId)
    log(`[COFRE] CRÍTICO: conta ${(conta && conta.nickname) || contaId}: o cofre tem o token, mas a tabela ainda tem credencial real — conta BLOQUEADA até a proteção (nova tentativa a cada minuto).`)
    return false
  }

  // Campos para a linha de ml_accounts quando os tokens mudam (OAuth ou renovação):
  //   legado/duplo → tokens reais (como sempre foi) · cofre → só marcador + validade (nunca o token).
  function camposConta(t) {
    const real = modoAtual !== 'cofre'
    return {
      expires_at: t.expires_at || null,
      access_token: t.access_token ? (real ? t.access_token : MARCADOR) : null,
      refresh_token: t.refresh_token ? (real ? t.refresh_token : MARCADOR) : null
    }
  }

  async function alertarCritico(conta, contaId, motivo, tipo = 'pendente') {
    const reconectar = tipo === 'reconectar'
    log(reconectar
      ? `[COFRE] CRÍTICO: conta ${(conta && conta.nickname) || contaId}: ${motivo}. Conta BLOQUEADA — reconecte pelo ERP (botão Conectar).`
      : `[COFRE] CRÍTICO: conta ${(conta && conta.nickname) || contaId}: ${motivo}. Token novo guardado SÓ na memória do backend; operações desta conta BLOQUEADAS até o cofre aceitar a gravação (nova tentativa a cada minuto). Se o backend reiniciar antes disso, a conta precisa ser reconectada.`)
    try {
      let empresaId = conta && conta.empresa_id
      if (!empresaId && contaId) {
        const { data } = await sb.from('ml_accounts').select('empresa_id').eq('id', contaId).maybeSingle()
        empresaId = data && data.empresa_id
      }
      if (!empresaId) return
      const agoraIso = new Date(agora()).toISOString()
      await sb.from('alertas').insert({ empresa_id: empresaId, tipo: 'cofre_tokens', nivel: 'critico', prioridade: 99,
        titulo: reconectar ? `🔐 Reconecte a conta ${(conta && conta.nickname) || ''}` : `🔐 Conta ${(conta && conta.nickname) || ''} com token pendente no cofre`,
        mensagem: reconectar
          ? 'A autorização desta conta não vale mais (token perdido ou recusado pelo marketplace). As operações desta conta estão pausadas. Abra Contas no ERP e clique em Conectar.'
          : 'A renovação do token deu certo, mas o cofre não aceitou a gravação. As operações desta conta estão pausadas e o TMP10 está tentando gravar de novo. Não reinicie o backend até o alerta sumir; se reiniciar, reconecte a conta.',
        entidade: 'conta', entidade_id: contaId ? String(contaId) : null, dados: { conta: (conta && conta.nickname) || null, motivo },
        chave: `cofre_${tipo}:${contaId}`, criado_em: agoraIso, atualizado_em: agoraIso, ocorrencias: 1, lido: false, resolvido: false })
    } catch (e) { /* o log CRÍTICO acima já registrou */ }
  }

  // Estado da conta no cofre (sem token): 'pendente' (token novo só na memória) ou 'reconectar' (autorização perdida/recusada)
  async function marcarEstado(contaId, estado, motivo) {
    if (!contaId) return false
    cache.delete(contaId)
    const { data, error } = await sb.from(TABELA).update({ estado, estado_motivo: String(motivo || '').slice(0, 300), estado_em: new Date(agora()).toISOString() })
      .eq('ml_account_id', contaId).select('ml_account_id')
    return !error && !!(data && data.length)
  }

  async function descarregarPendente(contaId) {
    const p = pendentes.get(contaId)
    if (!p) return true
    try {
      await salvarNoCofre(contaId, p.t)
      pendentes.delete(contaId) // o token está persistido no cofre
      const { error } = await sb.from('ml_accounts').update(camposConta(p.t)).eq('id', contaId)
      if (error) log(`[COFRE] conta ${contaId}: cofre gravado, mas a conta não foi atualizada: ${error.message}`)
      if (!(await garantirLinhaProtegida(contaId, p.conta))) return false // continua bloqueada até proteger a linha
      log(`[COFRE] conta ${(p.conta && p.conta.nickname) || contaId}: token pendente gravado no cofre — operações liberadas.`)
      return true
    } catch (e) {
      // SINAL DE VIDA: a instância que guarda o token renova a marca "pendente" a cada tentativa. Assim as outras
      // instâncias nunca pedem reconexão enquanto ela estiver viva; se ela cair, a marca envelhece e, após 5 min, vira
      // "reconectar". (Se nem a marca puder ser gravada, as outras também não leem o cofre → ficam bloqueadas, sem marcar.)
      await marcarEstado(contaId, 'pendente', `aguardando gravação no cofre: ${e.message}`).catch(() => {})
      return false
    }
  }

  async function reprocessarPendentes() {
    const r = { gravados: 0, ainda_pendentes: 0, linhas_protegidas: 0, linhas_ainda_expostas: 0 }
    for (const contaId of [...pendentes.keys()]) { if (await descarregarPendente(contaId)) r.gravados++; else r.ainda_pendentes++ }
    for (const contaId of [...protegendo]) { if (await protegerLinha(contaId)) r.linhas_protegidas++; else r.linhas_ainda_expostas++ }
    return r
  }

  const nada = (fonte, expires = null) => ({ access_token: null, refresh_token: null, expires_at: expires, fonte })

  // Tokens de uma conta (objeto vindo de ml_accounts). Nunca devolve o marcador como token.
  async function obter(conta) {
    const legado = { access_token: ehReal(conta && conta.access_token) ? conta.access_token : null,
      refresh_token: ehReal(conta && conta.refresh_token) ? conta.refresh_token : null,
      expires_at: (conta && conta.expires_at) || null, fonte: 'legado' }
    if (bloqueado()) { avisarConfig(); return nada('bloqueado') }
    if (!usaCofre()) return legado
    let contaId = null
    try {
      contaId = await idDaConta(conta)
      if (contaId && pendentes.has(contaId) && !(await descarregarPendente(contaId))) return nada(pendentes.has(contaId) ? 'pendente' : 'protegendo')
      if (contaId && protegendo.has(contaId) && !(await protegerLinha(contaId))) return nada('protegendo')
      const c = contaId ? await lerDoCofre(contaId, { usarCache: true }) : null
      if (c && c.estado === 'reconectar') return nada('reconectar', c.expires_at)
      if (c && c.estado === 'pendente') {
        // a marca "pendente" ficou no cofre mas o token novo não está nesta memória: o token do cofre é VELHO (refresh
        // já invalidado). Se a marca é recente, outra instância pode estar gravando → só bloqueia. Se passou de 5 min
        // (o backend reiniciou e perdeu a memória) → pede reconexão.
        if (c.estado_em && agora() - Date.parse(c.estado_em) < PENDENCIA_ALHEIA_MS) return nada('pendente', c.expires_at)
        await marcarEstado(contaId, 'reconectar', 'token renovado foi perdido (backend reiniciou antes de gravar no cofre)').catch(() => {})
        await alertarCritico(conta, contaId, 'token renovado foi perdido antes de ser gravado no cofre', 'reconectar')
        return nada('reconectar', c.expires_at)
      }
      if (c && ehReal(c.access_token)) {
        if (modoAtual === 'cofre' && (legado.access_token || legado.refresh_token) && !(await garantirLinhaProtegida(contaId, conta))) {
          log(`[COFRE] CRÍTICO: conta ${(conta && conta.nickname) || contaId}: token real ainda na tabela — operação bloqueada até a limpeza.`)
          return nada('erro')
        }
        return { ...c, fonte: 'cofre' }
      }
      if (legado.access_token || legado.refresh_token) {
        if (modoAtual === 'duplo') return legado // conta ainda não migrada: no modo duplo a tabela continua valendo
        // modo cofre: token real que JÁ estava na linha (conta não migrada). Só é usado se for gravado no cofre AGORA;
        // se a gravação falhar → FALHA FECHADA (nenhuma operação recebe o token da tabela).
        if (!contaId) { log(`[COFRE] conta ${(conta && conta.nickname) || '?'} sem id — token da tabela NÃO usado (modo cofre).`); return nada('erro') }
        try {
          const r = await salvarNoCofre(contaId, legado, { soSeNaoExistir: true })
          if (r === 'ja_existia') {
            // outra instância gravou antes (renovação/OAuth mais novo): vale o do cofre, nunca o da tabela
            const c2 = await lerDoCofre(contaId)
            if (!(await garantirLinhaProtegida(contaId, conta))) return nada('protegendo')
            return c2 && ehReal(c2.access_token) && c2.estado === 'ok' ? { ...c2, fonte: 'cofre' } : nada((c2 && c2.estado) || 'erro')
          }
          // só libera DEPOIS de tirar o token real da tabela que o navegador lê
          if (!(await garantirLinhaProtegida(contaId, conta))) return nada('protegendo')
          log(`[COFRE] conta ${(conta && conta.nickname) || contaId} migrada para o cofre no primeiro uso (tabela protegida).`)
          return legado.access_token ? { ...legado, fonte: 'cofre' } : nada('nenhuma', legado.expires_at)
        } catch (e) {
          log(`[COFRE] CRÍTICO: conta ${(conta && conta.nickname) || contaId}: não foi possível gravar no cofre (${e.message}) — token da tabela NÃO usado (falha fechada).`)
          return nada('erro')
        }
      }
      return nada('nenhuma', c ? c.expires_at : legado.expires_at)
    } catch (e) {
      log(`[COFRE] leitura da conta ${(conta && conta.nickname) || contaId || '?'} falhou: ${e.message}`)
      return modoAtual === 'duplo' ? legado : nada('erro') // modo cofre: falha fechada
    }
  }

  async function temToken(conta) {
    const t = await obter(conta)
    return !!(t.access_token && t.refresh_token)
  }

  // Grava tokens novos (OAuth ou renovação).
  //   legado → só a linha · duplo → cofre (se falhar, só registra) + linha com tokens reais
  //   cofre  → cofre + linha com marcador; se o cofre falhar → PENDÊNCIA em memória (a linha NÃO recebe o token)
  async function gravar(conta, t) {
    if (bloqueado()) throw new Error(erroConfig)
    let contaId = null
    let noCofre = false
    if (usaCofre()) {
      contaId = await idDaConta(conta).catch(() => null)
      try { await salvarNoCofre(contaId, t); noCofre = true } catch (e) {
        if (modoAtual === 'cofre') {
          const chaveP = contaId || `${(conta && conta.platform) || 'ml'}:${conta && conta.ml_user_id}`
          pendentes.set(chaveP, { t, desde: agora(), conta: { nickname: conta && conta.nickname, empresa_id: conta && conta.empresa_id } })
          // tenta deixar marcado no cofre (sem token) que existe pendência: se o processo reiniciar, a conta vira "reconectar"
          await marcarEstado(contaId, 'pendente', e.message).catch(() => {})
          await alertarCritico(conta, contaId, e.message)
          return { cofre: false, linha: false, pendente: true }
        }
        log(`[COFRE] modo duplo: ${e.message} — a conta continua com o token na tabela (nada se perde).`)
      }
    }
    let q = sb.from('ml_accounts').update(camposConta(t))
    if (contaId || (conta && conta.id)) q = q.eq('id', contaId || conta.id)
    else {
      q = q.eq('ml_user_id', String(conta.ml_user_id))
      if (conta.platform === 'shopee') q = q.eq('platform', 'shopee')
    }
    const { error } = await q
    if (modoAtual === 'cofre' && noCofre) {
      // token persistido no cofre. Só libera se a linha estiver CONFIRMADAMENTE sem credencial real.
      if (error) log(`[COFRE] marcador/validade da conta não atualizados: ${error.message}`)
      if (!(await garantirLinhaProtegida(contaId, conta))) return { cofre: true, linha: false, pendente: false, protegendo: true }
      return { cofre: true, linha: !error, pendente: false }
    }
    if (error) {
      // duplo com cofre gravado: o token está persistido no cofre (a tabela ficou desatualizada — o cofre é lido primeiro)
      if (modoAtual === 'duplo' && noCofre) { log(`[COFRE] modo duplo: cofre gravado, tabela não (${error.message}).`); return { cofre: true, linha: false, pendente: false } }
      if (modoAtual === 'duplo' && contaId) {
        // duplo e NADA persistido (nem cofre nem tabela): guarda na memória e tenta de novo a cada minuto
        pendentes.set(contaId, { t, desde: agora(), conta: { nickname: conta && conta.nickname, empresa_id: conta && conta.empresa_id } })
        await alertarCritico(conta, contaId, `cofre e tabela recusaram a gravação (${error.message})`)
        return { cofre: false, linha: false, pendente: true }
      }
      throw new Error(`gravação na conta falhou: ${error.message}`)
    }
    return { cofre: noCofre, linha: true, pendente: false }
  }

  async function pegarTrava(contaId) {
    const agoraIso = new Date(agora()).toISOString()
    const { data, error } = await sb.from(TABELA).update({ renovacao_ate: new Date(agora() + TRAVA_MS).toISOString(), renovacao_dono: dono })
      .eq('ml_account_id', contaId).or(`renovacao_ate.is.null,renovacao_ate.lt.${agoraIso}`).select('ml_account_id')
    if (error) throw new Error(`trava de renovação falhou: ${error.message}`)
    if (data && data.length) return 'travado'
    const { data: existe } = await sb.from(TABELA).select('ml_account_id').eq('ml_account_id', contaId).maybeSingle()
    return existe ? 'ocupado' : 'sem_linha'
  }
  async function soltarTrava(contaId) {
    await sb.from(TABELA).update({ renovacao_ate: null, renovacao_dono: null }).eq('ml_account_id', contaId).eq('renovacao_dono', dono)
  }

  // Renova o token de uma conta UMA vez (por processo e entre instâncias). fn(tokensAtuais) → { access_token, refresh_token, expires_at }
  //   forcado=false (perto de vencer): se outra instância já renovou (validade boa), só usa o token novo.
  //   forcado=true (a API respondeu 401): sempre renova, mas com o refresh_token mais recente do cofre (lido sem cache).
  //   Quem encontra a trava ocupada espera a linha do cofre MUDAR (gravação da outra instância) e usa o token novo.
  async function renovar(conta, fn, { forcado = true } = {}) {
    if (bloqueado()) { avisarConfig(); throw new Error(erroConfig) }
    const chave = String((conta && (conta.id || conta.ml_user_id)) || '?')
    if (emAndamento.has(chave)) return emAndamento.get(chave)
    const p = (async () => {
      if (!usaCofre()) {
        // modo legado: comportamento ORIGINAL do TMP10 (a falha de gravação era ignorada e o token novo, usado)
        const novos = await fn(await obter(conta))
        await gravar(conta, novos).catch((e) => log(`[COFRE] CRÍTICO: token renovado de ${(conta && conta.nickname) || chave} não foi gravado: ${e.message}`))
        return novos.access_token
      }
      const contaId = await idDaConta(conta)
      let antes = contaId ? await lerDoCofre(contaId) : null // sem cache: marca de referência para a espera
      if (contaId && !antes) {
        // PRIMEIRA renovação de conta ainda sem linha no cofre: cria a linha ANTES (INSERT; só uma instância consegue),
        // com a credencial atual da tabela — assim a trava entre instâncias passa a existir antes de chamar o marketplace
        const { data: linhaConta } = await sb.from('ml_accounts').select('access_token, refresh_token, expires_at').eq('id', contaId).maybeSingle()
        if (linhaConta && (ehReal(linhaConta.access_token) || ehReal(linhaConta.refresh_token))) {
          await salvarNoCofre(contaId, { access_token: ehReal(linhaConta.access_token) ? linhaConta.access_token : null,
            refresh_token: ehReal(linhaConta.refresh_token) ? linhaConta.refresh_token : null, expires_at: linhaConta.expires_at }, { soSeNaoExistir: true })
          antes = await lerDoCofre(contaId)
        }
      }
      const bloqueio = (f) => {
        if (f && f.estado === 'reconectar') return Object.assign(new Error('conta precisa ser reconectada'), { reconectar: true })
        if (f && f.estado === 'pendente' && !pendentes.has(contaId)) return Object.assign(new Error('renovação pendente em outra instância — conta bloqueada até a gravação'), { pendente: true })
        return null
      }
      let trava = contaId ? await pegarTrava(contaId) : 'sem_linha'
      if (trava === 'ocupado') {
        // outra instância está renovando: espera a gravação dela e usa o token novo (nunca o refresh_token velho)
        for (let i = 0; i < 12; i++) {
          await espera(esperaMs)
          const f = await lerDoCofre(contaId)
          const b = bloqueio(f)
          if (b) throw b // ESTADO PRIMEIRO: pendente/reconectar nunca devolvem token, nem na espera
          if (f && f.estado === 'ok' && ehReal(f.access_token) && (!antes || f.atualizado_em !== antes.atualizado_em || f.access_token !== antes.access_token)) {
            if (!(await garantirLinhaProtegida(contaId, conta))) throw Object.assign(new Error('tabela ainda com credencial real — conta bloqueada'), { pendente: true })
            return f.access_token
          }
          trava = await pegarTrava(contaId)
          if (trava !== 'ocupado') break
        }
        if (trava === 'ocupado') throw new Error('renovação em andamento em outra instância — tente de novo em instantes')
      }
      try {
        const fresco = contaId ? await lerDoCofre(contaId) : null // sem cache
        // 1º os ESTADOS (nenhum token sai de conta pendente/reconectar/protegendo), 2º a dona da pendência, 3º o token
        const b = bloqueio(fresco)
        if (b) throw b
        if (pendentes.has(contaId)) {
          // ESTA instância guarda o token novo: só tenta persistir. Nunca renova de novo com o refresh antigo.
          const p = pendentes.get(contaId)
          if (await descarregarPendente(contaId)) return p.t.access_token
          throw Object.assign(new Error('token renovado ainda não foi gravado no cofre — conta bloqueada até a gravação'), { pendente: true })
        }
        if (protegendo.has(contaId) && !(await protegerLinha(contaId))) throw Object.assign(new Error('tabela ainda com credencial real — conta bloqueada'), { pendente: true })
        if (fresco && fresco.estado === 'ok' && ehReal(fresco.access_token)) {
          const mudouNaEspera = antes && (fresco.atualizado_em !== antes.atualizado_em || fresco.access_token !== antes.access_token)
          const valido = fresco.expires_at && Date.parse(fresco.expires_at) > agora() + MARGEM_RENOVACAO_MS
          if (mudouNaEspera || (!forcado && valido)) {
            if (!(await garantirLinhaProtegida(contaId, conta))) throw Object.assign(new Error('tabela ainda com credencial real — conta bloqueada'), { pendente: true })
            return fresco.access_token
          }
        }
        const atual = fresco && ehReal(fresco.refresh_token) ? fresco : await obter(conta)
        if (!atual.refresh_token) throw Object.assign(new Error('conta sem refresh_token válido'), { reconectar: true })
        let novos
        try { novos = await fn(atual) } catch (e) {
          // recusa do marketplace (refresh_token inválido): definitiva no ML (invalid_grant) ou após 2 recusas seguidas
          if (e && e.recusado && contaId && fresco) {
            const recusas = (fresco.recusas || 0) + 1
            if (e.definitivo || recusas >= RECUSAS_PARA_RECONECTAR) {
              await marcarEstado(contaId, 'reconectar', `marketplace recusou a renovação: ${e.message}`).catch(() => {})
              await sb.from(TABELA).update({ recusas_renovacao: recusas }).eq('ml_account_id', contaId).then(() => {}, () => {})
              await alertarCritico(conta, contaId, `marketplace recusou a renovação (${e.message})`, 'reconectar')
            } else {
              await sb.from(TABELA).update({ recusas_renovacao: recusas }).eq('ml_account_id', contaId).then(() => {}, () => {})
            }
          }
          throw e
        }
        // duplo/cofre: o token novo SÓ é entregue depois de persistido. Pendente ou falha → ninguém recebe o token.
        let g
        try { g = await gravar(contaId ? { ...conta, id: contaId } : conta, novos) } catch (e) {
          log(`[COFRE] CRÍTICO: token renovado de ${(conta && conta.nickname) || chave} não foi persistido: ${e.message}`)
          throw Object.assign(new Error(`token renovado não foi persistido: ${e.message}`), { pendente: true })
        }
        if (g.pendente) throw Object.assign(new Error('token renovado ainda não foi gravado no cofre — conta bloqueada até a gravação'), { pendente: true })
        if (g.protegendo) throw Object.assign(new Error('token gravado no cofre, mas a tabela ainda tem credencial real — conta bloqueada até a proteção'), { pendente: true })
        return novos.access_token
      } finally {
        if (trava === 'travado') await soltarTrava(contaId).catch(() => {})
      }
    })().finally(() => emAndamento.delete(chave))
    emAndamento.set(chave, p)
    return p
  }

  // RECONCILIAÇÃO baseada SÓ no banco (roda a cada minuto e na inicialização; idempotente entre instâncias).
  async function reconciliar() {
    const r = { pendencias_locais: null, linhas_protegidas: 0, linhas_ainda_expostas: 0, migradas_para_proteger: 0, pendencias_perdidas: 0 }
    if (bloqueado() || !usaCofre()) return r
    r.pendencias_locais = await reprocessarPendentes()
    if (modoAtual === 'cofre') {
      const { data: contas, error } = await sb.from('ml_accounts').select('id, nickname, empresa_id, access_token, refresh_token, expires_at')
      if (!error) for (const c of contas || []) {
        if (!ehReal(c.access_token) && !ehReal(c.refresh_token)) continue
        const id = String(c.id)
        let noCofre = null
        try { noCofre = await lerDoCofre(id) } catch (e) { r.linhas_ainda_expostas++; continue }
        if (!noCofre) {
          // conta ainda não migrada: primeiro o cofre (INSERT, nunca sobrescreve), depois a tabela
          try { await salvarNoCofre(id, { access_token: ehReal(c.access_token) ? c.access_token : null, refresh_token: ehReal(c.refresh_token) ? c.refresh_token : null, expires_at: c.expires_at }, { soSeNaoExistir: true }); r.migradas_para_proteger++ } catch (e) { r.linhas_ainda_expostas++; continue }
        }
        if (await protegerLinha(id)) r.linhas_protegidas++
        else { r.linhas_ainda_expostas++; protegendo.add(id) }
      }
    }
    // pendência de OUTRA instância sem sinal de vida há mais de 5 min → o token novo se perdeu → reconectar
    const limite = new Date(agora() - PENDENCIA_ALHEIA_MS).toISOString()
    const { data: pend } = await sb.from(TABELA).select('ml_account_id, estado_em').eq('estado', 'pendente').lt('estado_em', limite)
    for (const x of pend || []) {
      const id = String(x.ml_account_id)
      if (pendentes.has(id)) continue // a pendência é DESTA instância (ela renova o sinal de vida)
      const { data: feitas } = await sb.from(TABELA).update({ estado: 'reconectar', estado_motivo: 'token renovado foi perdido (backend reiniciou antes de gravar no cofre)', estado_em: new Date(agora()).toISOString() })
        .eq('ml_account_id', id).eq('estado', 'pendente').lt('estado_em', limite).select('ml_account_id')
      cache.delete(id)
      if (feitas && feitas.length) { r.pendencias_perdidas++; await alertarCritico(null, id, 'token renovado foi perdido antes de ser gravado no cofre', 'reconectar') }
    }
    return r
  }

  // ── Administração (X-Admin-Token). Devolvem só contagens e sim/não — NUNCA tokens. ─────────────────────────
  async function contasComColunas() {
    const { data, error } = await sb.from('ml_accounts').select('id, nickname, platform, active, empresa_id, access_token, refresh_token, expires_at, tokens_versao')
    if (error) throw new Error(error.message)
    return data || []
  }
  const exigirChave = () => { if (!k) throw Object.assign(new Error('TOKENS_CHAVE não configurada ou inválida.'), { status: 400 }) }

  async function status() {
    const contas = await contasComColunas()
    const linhas = []
    for (const c of contas) {
      const item = { id: c.id, conta: c.nickname, plataforma: c.platform, ativa: c.active, empresa_id: c.empresa_id,
        linha_tem_token_real: ehReal(c.access_token) || ehReal(c.refresh_token),
        linha_bloqueada_protegendo: protegendo.has(String(c.id)),
        linha_tem_marcador: c.access_token === MARCADOR, expires_at: c.expires_at || null,
        no_cofre: false, cofre_decifra: null, cofre_igual_linha: null, cofre_expires_at: null, chave: null,
        pendente_em_memoria: pendentes.has(String(c.id)) }
      if (k) {
        try {
          const t = await lerDoCofre(String(c.id))
          if (t) {
            item.no_cofre = true
            item.cofre_decifra = ehReal(t.access_token) && ehReal(t.refresh_token)
            item.cofre_expires_at = t.expires_at
            item.chave = t.chave
            item.estado = t.estado
            if (item.linha_tem_token_real) item.cofre_igual_linha = t.access_token === c.access_token && t.refresh_token === c.refresh_token
          }
        } catch (e) { item.no_cofre = true; item.cofre_decifra = false; item.erro = 'não foi possível decifrar com TOKENS_CHAVE nem com TOKENS_CHAVE_ANTERIOR' }
      }
      linhas.push(item)
    }
    const conectadas = linhas.filter((l) => l.linha_tem_token_real || l.cofre_decifra)
    return {
      modo: modoAtual, bloqueado: bloqueado(), erro_config: erroConfig, chave_configurada: !!k, chave_anterior_configurada: !!kAnt,
      impressao_chave: impressao(k), contas: linhas,
      resumo: { total: linhas.length, conectadas: conectadas.length,
        no_cofre_ok: linhas.filter((l) => l.cofre_decifra).length,
        faltam_no_cofre: conectadas.filter((l) => !l.cofre_decifra).length,
        divergentes: linhas.filter((l) => l.cofre_igual_linha === false).length,
        token_real_na_tabela: linhas.filter((l) => l.linha_tem_token_real).length,
        com_chave_anterior: linhas.filter((l) => l.chave === 'anterior').length,
        precisam_reconectar: linhas.filter((l) => l.estado === 'reconectar' || l.estado === 'pendente').length,
        pendentes_em_memoria: pendentes.size, linhas_aguardando_protecao: protegendo.size }
    }
  }

  // Copia para o cofre os tokens reais da linha da conta (todas, ou só contaId). Confere decifrando.
  // NUNCA sobrescreve o cofre: só INSERE contas que ainda não têm linha lá (uma renovação concorrente já gravou o mais
  // novo). Conta já no cofre com credencial diferente da tabela é só RELATADA como divergente (decisão do administrador).
  async function migrar({ contaId = null } = {}) {
    exigirChave()
    if (bloqueado()) throw Object.assign(new Error(erroConfig), { status: 400 })
    if (!usaCofre()) throw Object.assign(new Error('Ligue TOKENS_MODO=duplo antes de migrar.'), { status: 400 })
    const contas = (await contasComColunas()).filter((c) => !contaId || String(c.id) === String(contaId))
    if (contaId && !contas.length) throw Object.assign(new Error('Conta não encontrada.'), { status: 404 })
    const r = { copiadas: 0, conferidas: 0, ja_no_cofre: 0, sem_token: 0, divergentes: [], falhas: [] }
    for (const c of contas) {
      if (!(ehReal(c.access_token) && ehReal(c.refresh_token))) { r.sem_token++; continue }
      try {
        const g = await salvarNoCofre(String(c.id), { access_token: c.access_token, refresh_token: c.refresh_token, expires_at: c.expires_at }, { soSeNaoExistir: true })
        const t = await lerDoCofre(String(c.id))
        if (g === 'ja_existia') {
          r.ja_no_cofre++
          if (!t || t.access_token !== c.access_token || t.refresh_token !== c.refresh_token) r.divergentes.push({ conta: c.nickname, estado_no_cofre: t ? t.estado : null, motivo: 'cofre e tabela diferentes — o cofre NÃO foi alterado' })
          continue
        }
        r.copiadas++
        if (t && t.access_token === c.access_token && t.refresh_token === c.refresh_token) r.conferidas++
        else r.falhas.push({ conta: c.nickname, motivo: 'conferência falhou' })
      } catch (e) { r.falhas.push({ conta: c.nickname, motivo: e.message }) }
    }
    return r
  }

  // Troca os tokens reais da linha da conta por marcadores — SÓ se o cofre tiver a mesma credencial.
  async function limparLegado() {
    if (bloqueado()) throw Object.assign(new Error(erroConfig), { status: 400 })
    if (modoAtual !== 'cofre') throw Object.assign(new Error('A limpeza só roda com TOKENS_MODO=cofre (depois da conferência no modo duplo).'), { status: 400 })
    const contas = await contasComColunas()
    const r = { limpas: 0, ja_limpas: 0, puladas: [] }
    for (const c of contas) {
      if (!ehReal(c.access_token) && !ehReal(c.refresh_token)) { if (c.access_token === MARCADOR || c.refresh_token === MARCADOR) r.ja_limpas++; continue }
      let t = null
      try { t = await lerDoCofre(String(c.id)) } catch (e) { /* tratado abaixo */ }
      if (!t || t.access_token !== c.access_token || t.refresh_token !== c.refresh_token) {
        r.puladas.push({ conta: c.nickname, motivo: 'cofre não tem a mesma credencial — rode "migrar" de novo' })
        continue
      }
      // só limpa se a linha AINDA estiver na mesma versão lida (comparação atômica: tokens_versao). O token NUNCA vai no
      // filtro: filtros viram parte do endereço da requisição e poderiam aparecer em logs.
      const { data, error } = await sb.from('ml_accounts').update({ access_token: MARCADOR, refresh_token: MARCADOR })
        .eq('id', c.id).eq('tokens_versao', Number(c.tokens_versao) || 0).select('id')
      if (error) r.puladas.push({ conta: c.nickname, motivo: error.message })
      else if (data && data.length) r.limpas++
      else r.puladas.push({ conta: c.nickname, motivo: 'token mudou durante a limpeza — rode de novo' })
    }
    return r
  }

  // Volta os tokens do cofre para a linha da conta — SÓ no modo duplo (caminho de volta: cofre → duplo → restaurar → legado).
  async function restaurarLegado() {
    exigirChave()
    if (bloqueado()) throw Object.assign(new Error(erroConfig), { status: 400 })
    if (modoAtual !== 'duplo') throw Object.assign(new Error('Para voltar: mude TOKENS_MODO para "duplo", faça o deploy e rode de novo. No modo cofre o token real nunca vai para ml_accounts.'), { status: 400 })
    const contas = await contasComColunas()
    const r = { restauradas: 0, sem_cofre: 0, bloqueadas: [], falhas: [] }
    for (const c of contas) {
      try {
        const t = await lerDoCofre(String(c.id))
        if (!t || !ehReal(t.access_token)) { r.sem_cofre++; continue }
        // conta pendente/reconectar: o token do cofre é VELHO → não vai para a tabela (a conta precisa ser reconectada)
        if (t.estado !== 'ok') { r.bloqueadas.push({ conta: c.nickname, estado: t.estado }); continue }
        // versão atômica: se a linha mudou desde a leitura (renovação no meio), não sobrescreve
        const { data, error } = await sb.from('ml_accounts').update({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at })
          .eq('id', c.id).eq('tokens_versao', Number(c.tokens_versao) || 0).select('id')
        if (error) r.falhas.push({ conta: c.nickname, motivo: error.message })
        else if (data && data.length) r.restauradas++
        else r.falhas.push({ conta: c.nickname, motivo: 'a conta mudou durante a restauração — rode de novo' })
      } catch (e) { r.falhas.push({ conta: c.nickname, motivo: 'não foi possível decifrar' }) }
    }
    return r
  }

  // Rotação de chave: recifra com TOKENS_CHAVE tudo o que ainda estiver com a chave anterior.
  async function recifrar() {
    exigirChave()
    if (bloqueado()) throw Object.assign(new Error(erroConfig), { status: 400 })
    const { data, error } = await sb.from(TABELA).select('ml_account_id, chave_versao')
    if (error) throw new Error(error.message)
    const r = { recifradas: 0, ja_na_chave_atual: 0, mudou_no_meio: 0, falhas: [] }
    for (const l of data || []) {
      const contaId = String(l.ml_account_id)
      let t
      try { t = await lerDoCofre(contaId) } catch (e) { r.falhas.push({ conta_id: contaId, motivo: 'não foi possível decifrar com nenhuma das chaves' }); continue }
      if (!t) continue
      if (t.chave === 'atual' && l.chave_versao === impressao(k)) { r.ja_na_chave_atual++; continue }
      // só os campos cifrados e a versão da chave: o ESTADO (pendente/reconectar) e o atualizado_em ficam como estão.
      // Comparação atômica com atualizado_em: se uma renovação gravou no meio, NÃO sobrescreve (rode de novo).
      let q = sb.from(TABELA).update({
        access_token_cifrado: ehReal(t.access_token) ? cifrar(k, t.access_token, contaId) : null,
        refresh_token_cifrado: ehReal(t.refresh_token) ? cifrar(k, t.refresh_token, contaId) : null,
        chave_versao: impressao(k) }).eq('ml_account_id', contaId)
      q = t.atualizado_em ? q.eq('atualizado_em', t.atualizado_em) : q.is('atualizado_em', null)
      const { data: feitas, error: e2 } = await q.select('ml_account_id')
      cache.delete(contaId)
      if (e2) { r.falhas.push({ conta_id: contaId, motivo: e2.message }); continue }
      if (!feitas || !feitas.length) { r.mudou_no_meio++; continue }
      const conf = await lerDoCofre(contaId).catch(() => null)
      if (conf && conf.chave === 'atual' && conf.access_token === t.access_token && conf.estado === t.estado) r.recifradas++
      else r.falhas.push({ conta_id: contaId, motivo: 'conferência falhou' })
    }
    return r
  }

  return { modo: () => modoAtual, bloqueado, erroConfig: () => erroConfig, obter, temToken, gravar, renovar, camposConta, salvarNoCofre,
    idDaConta, status, migrar, limparLegado, restaurarLegado, recifrar, reprocessarPendentes, reconciliar, pendentes: () => pendentes.size + protegendo.size }
}

module.exports = { criarCofreTokens, cifrar, decifrar, lerChave, impressao, MARCADOR, MODOS }
