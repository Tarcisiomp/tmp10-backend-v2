# TMP10 — Relatório da REVISÃO CONSOLIDADA (Etapa 0 + Etapa 1)

Feita em 12/12/2026 por Claude, a pedido do Tarcisio, para conferência do ChatGPT. **Atualizada às 07:00 com as 3 correções da conferência dos arquivos (seção 13). Versão CONGELADA.**
**Nada foi aplicado em produção.** Não houve nenhuma alteração no GitHub, no Railway, no Supabase, nos tokens ou nas contas reais.
Todos os testes rodaram nesta máquina de trabalho:
- Node 22, com banco e APIs simulados;
- PostgreSQL 16 **local**, com esquema simulado.

Base: commit `d15f9c0` do GitHub. Ele foi conferido de novo agora e continua sendo o último da `main`.

---

## 1. Resultado em uma tela

| O quê | Resultado | Evidência (arquivo) |
|---|---|---|
| Backend da Etapa 0: clone limpo do GitHub + 28 arquivos, `npm ci && npm test` | **269 de 269** | `RELATORIO-TESTES-ETAPA0.txt` |
| Backend da Etapa 0 + camada da Etapa 1 (testemunha) | **273 de 273** | `RELATORIO-TESTES-BACKEND-COM-ETAPA1.txt` |
| SQL da Etapa 0, ciclo completo no PostgreSQL local: instala 2×, cenários E0-1 a E0-9, pós-verificação, reversões com trava, reversão completa, testes negativos da pré e da pós com refresh sozinho | **21 de 21** conferências automáticas; **0 sobras** | `docs/sql/testes-etapa0/RESULTADO-ciclo-completo-etapa0.txt` + `conferir-ciclo-etapa0.py` |
| SQL da Etapa 1, ciclo completo no PostgreSQL local: pré, instalação 41 e 44 (2× cada), pós 42 e 45, cenários, idempotência com 2 sessões simultâneas, reversão | **62 cenários + 7 conferências gerais**, 0 divergentes; 41 itens de pré/pós `true`; 6 testes negativos do pré (40) acusados; **0 sobras** | `sql/testes/RESULTADO-ciclo-completo-etapa1.txt` + `conferir-esperados.py` |
| Testemunha: 8 testes de unidade + 11 de **recuperação em PostgreSQL real**, conectado como `service_role` | **19 de 19** | `codigo/RESULTADO-testes-testemunha.txt` |
| Comparação pacote completo × somente-alterados × clone do GitHub | **idênticos**; a lista do LEIA-ME é igual às diferenças reais do GitHub | seção 7 |

---

## 2. Problemas que a releitura encontrou e que foram corrigidos

A revisão releu tudo, não só os últimos pontos. Partes relidas:
- `cofreTokens.js` inteiro;
- todos os trechos alterados do `server.js`;
- SQL 30–35 e 40–43;
- documentos e testes.

| # | Problema encontrado | Risco | Correção | Teste |
|---|---|---|---|---|
| 1 | A reconciliação dependia da **memória**: só reprocessava as pendências que o próprio processo guardava, e só rodava quando havia alguma | Depois de reiniciar, uma linha com token real ou uma pendência perdida ficava esperando alguém usar a conta | `cofre.reconciliar()` trabalha **só a partir do banco** e roda a cada minuto **e** 5 s depois de subir. No modo cofre, troca pelo marcador toda credencial real que estiver em `ml_accounts`: a troca é atômica por versão, e conta sem cofre é copiada antes, por INSERT. Pendência de **outra** instância sem sinal de vida há mais de 5 min vira `reconectar` + alerta. A pendência da própria instância não é tocada. No modo legado não faz nada | CONS-5, CONS-6, CONS-7 |
| 2 | **Recifrar** (troca de chave) regravava pela função comum | Voltava a conta para `ok`, "ressuscitando" conta pendente ou reconectar com refresh velho, e podia sobrescrever uma renovação feita no meio | Grava só os campos cifrados e a versão da chave. O **estado** é preservado, e a gravação só vale se `atualizado_em` não mudou (o contrário conta em `mudou_no_meio`) | CONS-1, CONS-2 |
| 3 | **Migrar** sobrescrevia o cofre com o que estava na tabela | Podia trocar um token mais novo (renovado por outra instância) pelo velho e tirar a conta de `pendente` | INSERT apenas. Conta que já está no cofre só é conferida; se for diferente, aparece em `divergentes` e o cofre fica intacto | CONS-3 |
| 4 | **Restaurar legado** levava para a tabela qualquer token do cofre, sem conferir a versão | Token velho de conta pendente ou reconectar voltava para a tabela; uma mudança concorrente era sobrescrita | Contas que não estão `ok` ficam de fora (`bloqueadas`); a gravação é atômica por versão | CONS-4 |
| 5 | OAuth: o callback só tratava `pendente` | Com a tabela ainda não protegida (`protegendo`), o ERP recebia "conectado" | O callback também trata `protegendo`: redireciona com erro e não sincroniza | suíte cofre-servidor |
| 6 | `getToken`/`getShopeeToken` tinham uma condição diferente da original no modo legado | Comportamento diferente do sistema atual | A regra original (`!expires_at`) foi restaurada. Conta bloqueada continua sem token, porque `obter` devolve nulo | 269 testes (inclui os antigos de token) |
| 7 | `33-reverter` apagava o cofre sem conferir nada | Conta só com marcador perdia a autorização; renovação pendente se perdia | **Trava:** recusa e não remove nada se houver marcador ou pendência. Tudo numa transação | Ciclo Etapa 0: R1, R2, R3 |
| 8 | `32-reverter` reabria a `clientes_saas`, inclusive a senha, sem aviso | Reexposição acidental | Só roda com `set_config('tmp10.confirmo_reabrir_clientes_saas','sim',true)` no próprio script | R6, R7 |
| 9 | O backend tinha DELETE no cofre | Privilégio desnecessário | O privilégio foi retirado; apagar a conta remove a linha do cofre por cascata. Novo item na pós-verificação | 35 (b) |
| 10 | Etapa 1: o comando podia **nascer** em qualquer estado, e o banco só controlava alguns campos | Comando inserido direto como `aprovado`/`executando`, pulando etapas | Gatilhos de **fluxo** (seção 4) | N0–N4, F01–F26 |
| 11 | Etapa 1: os hashes de parâmetros e prévia vinham do backend | O backend podia mandar um hash que não é do conteúdo | O **banco calcula** os dois (sha256 do JSON) | N0, F03 |
| 12 | Etapa 1: o aprovador só precisava ser ativo da empresa | Funcionário sem permissão de aprovar | Exige a permissão `<domínio>.aprovar`, prévia não vencida, sem pausa e PIN cadastrado e não bloqueado | F08, F09, F10 |
| 13 | Testemunha: enviava uma vez e esquecia | Recibo que falhou não era reenviado; queda no meio perdia o recibo; recibo novo "escondia" o antigo | Fila persistente (SQL 44) + integração no backend (seção 5) | R0–R10 |
| 14 | Testemunha: o erro do axios podia carregar o cabeçalho `api-key` | Chave da Brevo em log ou no banco | O erro é reescrito sem a configuração da requisição e limpo de chaves no backend **e** no banco | R1, R8 |
| 15 | O desenho dizia `previa_pronta → concluido` para consultas, mas o banco não permitia | Consulta não terminaria | Permitido **só** para leitura sem aprovação, com permissão, sem pausa e com a ação não desligada | F25, F26 |
| 16 | Documentos e evidências desatualizados (contagens, "testemunha só proposta") | Decisão sobre informação errada | Documentos atualizados; arquivo de evidências antigo substituído por este | — |

Também conferi que **nenhuma proteção anterior foi desfeita**. Os 262 testes anteriores continuam todos lá e passando, e os 38 cenários T01–T38 continuam, adaptados ao fluxo novo.

---

## 3. Etapa 0 — fluxo completo, item por item

| Exigência | Situação | Onde está provado |
|---|---|---|
| Nenhum token real entregue com a conta `pendente`, `protegendo` ou `reconectar` | ✅ Os estados são conferidos **antes** de qualquer token | REVISÃO 2–3, REV3-1a/b/c |
| Nenhuma falha de gravação libera operação | ✅ Falha no cofre → `pendente` (bloqueada); falha ao proteger a tabela → `protegendo` (bloqueada) | REVISÃO 1, VERIF 2, REV3-2a/b |
| Nenhuma instância usa refresh velho enquanto outra guarda renovação pendente | ✅ A marca `pendente` fica no banco; quem não é dono bloqueia sem chamar o marketplace | VERIF 2b/2c/2d |
| Nenhum token real acessível ao ERP em `ml_accounts` | ✅ No modo cofre, troca pelo marcador antes de liberar. O gatilho impede o navegador de gravar credencial. A reconciliação protege linhas esquecidas | REV3-3a/b, E0-6..9, CONS-5 |
| Reconciliação após reinício sem memória local | ✅ **Corrigido nesta revisão** | CONS-5/6/7 |
| Verificação atômica por versão | ✅ `tokens_versao` mantido pelo banco + atualização condicional | E0-1..5, REV3-3a/b |
| Primeira conexão e primeira renovação com várias instâncias | ✅ A linha do cofre nasce por INSERT antes de renovar (só uma instância consegue); trava de 30 s no banco | REV3-4, VERIF 1a/b/c |
| OAuth (ML e Shopee) só conclui após persistência segura | ✅ Inclui agora o caso `protegendo` | VERIF 3, cofre-servidor |
| Rotação e recuperação de chave documentadas e testadas | ✅ Rotação sem perder estado; backup + mesma chave recupera; outra chave não abre | VERIF 4, CONS-1/2; LEIA-ME "Troca da chave" e "Ensaio de restauração" |
| Rollback nunca reexpõe tokens nem deixa proteção pela metade | ✅ com uma ressalva: o `33-reverter` só roda com os tokens já de volta na tabela; tudo ou nada; sem sobras. **Ressalva inevitável:** voltar ao modo legado é, por definição, tokens de novo em `ml_accounts`, como antes da Etapa 0 (protegidos pelo RLS por empresa). O LEIA-ME diz isso | Ciclo R1–R7 |

---

## 4. Etapa 1 — Central de Comandos (camada do BANCO; motor e rotas **não implementados**)

| Exigência | Situação | Cenário |
|---|---|---|
| Nenhum comando nasce `aprovado`/`executando` | ✅ Só `recebido` ou `recusado`, sem campos de aprovação, prévia, início ou fim | N1, N2 |
| Nenhuma ação em nome de outra empresa | ✅ Usuário do comando ativo **da mesma empresa**; conta, item e evento da mesma empresa | N3, N4, T15, T16, F24 |
| Funcionário não passa das permissões | ✅ Validar, concluir e executar exigem permissão (nega por padrão); a permissão é conferida de novo na execução | F02, F15, F26 |
| Origem definida pelo backend | ✅ No banco: só `navegador`/`api`/`sistema` e imutável. ⚠️ Quem **escolhe** a origem é o backend, que ainda não existe | T03, T04 |
| Parâmetros, empresa, usuário, conta e alvo imutáveis | ✅ | T05, T06, T18 |
| Idempotência sob concorrência | ✅ 2 sessões simultâneas → 1 comando; a outra recebe `unique` | ciclo "IDEMPOTÊNCIA" |
| Prévia revalidada antes de executar | ⚠️ **Parcial.** O banco exige prévia **não vencida**, congela a prévia e os itens ao pedir aprovação e recalcula o hash. Recalcular com dados reais do marketplace é tarefa do motor, que ainda não foi implementado | F07, F23 |
| Aprovação vinculada a usuário, empresa, comando e prévia exata | ✅ Prova com o mesmo `previa_hash`; aprovador ativo com `.aprovar`; o aprovador não muda depois | T08–T14, F08, F11 |
| PIN/senha fora de logs, respostas e auditoria | ✅ no banco: só hash `scrypt$`, e PIN em texto puro é recusado (T21). ⚠️ No backend, ainda não implementado | T21 |
| Prova de aprovação inalterável, não apagável e não reutilizável | ✅ Sem UPDATE/DELETE (backend: permissão; dono: gatilho); vale só para a prévia em aprovação | T14, T29, T30 |
| Nenhum pagamento executado | ✅ Risco `financeiro` não executa nem pelo fluxo completo | T20/F21 |
| Pausa geral bloqueia tudo | ✅ Não valida, não aprova, não executa, item não começa, comando novo só como `recusado`; registrar o fim do que já executava é permitido | F10, F12, F13, F18, F19, F26 |
| Simulação sem efeito real | ✅ `simulacao`/`desligado` nunca executam; consulta em simulação conclui da prévia | F14, F22, F25 |
| Ação não habilitada não roda por chamada direta | ✅ Sem config = desligado = não executa nem conclui | F14, F26 |

---

## 5. Testemunha externa — de ponta a ponta

| Exigência | Situação | Teste |
|---|---|---|
| Recibos consistentes | ✅ hash JS = hash do PostgreSQL; numeração sem lacuna | T-EXT-0, R10, alerta de lacuna |
| Fila persistente, reenviando **o mesmo** recibo | ✅ SQL 44; espera crescente | R1 |
| Recibo novo não esconde um anterior não enviado | ✅ O banco não emite enquanto houver envio não aceito | R2 |
| "Aceito pela API" ≠ "recibo confirmado" | ✅ `aceito` na fila; `confirmado` só colando o e-mail **recebido** e com o hash conferido | R5, R9 |
| Detecta evento alterado, removido ou cadeia apagada/refeita | ✅ com o 43 e a conferência com os recibos recebidos | T27–T37, T-EXT-2..6, R10 |
| Alerta para recibo ausente ou divergente | ✅ Situação a cada hora → `alertas`; divergência → 409 + alerta crítico | R6, R9 |
| Recupera após queda do backend | ✅ Reserva vence → outra instância reenvia; a resposta atrasada da instância morta é ignorada; instância nova sem memória reenvia ao subir | R3, R8 |
| Duas instâncias ao mesmo tempo | ✅ Cada envio sai uma vez | R4 |
| Nada de segredo em e-mail, push, log ou resposta | ✅ | R1, R8, R9, teste do servidor |
| **Integrada ao backend** | ✅ `integracaoTestemunha.js` + 4 linhas no `server.js`. Desligada por padrão: com `TESTEMUNHA_HABILITADA=0` o servidor tem as mesmas 55 rotas e 16 rotinas da Etapa 0 (testes da Etapa 0 passam sem mudança) | R7, `testemunha-servidor.test.js` |

O backend **não consegue** gravar direto na fila nem emitir recibo "solto" (R0). A fila só muda pelas funções do banco.

---

## 6. SQL — conferências pedidas

| Exigência | Etapa 0 | Etapa 1 |
|---|---|---|
| Pré-verificação cobre os objetos que serão criados | `30` (access e refresh separados) | `40` (10 itens; "nomes livres" cobre as 11 tabelas: 9 do 41 + 2 do 44) |
| Instalação idempotente (2×) | ✅ 31–34 | ✅ 41 e 44 |
| Pós-verificação confirma tudo | `35`: 12 itens (marcador de access e de refresh conferidos separadamente) | `42`: 23 itens; `45`: 8 itens |
| Rollback remove exatamente o que foi criado | ✅ 0 sobras; o schema de backup fica de propósito | ✅ 0 tabelas, funções e gatilhos; ordem 44 → 41 forçada pelo próprio 41-reverter |
| RLS e privilégios efetivos; `service_role` com o mínimo | cofre: só SELECT/INSERT/UPDATE | eventos, provas e recibos: só SELECT/INSERT; fila e confirmações: só SELECT (escrita por função); sem emissão solta |
| anon/authenticated fora do cofre e das tabelas internas | ✅ | ✅ inclusive EXECUTE das funções |

---

## 7. Comparação dos pacotes (feita do zero agora)

1. `git clone` do GitHub → commit `d15f9c0`, que é o atual.
2. Copiados por cima os **28 arquivos** da lista → `npm ci` → **269/269**.
3. Diferenças do clone em relação ao GitHub, pelo `git status`: **exatamente** os 28 da lista do LEIA-ME.
4. Clone + 28 arquivos comparado com o pacote completo: **idênticos**. A única exceção são `node_modules`/`.git`, que não vão no ZIP.
5. A camada da Etapa 1 sobre isso muda apenas:
   - `server.js` (+4 linhas no fim);
   - `.env.example` (+10 linhas);
   - 2 arquivos novos em `src/comandos/`;
   - 1 teste novo.

   Resultado: **273/273**. Os módulos dentro do backend são idênticos aos do pacote da Etapa 1.

### Lista exata — Etapa 0 (somente-alterados, 28 arquivos)
```
.env.example
LEIA-ME-ETAPA0.md
RELATORIO-TESTES-ETAPA0.txt
docs/sql/30-etapa0-PRE-VERIFICACAO-somente-leitura.sql
docs/sql/31-etapa0-backup.sql
docs/sql/32-clientes-saas-bloquear-reverter.sql
docs/sql/32-clientes-saas-bloquear.sql
docs/sql/33-ml-account-tokens-criar-reverter.sql
docs/sql/33-ml-account-tokens-criar.sql
docs/sql/34-metas-financeiras-isolar-reverter.sql
docs/sql/34-metas-financeiras-isolar.sql
docs/sql/35-etapa0-POS-VERIFICACAO-somente-leitura.sql
docs/sql/testes-etapa0/RESULTADO-ciclo-completo-etapa0.txt
docs/sql/testes-etapa0/cenarios-etapa0.sql
docs/sql/testes-etapa0/conferir-ciclo-etapa0.py
docs/sql/testes-etapa0/esquema-simulado.sql
docs/sql/testes-etapa0/rodar-ciclo-completo.sh
server.js
src/seguranca/cofreTokens.js
src/seguranca/paginaCofre.js
test/cofre-bloqueado.test.js
test/cofre-servidor.test.js
test/cofre.test.js
test/conta.test.js
test/estoque-integracao.test.js
test/etapa0.test.js
test/helpers.js
test/integracao-v4-04.test.js
```
### Camada da Etapa 1 no backend (`camada-backend/`, para depois — só com autorização)
```
.env.example                          (Etapa 0 + bloco TESTEMUNHA_*)
server.js                             (Etapa 0 + 4 linhas)
src/comandos/testemunha.js
src/comandos/integracaoTestemunha.js
test/testemunha-servidor.test.js
```

---

## 8. Scripts pedidos (onde estão)

| Item | Etapa 0 (`docs/sql/`) | Etapa 1 (`sql/`) |
|---|---|---|
| Pré-verificação | `30-…PRE-VERIFICACAO-somente-leitura.sql` | `40-…PRE-VERIFICACAO-somente-leitura.sql` |
| Pós-verificação | `35-…POS-VERIFICACAO-somente-leitura.sql` | `42-…POS-VERIFICACAO…` + `45-…testemunha-POS-VERIFICACAO…` |
| Rollback | `32/33/34-…-reverter.sql` (ordem 34 → 33 → 32, com travas) | `44-…-reverter.sql` e **depois** `41-…-reverter.sql` |
| Verificação da auditoria | — | `43-…VERIFICAR-AUDITORIA-somente-leitura.sql` |
| Reproduzir os testes | `testes-etapa0/rodar-ciclo-completo.sh` + `conferir-ciclo-etapa0.py` | `testes/rodar-ciclo-completo-etapa1.sh` + `conferir-esperados.py`; `codigo/`: `npm ci && npm test` |

---

## 9. Backup e restauração

**Etapa 0:** procedimento completo no `LEIA-ME-ETAPA0.md`, em "Fase 1" e "Ensaio de restauração":
- backup diário do Supabase conferido;
- `31` copia as contas sem a senha;
- tokens voltam pela página do cofre;
- impressão da chave anotada.

Nenhum script apaga backup.

**Etapa 1:**
- Antes do `41`: confira e anote a data do backup diário do Supabase. As tabelas novas nascem vazias, então não há dado para copiar.
- Depois que a Central estiver em uso, faça uma cópia antes de qualquer reversão. No SQL Editor, rode `create table tmp10_backup.comandos_eventos_<data> as select * from public.comandos_eventos;`, e o mesmo para `comandos`, `comandos_itens`, `comandos_aprovacoes`, `comandos_recibos`, `comandos_recibos_envios` e `comandos_recibos_confirmacoes`.
- Os reverters **apagam o histórico**: use-os só se a Central nunca foi usada de verdade, ou depois dessa cópia.
- Os e-mails de recibo guardados pelo Tarcisio são a cópia externa da auditoria: não apague.

---

## 10. Implantação em fases (resumo; detalhes no `PLANO-IMPLANTACAO-E-ROLLBACK.md`)

1. **Etapa 0, fases 1–8**, como no LEIA-ME. Cada fase só começa com a anterior OK e com a sua autorização.
2. **Etapa 1 — SQL:** `40` → `41` → `44` → `42` → `45` → `43`, só depois da Etapa 0 concluída e **com o desenho aprovado**.
3. **Etapa 1 — camada da testemunha no backend** com `TESTEMUNHA_HABILITADA=0`. Confira no log "desligada" e as mesmas rotas.
4. **Testemunha ligada**, com Brevo configurada: 3 dias de recibos recebidos e confirmados.
5. **Motor e rotas da Central**: ainda serão implementados e revisados, com os testes do `PLANO-DE-TESTES-ETAPA1.md`.

---

## 11. O que NÃO foi provado (testado só com simulação, ou não testado)

- **Supabase real:**
  - comportamento do SQL Editor (transações, dono das funções `SECURITY DEFINER`, privilégios padrão do `service_role` no Supabase);
  - RLS com JWT real;
  - formato de data do PostgREST na comparação `atualizado_em` do recifrar.

  Os scripts foram testados só no PostgreSQL 16 local, com esquema simulado. **Por isso, a pré-verificação deve ser rodada primeiro no Supabase.**
- **Railway com várias instâncias reais:** a concorrência foi testada com processos simulados e com sessões PostgreSQL reais, não com réplicas do Railway.
- **APIs reais:**
  - Mercado Livre e Shopee: OAuth, refresh, `invalid_grant` e falhas de rede reais;
  - Brevo (e-mail real);
  - Web Push real.

  Todas são simuladas nos testes.
- **ERP real** (`sistema.tmp10.com.br`): só a leitura do código compilado mostrou que ele não grava token. O gatilho de guarda não foi testado contra telas reais.
- **Restauração do backup do Supabase:** não ensaiada. É a Fase 8 do LEIA-ME, a ser feita por você.
- **Etapa 1 — backend da Central:** motor, rotas `/api/comandos`, conferência do PIN/senha, página e revalidação da prévia no marketplace **não existem ainda**. Portanto não foram testados.
  - A origem "escolhida pelo backend" depende desse código.
  - "PIN fora dos logs" só está garantido no banco.
- **Banco indisponível / cofre indisponível / falha de rede:** testados por injeção de falhas no banco simulado (`registro.falhas`) e, na testemunha, com PostgreSQL real e canais que falham. Não foram testados derrubando um Supabase real.

## 12. Riscos que continuam (conhecidos e aceitos até decisão sua)

1. **O dono do banco** pode desligar gatilhos e reescrever a auditoria. A testemunha detecta isso até o último recibo enviado. A janela é de até 1 dia (pode passar a ser de hora em hora).
2. **Chave `TOKENS_CHAVE` perdida** = reconectar todas as contas. A cópia no gerenciador de senhas é obrigatória.
3. **Reinício do backend com token renovado ainda não gravado** = conta em `reconectar` (alerta em até 5 min). É raro, porque exige o cofre falhar e o processo cair juntos.
4. **Voltar ao modo legado** devolve os tokens a `ml_accounts`, como antes da Etapa 0.
5. **Senha de 8 caracteres** em `clientes_saas`, que ficou exposta: considere-a comprometida e troque.
6. **ERP:** continua com `select('*')` em `ml_accounts` (só vê o marcador no modo cofre). A correção definitiva precisa do código-fonte do ERP.
7. **Reenvio duplicado da testemunha:** se o processo cair **depois** de a Brevo aceitar e **antes** de gravar o resultado, o mesmo recibo chega 2 vezes. Não é perigoso: é o mesmo recibo, com o mesmo hash.
8. **Cópias antigas de tokens:** `ml_accounts_backup_20261212` e `tmp10_backup.ml_accounts_etapa0` continuam até você decidir o descarte.

---

## 13. Conferência final dos arquivos (12/12/2026, 07:00) — correções e congelamento

O ChatGPT conferiu os 4 arquivos. Os 28 arquivos do pacote somente-alterados correspondem ao pacote completo. Ele apontou **3 inconsistências**, só em scripts de verificação. Corrigi somente isso: o backend e o desenho da Central não foram alterados.

| # | Arquivo | Inconsistência | Correção | Prova (teste negativo + positivo) |
|---|---|---|---|---|
| 1 | `sql/40` (Etapa 1) | "Nomes livres" listava 8 tabelas; faltavam `comandos_recibos` (41), `comandos_recibos_envios` e `comandos_recibos_confirmacoes` (44) | 2 itens, na ordem dos scripts: as **9** tabelas do 41 e as **2** do 44. São as 11 que os scripts criam, conferidas contra os `create table` | Com `comandos`, `comandos_recibos` ou `aprovacao_pins` já existentes, o item do 41 dá `f`. Com cada tabela do 44 existente, o item do 44 dá `f`. Banco limpo: 10 de 10 `t` |
| 2 | `docs/sql/30` (Etapa 0) | Credencial real conferida só pelo `access_token` | Colunas separadas: access real, refresh real, **alguma credencial real**, marcador de access, marcador de refresh | Conta com access marcado e **só o refresh real** → `refresh_real = t`, `alguma_credencial_real = t` |
| 3 | `docs/sql/35` (Etapa 0) | Marcador × cofre conferido só pelo access | 2 itens: todo marcador de ACCESS tem `access_token_cifrado` e todo marcador de REFRESH tem `refresh_token_cifrado`. A lista por conta também mostra os dois separados. Total: **12 itens** | Cofre sem linhas → os 2 dão `f`. Cofre só com access cifrado → ACCESS `t` e REFRESH `f`. Completo → 12 de 12 `t` |

**Mesmo defeito em outro lugar, corrigido junto e declarado aqui:** o item "nenhum token real em ml_accounts" do `sql/40` também olhava só o access. Agora olha access e refresh; o teste negativo com refresh sozinho dá `f`.

**Testes rerodados:**
- ciclo completo da Etapa 0: **21 de 21** conferências, com os reverters 32/33/34, as travas e 0 sobras;
- ciclo completo da Etapa 1: 62 cenários + 7 conferências gerais, 0 divergentes, com o 44-reverter, o 41-reverter e 0 sobras;
- testemunha: 19 de 19;
- backend: 269 de 269 e 273 de 273 (regressão: o backend não mudou).

**Arquivos que mudaram em relação ao pacote anterior:**
- Etapa 0:
  - `docs/sql/30`, `docs/sql/35`;
  - `docs/sql/testes-etapa0/rodar-ciclo-completo.sh`, `conferir-ciclo-etapa0.py`, `RESULTADO-ciclo-completo-etapa0.txt`;
  - `LEIA-ME-ETAPA0.md` (contagens e nomes dos itens);
  - `RELATORIO-TESTES-ETAPA0.txt` (regerado, mesmo resultado).
- Etapa 1:
  - `sql/40`;
  - `sql/testes/rodar-ciclo-completo-etapa1.sh`, `conferir-esperados.py`, `RESULTADO-ciclo-completo-etapa1.txt`;
  - `PLANO-IMPLANTACAO-E-ROLLBACK.md`, `PLANO-DE-TESTES-ETAPA1.md`, este relatório;
  - relatórios de teste regerados.

A lista exata, com o motivo de cada um, está em `COMPARACAO-COM-PACOTE-ANTERIOR.txt`.

**Não foi encontrado outro defeito comprovado. Esta versão fica CONGELADA.** O próximo passo é o plano controlado de implantação, só com autorização expressa do Tarcisio.
