// ETAPA 1 — PERMISSÕES e CONFIGURAÇÃO da Central de Comandos.
//
// Permissão efetiva = papel permite E a matriz permissoes_usuario permite (NEGA POR PADRÃO).
//   • vendedor / vendedor externo: nada na Central;
//   • admin: começa SÓ com as CONSULTAS seguras liberadas (criadas automaticamente, uma vez, se não existirem —
//     se o admin desmarcar depois, continua desmarcado); todas as alterações começam desmarcadas;
//   • funcionário (employee): começa sem nada; o admin concede individualmente.
// Configuração por ação (comandos_config): nesta etapa só 'desligado' ou 'simulacao'. 'piloto'/'ativo' (execução real)
// são RECUSADOS pelo backend até uma etapa futura autorizada.
const catalogo = require('./catalogo')

const PAPEIS_CENTRAL = ['admin', 'employee']
const MODOS_ETAPA_1_0 = ['desligado', 'simulacao']
function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }

function papelPodeUsar(usuario) {
  return !!usuario && usuario.active === true && PAPEIS_CENTRAL.includes(usuario.role) && !usuario.is_vendedor_externo
}

function criarPermissoes({ sb, agora = () => Date.now(), log = console.log }) {
  const padraoFeito = new Set() // empresa:usuario já conferidos neste processo (evita gravar a cada pedido)
  const configFeita = new Set()

  async function permitido(empresaId, usuario, permissao) {
    if (!papelPodeUsar(usuario) || usuario.empresa_id !== empresaId) return false
    const { data, error } = await sb.from('permissoes_usuario').select('permitido').eq('empresa_id', empresaId).eq('usuario_id', usuario.id).eq('permissao', permissao).maybeSingle()
    if (error) throw Object.assign(new Error('Não foi possível conferir a permissão agora.'), { status: 500, interno: error.message })
    return !!(data && data.permitido === true)
  }

  // Admin: cria (se ainda não existir) a permissão das consultas seguras. Nunca sobrescreve a escolha do admin.
  async function garantirPadraoAdmin(empresaId, usuario) {
    if (!usuario || usuario.role !== 'admin' || usuario.is_vendedor_externo) return
    const k = `${empresaId}:${usuario.id}`
    if (padraoFeito.has(k)) return
    const linhas = catalogo.CONSULTAS.map((permissao) => ({ empresa_id: empresaId, usuario_id: usuario.id, permissao, permitido: true, concedido_por: null, concedido_em: new Date(agora()).toISOString() }))
    const { error } = await sb.from('permissoes_usuario').upsert(linhas, { onConflict: 'empresa_id,usuario_id,permissao', ignoreDuplicates: true })
    if (error) throw Object.assign(new Error('Não foi possível preparar suas permissões agora.'), { status: 500, interno: error.message })
    padraoFeito.add(k)
  }

  // Configuração padrão das ações (se ainda não existir): todas em 'simulacao' (consulta lê; alteração só simula).
  async function garantirConfigPadrao(empresaId) {
    if (configFeita.has(empresaId)) return
    const linhas = Object.entries(catalogo.ACOES).filter(([, a]) => !a.bloqueada)
      .map(([acao]) => ({ empresa_id: empresaId, acao, modo: 'simulacao', alvos_piloto: [], limites: {}, atualizado_por: null, atualizado_em: new Date(agora()).toISOString() }))
    const { error } = await sb.from('comandos_config').upsert(linhas, { onConflict: 'empresa_id,acao', ignoreDuplicates: true })
    if (error) throw Object.assign(new Error('Não foi possível preparar a Central agora.'), { status: 500, interno: error.message })
    configFeita.add(empresaId)
  }

  async function modo(empresaId, acao) {
    const { data, error } = await sb.from('comandos_config').select('modo').eq('empresa_id', empresaId).eq('acao', acao).maybeSingle()
    if (error) throw Object.assign(new Error('Não foi possível ler a configuração agora.'), { status: 500, interno: error.message })
    return data ? data.modo : 'desligado'
  }

  async function listar(empresaId) {
    const { data: usuarios, error } = await sb.from('users').select('id, name, role, active, is_vendedor_externo, empresa_id').eq('empresa_id', empresaId)
    if (error) throw Object.assign(new Error('Não foi possível listar os usuários agora.'), { status: 500, interno: error.message })
    const { data: perms, error: e2 } = await sb.from('permissoes_usuario').select('usuario_id, permissao, permitido').eq('empresa_id', empresaId)
    if (e2) throw Object.assign(new Error('Não foi possível listar as permissões agora.'), { status: 500, interno: e2.message })
    const conhecidas = catalogo.permissoesConhecidas()
    return {
      permissoes: conhecidas,
      usuarios: (usuarios || []).filter((u) => u.empresa_id === empresaId).map((u) => ({
        id: u.id, nome: u.name, papel: u.role, ativo: u.active === true, pode_usar_central: papelPodeUsar(u),
        permitidas: (perms || []).filter((p) => p.usuario_id === u.id && p.permitido === true && conhecidas.includes(p.permissao)).map((p) => p.permissao).sort()
      }))
    }
  }

  async function definir(empresaId, porUsuario, alvoId, permissao, valor) {
    if (!catalogo.permissoesConhecidas().includes(permissao)) throw erro('Permissão desconhecida.')
    if (typeof valor !== 'boolean') throw erro('Informe permitido: true ou false.')
    const { data: alvo, error } = await sb.from('users').select('id, role, active, is_vendedor_externo, empresa_id').eq('id', alvoId).eq('empresa_id', empresaId).maybeSingle()
    if (error) throw Object.assign(new Error('Não foi possível conferir o usuário agora.'), { status: 500, interno: error.message })
    if (!alvo) throw erro('Usuário não encontrado nesta empresa.', 404)
    if (valor && !papelPodeUsar(alvo)) throw erro('Este usuário não pode usar a Central (inativo, vendedor ou vendedor externo).', 409)
    const linha = { empresa_id: empresaId, usuario_id: alvo.id, permissao, permitido: valor, concedido_por: porUsuario.id, concedido_em: new Date(agora()).toISOString() }
    const { error: e2 } = await sb.from('permissoes_usuario').upsert(linha, { onConflict: 'empresa_id,usuario_id,permissao' })
    if (e2) throw Object.assign(new Error('Não foi possível gravar a permissão agora.'), { status: 500, interno: e2.message })
    log(`[CENTRAL][auditoria] permissão ${permissao}=${valor} para o usuário ${alvo.id} por ${porUsuario.id} (empresa ${empresaId})`)
    return { usuario_id: alvo.id, permissao, permitido: valor }
  }

  async function listarConfig(empresaId) {
    const { data, error } = await sb.from('comandos_config').select('acao, modo').eq('empresa_id', empresaId)
    if (error) throw Object.assign(new Error('Não foi possível ler a configuração agora.'), { status: 500, interno: error.message })
    const porAcao = Object.fromEntries((data || []).map((c) => [c.acao, c.modo]))
    return catalogo.listar().map((a) => ({ ...a, modo: a.bloqueada ? 'bloqueada' : (porAcao[a.acao] || 'desligado') }))
  }

  async function definirModo(empresaId, porUsuario, acao, novoModo) {
    const a = catalogo.obter(acao)
    if (!a || a.bloqueada) throw erro('Ação desconhecida ou bloqueada.')
    // "ativo" (execução real) só para ação que tem execução real (hoje: promocoes.ativar); as demais continuam desligado/simulação
    const permitidos = a.execucaoReal === true ? [...MODOS_ETAPA_1_0, 'ativo'] : MODOS_ETAPA_1_0
    if (!permitidos.includes(novoModo)) throw erro(a.execucaoReal === true ? 'Modos possíveis: "desligado", "simulacao" ou "ativo" (execução real).' : 'Nesta etapa só é possível "desligado" ou "simulacao". Execução real (piloto/ativo) não está liberada.')
    const linha = { empresa_id: empresaId, acao, modo: novoModo, alvos_piloto: [], limites: {}, atualizado_por: porUsuario.id, atualizado_em: new Date(agora()).toISOString() }
    const { error } = await sb.from('comandos_config').upsert(linha, { onConflict: 'empresa_id,acao' })
    if (error) throw Object.assign(new Error('Não foi possível gravar a configuração agora.'), { status: 500, interno: error.message })
    log(`[CENTRAL][auditoria] modo de ${acao} = ${novoModo} por ${porUsuario.id} (empresa ${empresaId})`)
    return { acao, modo: novoModo }
  }

  return { permitido, garantirPadraoAdmin, garantirConfigPadrao, modo, listar, definir, listarConfig, definirModo }
}

module.exports = { criarPermissoes, papelPodeUsar, MODOS_ETAPA_1_0 }
