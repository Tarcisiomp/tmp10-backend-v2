# TMP10 — Etapa 0.10 — Procedimento de recuperação em caso de falha

**Por que a recuperação é simples nesta etapa:** no modo duplo, toda gravação de token (renovação ou reconexão) vai também para `ml_accounts`. A tabela é sempre uma reserva atualizada. A única exceção é o caso R4, e ele tem tratamento automático na reversão. Nenhum passo abaixo apaga dados: o backend nem tem permissão de DELETE no cofre nem no controle.

Antes de qualquer ação, rode as conferências somente leitura e guarde as respostas:
- `GET /api/seguranca/tokens/migracao/conta/ID/historico`;
- `GET /api/seguranca/tokens/status`;
- SQL 39.

Nenhuma delas mostra token.

| Caso | O que você vê | O que acontece com a conta | O que fazer |
|---|---|---|---|
| **R0** — algo estranho logo depois de ligar o duplo (Fase D) | Log com `[COFRE] CRÍTICO` ou `BLOQUEADO` | Com `BLOQUEADO` (chave ou lista inválida), as operações com token param em **todas** as contas (falha fechada) | Railway: `TOKENS_MODO=legado` e deploy. Volta exatamente ao comportamento de hoje. Depois corrija a variável apontada no log |
| **R1** — migração devolveu `falhou` | Resposta com `etapa` e `motivo`; `conta_continua_lendo_da_tabela: true` | Continua lendo da tabela. Nada se perdeu | Veja a etapa. `gravacao`/`criptografia`/`auditoria`: problema de banco ou chave → corrigir e rodar de novo. `integridade`/`leitura_oficial`: **não repetir**; envie o histórico para análise. Repetir é seguro (idempotente) |
| **R2** — migração devolveu `recusada` | Lista `reprovadas` (V01…V16) | Nada foi gravado | Corrigir o item reprovado. V07/V08 = empresa ou apelido errados: confira, **não force** |
| **R3** — pós-verificação reprovada depois de migrada | `ok: false` em P05 ou P06 | Pode estar lendo do cofre | `POST .../conta/ID/reverter` com `{"confirmar":true,"empresa_id":...,"apelido":...,"motivo":"pós-verificação reprovada"}`. A conta volta para a tabela na hora |
| **R4** — a **tabela** recusou um token novo (cofre mais novo) | Log `modo duplo: cofre gravado, tabela não`; P05 falso (cofre ≠ tabela) | A conta migrada continua no cofre, que tem o token certo | Se quiser voltar: a rota **reverter** detecta o caso pela **validade** (a credencial mais nova tem a validade maior). Ela traz o token do cofre para a tabela (comparação atômica) e só então reverte (`tabela_restaurada_do_cofre: true`). Se a restauração falhar, ou se não der para saber qual é o mais novo (validades iguais), a reversão é **recusada sem alterar nada** e a conta continua como está |
| **R5** — o **cofre** recusou um token novo depois da migração | Log `CRÍTICO … VOLTOU a ler da tabela`; situação `falhou`, etapa `gravacao_apos_migracao` | Volta sozinha para a tabela, que recebeu o token novo | Nada urgente. Depois de corrigir o banco, rode a migração de novo (ela realinha o cofre: `acao_no_cofre: "atualizada"`) |
| **R5b** — o cofre recusou o token novo **e** a gravação da volta também falhou (banco fora), com mais de uma instância | Situação continua `migrada`, mas a tabela tem a validade maior | A instância que renovou já lê da tabela. As outras podem ler o cofre velho até a correção | Rodar **reverter**. Pela validade, ela vê que a tabela é a mais nova e **não** copia o cofre velho por cima (`tabela_restaurada_do_cofre: false`). Se houver alerta 🔐, reconectar |
| **R6** — backend reiniciou no meio da migração | Situação presa em `em_andamento`; SQL 39 item M10 falso depois de 2 min | Continua na tabela (não é `migrada`) | Esperar 2 minutos (a trava vence) e rodar a migração de novo. Ela retoma. Se reiniciou depois de marcar `migrada`, a integridade já tinha sido conferida: rode a pós-verificação |
| **R7** — alerta 🔐 "Reconecte a conta" / estado `reconectar` | Alerta no ERP; status com `precisam_reconectar > 0` | Operações daquela conta pausadas (o marketplace recusou a autorização) | ERP → Contas → **Conectar** (OAuth). No duplo, a nova autorização vai para a tabela e, se a conta estiver no escopo, também para o cofre |
| **R8** — perdeu a `TOKENS_CHAVE` | `cofre_decifra: false` no status | No duplo, **nada se perde**: as tabelas têm os tokens | 1) Reverter as contas migradas (a reversão aceita cofre ilegível quando a tabela está íntegra) **ou** `TOKENS_MODO=legado`. 2) Nova chave. 3) Migrar de novo. As linhas antigas são realinhadas com a chave nova |
| **R9** — voltar TUDO para antes da 0.10 | — | — | 1) `reverter` em cada conta migrada. 2) `TOKENS_CONTAS_COFRE` vazia e `TOKENS_MODO=legado`, deploy. 3) Opcional: `38-...-reverter.sql`, que exige confirmação e recusa se ainda houver conta `migrada`. As linhas do cofre ficam lá, sem uso; no legado o cofre não é lido |

## Ordem segura para voltar tudo (R9)
1. Para cada conta `migrada`:
   - `POST .../conta/ID/reverter`;
   - confira `conta_le_da_tabela: true`.
2. SQL 39, consulta 2: nenhuma conta `migrada`.
3. Railway: `TOKENS_MODO=legado` e deploy. A `TOKENS_CHAVE` pode ficar; é ignorada no legado.
4. Log: `modo: legado`. Webhooks normais.

**Atalho de emergência:** pular o passo 1 e ir direto ao `legado` também é seguro, porque no modo duplo a tabela recebe todo token novo. A única exceção é o caso R4. Por isso a ordem recomendada é reverter antes.

## O que NUNCA fazer
- Apagar linhas de `ml_account_tokens`, `ml_token_migracoes` ou `ml_token_migracao_eventos` à mão.
- Copiar token da tabela para o cofre à mão (ou o contrário).
- Ligar `TOKENS_MODO=cofre` nesta etapa.
- Rodar a reversão do SQL 33 com qualquer conta `migrada`.
- Colar token, chave ou X-Admin-Token em chat (Claude ou ChatGPT).
