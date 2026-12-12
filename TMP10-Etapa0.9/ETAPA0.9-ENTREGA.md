# TMP10 — Etapa 0.9: fechamento da Etapa 0 (conferência do cofre / SQL 33)

Base: GitHub `main` = **b07c017** (Etapa 1.0 publicada por você). Em produção, conferido por GET em 12/12/2026:
- `/api/comandos/acoes` → `{"desligada":true}`;
- `/central` → "A Central de Comandos está desligada neste servidor".

## 1. Qual é a próxima etapa e por quê

**A próxima etapa correta é fechar a Etapa 0, antes de qualquer módulo novo.**

| Etapa | Situação |
|---|---|
| Etapa 0 — segurança (cofre de tokens, clientes_saas, metas) | Código publicado; SQL 31/32/33 executados (texto redigitado); **cofre vazio, `TOKENS_MODO=legado`**; checklist do SQL 35 não recebido; SQL 34 a confirmar |
| Etapa 1.0 — Central de Comandos + Testemunha | Publicada e **desligada**; SQL 40–44 não executados |
| Roteiro (preços/margens → estoque/compras → atendimento → anúncios → …) | Não iniciado |

Por que a Etapa 0 vem primeiro:
1. **Tudo que vem depois mexe com marketplace.** O módulo 1 (preços/margens/promoções) e a execução real da Central vão usar os tokens.
   - Hoje os 5 tokens reais ainda ficam em `ml_accounts`, a tabela que o navegador lê.
   - O cofre que deveria guardá-los foi criado por um SQL redigitado e ainda não foi conferido por inteiro.
2. **O piloto da Etapa 1 também depende disso.** O SQL 40 (pré-verificação da Etapa 1) olha a Etapa 0.
3. **O revisor (ChatGPT) chegou à mesma conclusão:** "O próximo passo correto é resolver a pendência do SQL 33 da Etapa 0."

**Objetivo da Etapa 0.9:** provar, sem tocar no banco, se o cofre de produção é compatível com o desenho original e deixar pronto tudo que é necessário para você conferir em produção com segurança. Depois disso vem a migração dos tokens (0.10), que só acontece com a sua autorização.

## 2. O que foi implementado (só local, só o que é seguro)

**Nenhum arquivo do backend foi alterado.**
- `server.js`, `src/`, cofre, OAuth, Central e Testemunha estão exatamente como em b07c017.
- Os 306 testes do backend continuam passando.

| Arquivo | O que é |
|---|---|
| `docs/sql/33-EXECUTADO-NO-SUPABASE-transcrito.sql` | Registro do texto exato que foi executado (tirado da conversa). Tem uma trava: **não executa** por engano |
| `docs/sql/36-etapa0-conferir-sql33-somente-leitura.sql` | Conferência completa do cofre: 22 itens + 2 informativos. Só lê catálogos e nenhuma linha de token |
| `docs/sql/testes-etapa0/comparar-sql33-original-x-executado.py` | Compara original × executado instrução por instrução (analisador oficial do PostgreSQL) |
| `docs/sql/testes-etapa0/rodar-conferencia-sql33.sh` | Bateria local C1–C11 (43 verificações) |
| `docs/sql/testes-etapa0/RESULTADO-conferencia-sql33.txt` | Saída real da bateria |
| `TMP10-Etapa0.9/PENDENCIA-SQL33.md` | Análise completa da pendência |
| `TMP10-Etapa0.9/ETAPA0.9-ENTREGA.md` | Este documento |
| `TMP10-Etapa0.9/RELATORIO-TESTES-ETAPA0.9.txt` | Relatório dos testes |
| `.env.example` | **Não é novo**: é o arquivo da Etapa 1.0 que não subiu para o GitHub (começa com ponto). Vai junto para completar |

## 3. Resultado (detalhes no relatório)

- **O SQL 33 executado é equivalente ao original.**
  - As 20 instruções são iguais.
  - O catálogo resultante é idêntico.
  - O comportamento é idêntico nos cenários E0-1 a E0-9.
- **A pendência continua aberta, mas agora tem fechamento definido.** Falta rodar a conferência 36 em produção (você) para provar que o **banco** está igual. Até lá, não migrar tokens e não mudar `TOKENS_MODO`.

## 4. O que depende de SQL ou da sua autorização — lista exata

**A. Somente leitura (fecha a Etapa 0.9) — você roda e me envia o resultado:**
1. `docs/sql/36-etapa0-conferir-sql33-somente-leitura.sql` → esperado 22 linhas `ok = true`.
2. `docs/sql/35-etapa0-POS-VERIFICACAO-somente-leitura.sql` → enviar o **primeiro** resultado (`item` / `ok`). Ele também mostra se o SQL 34 (metas) foi aplicado.
3. Confirmar se o **SQL 34** foi executado. Não achei o registro na conversa.

**B. Só se a 36 apontar `false` em algum item:** eu preparo um SQL pontual, testado localmente, para você aprovar. **Não corrigir direto no banco.**

**C. Próxima etapa (0.10 — migração dos tokens para o cofre) — precisa da sua autorização explícita, em ordem:**
1. `TOKENS_CHAVE` criada por você no Railway. Ela nunca passa pelo Claude nem pelo ChatGPT.
2. `TOKENS_MODO=duplo` no Railway.
3. Migração conta por conta, começando pela conta separada da empresa Tarcisio (TARCISIOMORAISPEREIRA). As 3 contas ML e a 1 Shopee da operação ficam por último.
4. Pós-verificação (SQL 35) a cada fase.
5. Só depois, `TOKENS_MODO=cofre`.

**D. Etapa 1.0 (continua parada, não depende desta entrega):**
- SQL 40 → 41 → 42 → 44 no Supabase.
- Variáveis `COMANDOS_*` / `TESTEMUNHA_*` no Railway.
- Ativação só para a empresa piloto Tarcisio.

**E. Publicação desta entrega no GitHub (se você quiser):** 9 arquivos, em **um único commit**. Nenhum deles altera o funcionamento do servidor: são SQL de conferência, scripts de teste, documentação e o `.env.example`.

## 5. O que eu NÃO fiz (regras respeitadas)

- Nenhum SQL no Supabase. Nenhuma alteração de tabela, token, OAuth, cofre ou variável `TOKENS_*`.
- Nenhuma chamada ao Mercado Livre ou à Shopee. Nenhuma conta mexida.
- Nada publicado no GitHub ou no Railway. Central e Testemunha continuam desligadas.
- `server.js` e a estrutura do projeto preservados (diff do backend = 0 linhas).
- Única ação em produção: **2 GETs de leitura** em páginas públicas da Central, para confirmar que está desligada.
- A conversa com o ChatGPT foi só **lida**. Não enviei mensagem.
