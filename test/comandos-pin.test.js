// ETAPA 1 — PIN de aprovação (unidade). A contagem e o bloqueio são do BANCO (funções atômicas do SQL 41); aqui elas
// são imitadas com as MESMAS regras e um relógio simulado. A atomicidade real (tentativas simultâneas, conexões
// independentes) é provada no PostgreSQL 16 em TMP10-Etapa1/codigo/test/central-pg.test.js.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { criarPin, pinValido, gerarHash, conferirHash, BLOQUEIO_MS } = require('../src/comandos/pin')

function bancoPin(relogio) {
  const linhas = []
  const achar = (a) => linhas.find((l) => l.usuario_id === a.p_usuario && l.empresa_id === a.p_empresa)
  const bloq = (l) => !!(l.bloqueado_ate && Date.parse(l.bloqueado_ate) > relogio())
  const falhas = {}
  const sb = {
    linhas, falhas,
    rpc: async (nome, a) => {
      if (falhas[nome]) return { data: null, error: { message: falhas[nome] } }
      const l = achar(a)
      if (nome === 'tmp10_cmd_pin_ler') return { data: l ? [{ pin_hash: l.pin_hash, bloqueado: bloq(l), bloqueado_ate: bloq(l) ? l.bloqueado_ate : null, tentativas_falhas: l.tentativas_falhas }] : [], error: null }
      if (nome === 'tmp10_cmd_pin_falha') {
        if (!l) return { data: null, error: { message: 'PIN não cadastrado' } }
        if (bloq(l)) return { data: [{ tentativas: l.tentativas_falhas, bloqueado: true, bloqueado_ate: l.bloqueado_ate }], error: null }
        const n = l.bloqueado_ate ? 1 : l.tentativas_falhas + 1
        if (n >= 5) { l.tentativas_falhas = 5; l.bloqueado_ate = new Date(relogio() + BLOQUEIO_MS).toISOString(); return { data: [{ tentativas: 5, bloqueado: true, bloqueado_ate: l.bloqueado_ate }], error: null } }
        l.tentativas_falhas = n; l.bloqueado_ate = null
        return { data: [{ tentativas: n, bloqueado: false, bloqueado_ate: null }], error: null }
      }
      if (nome === 'tmp10_cmd_pin_sucesso') { if (!l || bloq(l)) return { data: false, error: null }; l.tentativas_falhas = 0; l.bloqueado_ate = null; return { data: true, error: null } }
      throw new Error('rpc desconhecida ' + nome)
    },
    from: () => ({
      select: () => { const f = []; const q = { eq(c, v) { f.push([c, v]); return q }, maybeSingle: async () => ({ data: linhas.find((l) => f.every(([c, v]) => l[c] === v)) || null, error: falhas.select ? { message: falhas.select } : null }) }; return q },
      insert: async (l) => (falhas.insert ? { error: { message: falhas.insert } } : (linhas.push({ ...l }), { error: null })),
      update: (campos) => { const f = []; const o = { eq(c, v) { f.push([c, v]); return o }, then(ok) { for (const l of linhas) if (f.every(([c, v]) => l[c] === v)) Object.assign(l, campos); return Promise.resolve({ error: null }).then(ok) } }; return o }
    })
  }
  return sb
}

test('força do PIN: 6–12 números; repetido e sequência recusados', () => {
  for (const ok of ['482915', '730264', '10293847', '000100']) assert.equal(pinValido(ok), true, ok)
  for (const ruim of ['12345', '123456', '654321', '111111', '0123456789', '9876543210', 'abcdef', '12 3456', '1234567890123', 482915]) assert.equal(pinValido(ruim), false, String(ruim))
})

test('hash: formato scrypt$sal$hash, sal diferente a cada vez, confere só o PIN certo', async () => {
  const h1 = await gerarHash('482915'), h2 = await gerarHash('482915')
  assert.match(h1, /^scrypt\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/); assert.notEqual(h1, h2)
  assert.equal(await conferirHash('482915', h1), true)
  assert.equal(await conferirHash('482916', h1), false)
  assert.equal(await conferirHash(undefined, h1), false)
  assert.equal(await conferirHash('482915', 'bcrypt$x$y'), false)
})

test('5 erradas SEQUENCIAIS → bloqueio de 15 min decidido pelo banco; vence; contagem recomeça; empresa errada não vale; log sem PIN', async () => {
  let t = Date.parse('2026-12-12T12:00:00Z')
  const sb = bancoPin(() => t); const logs = []
  const pin = criarPin({ sb, agora: () => t, log: (m) => logs.push(m) })
  await pin.definir('u1', 'emp1', '482915')
  assert.deepEqual(await pin.conferir('u1', 'emp2', '482915'), { ok: false, semPin: true }, 'PIN de outra empresa')
  for (let i = 1; i <= 4; i++) assert.equal((await pin.conferir('u1', 'emp1', '000001')).restantes, 5 - i)
  const b = await pin.conferir('u1', 'emp1', '000001')
  assert.equal(b.ok, false); assert.equal(b.restantes, 0); assert.equal(b.bloqueado_ate, new Date(t + BLOQUEIO_MS).toISOString())
  t += BLOQUEIO_MS - 1000
  assert.equal((await pin.conferir('u1', 'emp1', '482915')).ok, false, 'ainda bloqueado: nem o certo passa')
  assert.equal(sb.linhas[0].tentativas_falhas, 5, 'erro durante o bloqueio não soma')
  await pin.definir('u1', 'emp1', '730264')
  assert.ok(sb.linhas[0].bloqueado_ate, 'trocar o PIN NÃO tira o bloqueio')
  t += 2000
  assert.equal((await pin.conferir('u1', 'emp1', '000001')).restantes, 4, 'depois do bloqueio a contagem recomeça')
  assert.equal((await pin.conferir('u1', 'emp1', '730264')).ok, true)
  assert.equal(sb.linhas[0].tentativas_falhas, 0)
  assert.ok(logs.every((l) => !l.includes('482915') && !l.includes('000001') && !l.includes('730264')))
  await assert.rejects(() => pin.definir('u1', 'emp1', '123456'), /6 a 12 números/)
})

test('erros do banco NÃO são ignorados: falha ao ler, registrar erro, liberar ou gravar → exceção 500', async () => {
  const sb = bancoPin(() => Date.now())
  const pin = criarPin({ sb, log: () => {} })
  await pin.definir('u1', 'emp1', '482915')
  for (const [rpc, pinDigitado] of [['tmp10_cmd_pin_ler', '482915'], ['tmp10_cmd_pin_falha', '000001'], ['tmp10_cmd_pin_sucesso', '482915']]) {
    sb.falhas[rpc] = 'banco fora'
    await assert.rejects(() => pin.conferir('u1', 'emp1', pinDigitado), (e) => e.status === 500 && !/banco fora/.test(e.message), rpc)
    delete sb.falhas[rpc]
  }
  sb.falhas.select = 'banco fora'
  await assert.rejects(() => pin.definir('u1', 'emp1', '730264'), (e) => e.status === 500)
  delete sb.falhas.select
  sb.falhas.insert = 'banco fora'
  await assert.rejects(() => pin.definir('u2', 'emp1', '730264'), (e) => e.status === 500)
})
