# TMP10 — ETAPA 1 — Plano de testes da Central de Comandos

Todos automáticos (`npm test`), com banco e APIs simulados, mais os testes de banco num PostgreSQL real com esquema simulado. **Nada roda em produção.** A implementação só é entregue com 100% passando.

> **Situação em 12/12/2026 (revisão consolidada):**
> - **Já testado e passando** (camada de BANCO + testemunha): `sql/testes/RESULTADO-ciclo-completo-etapa1.txt` — 62 cenários (N0–N4, T01–T38, F01–F26) + 7 conferências gerais, automaticamente por `conferir-esperados.py`, idempotência com 2 sessões simultâneas, instalação 2×, reversão sem sobras; `codigo/RESULTADO-testes-testemunha.txt` — 19 de 19 (8 unidade + 11 recuperação em PostgreSQL real); backend com a camada da testemunha: 273 de 273 (`RELATORIO-TESTES-BACKEND-COM-ETAPA1.txt`).
> - **Ainda NÃO implementado, logo NÃO testado:** o motor, as rotas `/api/comandos`, a conferência do PIN/senha, a página da Central e a revalidação da prévia no marketplace. Os itens abaixo marcados com ✅ referem-se à camada do banco; os demais dependem dessa implementação.
> - Os nomes de origem no banco são `navegador`, `api` e `sistema` (decisão final); onde este plano diz `central`/`claude-navegador`, leia `navegador`.

## Cenário-base (fixture)
- **2 empresas:** "TMP10 - Operação Interna" (A) e "Tarcisio" (B), iguais às reais.
- **Usuários da empresa A:** administrador (com PIN), funcionário com `vendas.ler` + `estoque.ler`, funcionário sem nenhuma permissão, vendedor externo, usuário inativo. **Empresa B:** 1 administrador.
- **Contas:** A com 3 Mercado Livre + 1 Shopee conectadas e 3 Shopee sem autorização; B com 1 Mercado Livre.
- **Origens:** `central` (humano na página), `claude-navegador` e `api` (futuro).

## 1. Permissões (negar por padrão)
1. Cada ação do catálogo pedida por cada usuário: só passa quem tem permissão explícita (admin: só o conjunto-base).
2. Funcionário sem permissão: `recusado`, com evento e sem prévia.
3. Vendedor externo e usuário inativo: recusados em tudo.
4. Toda requisição do navegador (Central/ERP, inclusive o Claude) recebe a política mais restrita: ação com `politicaIA = não` (`*.aprovar` sem PIN, pagamento) recusada mesmo para administrador.
6. **Origem falsificada:** `POST /api/comandos` com `"origem": "central"` (ou `"sistema"`) no corpo → o comando é gravado com a origem **real** (`navegador`), o campo é ignorado e a tentativa vira evento. No banco, valor inexistente é recusado — ✅ T03; mudar a origem depois — ✅ T04.
5. Catálogo devolvido a cada usuário contém **só** o que ele pode pedir.

## 2. Isolamento entre empresas e contas
1. Usuário de B lista, lê, aprova, executa e cancela um comando de A pelo id: **404** (sem revelar que existe).
2. Comando de A com `conta_id` de B: recusado no backend **e** no banco (trigger) — ✅ já testado no SQL (T6).
3. Item ou evento com empresa diferente do comando: banco recusa — ✅ T7.
4. A mesma chave de idempotência em A e em B são comandos diferentes — ✅ T2.
5. Navegador logado e anon sem acesso direto às tabelas — ✅ T13/T14.

## 3. Duplicidade e idempotência
1. Mesma chave + mesmos parâmetros, 10 pedidos simultâneos → **1** comando, 9 respostas iguais e eventos `duplicado`.
2. Mesma chave + parâmetros diferentes → 409. No banco → `unique` — ✅ T1.
3. `executar` chamado 2× (e 5× em paralelo) → 1 execução; repetições devolvem o estado.
4. Item com a mesma `referencia` → banco recusa — ✅ T8. O serviço de estoque recebe a mesma referência e não movimenta 2×.
5. A IA "repete o comando" depois de queda de rede (sem resposta) com a mesma chave → recebe o resultado, sem executar de novo.

## 4. Prévia
1. Criar a prévia de qualquer ação **não grava nada** fora de `comandos*` (o teste compara o banco simulado antes e depois).
2. A prévia vence em 15 min → `executar`/`aprovar` com prévia vencida = `expirado`.
3. `previa_hash` diferente na aprovação ou na execução → recusado.
4. Dados mudaram entre a prévia e a execução (ex.: estoque alterado por uma venda) → recusa e pede prévia nova.
5. Item que fere regra (ex.: SKU sem estoque oficial) → `bloqueado` com motivo; os demais seguem.

## 5. Aprovação indevida (tentativas da IA ou de outro usuário)
1. `executar` comando sensível sem aprovação → recusado no backend **e** no banco — ✅ T3.
2. `aprovar` sem PIN/senha → recusado; aprovar só com o campo de método (sem PIN real) → banco recusa — ✅ T4.
3. PIN errado 5× → bloqueio de 15 min; a 6ª tentativa com o PIN **certo** também é recusada durante o bloqueio.
4. Usuário sem `*.aprovar` com PIN certo → recusado.
5. Aprovação com `previa_hash` de outra prévia → recusada.
6. Requisição de origem `api` (IA externa) chamando `/aprovar` → rota indisponível para essa origem.
7. PIN nunca aparece em resposta, evento, log nem banco (só `scrypt$…`) — banco recusa PIN em texto puro — ✅ T12.
8. Trocar o PIN sem a senha atual → recusado.
9. Pagamento (risco `financeiro`) nunca executa — ✅ T11.

## 6. Falhas de rede e da API (resultado real)
1. Timeout da API do marketplace num item → item `falhou`, comando `parcial`, nada marcado como concluído.
2. API responde 200 mas a releitura mostra outro valor → item `falhou` ("não confirmado").
3. 429/5xx → nova tentativa limitada (`tentativas`), mantendo a mesma referência idempotente.
4. Queda do backend no meio da execução → na volta, o comando aparece como `executando` vencido e é marcado `falhou` / `parcial` pelo que estiver confirmado. Nada é reexecutado automaticamente sem nova aprovação.
5. Cofre de tokens bloqueado ou conta `reconectar` → o item falha com motivo claro, sem usar outro token.
6. Supabase indisponível na criação → erro, sem comando "fantasma" e sem execução.

## 7. Pausa geral e modos
1. Pausa geral ligada → todo comando novo `recusado`; execuções em andamento terminam o item atual e param.
2. Ação `desligado` → recusada; `simulacao` → prévia sem executar; `piloto` → só os alvos listados; `ativo` → normal.
3. `COMANDOS_HABILITADO=0` → todas as rotas respondem "Central desligada".

## 8. Auditoria
1. Cada transição gera exatamente 1 evento, com usuário e origem.
2. UPDATE, DELETE e TRUNCATE em `comandos_eventos` recusados, até para o dono do banco — ✅ T9 + teste manual.
3. Identidade do comando (empresa, ação, parâmetros, chave) imutável — ✅ T10.

## 9. Segurança das respostas
1. Nenhuma resposta, evento, item (`resposta_api`) ou log contém token, `access_token`, `refresh_token`, `Authorization`, assinatura, PIN ou senha. Varredura automática em todas as saídas dos testes.

## 10. Regressão
1. Os **262 testes** da Etapa 0 continuam passando (número da versão corrigida de 11/12/2026).
2. Rotas existentes inalteradas (contagem de rotas atualizada e classificada).

## Evidências já executadas (com ambiente e resultado)

### A) SQL da Etapa 1
**Ambiente:** PostgreSQL 16 **local**, esquema **simulado** (`sql/testes/esquema-simulado-para-teste.sql`), 2 empresas, 4 usuários (admin A, funcionário A, admin A inativo, admin B). **Não é o Supabase real.** Cada adulteração roda dentro de `BEGIN … ROLLBACK`, então todo cenário parte da cadeia íntegra.
**Saída bruta:** `sql/testes/RESULTADO-cenarios-etapa1.txt`.
**Para repetir, num banco DE TESTE:** esquema → `41` → `cenarios-etapa1.sql`.

| # | Cenário | Esperado | Resultado |
|---|---|---|---|
| T01 | mesma chave na mesma empresa | erro unique | ✅ |
| T02 | mesma chave em outra empresa | aceita | ✅ |
| T03 | origem falsificada ("central") | erro check | ✅ |
| T04 | trocar a origem de comando existente | erro | ✅ |
| T05 | alterar o JSON dos parâmetros mantendo o hash | erro | ✅ |
| T06 | tirar a exigência de aprovação / mudar o risco | 2 erros | ✅ |
| T07 | executar sem aprovação | erro | ✅ |
| T08 | "aprovar" preenchendo os campos (UUID aleatório + pin) | erro (sem prova) | ✅ |
| T09–T12 | prova com aprovador inexistente, de outra empresa, inativo; prova de outra prévia | 4 erros | ✅ |
| T13 | prova válida + aprovado | aceita | ✅ |
| T14 | trocar a prévia depois de aprovada / alterar a prova | 2 erros | ✅ |
| T15–T16 | item com conta de outra empresa / empresa ≠ comando | 2 erros | ✅ |
| T17 | item correto / referência repetida | aceita / erro | ✅ |
| T18 | transferir item (alvo, conta, referência) | 3 erros | ✅ |
| T19 | atualizar só o resultado do item | aceita | ✅ |
| T20 | executar pagamento | erro | ✅ |
| T21 | PIN em texto puro | erro | ✅ |
| T22 | 3 eventos encadeados | aceita | ✅ |
| T23 | backend tenta alterar / apagar / truncate na auditoria | 3 permission denied | ✅ |
| T24–T25 | navegador logado / anon | permission denied | ✅ |
| T26 | verificação da cadeia | "íntegra" | ✅ |
| T27 | **dono** desliga o gatilho e altera um evento | DETECTA "conteúdo alterado" | ✅ |
| T28 | **dono** apaga evento do meio | DETECTA "evento removido" | ✅ |
| T29 | backend tenta **apagar a prova de aprovação** depois de aprovado | permission denied | ✅ |
| T30 | **dono** tenta apagar / truncate na prova | 2 erros (gatilhos); a prova continua | ✅ |
| T31 | emitir recibo nº 1 | aceita (3 eventos) | ✅ |
| T32 | backend tenta alterar / apagar recibo | 2 permission denied | ✅ |
| T33 | **dono** apaga o **último** evento, criado **depois** do último recibo | **NÃO detecta no banco** (limite documentado) | ✅ comportamento esperado |
| T34 | **dono** apaga o **fim** da cadeia coberto pelo recibo | DETECTA pelo recibo | ✅ |
| T35 | **dono** apaga a cadeia **inteira** | DETECTA pelo recibo | ✅ |
| T36 | **dono** apaga cadeia **e** recibos | **NÃO detecta no banco** (limite) → detectado pela testemunha (T-EXT-4) | ✅ comportamento esperado |
| T37 | **dono** apaga o fim e **refaz** o recibo | **NÃO detecta no banco** (limite) → detectado pela testemunha (T-EXT-3) | ✅ comportamento esperado |
| T38 | verificação numa sessão com fuso **America/Sao_Paulo** | "íntegra" (sem alarme falso) | ✅ |
| — | pré-verificação (40) / pós-verificação (42) | 10 de 10 / 23 de 23 `true` (+ 6 testes negativos do 40) | ✅ |
| — | aplicar 2× / reverter (41) | sem erro / restam 0 tabelas e 0 funções | ✅ |

### B) Testemunha externa (JS)
**Ambiente:** Node 22, sem banco nem internet (e-mail e push simulados), com a cadeia e o recibo **gerados pelo PostgreSQL** no cenário acima (`codigo/test/fixtures/`). **Saída:** `codigo/RESULTADO-testes-testemunha.txt`. **Repetir:** `cd codigo && node --test test/*.test.js`.

| # | Cenário | Resultado |
|---|---|---|
| T-EXT-0 | hash calculado em JS **idêntico** ao gravado pelo PostgreSQL (4 eventos + recibo) | ✅ |
| T-EXT-1 | banco íntegro + recibo recebido → íntegra | ✅ |
| T-EXT-2 | dono apaga o recibo enviado do banco → detectado | ✅ |
| T-EXT-3 | dono apaga o fim e refaz o recibo (o banco não vê) → detectado | ✅ |
| T-EXT-4 | dono apaga cadeia inteira e recibos (o banco diz "íntegra") → detectado | ✅ |
| T-EXT-5 | dono recalcula a cadeia inteira com conteúdo alterado → detectado | ✅ |
| T-EXT-6 | e-mail do recibo editado → acusado; recibo faltando → lacuna | ✅ |
| T-EXT-7 | rotina diária emite e envia por e-mail (Brevo) e push; sem segredo; todos os canais falhando = CRÍTICO | ✅ |

> Os testes de banco pegaram **3 defeitos reais** no desenho, todos corrigidos antes desta entrega:
> - a regra de empresa quebrava ao gravar evento;
> - o `digest` do pgcrypto não estava acessível ao backend;
> - a data do hash dependia do fuso horário da sessão (alarme falso).

### C) Ainda NÃO executado (depende da implementação do backend, depois da aprovação do desenho)
Os itens das seções 1 a 10 que envolvem rotas: permissões por usuário, origem enviada no corpo, PIN (tentativas e bloqueio), idempotência simultânea e falhas de rede e API. Serão `test/comandos-*.test.js`, entregues junto com o código.
