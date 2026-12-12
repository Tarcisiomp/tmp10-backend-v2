# TMP10 — Etapa 0.10 — Variáveis de ambiente (Railway) — SEM valores secretos

Nenhuma variável foi alterada nesta etapa. A tabela diz **quando** cada uma será mexida, sempre por você.

| Variável | Hoje | Fase D (piloto) | Fases seguintes | Secreta? | Observações |
|---|---|---|---|---|---|
| `TOKENS_MODO` | ausente (= `legado`) | `duplo` | `duplo` até todas migradas | Não | `cofre` **não** faz parte desta etapa. Valor inválido = falha fechada (bloqueia operações com token) |
| `TOKENS_CHAVE` | ausente | 64 caracteres hexadecimais criados por você | a mesma | **Sim** | Criar no seu computador: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Guardar cópia num gerenciador de senhas. Nunca em chat, arquivo ou GitHub |
| `TOKENS_CONTAS_COFRE` (**nova**) | ausente | id da conta TARCISIOMORAISPEREIRA | ids acrescentados um por vez, separados por vírgula | Não (são ids de linha) | Vazia = nenhuma conta usa o cofre no duplo. `todas` é recusado pela pré-verificação da migração. No modo `cofre`, lista parcial = falha fechada |
| `TOKENS_CHAVE_ANTERIOR` | ausente | ausente | só numa troca de chave | **Sim** | Não usar nesta etapa |
| `RAILWAY_REPLICA_ID` | definida pelo Railway | — | — | Não | Identifica a instância nas travas e na auditoria (não mexer) |
| `ADMIN_API_TOKEN` | já existe | — | — | **Sim** | Usado no cabeçalho `X-Admin-Token` das rotas de migração. Digitado só por você |

Variáveis já existentes que **não** mudam: `SUPABASE_SERVICE_KEY`, `ML_CLIENT_SECRET`, `ML_CLIENT_ID`, `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`, `SHOPEE_HOST`, `VAPID_*`, `ADMIN_ROUTES_MODE`, `OAUTH_STATE_SECRET`, `COMANDOS_*`, `TESTEMUNHA_*` (Central e Testemunha continuam desligadas).

O `.env.example` foi atualizado só com os **nomes** `TOKENS_MODO`, `TOKENS_CHAVE`, `TOKENS_CHAVE_ANTERIOR` e `TOKENS_CONTAS_COFRE`, sem valores secretos.

## Como o backend interpreta (resumo)

| `TOKENS_MODO` | `TOKENS_CONTAS_COFRE` | Resultado |
|---|---|---|
| `legado` / ausente | qualquer | Igual a hoje. Cofre não é lido nem gravado. Rotas de migração recusam (V01) |
| `duplo` | vazia | Igual ao legado para todas as contas (nenhuma toca o cofre) |
| `duplo` | `id1` | Só a conta `id1` grava também no cofre. Só lê do cofre depois de `migrada` |
| `duplo` | texto inválido | **Falha fechada** (log CRÍTICO). Volte para `legado` e corrija |
| `cofre` | vazia ou `todas` | Comportamento da Etapa 0 (todas no cofre). **Não usar nesta etapa** |
| `cofre` | lista parcial | **Falha fechada.** Proteção contra migrar contas sem autorização |
