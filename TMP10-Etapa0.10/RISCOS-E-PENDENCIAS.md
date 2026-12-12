# TMP10 — Etapa 0.10 — Riscos e pendências

## A. Pendências que impedem a migração real (dependem de você)

| # | Pendência | Por que bloqueia |
|---|---|---|
| P1 | **Primeira consulta do SQL 35** (`item`/`ok`) ainda não conferida | A Etapa 0 só fecha com ela. Sem isso, a Fase B não começa |
| P2 | **Confirmação do SQL 34** (metas_financeiras) | Idem. O item I03 do SQL 37 também mostra |
| P3 | Executar SQL 37 → 38 → 39 no Supabase | As tabelas de controle não existem em produção. Sem elas, a pré-verificação reprova (V05) |
| P4 | Publicar o código da 0.10 (você) | Nada foi publicado. O teste de servidor no modo legado prova que publicar sem mudar variável não muda nada |
| P5 | Criar `TOKENS_CHAVE` e ligar `duplo` + `TOKENS_CONTAS_COFRE` só com a piloto | Ação sua no Railway (Fase D) |

## B. Riscos tratados nesta etapa (o que foi encontrado e como ficou)

| # | Risco encontrado no código da Etapa 0 | Tratamento na 0.10 | Prova |
|---|---|---|---|
| T1 | **Migração automática sem autorização:** com `TOKENS_MODO=duplo`, a 1ª renovação de **qualquer** conta criava a linha dela no cofre. As 4 contas da TMP10 entrariam em poucas horas | `TOKENS_CONTAS_COFRE`: conta fora da lista funciona como no legado (lê, grava e renova só na tabela) | Teste "ACHADO" (mostra o problema antigo) + "ESCOPO VAZIO" + D9 |
| T2 | **Gravar já era migrar:** no duplo, existir linha no cofre bastava para o backend passar a ler dela, sem conferência | O backend só lê do cofre com situação `migrada`, gravada depois da integridade e da leitura oficial | D1, D7, D7b, rota antiga (servidor) |
| T3 | **Migração em lote:** a rota antiga `POST /tokens/migrar` sem `conta_id` copiava todas as contas de todas as empresas | A rota antiga respeita o escopo e não marca nada como migrado. A rota nova é só uma conta, com id + empresa + apelido | Teste de servidor "rota antiga" |
| T4 | **Linha velha do cofre usada depois de uma volta** (cofre parado enquanto a tabela renovava) | Nada lê do cofre sem `migrada`. A remigração compara e realinha (`atualizada`) | REMIGRAÇÃO, R8 |
| T5 | **Cofre recusa gravação depois da migração** → cofre fica velho | A conta volta sozinha para a tabela (`gravacao_apos_migracao`) | D9b |
| T6 | **Tabela recusa gravação** → tabela velha | A conta migrada continua no cofre (correto). A reversão traz o cofre para a tabela antes | RECUPERAÇÃO |
| T6b | **Reversão copiando credencial velha:** se o cofre e a tabela divergem, qual é o mais novo? | A validade maior decide. Se as validades forem iguais ou ausentes, a reversão recusa sem alterar nada | R1, REVERSÃO AMBÍGUA, RECUPERAÇÃO |
| T7 | Duas migrações ao mesmo tempo (mesmo processo ou duas instâncias) | Promessa única por conta + trava no banco com validade de 2 min + retomada depois de reinício | D6, D6b, D6e |
| T8 | Mistura de empresas | id + empresa_id + apelido obrigatórios; gatilho no banco recusa empresa diferente da dona; pacote cifrado preso ao id da conta (AAD); verificação de usuário/loja duplicado | D8, D6c, T3.4/T3.6 (SQL) |
| T9 | Token em auditoria ou log | Auditoria só com sim/não; `limpar()` remove qualquer valor de token; SQL 39 compara dentro do banco (M11/M12) | D1 (varredura), AUDITORIA, T4 (SQL) |
| T10 | Auditoria apagada ou alterada | Backend sem UPDATE/DELETE; gatilho de somente-inclusão | T3.10–T3.12 (SQL) |

## C. Riscos residuais (não eliminados; mitigados)

| # | Risco | Probabilidade | Impacto | Mitigação |
|---|---|---|---|---|
| R1 | **O cofre recusa o token novo de uma conta já migrada E, no mesmo instante, a gravação da situação "falhou" também falha** (banco fora), com **mais de uma instância** no Railway | Muito baixa (exige as duas falhas juntas e mais de uma instância) | A instância que renovou já lê da tabela (guarda isso na memória). As **outras** continuam lendo o cofre velho até a situação ser corrigida. O access velho costuma valer até vencer; na renovação seguinte, o ML recusa o refresh velho e a conta pede reconexão (alerta 🔐). **Só aquela conta**; o token novo está na tabela | Com **uma instância só** (provável configuração atual), o risco não existe. Se houver o alerta: rodar a reversão da conta. Ela compara as validades e **não** copia o cofre velho por cima da tabela nova (teste R1). Ou reconectar. Observar 24 h por conta |
| R2 | **Conta no escopo, ainda não migrada, e a tabela recusa a gravação** do token novo | Muito baixa | Igual ao legado de hoje (a tabela fica velha). Na 0.10, o cofre guarda o token novo | O log CRÍTICO aponta. Pela ordem do plano, cada conta entra no escopo e é migrada no mesmo dia |
| R3 | Renovações seguidas durante a migração (3 tentativas) | Baixa | Migração devolve `falhou`/`concorrencia`; conta continua na tabela | Rodar de novo minutos depois |
| R4 | Railway com mais de uma instância: cache de 20 s da situação `migrada` | Esperado | Por até 20 s, uma instância lê da tabela e outra do cofre. No duplo os dois são iguais | Nenhuma ação necessária |
| R5 | `TOKENS_CHAVE` perdida | Baixa | No duplo, nenhuma (a tabela é a reserva). No modo cofre (etapa futura) seria grave | Cópia em gerenciador de senhas **antes** da Fase D. Procedimento R8 |
| R6 | Execução manual errada de SQL (ex.: reverter 33 com contas migradas) | Baixa | Perda do cofre. No duplo, as tabelas continuam com os tokens | Travas nos SQLs de reversão. O 38-reverter recusa com conta `migrada` |
| R7 | Os testes não usam o Mercado Livre/Shopee reais | — | Comportamento real das APIs não exercitado | Por regra, nenhuma chamada real. O piloto com observação de 24 h é a prova em produção |

## D. Limitações desta entrega (honestidade sobre o que NÃO foi provado)

1. **Node 20:** a suíte rodou em **Node 22.23.5**. O Railway usa Node 20 (`nixpacks.toml`).
   - O código novo só usa recursos que já existem no Node 20 (crypto AES-256-GCM, base64url, Express). As etapas anteriores rodaram em Node 20.
   - Baixar o Node 20 aqui foi **bloqueado** pelo modo automático do ambiente.
   - Sugestão: no seu computador, com Node 20, rodar `npm ci && npm test` antes de publicar.
2. **SQLs testados em PostgreSQL 16 local** com esquema simulado no formato do Supabase, nunca no Supabase real. O comportamento de permissões do Supabase (privilégios padrão) foi imitado. A prova final é o SQL 39 em produção.
3. **O banco simulado dos testes Node** (helpers) não reproduz os gatilhos do PostgreSQL. A proteção de empresa no banco foi testada à parte, no ciclo SQL (T3.4/T3.6).
4. Os resultados que dependem de produção (P1–P3) **não** foram vistos por mim.

## E. Critério de aprovação da etapa (seu critério) — situação

| Critério | Situação |
|---|---|
| Sem risco de perda de tokens | Atendido na preparação: no duplo, a tabela sempre recebe o token novo; nada apaga; falha = volta para a tabela (D2, D3, D7, D9b, R8). Residuais R1/R2 de probabilidade muito baixa e **sem perda silenciosa** (alerta + reconexão) |
| Sem duplicidade | Atendido: trava por conta, idempotência, unicidade no banco e verificação de usuário/loja (D6–D6e) |
| Sem mistura de empresas | Atendido: id + empresa + apelido, gatilho no banco, AAD por conta (D8, T3.4/T3.6) |
| Sem interrupção das conexões | Atendido nos testes: contas fora do escopo idênticas ao legado; OAuth e renovação preservados (D9, testes de servidor) |
| **Etapa pronta para executar?** | **Preparação técnica pronta. Execução bloqueada até P1–P5.** |
