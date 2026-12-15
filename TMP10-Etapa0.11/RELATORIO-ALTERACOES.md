# TMP10 — Etapa 0.11 — Relatório de alterações (comparado com o GitHub `main` b548a93) — Revisão 2

**Revisão 4.2:** 46 reescrito como um único SELECT (sem SET, sem `--`, sem `;` em textos, sem barra invertida, `limit 100000` no fim), com as mesmas regras e a mesma saída; `esquema-supabase-simulado.sql`: `fin_ajustar_saldo` com os parâmetros do ERP (`p_conta_id`, `p_valor`); testes T14.12 e T15.5–T15.8 reescritos, T15.16–T15.18 e T4.20b/T4.20c novos; novo RELATORIO-R4.2-SQL46.md. 46b, 47 e reverter sem alteração.

**Revisão 4.1:** só a seção D3 do 46: retirada a definição completa das funções; ficam nome, tipo de segurança, `search_path`, tipo de retorno e quem executa. Nenhuma regra de auditoria mudou; X02a, X02b, D7, 46b, 47 e reverter intactos. Testes T15.13–T15.15.

**Revisão 4:** 46 e 46b começam com `set transaction read only;`; o 46 virou um único SELECT (checklist + detalhes D2–D7 na mesma tabela); novo `docs/sql/testes-etapa011/executar-como-supabase.sh` (roda o arquivo inteiro num único comando, como o SQL Editor); testes T15 (12 verificações) e 46/46b testados nesse modo. 47 e reverter sem alteração.

**Revisão 3:** 46 com X02a/X02b e consulta 7; 47 com a checagem de repasses nas funções restrita às `p13_*` de gatilho; testes T14 (13 verificações).

**Revisão 2:** 47 e reverter sem CASCADE (RESTRICT + aborto antecipado com concessões dependentes); reversão com concedente obrigatório e comparado; item X02 no 46; testes T13 (20 verificações).

**Revisão 1:** reescritos o 47 e o 47-reverter (retirada e restauração por coluna, concedente, conferência efetiva) e atualizado o 46 (itens por coluna, X01, C04, C05, consulta 6). O ciclo de testes ganhou os cenários T10 a T12.

## Arquivos (todos novos, exceto o `.env.example`)

| Arquivo | Tipo | O que é |
|---|---|---|
| `docs/sql/46-seguranca-AUDITORIA-GERAL-somente-leitura.sql` | SQL, só leitura | Checklist único: Etapa 0 (= 1ª consulta do SQL 35), metas, users, empresas, funções, P13, RLS de todas as tabelas, cofre, agendamentos + detalhes D2–D7 na mesma tabela; 1º comando `set transaction read only` (R4) |
| `docs/sql/46b-seguranca-CONFERIR-FUNCAO-EMPRESA-somente-leitura.sql` | SQL, só leitura | Finge a sessão de cada login e confere `minha_empresa_id()` e `sou_vendedor_externo()` contra o cadastro. Não grava nada; o resultado vem como mensagem de "erro", de propósito |
| `docs/sql/47-seguranca-correcoes.sql` | SQL de aplicação | Só permissões + 1 política + NOT NULL em metas (condicional). Foto exata antes, travas de aborto, idempotente |
| `docs/sql/47-seguranca-correcoes-reverter.sql` | SQL de reversão | Devolve exatamente as permissões e a política da foto. Recusa sem foto |
| `docs/sql/testes-etapa011/esquema-supabase-simulado.sql` | teste | Supabase simulado no pior estado plausível (dados falsos) |
| `docs/sql/testes-etapa011/rodar-ciclo-etapa011.sh` | teste | 273 verificações (Revisão 4: + T15, READ ONLY no modo Supabase) (Revisão 2: + T13, concessões dependentes e concedente obrigatório): antes/depois, isolamento, ERP, backend, P13, idempotência, reversão exata, travas e, na Revisão 1, permissões por coluna (T10), concedente assumível (T11) e não assumível (T12) |
| `docs/sql/testes-etapa011/RESULTADO-ciclo-etapa011.txt` | resultado | Saída real do ciclo |
| `TMP10-Etapa0.11/*.md, *.txt` | documentos | Entrega, segurança, alterações, pendências, testes |
| `.env.example` | documentação | **Alterado**: só os nomes `TOKENS_*` da Etapa 0.10, que não subiram na publicação (arquivo com ponto). Sem valores secretos |

## O que NÃO foi alterado
- **Nenhum arquivo de código do backend** (`server.js`, `src/`, `test/`): nenhum problema encontrado exigiu mudança de código.
  - As correções são de **permissão no banco**.
  - As que exigiriam mudar o **frontend** (login antigo no navegador, `select('*')` em `ml_accounts`) estão em PENDENCIAS, com o motivo. O fonte do ERP não está no GitHub; o publicado é um arquivo compilado.
- Nenhum SQL anterior (30–39) nem os da Etapa 1 (40–45, em `TMP10-Etapa1/sql`).
- Tokens, contas, OAuth, sincronizações, estoque, Central, Testemunha, variáveis do Railway.

## Comparação com o GitHub
`git status` contra b548a93 mostra só os arquivos acima. A diferença no `.env.example` é de **11 linhas acrescentadas, nenhuma removida**. O fixture da Etapa 1, que o ciclo dela regenera, foi restaurado e **não** está no pacote.

## Numeração
Os números **40 a 45 já pertencem à Etapa 1** (`TMP10-Etapa1/sql`: o 41 é o da Central de Comandos, e a Testemunha exige "SQL 41 e 44"). Por isso esta etapa usa **46, 46b e 47**. Cada arquivo tem esse aviso no cabeçalho.
