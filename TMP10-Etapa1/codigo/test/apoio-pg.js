// Apoio para os testes de RECUPERAÇÃO da testemunha: banco PostgreSQL LOCAL de teste (nunca o Supabase).
// Cria um banco novo, aplica o esquema simulado + SQL 41 + SQL 44, e oferece um "sb" mínimo com a mesma forma do
// supabase-js (rpc / from().select / from().insert) que roda COMO service_role (as mesmas permissões do backend).
const fs = require('fs')
const path = require('path')
const { Client, Pool } = require('pg')
const SQL = path.join(__dirname, '..', '..', 'sql')
const URL_BASE = process.env.TESTE_PG_URL // ex.: postgres://postgres:senha@127.0.0.1:5432/postgres

async function criarBanco(nome) {
  const adm = new Client({ connectionString: URL_BASE }); await adm.connect()
  await adm.query(`drop database if exists ${nome}`); await adm.query(`create database ${nome}`); await adm.end()
  const url = URL_BASE.replace(/\/[^/]*$/, `/${nome}`)
  const dono = new Client({ connectionString: url }); await dono.connect()
  for (const f of ['testes/esquema-simulado-para-teste.sql', '41-etapa1-central-comandos.sql', '44-etapa1-testemunha-fila.sql']) {
    await dono.query(fs.readFileSync(path.join(SQL, f), 'utf8'))
  }
  // tabela de alertas como a do TMP10 (só as colunas usadas) e uma cadeia de auditoria pequena para a empresa A
  await dono.query(`create table public.alertas (id bigserial primary key, empresa_id uuid, tipo text, nivel text, prioridade int, titulo text, mensagem text,
    entidade text, entidade_id text, dados jsonb, chave text, criado_em timestamptz, atualizado_em timestamptz, ocorrencias int, lido boolean, resolvido boolean);
    grant select, insert on public.alertas to service_role; grant usage on sequence public.alertas_id_seq to service_role;
    insert into public.comandos (id, empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco)
      values ('cccccccc-0000-0000-0000-0000000000e1', '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-00000000000a', 'sistema', 'vendas.resumo', 'h', 'chave-teste-fila', 'leitura');
    insert into public.comandos_eventos (comando_id, empresa_id, tipo, dados) values
      ('cccccccc-0000-0000-0000-0000000000e1', '11111111-1111-1111-1111-111111111111', 'criado', '{"n":1}'),
      ('cccccccc-0000-0000-0000-0000000000e1', '11111111-1111-1111-1111-111111111111', 'recusado', '{"n":2}');`)
  const pool = new Pool({ connectionString: url, max: 6, options: '-c role=service_role' }) // toda conexão já entra como service_role
  return { url, dono, pool, sb: criarSb(pool), async fechar() { await pool.end(); await dono.end() } }
}

function criarSb(pool) {
  const pronto = (p) => p.then((r) => r, (e) => ({ data: null, error: { message: e.message, code: e.code } }))
  return {
    rpc(nome, args = {}) {
      const chaves = Object.keys(args)
      const sql = `select * from public.${nome}(${chaves.map((k, i) => `${k} => $${i + 1}`).join(', ')})`
      return pronto(pool.query(sql, chaves.map((k) => args[k])).then((r) => {
        const escalar = r.fields.length === 1 && r.fields[0].name === nome
        return { data: escalar ? (r.rows[0] ? r.rows[0][nome] : null) : r.rows, error: null }
      }))
    },
    from(tabela) {
      return {
        select(colunas) { return pronto(pool.query(`select ${colunas} from public.${tabela}`).then((r) => ({ data: r.rows, error: null }))) },
        insert(linha) {
          const k = Object.keys(linha)
          return pronto(pool.query(`insert into public.${tabela} (${k.join(',')}) values (${k.map((_, i) => `$${i + 1}`).join(',')})`,
            k.map((c) => (linha[c] !== null && typeof linha[c] === 'object' ? JSON.stringify(linha[c]) : linha[c]))).then(() => ({ data: null, error: null })))
        }
      }
    }
  }
}

module.exports = { criarBanco, temBanco: !!URL_BASE }
