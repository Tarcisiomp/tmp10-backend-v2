// ETAPA 1 — MOTOR da Central de Comandos.
//
// Caminho de TODO pedido (regra 8 do Tarcisio). As 2 primeiras etapas são feitas nas rotas (rotas.js):
//   1 autenticação (sessão Supabase)  2 empresa da sessão + empresa piloto
//   3 permissão do usuário (nega por padrão)        4 validação dos parâmetros (catálogo)
//   5 regras de negócio (prévia só-leitura)         6 prévia com validade
//   7 aprovação humana por PIN (alterações)         8 execução controlada (Etapa 1.0: SÓ SIMULAÇÃO)
//   9 confirmação do resultado                      10 auditoria (comandos_eventos, hash encadeado no banco)
//   11 idempotência (chave única por empresa; repetir a chamada devolve o MESMO comando)
//
// O banco (SQL 41) confere tudo de novo (2ª camada): se o motor errar, o banco recusa.
// NADA aqui chama Mercado Livre/Shopee nem lê token. Erros internos nunca são devolvidos crus.
const crypto = require('crypto')
const catalogo = require('./catalogo')

const ESTADOS_FINAIS = ['concluido', 'parcial', 'falhou', 'cancelado', 'expirado', 'recusado', 'simulado']
const CANCELAVEIS = ['recebido', 'validado', 'previa_pronta', 'aguardando_aprovacao', 'aprovado']
const CHAVE_OK = /^[A-Za-z0-9._:-]{8,120}$/
const CAMPOS = 'id, empresa_id, usuario_id, origem, acao, parametros, estado, risco, exige_aprovacao, previa, previa_hash, previa_expira_em, aprovado_por, aprovado_em, metodo_aprovacao, iniciado_em, concluido_em, resumo_resultado, erro, criado_em, atualizado_em, chave_idempotencia'

function erro(msg, status = 400, extra = {}) { return Object.assign(new Error(msg), { status, ...extra }) }

// JSON estável (chaves ordenadas) — para comparar parâmetros de pedidos repetidos
function estavel(v) {
  if (Array.isArray(v)) return '[' + v.map(estavel).join(',') + ']'
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + estavel(v[k])).join(',') + '}'
  return JSON.stringify(v)
}

// Erro do banco → mensagem segura. Regra do banco (raise/check) vira 409 com o texto da regra (sem dado sensível).
function erroDoBanco(e, oQue) {
  if (!e) return erro(`Não foi possível ${oQue} agora.`, 500)
  if (e.code === 'P0001' || e.code === '23514') return erro(`Recusado pelas regras do banco: ${String(e.message || '').slice(0, 200)}`, 409, { regraBanco: true })
  return erro(`Não foi possível ${oQue} agora.`, 500, { interno: e.message })
}

function publico(c) {
  if (!c) return null
  const a = catalogo.obter(c.acao)
  return {
    id: c.id, acao: c.acao, rotulo: a ? a.rotulo : c.acao, risco: c.risco, estado: c.estado, exige_aprovacao: c.exige_aprovacao, origem: c.origem,
    usuario_id: c.usuario_id, parametros: c.parametros, previa: c.previa || null, previa_hash: c.previa_hash || null, previa_expira_em: c.previa_expira_em || null,
    aprovado_por: c.aprovado_por || null, aprovado_em: c.aprovado_em || null, resultado: c.resumo_resultado || null, erro: c.erro || null,
    criado_em: c.criado_em, concluido_em: c.concluido_em || null, chave_idempotencia: c.chave_idempotencia
  }
}

function criarMotor({ sb, permissoes, pin, servicos = {}, envioPush = null, agora = () => Date.now(), validadePreviaMs = 10 * 60 * 1000, log = console.log }) {
  const iso = (ms = agora()) => new Date(ms).toISOString()

  async function evento(c, tipo, usuarioId, dados = {}) {
    const { error } = await sb.from('comandos_eventos').insert({ comando_id: c.id, empresa_id: c.empresa_id, usuario_id: usuarioId || null, tipo, dados })
    if (error) {
      // Auditoria é obrigatória: se não gravou, o pedido PARA aqui (e fica registrado no log + alerta).
      log(`[CENTRAL] CRÍTICO: evento de auditoria "${tipo}" do comando ${c.id} NÃO foi gravado`)
      throw erro('Não foi possível registrar a auditoria. O pedido foi interrompido.', 500, { interno: error.message })
    }
  }

  // Troca de estado com comparação atômica (só se ainda estiver no estado esperado). Devolve o comando atualizado.
  async function mudar(c, de, campos, oQue) {
    const { data, error } = await sb.from('comandos').update({ ...campos, atualizado_em: iso() }).eq('id', c.id).eq('empresa_id', c.empresa_id).eq('estado', de).select(CAMPOS)
    if (error) throw erroDoBanco(error, oQue)
    const novo = Array.isArray(data) ? data[0] : data
    if (!novo) throw erro('O pedido mudou de situação enquanto era processado. Atualize e tente de novo.', 409)
    return novo
  }

  async function buscar(empresaId, id) {
    const { data, error } = await sb.from('comandos').select(CAMPOS).eq('id', id).eq('empresa_id', empresaId).maybeSingle()
    if (error) throw erroDoBanco(error, 'ler o pedido')
    return data || null
  }

  async function pausada(empresaId) {
    const { data, error } = await sb.from('comandos_empresa').select('pausa_geral').eq('empresa_id', empresaId).maybeSingle()
    if (error) throw erroDoBanco(error, 'conferir a pausa')
    return !!(data && data.pausa_geral === true)
  }

  async function recusar(c, usuarioId, motivo, mensagem, status) {
    const r = await mudar(c, c.estado, { estado: 'recusado', erro: mensagem.slice(0, 300) }, 'recusar o pedido')
    await evento(r, 'recusado', usuarioId, { motivo })
    return { comando: publico(r), status }
  }

  // ── 1) CRIAR (com idempotência) ─────────────────────────────────────────────────────────────────
  async function criar({ usuario, empresaId, origem, acao, parametros, chave }) {
    const a = catalogo.obter(acao)
    if (!a) throw erro('Ação desconhecida. Consulte a lista em GET /api/comandos/acoes.', 400)
    if (typeof chave !== 'string' || !CHAVE_OK.test(chave)) throw erro('Informe chave_idempotencia (8 a 120 caracteres: letras, números, . _ : -).', 400)
    const p = catalogo.validarParametros(acao, a.campos, parametros)

    const existente = await porChave(empresaId, chave)
    if (existente) return repetido(existente, { usuario, acao, parametros: p })

    const recusarNaHora = (await pausada(empresaId)) ? { motivo: 'pausa_geral', msg: 'Central em PAUSA GERAL: nenhum pedido é processado agora.', status: 423 }
      : a.bloqueada ? { motivo: 'acao_bloqueada', msg: a.motivoBloqueio, status: 403 } : null
    const linha = { empresa_id: empresaId, usuario_id: usuario.id, origem, acao, acao_versao: 1, parametros: p, parametros_hash: 'calculado-pelo-banco',
      chave_idempotencia: chave, risco: a.risco, exige_aprovacao: a.exigeAprovacao, estado: recusarNaHora ? 'recusado' : 'recebido',
      ...(recusarNaHora ? { erro: recusarNaHora.msg } : {}) }
    const { data, error } = await sb.from('comandos').insert(linha).select(CAMPOS)
    if (error) {
      if (error.code === '23505') { // outra chamada com a mesma chave chegou junto: devolve a que ficou
        const ja = await porChave(empresaId, chave)
        if (ja) return repetido(ja, { usuario, acao, parametros: p })
      }
      throw erroDoBanco(error, 'registrar o pedido')
    }
    let c = Array.isArray(data) ? data[0] : data
    await evento(c, 'criado', usuario.id, { acao, origem })
    if (recusarNaHora) { await evento(c, 'recusado', usuario.id, { motivo: recusarNaHora.motivo }); return { comando: publico(c), status: recusarNaHora.status } }

    // 3) permissão
    if (!(await permissoes.permitido(empresaId, usuario, acao))) return recusar(c, usuario.id, 'sem_permissao', `Você não tem permissão para "${a.rotulo}".`, 403)
    // ação ligada nesta empresa?
    const modo = await permissoes.modo(empresaId, acao)
    if (modo === 'desligado') return recusar(c, usuario.id, 'acao_desligada', `A ação "${a.rotulo}" está desligada nesta empresa.`, 409)
    if (!['simulacao', 'piloto', 'ativo'].includes(modo)) return recusar(c, usuario.id, 'modo_invalido', 'Configuração da ação inválida.', 409)

    // 5) regras de negócio + 6) prévia (só leitura)
    let pv
    try {
      pv = await a.previa({ sb, empresaId, parametros: p, servicos })
    } catch (e) {
      const st = e.status && e.status < 500 ? e.status : 500
      if (st >= 500) log(`[CENTRAL] falha na prévia de ${acao} (comando ${c.id}): ${e.message}`)
      return recusar(c, usuario.id, 'previa_recusada', st >= 500 ? 'Não foi possível montar a prévia agora.' : e.message, st)
    }
    c = await mudar(c, 'recebido', { estado: 'validado' }, 'validar o pedido')
    await evento(c, 'validado', usuario.id, {})
    c = await mudar(c, 'validado', { estado: 'previa_pronta', previa: pv.previa, previa_expira_em: iso(agora() + validadePreviaMs) }, 'gravar a prévia')
    let n = 0
    for (const it of pv.itens || []) {
      n++
      const { error: eItem } = await sb.from('comandos_itens').insert({ comando_id: c.id, empresa_id: empresaId, conta_id: it.conta_id || null, alvo_tipo: it.alvo_tipo, alvo_id: it.alvo_id,
        referencia: `cmd:${c.id}:${n}`, antes: it.antes || null, depois_previsto: it.depois_previsto || null, estado: 'previsto', tentativas: 0 })
      if (eItem) throw erroDoBanco(eItem, 'gravar os itens da prévia')
    }
    await evento(c, 'previa', usuario.id, { itens: n, previa_hash: c.previa_hash, expira_em: c.previa_expira_em })

    // consulta: a prévia é a resposta
    if (a.consulta) {
      c = await mudar(c, 'previa_pronta', { estado: 'concluido', resumo_resultado: { consulta: true, resposta: pv.previa.resposta } }, 'concluir a consulta')
      await evento(c, 'concluido', usuario.id, { consulta: true })
      return { comando: publico(c), status: 200 }
    }
    // alteração: precisa de aprovação humana por PIN
    if (a.exigeAprovacao) {
      c = await mudar(c, 'previa_pronta', { estado: 'aguardando_aprovacao' }, 'pedir aprovação')
      await evento(c, 'aprovacao_pedida', usuario.id, { previa_hash: c.previa_hash })
      avisarAprovadores(c, a).catch(() => {})
      return { comando: publico(c), status: 202 }
    }
    return simular(c, usuario.id)
  }

  async function porChave(empresaId, chave) {
    const { data, error } = await sb.from('comandos').select(CAMPOS).eq('empresa_id', empresaId).eq('chave_idempotencia', chave).maybeSingle()
    if (error) throw erroDoBanco(error, 'conferir o pedido')
    return data || null
  }

  async function repetido(c, { usuario, acao, parametros }) {
    if (c.usuario_id !== usuario.id || c.acao !== acao || estavel(c.parametros) !== estavel(parametros)) {
      throw erro('Esta chave de idempotência já foi usada para outro pedido. Use uma chave nova.', 409)
    }
    await evento(c, 'duplicado', usuario.id, {})
    return { comando: publico(c), status: 200, duplicado: true }
  }

  async function avisarAprovadores(c, a) {
    if (!envioPush) return
    await envioPush.enviarParaEmpresa(c.empresa_id, { title: 'TMP10 · Aprovação pendente', body: `${a.rotulo}: aguardando aprovação na Central.`, tag: 'central-aprovacao', url: '/central' })
  }

  // ── 2) APROVAR (pessoa logada + permissão de aprovar + PIN + mesma prévia) ───────────────────────────
  async function aprovar({ usuario, empresaId, id, pin: pinDigitado, previaHash }) {
    let c = await buscar(empresaId, id)
    if (!c) throw erro('Pedido não encontrado.', 404)
    const a = catalogo.obter(c.acao)
    if (c.estado !== 'aguardando_aprovacao') throw erro('Este pedido não está aguardando aprovação.', 409)
    // AUTOAPROVAÇÃO proibida (o banco também recusa): quem pediu não aprova, nem sendo admin com permissão de aprovar
    if (c.usuario_id === usuario.id) {
      await evento(c, 'aprovacao_negada', usuario.id, { motivo: 'autoaprovacao' })
      throw erro('Quem fez o pedido não pode aprová-lo. Outra pessoa autorizada precisa aprovar.', 403)
    }
    if (!previaHash || previaHash !== c.previa_hash) throw erro('A prévia mudou ou não confere com a que você viu. Abra o pedido de novo.', 409)
    if (new Date(c.previa_expira_em).getTime() <= agora()) {
      c = await mudar(c, 'aguardando_aprovacao', { estado: 'expirado', erro: 'Prévia vencida antes da aprovação.' }, 'expirar o pedido')
      await evento(c, 'expirado', usuario.id, { motivo: 'previa_vencida' })
      throw erro('A prévia venceu. Peça de novo.', 409)
    }
    const permissao = `${catalogo.dominio(c.acao)}.aprovar`
    if (!(await permissoes.permitido(empresaId, usuario, permissao))) {
      await evento(c, 'aprovacao_negada', usuario.id, { motivo: 'sem_permissao_de_aprovar' })
      throw erro('Você não tem permissão para aprovar este tipo de pedido.', 403)
    }
    if (await pausada(empresaId)) throw erro('Central em PAUSA GERAL: aprovações suspensas.', 423)
    const r = await pin.conferir(usuario.id, empresaId, pinDigitado)
    if (!r.ok) {
      await evento(c, 'aprovacao_negada', usuario.id, r.semPin ? { motivo: 'sem_pin_cadastrado' } : r.restantes === 0 ? { motivo: 'pin_bloqueado' } : { motivo: 'pin_incorreto', tentativas_restantes: r.restantes })
      if (r.semPin) throw erro('Cadastre o seu PIN de aprovação antes de aprovar.', 409)
      if (r.restantes === 0) throw erro('PIN bloqueado por 15 minutos após 5 tentativas erradas.', 423, { bloqueado_ate: r.bloqueado_ate })
      throw erro(`PIN incorreto. Tentativas restantes: ${r.restantes}.`, 403)
    }
    // prova da aprovação (o banco confere aprovador, empresa, prévia e permissão; não aceita repetir)
    const { error: eProva } = await sb.from('comandos_aprovacoes').insert({ comando_id: c.id, empresa_id: empresaId, aprovador_id: usuario.id, metodo: 'pin', previa_hash: c.previa_hash })
    if (eProva) throw eProva.code === '23505' ? erro('Este pedido já foi aprovado.', 409) : erroDoBanco(eProva, 'gravar a aprovação')
    c = await mudar(c, 'aguardando_aprovacao', { estado: 'aprovado', aprovado_por: usuario.id, metodo_aprovacao: 'pin' }, 'aprovar o pedido')
    await evento(c, 'aprovado', usuario.id, { metodo: 'pin', previa_hash: c.previa_hash })
    return simular(c, usuario.id, a)
  }

  // ── 3) EXECUÇÃO CONTROLADA ───────────────────────────────────────────────────────────────────────
  // Execução REAL só para ação com execução real (hoje só 'promocoes.ativar'), em modo "ativo" na empresa E com o
  // servidor permitindo. Qualquer outra combinação: simulação (modo "simulacao") ou encerra sem executar.
  async function simular(c, usuarioId, a = catalogo.obter(c.acao)) {
    const de = c.estado
    const modo = await permissoes.modo(c.empresa_id, c.acao)
    if (a.execucaoReal === true && modo === 'ativo' && typeof a.executar === 'function' && a.podeExecutarReal && a.podeExecutarReal({ servicos })) {
      return executarReal(c, usuarioId, a)
    }
    if (modo !== 'simulacao') {
      // Nenhuma ação tem execução real nesta etapa: qualquer outro modo encerra SEM executar.
      const motivo = modo === 'desligado' ? 'A ação foi desligada antes da execução.' : 'Execução real não está liberada nesta etapa.'
      const r = await mudar(c, de, { estado: 'cancelado', erro: motivo }, 'encerrar o pedido')
      await evento(r, 'cancelado', usuarioId, { motivo: modo === 'desligado' ? 'acao_desligada' : 'execucao_real_nao_liberada' })
      return { comando: publico(r), status: 409 }
    }
    const { data: itens, error } = await sb.from('comandos_itens').select('alvo_tipo, alvo_id, antes, depois_previsto').eq('comando_id', c.id).eq('empresa_id', c.empresa_id)
    if (error) throw erroDoBanco(error, 'ler os itens')
    const resultado = { simulacao: true, enviado_ao_marketplace: false, mensagem: 'SIMULAÇÃO: nada foi alterado no TMP10 nem enviado ao Mercado Livre/Shopee.',
      o_que_seria_feito: (itens || []).map((i) => ({ alvo: `${i.alvo_tipo}:${i.alvo_id}`, antes: i.antes, depois: i.depois_previsto })) }
    const r = await mudar(c, de, { estado: 'simulado', resumo_resultado: resultado }, 'registrar a simulação')
    await evento(r, 'simulado', usuarioId, { itens: resultado.o_que_seria_feito.length, enviado_ao_marketplace: false })
    return { comando: publico(r), status: 200 }
  }

  // Execução real: aprovado → executando (o banco confere modo, permissão, pausa e prévia) → roda em segundo plano
  // (lotes grandes levam minutos) → concluido | parcial | falhou com o resumo. Se o servidor cair no meio, o comando
  // fica 'executando' e é retomado (retomarExecucao) sem reenviar o que já foi aplicado.
  const emExecucao = new Set()
  async function executarReal(c, usuarioId, a) {
    const r = await mudar(c, c.estado, { estado: 'executando' }, 'iniciar a execução')
    await evento(r, 'execucao_iniciada', usuarioId, { execucao_real: true })
    rodarExecucao(r, a).catch(() => {}) // erros já registrados dentro
    return { comando: publico(r), status: 202 }
  }
  async function rodarExecucao(c, a = catalogo.obter(c.acao)) {
    if (emExecucao.has(c.id)) return null
    emExecucao.add(c.id)
    try {
      const res = await a.executar({ sb, empresaId: c.empresa_id, comando: c, servicos, log })
      const total = res.total || 0, ok = res.ativados || 0
      const final = total > 0 && ok === total ? 'concluido' : ok > 0 ? 'parcial' : 'falhou'
      const resultado = { simulacao: false, enviado_ao_marketplace: ok > 0, ...res }
      const r = await mudar(c, 'executando', { estado: final, resumo_resultado: resultado, ...(final === 'falhou' ? { erro: 'Nenhum anúncio foi ativado no Mercado Livre.' } : {}) }, 'registrar o resultado')
      await evento(r, final, null, { total, ativados: ok, rejeitados: res.rejeitados || 0, erros: res.erros || 0 })
      return r
    } catch (e) {
      if (e && e.status && e.status < 500) {
        // recusa definitiva (ex.: lote não confere com a prévia aprovada): nada foi enviado → falhou, com o motivo
        try {
          const r = await mudar(c, 'executando', { estado: 'falhou', erro: String(e.message).slice(0, 300), resumo_resultado: { simulacao: false, enviado_ao_marketplace: false, mensagem: e.message } }, 'registrar a falha')
          await evento(r, 'falhou', null, { motivo: String(e.message).slice(0, 200) })
          return r
        } catch (e2) { log(`[CENTRAL] não foi possível registrar a falha do comando ${c.id}`); return null }
      }
      // falha passageira (rede, banco, servidor reiniciando): continua 'executando' e é retomada — cada anúncio é
      // reconferido no Mercado Livre antes de qualquer reenvio
      log(`[CENTRAL] execução do comando ${c.id} interrompida: ${String(e && e.message || e).slice(0, 200)} — será retomada`)
      return null
    } finally { emExecucao.delete(c.id) }
  }
  async function retomarExecucao({ empresaId, id }) {
    const c = await buscar(empresaId, id)
    if (!c || c.estado !== 'executando') return null
    const a = catalogo.obter(c.acao)
    if (!a || a.execucaoReal !== true || typeof a.executar !== 'function' || !(a.podeExecutarReal && a.podeExecutarReal({ servicos }))) return null
    return rodarExecucao(c, a)
  }

  // ── Outras operações ────────────────────────────────────────────────────────────────────────────
  async function cancelar({ usuario, empresaId, id }) {
    const c = await buscar(empresaId, id)
    if (!c) throw erro('Pedido não encontrado.', 404)
    if (c.usuario_id !== usuario.id && usuario.role !== 'admin') throw erro('Só quem pediu ou um administrador pode cancelar.', 403)
    if (!CANCELAVEIS.includes(c.estado)) throw erro('Este pedido não pode mais ser cancelado.', 409)
    const r = await mudar(c, c.estado, { estado: 'cancelado', erro: 'Cancelado por pessoa.' }, 'cancelar o pedido')
    await evento(r, 'cancelado', usuario.id, { motivo: 'cancelado_pelo_usuario' })
    return { comando: publico(r) }
  }

  async function expirarVencidos() {
    const { data, error } = await sb.from('comandos').select(CAMPOS).in('estado', ['previa_pronta', 'aguardando_aprovacao', 'aprovado']).lt('previa_expira_em', iso()).limit(200)
    if (error) throw new Error('expirar: não foi possível ler os pedidos')
    let n = 0
    for (const c of data || []) {
      try {
        const r = await mudar(c, c.estado, { estado: 'expirado', erro: 'Prévia vencida.' }, 'expirar o pedido')
        await evento(r, 'expirado', null, { motivo: 'previa_vencida' })
        n++
      } catch (e) { /* outro processo já mexeu: tudo bem */ }
    }
    return { expirados: n }
  }

  async function listar({ usuario, empresaId, estado }) {
    let q = sb.from('comandos').select(CAMPOS).eq('empresa_id', empresaId)
    if (usuario.role !== 'admin') q = q.eq('usuario_id', usuario.id) // funcionário só vê os próprios pedidos
    if (estado) q = q.eq('estado', String(estado))
    const { data, error } = await q.order('criado_em', { ascending: false }).limit(50)
    if (error) throw erroDoBanco(error, 'listar os pedidos')
    return (data || []).filter((c) => c.empresa_id === empresaId && (usuario.role === 'admin' || c.usuario_id === usuario.id)).map(publico)
  }

  async function detalhe({ usuario, empresaId, id }) {
    const c = await buscar(empresaId, id)
    if (!c || (usuario.role !== 'admin' && c.usuario_id !== usuario.id && !(await podeAprovar(empresaId, usuario, c)))) throw erro('Pedido não encontrado.', 404)
    const { data: itens } = await sb.from('comandos_itens').select('alvo_tipo, alvo_id, conta_id, antes, depois_previsto, depois_confirmado, estado').eq('comando_id', c.id).eq('empresa_id', empresaId)
    const { data: eventos } = await sb.from('comandos_eventos').select('id, tipo, usuario_id, dados, criado_em, hash').eq('comando_id', c.id).eq('empresa_id', empresaId).order('id', { ascending: true })
    return { comando: publico(c), itens: itens || [], eventos: eventos || [] }
  }

  async function podeAprovar(empresaId, usuario, c) {
    return c.estado === 'aguardando_aprovacao' && c.usuario_id !== usuario.id && permissoes.permitido(empresaId, usuario, `${catalogo.dominio(c.acao)}.aprovar`)
  }

  async function pendentesParaAprovar({ usuario, empresaId }) {
    const { data, error } = await sb.from('comandos').select(CAMPOS).eq('empresa_id', empresaId).eq('estado', 'aguardando_aprovacao').order('criado_em', { ascending: true }).limit(50)
    if (error) throw erroDoBanco(error, 'listar as aprovações')
    const out = []
    for (const c of (data || []).filter((x) => x.empresa_id === empresaId && x.usuario_id !== usuario.id)) { // os próprios pedidos não aparecem: autoaprovação é proibida
      if (await permissoes.permitido(empresaId, usuario, `${catalogo.dominio(c.acao)}.aprovar`)) out.push(publico(c))
    }
    return out
  }

  async function situacaoPausa(empresaId) {
    const { data, error } = await sb.from('comandos_empresa').select('pausa_geral, pausa_motivo, pausa_em').eq('empresa_id', empresaId).maybeSingle()
    if (error) throw erroDoBanco(error, 'ler a pausa')
    return { pausa_geral: !!(data && data.pausa_geral), motivo: data ? data.pausa_motivo || null : null, desde: data ? data.pausa_em || null : null }
  }

  async function definirPausa({ usuario, empresaId, ligar, motivo }) {
    const linha = ligar ? { empresa_id: empresaId, pausa_geral: true, pausa_motivo: String(motivo || 'pausa manual').slice(0, 200), pausa_por: usuario.id, pausa_em: iso() }
      : { empresa_id: empresaId, pausa_geral: false, pausa_motivo: null, pausa_por: usuario.id, pausa_em: iso() }
    const { error } = await sb.from('comandos_empresa').upsert(linha, { onConflict: 'empresa_id' })
    if (error) throw erroDoBanco(error, 'gravar a pausa')
    log(`[CENTRAL][auditoria] pausa geral ${ligar ? 'LIGADA' : 'desligada'} por ${usuario.id} (empresa ${empresaId})`)
    return situacaoPausa(empresaId)
  }

  return { criar, aprovar, cancelar, expirarVencidos, listar, detalhe, pendentesParaAprovar, situacaoPausa, definirPausa, retomarExecucao }
}

module.exports = { criarMotor, ESTADOS_FINAIS, estavel, publico }
