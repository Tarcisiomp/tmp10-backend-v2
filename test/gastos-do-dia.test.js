// Gastos do dia (SQL 56 — despesas_avulsas): entram no DRE só nos dias em que aconteceram.
// Banco simulado em memória (nada acessa o Supabase).
const test = require('node:test')
const assert = require('node:assert')
const dre = require('../src/inteligencia/dre')
const dados = require('../src/inteligencia/dados')
const { criarServico } = require('../src/inteligencia/servico')

const EMP = 'emp-a'
function bancoFalso(tabelas, { semTabela = [] } = {}) {
  return {
    from(nome) {
      const f = []
      const q = {
        select() { return q }, order() { return q }, limit() { return q },
        eq(c, v) { f.push((r) => r[c] === v); return q }, neq(c, v) { f.push((r) => r[c] !== v); return q },
        gte(c, v) { f.push((r) => r[c] >= v); return q }, lte(c, v) { f.push((r) => r[c] <= v); return q },
        in(c, v) { f.push((r) => v.includes(r[c])); return q },
        range(a, b) { q._range = [a, b]; return q },
        _res() {
          if (semTabela.includes(nome)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${nome}' in the schema cache` } }
          let l = (tabelas[nome] || []).filter((r) => f.every((fn) => fn(r)))
          if (q._range) l = l.slice(q._range[0], q._range[1] + 1)
          return { data: l, error: null }
        },
        maybeSingle() { const r = q._res(); return Promise.resolve({ data: r.data ? r.data[0] || null : null, error: r.error }) },
        then(ok, erro) { return Promise.resolve(q._res()).then(ok, erro) }
      }
      return q
    }
  }
}
const base = () => ({
  ml_orders: [], products: [], revenda_pedidos: [], revenda_produtos: [], revenda_vendedores: [], revenda_gastos: [], empresas: [{ id: EMP }],
  config_financeiro: [{ empresa_id: EMP, imposto_global: 0 }],
  despesas_fixas: [{ id: 1, empresa_id: EMP, valor: 3000, ativo: true }],
  despesas_avulsas: [
    { id: 'a', empresa_id: EMP, data: '2026-12-20', descricao: 'Combustível', valor: 150, ativo: true },
    { id: 'b', empresa_id: EMP, data: '2026-12-19', descricao: 'Peça', valor: 80, ativo: true },
    { id: 'c', empresa_id: EMP, data: '2026-12-02', descricao: 'Correios', valor: 20, ativo: true },
    { id: 'd', empresa_id: EMP, data: '2026-12-20', descricao: 'Excluído', valor: 999, ativo: false },
    { id: 'e', empresa_id: 'outra', data: '2026-12-20', descricao: 'Outra empresa', valor: 500, ativo: true },
    { id: 'f', empresa_id: EMP, data: '2026-11-30', descricao: 'Mês passado', valor: 70, ativo: true }
  ]
})
const agora = () => new Date('2026-12-20T15:00:00Z') // 20/12/2026 12:00 em Brasília

test('resumo: gastos do dia entram nas despesas e saem do lucro', () => {
  const r = dre.resumo([], { despesasFixas: [{ valor: 3000 }], gastosDia: [{ valor: 150 }, { valor: '80.5' }], dias: 1 })
  assert.strictEqual(r.despesas_fixas, 100)
  assert.strictEqual(r.despesas_avulsas, 230.5)
  assert.strictEqual(r.despesas, 330.5)
  assert.strictEqual(r.lucro, -330.5)
})

test('resumo sem gastos do dia continua igual ao de antes', () => {
  const r = dre.resumo([], { despesasFixas: [{ valor: 3000 }], dias: 30 })
  assert.strictEqual(r.despesas, 3000)
  assert.strictEqual(r.despesas_avulsas, 0)
  assert.strictEqual(r.lucro, -3000)
})

test('leitura: só ativos, da empresa e do período', async () => {
  const l = await dados.despesasAvulsas(bancoFalso(base()), EMP, '2026-12-01', '2026-12-20')
  assert.deepStrictEqual(l.map((g) => g.id).sort(), ['a', 'b', 'c'])
})

test('tabela ainda não criada: lista vazia, sem erro', async () => {
  const l = await dados.despesasAvulsas(bancoFalso(base(), { semTabela: ['despesas_avulsas'] }), EMP, '2026-12-01', '2026-12-20')
  assert.deepStrictEqual(l, [])
})

test('indicadores: hoje, ontem e mês com os gastos de cada dia', async () => {
  const s = criarServico({ sb: bancoFalso(base()), log: () => {}, agora })
  const ind = await s.indicadores(EMP)
  assert.strictEqual(ind.hoje.despesas_avulsas, 150)
  assert.strictEqual(ind.ontem.despesas_avulsas, 80)
  assert.strictEqual(ind.mes.despesas_avulsas, 250)
  assert.strictEqual(ind.hoje.despesas, 250) // 3000/30 + 150
  assert.strictEqual(ind.mes.despesas, 2250) // 3000/30*20 + 250
})

test('indicadores sem a tabela: igual a antes (só despesas fixas)', async () => {
  const s = criarServico({ sb: bancoFalso(base(), { semTabela: ['despesas_avulsas'] }), log: () => {}, agora })
  const ind = await s.indicadores(EMP)
  assert.strictEqual(ind.hoje.despesas, 100)
  assert.strictEqual(ind.mes.despesas, 2000)
})

test('tela Financeiro (vendas detalhadas): 7 dias soma os gastos da semana; filtro de canal não soma', async () => {
  const s = criarServico({ sb: bancoFalso(base()), log: () => {}, agora })
  const sem = await s.vendasDetalhadas(EMP, { periodo: 'semana', origem: 'marketplace' })
  assert.strictEqual(sem.resumo.despesas_avulsas, 230)
  assert.strictEqual(sem.resumo.despesas, 930) // 3000/30*7 + 230
  const ml = await s.vendasDetalhadas(EMP, { periodo: 'semana', marketplace: 'mercadolivre' })
  assert.strictEqual(ml.resumo.despesas_avulsas, 0)
  const pers = await s.vendasDetalhadas(EMP, { periodo: 'personalizado', de: '2026-11-30', ate: '2026-12-02' })
  assert.strictEqual(pers.resumo.despesas_avulsas, 90)
})
