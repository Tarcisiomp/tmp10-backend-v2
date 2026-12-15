# TMP10 — Etapa 0.11 — Revisão 4.2 — SQL 46 para o SQL Editor do Supabase

**Data:** 13/12/2026. **Trabalho só local:** nada foi executado no Supabase, nada foi publicado, o 47 e o reverter não foram alterados (soma de verificação idêntica à R3) e o 46b também não foi alterado.

## 1. O problema

Comportamento relatado no SQL Editor do Supabase:
- `SELECT 'TMP10 TESTE' AS resultado;` e uma 2ª consulta simples funcionaram;
- o SQL 46 R4.1 devolveu `ERROR: 42601: syntax error at end of input — LINE 0`;
- uma tentativa anterior devolveu `Success. No rows returned`, sem a auditoria.

O arquivo `SQL46-R4.1-SELECT-unico.sql` (preparado fora daqui) **não chegou a mim**. A análise abaixo é da R4.1 e das variantes que reproduzi a partir dela.

## 2. Causa encontrada

**A R4.1 tinha 40 comentários de linha (`-- …`).** Um comentário `--` vale até o fim da linha. Se o texto chega ao editor **sem as quebras de linha**, o primeiro `--` passa a "comentar" todo o resto do arquivo. Isso pode acontecer ao copiar de uma mensagem de chat, de uma visualização no celular ou de algum programa que junta as linhas. Reproduzi as duas mensagens no PostgreSQL 16 local:

| Texto enviado (derivado da R4.1) | Resultado reproduzido |
|---|---|
| R4.1 inteira, sem quebras de linha (começa com o cabeçalho `-- ===…`) | Tudo vira comentário. **Consulta vazia: nenhum erro e nenhuma linha** (= "Success. No rows returned") |
| R4.1 sem o cabeçalho e sem o SET ("SELECT único"), sem quebras de linha | O 1º `--` está no meio da consulta (`rep as (   -- permissões REPASSADAS…`), aos 1 144 caracteres. O resto é ignorado e a consulta fica incompleta: **`ERROR: syntax error at end of input`**, com a posição no fim do texto (a mesma mensagem que você viu) |
| R4.1 normal, com as quebras de linha | Funciona (84 linhas no banco simulado) |

**Conclusão:** o erro não estava nas regras da auditoria. Estava no **formato** do texto (comentários de linha) combinado com a **perda das quebras de linha** no caminho até o editor. "LINE 0" é como o editor mostra um erro cuja posição cai depois da última linha, isto é, no fim do texto.

**Limite honesto:** não tenho acesso à tela do Supabase. Não consigo provar em qual passo as quebras de linha se perdem. A reprodução acima é a única explicação que encontrei que produz **as duas mensagens exatas**. A R4.2 foi feita para funcionar **com ou sem** quebras de linha, então não depende de descobrir esse passo.

Outros pontos de risco que também tirei:
- **`;` dentro de textos** (ex.: `'; anon_le='`): alguma ferramenta que separe comandos por `;` cortaria o texto ao meio. Agora são escritos como `chr(59)`, e o resultado é idêntico;
- **barra invertida** em `like 'p13\_%'`: depende de configuração de texto. Agora é `left(proname, 4) = 'p13_'`, que dá o mesmo resultado;
- **LIMIT automático do editor:** o Supabase acrescenta `limit 100` a consultas simples que não têm LIMIT, e isso cortaria linhas da auditoria. Agora a consulta termina com `limit 100000;`, e o editor não acrescenta o dele;
- **dois comandos** (`set transaction read only;` + SELECT): você pediu um único SELECT, e o editor só mostra o último resultado. Removido.

## 3. O que mudou na R4.2

| Item | R4.1 | R4.2 |
|---|---|---|
| Comandos | `set transaction read only;` + 1 SELECT | **1 único comando** (`WITH … SELECT … LIMIT 100000;`) |
| Comentários | 40 comentários de linha `--` | **nenhum `--`**; só comentários de bloco `/* … */` (funcionam numa linha só) |
| `;` dentro de textos | 25 | **0** (`chr(59)`) |
| Barra invertida | 7 (`'p13\_%'`) | **0** (`left(…, 4) = 'p13_'`) |
| Fim da consulta | `order by …, item;` | `order by …, item` + `limit 100000;` |
| Regras de auditoria | — | **as mesmas**: E0 (E01–E12), M01–M09, U01–U12, EM01–EM04, F01–F06, P01–P03, X01, X02a, X02b, R01–R05, C01–C05, AG01–AG04 e detalhes D2–D7 |
| D3 | só metadados | **igual à R4.1**: nome, segurança, `search_path`, retorno e quem executa, sem o código |

Comparando a saída da R4.1 com a da R4.2 no mesmo banco, **as 84 linhas são iguais** em `secao`, `ok` e `detalhe`. Mudaram só textos de rótulo:
- U05: "o ERP só lê**;** quem grava…" → "o ERP só lê**,** quem grava…" (tinha `;`);
- X02a, `esperado_agora`: "…(sem CASCADE)**; ver consulta 7**" → "…(sem CASCADE)**, ver detalhe D7**" (tinha `;`);
- as referências antigas "consulta 4/5/6/7" nos rótulos de U02, U06, X01, X02b e AG03 passaram a "detalhe D4/D5/D6/D7", que é como essas linhas aparecem agora na tabela única.

## 4. Por que a auditoria não altera dados, sem o `SET`

1. **É um único comando SELECT.** No PostgreSQL um SELECT só grava se tiver um `INSERT/UPDATE/DELETE` dentro de um `WITH`, ou se chamar uma função que grava. A R4.2 não tem nenhum dos dois:
   - nenhuma palavra de escrita ou controle fora de textos e comentários (teste T14.12: `insert, update, delete, truncate, alter, create, drop, grant, revoke, set, do, call, copy, lock, execute, perform` → 0);
   - só lê as visões e tabelas do catálogo (`pg_class`, `pg_proc`, `pg_policies`, `pg_attribute`, `pg_extension`, `pg_trigger`…) e usa funções nativas de leitura (`has_*_privilege`, `aclexplode`, `pg_get_userbyid`, `pg_get_functiondef`, `pg_get_function_identity_arguments`, `acldefault`). **Não chama nenhuma função do TMP10** (`tmp10_seg.*`, `p13_*`, `fin_ajustar_saldo`): só lê o cadastro delas.
2. **Provado no banco local:**
   - roda numa sessão em que **toda** transação é somente leitura (`default_transaction_read_only=on`), sem erro (T15.7);
   - depois de rodar o 46, o banco **não atribuiu identificador de escrita** à transação (`pg_current_xact_id_if_assigned()` continua NULL, T15.8). O PostgreSQL atribui esse identificador na primeira escrita, qualquer que seja.
3. **Não lê dados de clientes:** nenhuma linha de `users`, `ml_accounts`, `ml_account_tokens`, `clientes_saas` etc. é exibida, só nomes de objetos, papéis e contagens (T1 e T14.13: sem token nem senha na saída).

O `set transaction read only` da R4 era uma segunda trava. Ela foi retirada a seu pedido (um único SELECT). As garantias acima não dependem dela.

## 5. Testes executados (PostgreSQL 16 local, banco que imita o Supabase; Supabase real não usado)

| Bateria | Resultado |
|---|---|
| Ciclo 46/46b/47/47-reverter (Etapa 0.11) | **273/273** |
| Backend (`npm test`, Node 22) | 346/346 |
| Etapa 0 (ciclo existente) | sem erro |
| Conferência do SQL 33 | 0 falhas |
| Etapa 0.10 | 54/54 |
| Etapa 1: ciclo SQL e testes JS com PostgreSQL real local | sem erro; 34/34 |

Testes novos ou atualizados para a R4.2:
- **T15.1–T15.4:** a consulta inteira, enviada como um único texto (como o editor envia), roda sem erro e sem aviso. A tabela única traz E0 (12 itens), M, U, EM, F, P, X, R, C, AG e D2–D4;
- **T15.5:** um único comando (um só `;`, no fim);
- **T15.6:** sem `--`, sem `;` em texto, sem barra invertida, com LIMIT explícito no fim;
- **T15.7 / T15.8:** prova de somente leitura (seção 4);
- **T15.13–T15.15:** D3 sem código e só com os 5 campos;
- **T15.16:** o **mesmo arquivo colado sem nenhuma quebra de linha** dá **exatamente** o mesmo resultado;
- **T15.17:** com quebras de linha do Windows (CRLF), mesmo resultado;
- **T15.18:** sem os comentários, mesmo resultado;
- **T14.3 / T14.9 / T13.1 / T14.1 / T14.2 / T14.8:** D7, X02a e X02b continuam acusando como antes;
- verificação manual no banco simulado, criando permissão de coluna, repasse e esquema `net`: **D5, D6 e D7 aparecem**;
- **T4.20b / T4.20c (novos, pela auditoria de `fin_ajustar_saldo`):** a função chamada como o ERP publicado chama (`p_conta_id`, `p_valor`) funciona depois do 47, e o 47 **não** retira EXECUTE de `authenticated` nela. A função simulada passou a usar os mesmos nomes de parâmetro do ERP (antes era `p_conta`).

## 6. O que continua sem validação

- A execução na **tela real** do SQL Editor do Supabase: só você pode fazer, e o resultado real é o que vale;
- o estado real de produção (é para isso que o 46 existe).
