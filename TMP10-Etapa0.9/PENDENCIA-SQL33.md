# TMP10 — Pendência do SQL 33 (cofre de tokens): análise e documentação

Situação em 12/12/2026. Análise feita **só localmente e por leitura**: nada foi executado no Supabase, nenhum token foi lido, nenhuma conta foi alterada.

## 1. O que é a pendência

O SQL 33 (`docs/sql/33-ml-account-tokens-criar.sql`) cria o cofre de tokens (`public.ml_account_tokens`), a coluna `ml_accounts.tokens_versao`, a função e o gatilho `tmp10_ml_tokens_guarda` e as permissões.

**O texto executado no Supabase não foi o arquivo original.** Foi um texto redigitado pelo ChatGPT na conversa "Automação do Mercado Livre". Depois, o próprio ChatGPT registrou: "o SQL 33 que te passei anteriormente não era uma cópia literal do arquivo original do pacote".

Por isso ficou a dúvida: o banco de produção está igual ao que o código do backend (`src/seguranca/cofreTokens.js`) espera? Essa resposta precisa existir antes de ligar `TOKENS_MODO=duplo` e migrar os tokens.

## 2. O que eu fiz para analisar

1. **Li a conversa com o ChatGPT (somente leitura)** e transcrevi o texto exato que foi executado.
   - Ele está em `docs/sql/33-EXECUTADO-NO-SUPABASE-transcrito.sql`.
   - O arquivo começa com uma trava que o impede de rodar por engano. Isso foi testado (C11).
2. **Comparei o executado com o original instrução por instrução**, com o analisador oficial do PostgreSQL (pglast/libpg_query).
   - Comentários, maiúsculas e espaços não contam.
   - As expressões de dentro da função plpgsql também foram analisadas.
3. **Apliquei as duas versões** em dois bancos PostgreSQL locais montados como o Supabase (papéis anon/authenticated/service_role e os privilégios padrão do Supabase). Depois comparei o catálogo e o comportamento.
4. **Juntei o que já foi conferido em produção** pelas consultas somente leitura que o Tarcisio rodou com o ChatGPT.
5. **Criei a conferência completa somente leitura** `docs/sql/36-etapa0-conferir-sql33-somente-leitura.sql` para fechar o que ainda não foi conferido em produção. Testei que ela aponta cada tipo de divergência (C10).

## 3. Resultado da comparação (local)

| Verificação | Resultado |
|---|---|
| Instruções que alteram o banco | 20 no original, 20 no executado. **As 20 são iguais** (C1) |
| O comparador percebe diferença real? | Sim. Percebeu as 5 alterações feitas de propósito (C2) |
| Catálogo depois de aplicar (colunas, restrições, permissões, RLS, função, gatilho, comentário) | **Idêntico**: 27 linhas de retrato, 0 diferenças (C4) |
| Conferência 36 no banco do original e no banco do executado | 22/22 ok nos dois, resultado idêntico (C5/C6) |
| Comportamento (cenários E0-1 a E0-9 da Etapa 0) | **Saída idêntica** nos dois bancos (C7) |
| Rodar o original por cima do executado | Sem erro, continua 22/22 (C8). **Não há necessidade de fazer isso.** |

O que muda entre os dois textos é só a forma:
- maiúsculas;
- quebras de linha;
- o cabeçalho de comentários (mais curto);
- os nomes das colunas do `SELECT` de conferência no fim (`politicas` em vez de `politicas_deve_ser_0`). Esse `SELECT` não altera nada.

**Conclusão técnica:** pelo texto, o SQL 33 executado cria exatamente a mesma estrutura e o mesmo comportamento do original. Não existe incompatibilidade no texto.

## 4. O que já foi conferido EM PRODUÇÃO (consultas somente leitura de 12/12/2026)

- RLS ligado em `ml_account_tokens`; 0 políticas; 0 acessos de anon/authenticated.
- As 14 colunas existem (conferidas pelo ChatGPT contra o original).
- Gatilho `tmp10_ml_tokens_guarda` em `ml_accounts` para INSERT e UPDATE.
- Definição da função igual à prevista.
- `ml_accounts.tokens_versao` é `bigint`.
- Restrição `estado IN ('ok','pendente','reconectar')`.
- Situação das contas: 5 contas com tokens reais ainda em `ml_accounts`, 0 no cofre, 3 registros Shopee de teste sem credenciais. `TOKENS_MODO` continua `legado` (o log do Railway mostra `[COFRE] … modo: legado`).

## 5. O que AINDA NÃO foi conferido em produção (é isto que mantém a pendência aberta)

| # | Item | Por que importa |
|---|---|---|
| 1 | `service_role` com SELECT/INSERT/UPDATE e **sem** DELETE/TRUNCATE no cofre | O backend grava com upsert. O "nunca apagar" é uma proteção do desenho. |
| 2 | Navegador (anon/authenticated/**PUBLIC**) sem EXECUTE na função | A conferência anterior olhou só a tabela, não a função. |
| 3 | `ml_account_id` **UNIQUE** | Sem isso, o `upsert(..., { onConflict: 'ml_account_id' })` do backend falha. |
| 4 | Chave estrangeira com **ON DELETE CASCADE** | Apagar a conta tem que levar junto a linha do cofre. |
| 5 | Valores padrão e obrigatoriedade de cada coluna (`chave_versao 'v1'`, `estado 'ok'`, `recusas_renovacao 0`, datas `now()`) | A conferência anterior listou as colunas, mas não confrontou padrão por padrão. |
| 6 | `tokens_versao` **NOT NULL DEFAULT 0** | Só o tipo `bigint` foi conferido. |
| 7 | Função **SECURITY INVOKER**, sem configuração extra; gatilho **ligado** e por linha | Não foi conferido. |
| 8 | Comentário da tabela | Informativo do desenho. |
| 9 | O primeiro resultado do **SQL 35** (o checklist `item / ok`) | O ChatGPT pediu e ele não chegou a ser enviado. Veio só a lista das contas. |

**Risco real:** baixo, porque o texto executado é igual ao original. Mas um texto igual não prova que o banco está igual. Por exemplo, a tabela poderia já existir antes, e `CREATE TABLE IF NOT EXISTS` não a recriaria; ou alguém poderia ter mexido depois. Por isso a pendência só fecha com a conferência 36 rodada em produção.

## 6. Como fechar a pendência (depende de você — eu não executo)

1. No Supabase → SQL Editor → New query, cole **todo** o `docs/sql/36-etapa0-conferir-sql33-somente-leitura.sql` → Run.
   - Ele só lê catálogos do PostgreSQL. Não lê nenhuma linha de `ml_accounts` nem de `ml_account_tokens`.
   - Testado com um papel **sem acesso** às duas tabelas, dentro de transação READ ONLY: 22/22.
2. Envie a tabela de resultado inteira: 24 linhas (22 itens + 2 informativos).
3. Rode também o `docs/sql/35-etapa0-POS-VERIFICACAO-somente-leitura.sql` original e envie **o primeiro resultado** (colunas `item` e `ok`).

Leitura do resultado da 36:
- **22 linhas com `ok = true`** → o SQL 33 de produção é compatível com o original. A pendência fecha. **Não é preciso reexecutar nada.**
- **Alguma linha `false`** → **não corrija no banco.** Envie o resultado. Eu preparo um SQL pontual só para aquele item, testado localmente, para você aprovar antes.

## 7. Observações que encontrei no caminho (para não esquecer)

- Os SQL **31 e 32** também foram redigitados pelo ChatGPT.
  - O 32 que aparece na conversa é igual ao original (mesmas 2 instruções).
  - O 31 é um backup em `tmp10_backup`. Não conferi linha a linha, porque não muda o cofre nem as conexões.
- Não encontrei na conversa o registro da execução do **SQL 34** (metas_financeiras). O ChatGPT pediu uma conferência prévia da função em `tmp10_seg` e o registro para aí.
  - Status do 34: **a confirmar por você**.
  - O primeiro resultado do SQL 35 também mostra isso, nos itens "metas: sem acesso anon" e "metas: sem política aberta (true)".
- O GitHub (`main` = b07c017) não tem o `.env.example` da Etapa 1.0 (arquivo que começa com ponto). Ele está no ZIP de alterados desta entrega.
