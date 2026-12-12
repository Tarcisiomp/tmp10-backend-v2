// ETAPA 1 — PIN de APROVAÇÃO da Central de Comandos.
//
// Regras (aprovadas pelo Tarcisio em 12/12/2026):
//   • aprovação SÓ por PIN, digitado por uma PESSOA logada (sessão Supabase) na página de aprovação;
//   • mínimo de 6 dígitos (até 12), sem sequências óbvias (000000, 123456, 654321…);
//   • guardado SÓ como hash scrypt:  scrypt$<sal base64>$<hash base64>  (tabela aprovacao_pins);
//   • 5 tentativas erradas → bloqueio de 15 minutos — contados e decididos NO BANCO (funções atômicas do SQL 41:
//     tmp10_cmd_pin_ler / _falha / _sucesso), inclusive com tentativas simultâneas e várias instâncias do backend;
//   • conferência em tempo constante;
//   • o PIN NUNCA vai para log, resposta, evento de auditoria ou mensagem de erro. A IA nunca o vê nem o informa.
//   • cadastrar/trocar o PIN exige confirmar a SENHA DE LOGIN (para a IA, que age com a sessão do usuário, não
//     conseguir criar um PIN sozinha e aprovar os próprios pedidos).
const crypto = require('crypto')

const TENTATIVAS_MAX = 5
const BLOQUEIO_MS = 15 * 60 * 1000
const N = 16384, R = 8, P = 1, TAM = 32 // parâmetros do scrypt (≈16 MB, ~50 ms)

function pinValido(pin) {
  if (typeof pin !== 'string' || !/^\d{6,12}$/.test(pin)) return false
  if (/^(\d)\1+$/.test(pin)) return false // 000000, 111111…
  const dig = pin.split('').map(Number)
  const sobe = dig.every((d, i) => i === 0 || d === (dig[i - 1] + 1) % 10)
  const desce = dig.every((d, i) => i === 0 || d === (dig[i - 1] + 9) % 10)
  return !sobe && !desce
}
const MSG_PIN_INVALIDO = 'O PIN precisa ter de 6 a 12 números e não pode ser repetido nem sequência (ex.: 111111, 123456).'

function scrypt(pin, sal) {
  return new Promise((ok, falha) => crypto.scrypt(String(pin), sal, TAM, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 }, (e, h) => (e ? falha(e) : ok(h))))
}

async function gerarHash(pin) {
  const sal = crypto.randomBytes(16)
  const h = await scrypt(pin, sal)
  return `scrypt$${sal.toString('base64')}$${h.toString('base64')}`
}

async function conferirHash(pin, armazenado) {
  const partes = String(armazenado || '').split('$')
  if (partes.length !== 3 || partes[0] !== 'scrypt') return false
  const sal = Buffer.from(partes[1], 'base64')
  const esperado = Buffer.from(partes[2], 'base64')
  const h = await scrypt(typeof pin === 'string' ? pin : '', sal)
  return h.length === esperado.length && crypto.timingSafeEqual(h, esperado)
}

// Contagem de erros e bloqueio: SEMPRE no banco, por funções atômicas (SQL 41) — relógio do banco, trava de linha,
// vale com várias instâncias do backend. Qualquer erro do banco interrompe (nunca é ignorado).
function falhaBanco(oQue, e) { return Object.assign(new Error(`Não foi possível ${oQue} agora.`), { status: 500, interno: e && e.message }) }
const umaLinha = (d) => (Array.isArray(d) ? d[0] || null : d || null)

function criarPin({ sb, agora = () => Date.now(), log = console.log }) {
  async function ler(usuarioId, empresaId) {
    const { data, error } = await sb.rpc('tmp10_cmd_pin_ler', { p_usuario: usuarioId, p_empresa: empresaId })
    if (error) throw falhaBanco('ler o PIN', error)
    return umaLinha(data)
  }

  // Situação do PIN do usuário (sem nada do hash). "bloqueado" é decidido pelo relógio do banco.
  async function situacao(usuarioId, empresaId) {
    const l = await ler(usuarioId, empresaId)
    if (!l) return { cadastrado: false, bloqueado_ate: null }
    return { cadastrado: true, bloqueado_ate: l.bloqueado ? l.bloqueado_ate : null }
  }

  // Cadastra ou troca o PIN. A senha de login já foi conferida por quem chama (rotas.js).
  // Trocar o PIN NÃO tira um bloqueio em andamento nem zera os erros (o bloqueio é do banco e vale até o fim).
  async function definir(usuarioId, empresaId, pin) {
    if (!pinValido(pin)) throw Object.assign(new Error(MSG_PIN_INVALIDO), { status: 400 })
    const pinHash = await gerarHash(pin)
    const agoraIso = new Date(agora()).toISOString()
    const { data: atual, error: eLer } = await sb.from('aprovacao_pins').select('usuario_id, empresa_id').eq('usuario_id', usuarioId).maybeSingle()
    if (eLer) throw falhaBanco('ler o PIN', eLer)
    if (atual && atual.empresa_id !== empresaId) throw Object.assign(new Error('PIN ligado a outra empresa.'), { status: 409 })
    const { error } = atual
      ? await sb.from('aprovacao_pins').update({ pin_hash: pinHash, atualizado_em: agoraIso }).eq('usuario_id', usuarioId).eq('empresa_id', empresaId)
      : await sb.from('aprovacao_pins').insert({ usuario_id: usuarioId, empresa_id: empresaId, pin_hash: pinHash, tentativas_falhas: 0, bloqueado_ate: null, criado_em: agoraIso, atualizado_em: agoraIso })
    if (error) throw falhaBanco('gravar o PIN', error)
    log(`[CENTRAL][auditoria] PIN ${atual ? 'trocado' : 'cadastrado'} pelo usuário ${usuarioId} (empresa ${empresaId})`)
    return { cadastrado: true }
  }

  // Confere o PIN. Devolve { ok } ou { ok:false, bloqueado_ate, restantes } / { ok:false, semPin }.
  // Nunca devolve nem registra o PIN.
  async function conferir(usuarioId, empresaId, pin) {
    const l = await ler(usuarioId, empresaId)
    if (!l) return { ok: false, semPin: true }
    if (l.bloqueado) return { ok: false, bloqueado_ate: l.bloqueado_ate, restantes: 0 }
    const certo = await conferirHash(pin, l.pin_hash)
    if (certo) {
      // o banco só libera se NÃO estiver bloqueado neste instante (outra tentativa errada pode ter bloqueado no meio)
      const { data, error } = await sb.rpc('tmp10_cmd_pin_sucesso', { p_usuario: usuarioId, p_empresa: empresaId })
      if (error) throw falhaBanco('conferir o PIN', error)
      if (umaLinha(data) === true || data === true) return { ok: true }
      const agoraL = await ler(usuarioId, empresaId)
      return { ok: false, bloqueado_ate: agoraL ? agoraL.bloqueado_ate : null, restantes: 0 }
    }
    const { data, error } = await sb.rpc('tmp10_cmd_pin_falha', { p_usuario: usuarioId, p_empresa: empresaId })
    if (error) throw falhaBanco('registrar a tentativa do PIN', error)
    const f = umaLinha(data)
    if (!f) throw falhaBanco('registrar a tentativa do PIN')
    const restantes = f.bloqueado ? 0 : Math.max(0, TENTATIVAS_MAX - Number(f.tentativas))
    log(`[CENTRAL][auditoria] PIN incorreto do usuário ${usuarioId} (${f.bloqueado ? 'BLOQUEADO por 15 min' : `${restantes} tentativa(s) restante(s)`})`)
    return { ok: false, bloqueado_ate: f.bloqueado ? f.bloqueado_ate : null, restantes }
  }

  return { situacao, definir, conferir }
}

module.exports = { criarPin, pinValido, gerarHash, conferirHash, MSG_PIN_INVALIDO, TENTATIVAS_MAX, BLOQUEIO_MS }
