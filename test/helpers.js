// Ambiente de teste: substitui Supabase, Mercado Livre/Shopee (axios), web-push e cron por simulações.
// Nada aqui acessa a internet nem o banco de produção.
const Module = require('module')

// Os logs do servidor vão para um buffer (e não para a saída padrão, que o executor de testes usa
// para se comunicar). Se um teste falhar, dá para inspecionar registro.logs.
const util = require('util')
const logs = []
for (const nivel of ['log', 'info', 'warn', 'error']) {
  console[nivel] = (...args) => { logs.push(util.format(...args)) }
}

const registro = { ops: [], crons: 0, dados: {}, db: {}, falhas: {}, seq: 0, auth: { tokens: {}, chamadas: [], erro: null }, axiosGet: null, axiosPost: null, logs }

function aplicarFiltros(linhas, filtros) {
  return linhas.filter((r) => filtros.every(([m, col, val]) => {
    if (m === 'eq') return r[col] === val
    if (m === 'neq') return r[col] !== val
    if (m === 'in') return Array.isArray(val) && val.includes(r[col])
    if (m === 'lt') return r[col] < val
    if (m === 'lte') return r[col] <= val
    if (m === 'gt') return r[col] > val
    if (m === 'gte') return r[col] >= val
    if (m === 'is') return val === null ? r[col] === null || r[col] === undefined : r[col] === val
    // .or('col.is.null,col.lt.VALOR') — subconjunto usado pela trava de renovação do cofre de tokens
    if (m === 'or') return String(col).split(',').some((cond) => {
      const [c, op, ...resto] = cond.split('.'); const v = resto.join('.')
      if (op === 'is' && v === 'null') return r[c] === null || r[c] === undefined
      if (op === 'lt') return r[c] !== null && r[c] !== undefined && r[c] < v
      if (op === 'eq') return String(r[c]) === v
      return false
    })
    return true
  }))
}

// ── Só para as tabelas promocoes_* (Central de Promoções) ──
const comoTexto = (v) => (v === null || v === undefined ? '' : String(v).toLowerCase())
const ilike = (valor, padrao) => comoTexto(valor).includes(comoTexto(padrao).replace(/%/g, ''))
function filtrarPromocoes(linhas, filtros) {
  return linhas.filter((r) => filtros.every(([m, col, val, extra]) => {
    if (m === 'ilike') return ilike(r[col], val)
    if (m === 'not' && val === 'is' && extra === null) return r[col] !== null && r[col] !== undefined
    if (m === 'or') return String(col).split(',').some((cond) => { const [c, op, ...resto] = cond.split('.'); const v = resto.join('.'); return op === 'ilike' ? ilike(r[c], v) : op === 'eq' ? String(r[c]) === v : false })
    if (['order', 'range', 'limit', 'select'].includes(m)) return true
    // como no PostgreSQL: comparação com NULL não passa no filtro
    if (['gt', 'gte', 'lt', 'lte'].includes(m) && (r[col] === null || r[col] === undefined)) return false
    return aplicarFiltros([r], [[m, col, val]]).length === 1
  }))
}
function paginarPromocoes(alvo, filtros) {
  let linhas = alvo.map((r) => ({ ...r }))
  const total = linhas.length
  const head = filtros.some(([m, , op]) => m === 'select' && op && op.head)
  for (const [m, col, op] of filtros) if (m === 'order') { const asc = !op || op.ascending !== false; linhas.sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1)) }
  const rg = filtros.find(([m]) => m === 'range'); if (rg) linhas = linhas.slice(rg[1], rg[2] + 1)
  const lm = filtros.find(([m]) => m === 'limit'); if (lm) linhas = linhas.slice(0, lm[1])
  return { data: head ? null : linhas, error: null, count: total }
}

function criarQuery(tabela) {
  const q = { tabela, filtros: [], acao: 'select', payload: null, erroForcado: null }
  const cadeia = ['select', 'eq', 'neq', 'in', 'order', 'limit', 'gte', 'lte', 'not', 'gt', 'lt', 'is', 'range', 'ilike', 'or', 'filter', 'match']
  for (const m of cadeia) q[m] = (...args) => { if (m !== 'select' || q.acao === 'select') q.filtros.push([m, ...args]); return q }
  for (const m of ['insert', 'update', 'upsert', 'delete']) {
    q[m] = (payload, opcoes) => { q.acao = m; q.payload = payload; q.opcoes = opcoes || {}; registro.ops.push({ tabela, acao: m, payload, filtros: q.filtros, opcoes: q.opcoes }); return q }
  }
  const resultado = () => {
    // gancho opcional para simular outra instância agindo "no meio" de uma operação: registro.ganchos['tabela.acao'](q)
    const gancho = registro.ganchos && registro.ganchos[`${tabela}.${q.acao}`]
    if (gancho) gancho(q)
    // Banco em memória (registro.db) — usado pelos testes da conta central
    if (registro.db[tabela]) {
      const linhas = registro.db[tabela]
      // ml_accounts.tokens_versao: igual ao trigger do SQL 33 (padrão 0; +1 quando access/refresh_token mudam)
      if (tabela === 'ml_accounts') for (const r of linhas) if (r.tokens_versao === undefined) r.tokens_versao = 0
      if (registro.falhas[`${tabela}.${q.acao}`]) return { data: null, error: registro.falhas[`${tabela}.${q.acao}`] }
      if (q.acao === 'insert') {
        // registro.idUuid: tabelas cujo id gerado é UUID (opcional; padrão 'id-N')
        const novoId = () => (registro.idUuid && registro.idUuid.includes(tabela) ? require('crypto').randomUUID() : 'id-' + (++registro.seq))
        const novos = (Array.isArray(q.payload) ? q.payload : [q.payload]).map((r) => ({ id: novoId(), ...r }))
        for (const n of novos) {
          // registro.unicos: { tabela: [['col1','col2'], ...] } — chaves únicas como no banco (opcional)
          for (const cols of ((registro.unicos || {})[tabela] || [])) {
            if (linhas.some((x) => cols.every((c) => x[c] !== undefined && x[c] === n[c]))) return { data: null, error: { code: '23505', message: `duplicate key (${cols.join(',')})` } }
          }
          if (n.email && linhas.some((x) => (x.email || '').toLowerCase() === n.email.toLowerCase())) return { data: null, error: { code: '23505', message: 'duplicate key' } }
          if (tabela === 'ml_account_tokens' && linhas.some((x) => x.ml_account_id === n.ml_account_id)) return { data: null, error: { code: '23505', message: 'duplicate key ml_account_id' } }
        }
        linhas.push(...novos)
        return { data: novos, error: null }
      }
      if (q.acao === 'upsert') {
        const chave = (q.opcoes && q.opcoes.onConflict) || 'id'
        for (const n of (Array.isArray(q.payload) ? q.payload : [q.payload])) {
          const cols = String(chave).split(',').map((c) => c.trim())
          const existente = linhas.find((r) => cols.every((c) => r[c] !== undefined && r[c] === n[c]))
          if (existente) { if (!(q.opcoes && q.opcoes.ignoreDuplicates)) Object.assign(existente, n) } else linhas.push({ id: 'id-' + (++registro.seq), ...n })
        }
        return { data: q.payload, error: null }
      }
      // Tabelas da Central de Promoções: filtros de texto (ilike), "not is null", ordem e paginação de verdade.
      // (Só nelas — as outras tabelas continuam exatamente como antes.)
      const alvo = tabela.startsWith('promocoes_') ? filtrarPromocoes(linhas, q.filtros) : aplicarFiltros(linhas, q.filtros)
      if (q.acao === 'update') {
        for (const r of alvo) {
          const mudouToken = tabela === 'ml_accounts' && (('access_token' in q.payload && q.payload.access_token !== r.access_token) || ('refresh_token' in q.payload && q.payload.refresh_token !== r.refresh_token))
          const { tokens_versao: _ignorado, ...resto } = tabela === 'ml_accounts' ? q.payload : { tokens_versao: undefined, ...q.payload }
          Object.assign(r, tabela === 'ml_accounts' ? resto : q.payload)
          if (mudouToken) r.tokens_versao = (r.tokens_versao || 0) + 1
        }
        return { data: alvo, error: null }
      }
      if (q.acao === 'delete') { registro.db[tabela] = linhas.filter((r) => !alvo.includes(r)); return { data: alvo, error: null } }
      if (tabela.startsWith('promocoes_')) return paginarPromocoes(alvo, q.filtros)
      return { data: alvo.map((r) => ({ ...r })), error: null, count: alvo.length }
    }
    const linhas = typeof registro.dados[tabela] === 'function' ? registro.dados[tabela](q) : (registro.dados[tabela] || [])
    return { data: linhas, error: null, count: Array.isArray(linhas) ? linhas.length : 0 }
  }
  q.maybeSingle = () => Promise.resolve(resultado()).then((r) => ({ ...r, data: Array.isArray(r.data) ? (r.data[0] || null) : r.data }))
  q.single = q.maybeSingle
  q.then = (ok, falha) => Promise.resolve(resultado()).then(ok, falha)
  return q
}

// Supabase Auth simulado: tokens válidos em registro.auth.tokens { token: authUserId }
const authFake = {
  getUser: async (token) => {
    const id = registro.auth.tokens[token]
    return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: 'invalid JWT' } }
  },
  admin: {
    createUser: async (dados) => { registro.auth.chamadas.push(['createUser', dados]); if (registro.auth.erro) return { data: null, error: registro.auth.erro }; const id = 'auth-' + (++registro.seq); (registro.auth.emails = registro.auth.emails || {})[id] = dados.email; return { data: { user: { id } }, error: null } },
    getUserById: async (id) => ({ data: { user: { id, email: (registro.auth.emails || {})[id] || null } }, error: null }),
    inviteUserByEmail: async (email, op) => { registro.auth.chamadas.push(['invite', email, op]); if (registro.auth.erro) return { data: null, error: registro.auth.erro }; return { data: { user: { id: 'auth-' + (++registro.seq) } }, error: null } },
    updateUserById: async (id, dados) => { registro.auth.chamadas.push(['update', id, dados]); return { data: {}, error: null } },
    deleteUser: async (id) => { registro.auth.chamadas.push(['delete', id]); return { data: {}, error: null } }
  },
  signInWithPassword: async (dados) => {
    registro.auth.chamadas.push(['signIn', dados.email])
    return registro.auth.falhaLogin ? { data: {}, error: { message: 'x' } } : { data: { session: { access_token: 'at-' + dados.email, refresh_token: 'rt', expires_in: 3600, expires_at: 999 } }, error: null }
  }
}

const fakes = {
  '@supabase/supabase-js': { createClient: () => ({ from: (t) => criarQuery(t), rpc: async (nome, args) => { (registro.rpcs = registro.rpcs || []).push([nome, args]); return registro.rpc && registro.rpc[nome] ? registro.rpc[nome](args) : { data: null, error: null } }, storage: { from: () => ({}) }, auth: authFake }) },
  'node-cron': { schedule: () => { registro.crons++; return { stop() {} } } },
  'web-push': {
    setVapidDetails() {},
    // registro.push = { enviados: [[inscricao, payload, opcoes]], erros: { <endpoint>: { statusCode, body } } }
    sendNotification: async (inscricao, payload, opcoes) => {
      const p = registro.push || (registro.push = { enviados: [], erros: {} })
      const erro = (p.erros || {})[inscricao.endpoint]
      if (erro) { const e = new Error('push falhou'); Object.assign(e, erro); throw e }
      p.enviados.push([inscricao, payload, opcoes])
      return { statusCode: 201 }
    }
  },
  axios: {
    get: (url, ...r) => (registro.axiosGet ? registro.axiosGet(url, ...r) : Promise.reject(new Error('rede bloqueada no teste'))),
    post: (url, ...r) => (registro.axiosPost ? registro.axiosPost(url, ...r) : Promise.reject(new Error('rede bloqueada no teste'))),
    put: (url, ...r) => (registro.axiosPut ? registro.axiosPut(url, ...r) : Promise.reject(new Error('rede bloqueada no teste')))
  }
}
const loadOriginal = Module._load
Module._load = function (pedido, ...resto) {
  if (Object.prototype.hasOwnProperty.call(fakes, pedido)) return fakes[pedido]
  return loadOriginal.call(this, pedido, ...resto)
}

const TOKEN_ADMIN = 'teste-token-admin-0123456789abcdef0123456789'
function envTeste(extra = {}) {
  Object.assign(process.env, {
    SUPABASE_SERVICE_KEY: 'chave-falsa-de-teste',
    ML_CLIENT_SECRET: 'secret-falso-de-teste',
    VAPID_PUBLIC_KEY: 'publica-falsa',
    VAPID_PRIVATE_KEY: 'privada-falsa',
    ADMIN_API_TOKEN: TOKEN_ADMIN,
    SUPABASE_PUBLIC_KEY: 'sb_publishable_teste',
    CADASTRO_LIMITE_POR_HORA: '1000',
    // testes antigos da Central foram escritos com o frete zero dos anúncios sem frete grátis (comportamento anterior)
    PROMOCOES_CUSTO_ENVIO_PISO: '0',
    PORT: '0',
    ...extra
  })
}

// Faz uma requisição HTTP ao app (servidor efêmero em porta aleatória)
async function chamar(app, metodo, caminho, { headers = {}, body } = {}) {
  const http = require('http')
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)) })
  try {
    const porta = srv.address().port
    return await new Promise((resolve, reject) => {
      const dados = body ? JSON.stringify(body) : null
      const req = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho,
        headers: { ...(dados ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
        let txt = ''
        res.on('data', (c) => { txt += c })
        res.on('end', () => resolve({ status: res.statusCode, texto: txt, location: res.headers.location, headers: res.headers }))
      })
      req.on('error', reject)
      if (dados) req.write(dados)
      req.end()
    })
  } finally {
    srv.close()
  }
}

module.exports = { registro, envTeste, chamar, TOKEN_ADMIN }
