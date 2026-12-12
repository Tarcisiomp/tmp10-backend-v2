// Adaptador de TESTE: imita o subconjunto do supabase-js usado pela Central (src/comandos/*) sobre um PostgreSQL
// LOCAL REAL — para rodar o MOTOR VERDADEIRO contra os GATILHOS VERDADEIROS do SQL 41/44, conectado como service_role
// (as mesmas permissões que o backend terá no Supabase). Nunca use com o Supabase real.
//
// Suporta: rpc(nome, args) · from(t).select(cols) / insert(l).select(cols) / update(o).select(cols) / upsert(l, {onConflict, ignoreDuplicates})
//          filtros eq, neq, in, lt, lte, gt, gte, is · order(col, {ascending}) · limit(n) · maybeSingle() · single() · await
// Erros no formato do supabase-js: { message, code } (code = SQLSTATE do PostgreSQL, ex.: 23505, P0001).
const IDENT = /^[a-z_][a-z0-9_]*$/

function colunas(txt) {
  const cols = String(txt || '*').split(',').map((c) => c.trim()).filter(Boolean)
  if (cols.length === 1 && cols[0] === '*') return '*'
  for (const c of cols) if (!IDENT.test(c)) throw new Error(`coluna inválida no adaptador: ${c}`)
  return cols.map((c) => `"${c}"`).join(', ')
}
const valor = (v) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v)

function criarSbPg(pool) {
  function from(tabela) {
    if (!IDENT.test(tabela)) throw new Error('tabela inválida')
    const q = { acao: 'select', cols: '*', filtros: [], ordem: null, lim: null, payload: null, opcoes: {}, retorno: null }
    const api = {
      select(c) { if (q.acao === 'select') q.cols = c || '*'; else q.retorno = c || '*'; return api },
      insert(p) { q.acao = 'insert'; q.payload = p; return api },
      update(p) { q.acao = 'update'; q.payload = p; return api },
      upsert(p, o) { q.acao = 'upsert'; q.payload = p; q.opcoes = o || {}; return api },
      order(c, o) { q.ordem = [c, !(o && o.ascending === false)]; return api },
      limit(n) { q.lim = Number(n); return api },
      maybeSingle() { return executar().then((r) => (r.error ? r : { data: (r.data || [])[0] || null, error: null })) },
      single() { return api.maybeSingle() },
      then(ok, falha) { return executar().then(ok, falha) }
    }
    for (const op of ['eq', 'neq', 'in', 'lt', 'lte', 'gt', 'gte', 'is']) api[op] = (c, v) => { q.filtros.push([op, c, v]); return api }

    async function executar() {
      const params = []
      const p = (v) => { params.push(valor(v)); return `$${params.length}` }
      const where = () => {
        if (!q.filtros.length) return ''
        const OPS = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }
        return ' where ' + q.filtros.map(([op, c, v]) => {
          if (!IDENT.test(c)) throw new Error('coluna inválida')
          if (op === 'in') { params.push(Array.isArray(v) ? v : [v]); return `"${c}" = any($${params.length})` }
          if (op === 'is') return v === null ? `"${c}" is null` : `"${c}" is ${v ? 'true' : 'false'}`
          return `"${c}" ${OPS[op]} ${p(v)}`
        }).join(' and ')
      }
      let sql
      try {
        if (q.acao === 'select') {
          sql = `select ${colunas(q.cols)} from public."${tabela}"${where()}`
          if (q.ordem) sql += ` order by "${q.ordem[0]}" ${q.ordem[1] ? 'asc' : 'desc'}`
          if (q.lim) sql += ` limit ${q.lim}`
        } else if (q.acao === 'insert' || q.acao === 'upsert') {
          const linhas = Array.isArray(q.payload) ? q.payload : [q.payload]
          const cols = Object.keys(linhas[0])
          for (const c of cols) if (!IDENT.test(c)) throw new Error('coluna inválida')
          sql = `insert into public."${tabela}" (${cols.map((c) => `"${c}"`).join(', ')}) values ` + linhas.map((l) => '(' + cols.map((c) => p(l[c])).join(', ') + ')').join(', ')
          if (q.acao === 'upsert') {
            const alvo = String(q.opcoes.onConflict || 'id').split(',').map((c) => `"${c.trim()}"`).join(', ')
            const resto = cols.filter((c) => !String(q.opcoes.onConflict || 'id').split(',').map((x) => x.trim()).includes(c))
            sql += q.opcoes.ignoreDuplicates || !resto.length ? ` on conflict (${alvo}) do nothing` : ` on conflict (${alvo}) do update set ${resto.map((c) => `"${c}" = excluded."${c}"`).join(', ')}`
          }
          if (q.retorno) sql += ` returning ${colunas(q.retorno)}`
        } else if (q.acao === 'update') {
          const cols = Object.keys(q.payload)
          sql = `update public."${tabela}" set ${cols.map((c) => { if (!IDENT.test(c)) throw new Error('coluna inválida'); return `"${c}" = ${p(q.payload[c])}` }).join(', ')}${where()}`
          if (q.retorno) sql += ` returning ${colunas(q.retorno)}`
        }
        const r = await pool.query(sql, params)
        return { data: q.acao === 'select' || q.retorno ? r.rows : null, error: null }
      } catch (e) {
        return { data: null, error: { message: e.message, code: e.code } }
      }
    }
    return api
  }
  // rpc(nome, {p_x: v}) → select * from public.nome(p_x => $1). Função escalar devolve o valor; tabela devolve as linhas.
  async function rpc(nome, args = {}) {
    if (!IDENT.test(nome)) throw new Error('função inválida')
    const chaves = Object.keys(args)
    for (const k of chaves) if (!IDENT.test(k)) throw new Error('parâmetro inválido')
    try {
      const r = await pool.query(`select * from public."${nome}"(${chaves.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, chaves.map((k) => valor(args[k])))
      const escalar = r.fields.length === 1 && r.fields[0].name === nome
      return { data: escalar ? (r.rows[0] ? r.rows[0][nome] : null) : r.rows, error: null }
    } catch (e) { return { data: null, error: { message: e.message, code: e.code } } }
  }
  return { from, rpc }
}

module.exports = { criarSbPg }
