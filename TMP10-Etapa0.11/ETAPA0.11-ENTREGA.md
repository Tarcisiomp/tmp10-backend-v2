# TMP10 — Etapa 0.11 — Fechamento das pendências de segurança (pacote para revisão) — Revisão 4.2

> **Revisão 1:** 46, 47 e 47-reverter corrigidos para permissões **por coluna**, inclusive as concedidas por outro papel.
> **Revisão 2:**
> - o 47 e o reverter passaram de CASCADE para **RESTRICT**, abortando antes de qualquer mudança se `anon`/`authenticated` tiverem repassado permissões a terceiros;
> - a reversão exige e confere o **concedente original**, sem plano B;
> - o 46 ganhou o item **X02**.
>
> **Revisão 3:** o X02 foi separado em **X02a** (objetos do 47: bloqueia) e **X02b** (resto de `public`: informativo), com a nova **consulta 7**. A checagem do 47 nas funções ficou restrita às `p13_*` de gatilho.
>
> **Revisão 4 (READ ONLY do 46):** o próprio **46** e o **46b** agora começam com `set transaction read only;`. O 46 virou **um único SELECT**: o checklist e os detalhes (antigas consultas 2 a 7, agora seções D2–D7) saem **numa só tabela**, porque o SQL Editor do Supabase só mostra o último resultado. O 47 e o reverter **não foram alterados**.
>
> **Revisão 4.2 (SQL 46 para o SQL Editor):** o 46 virou **um único SELECT** (sem o `set transaction`), sem comentários de linha `--`, sem `;` dentro de textos, sem barra invertida e com `LIMIT` explícito. Funciona mesmo colado **sem quebras de linha**, que é a causa provável do `syntax error at end of input` / `Success. No rows returned`. Mesmas regras e mesmas 84 linhas da R4.1. Detalhes em **RELATORIO-R4.2-SQL46.md**. O 46b (já aprovado), o 47 e o reverter não mudaram.
>
> **Restrição registrada:** `fin_ajustar_saldo` é usada pelo ERP no navegador (Fluxo de Caixa). O 47 **não** mexe nela, e o EXECUTE de `authenticated` (e de `anon`, enquanto houver login antigo) **não** deve ser revogado. Ver pendências 14 e 15.
>
> **Revisão 4.1:** a seção D3 do 46 não mostra mais o código das funções; só nome, tipo de segurança, `search_path`, tipo de retorno e quem executa.
>
> Ciclo de testes: **273/273**. Ver RELATORIO-SEGURANCA.md.
>
> **Situação:** pacote pronto para nova revisão. **Não aprovado para execução em produção**: falta o diagnóstico real (46/46b) e a sua autorização.

**Base:** GitHub `main` = **b548a93**. **Trabalho só local:**
- nada executado no Supabase;
- nada publicado;
- nenhuma variável, token, conta ou conexão alterada;
- `TOKENS_MODO=legado`, `COMANDOS_HABILITADO=0` e `TESTEMUNHA_HABILITADA=0` mantidos.

## 1. Diagnóstico final (resumo; detalhe em RELATORIO-SEGURANCA.md)

| Área | Situação |
|---|---|
| Etapa 0 | SQL 31–34 aplicados com evidência (SQL 36 22/22; o diagnóstico de metas confirma o 34). **Falta a 1ª consulta do SQL 35**, que agora está dentro do 46 (seção E0) |
| Etapa 0.10 | Publicada e idêntica ao pacote testado (20/21). O `.env.example` não subiu e vai neste pacote. Fases C–F não iniciadas |
| `metas_financeiras` | MÉDIO (vendedor externo) + 2 BAIXOS → **corrigidos no 47** |
| `users` | **CRÍTICO condicional:** o login antigo do ERP lê senhas em texto puro com a chave pública. **CRÍTICO condicional:** o navegador pode alterar o próprio cadastro. **ALTO condicional:** colegas leem `password`. O 47 fecha os dois últimos sempre e o primeiro assim que não houver usuário no login antigo |
| `empresas` | **ALTO condicional:** o navegador pode alterar status/plano/trial → o 47 limita às 13 colunas que o ERP usa |
| Funções `tmp10_seg` | Definição real **a conferir** (46 F01–F06 + teste de comportamento no 46b). Não reescritas às cegas |
| P13 | BAIXO → EXECUTE retirado no 47; gatilhos continuam funcionando |
| 50 tabelas / políticas | **A conferir** com o 46 (R01–R04, detalhe D2) |
| Agendamentos | Sem `pg_cron`. O 46 verifica `pg_net`/`http`, Database Webhooks, gatilhos HTTP e event triggers. Nenhuma das 21 rotinas do backend toca `metas` |
| Cofre | ALTO conhecido: o navegador logado ainda lê tokens de `ml_accounts`. Fecha no modo cofre (plano 0.10) |

## 2. Correções preparadas
Só no banco, em **um arquivo**: `47-seguranca-correcoes.sql`. É uma transação única e funciona assim:
- guarda uma foto exata antes de mexer (tabela, coluna, grant option e concedente);
- retira cada permissão de tabela **e de coluna**, inclusive as concedidas por outro papel, **sem CASCADE** (aborta antes se houver concessão repassada a terceiros);
- **confere o acesso efetivo** no fim e **aborta tudo** se sobrar qualquer acesso proibido;
- pode rodar de novo sem efeito;
- tem reversão conferida como idêntica à foto, **inclusive o concedente**, e aborta se não conseguir restaurar como o concedente original.
- **A** — metas: só leitura da própria empresa, sem vendedor externo; `empresa_id` NOT NULL, se não houver linha sem empresa.
- **B** — `p13_*`: sem EXECUTE pelo navegador.
- **C** — users:
  - navegador sem escrita;
  - logado sem ler `password`;
  - chave pública perde a leitura de `users`/`empresas` **só** com 0 usuários no login antigo.
- **D** — empresas: o navegador altera só as 13 colunas do ERP; sem INSERT/DELETE.

Nenhuma mudança de código foi necessária. O porquê está em RELATORIO-ALTERACOES.md.

## 3. Arquivos
Ver RELATORIO-ALTERACOES.md: 4 SQL, 3 de teste, 5 documentos e o `.env.example`.

## 4. SQLs
| Ordem | Arquivo | Grava? |
|---|---|---|
| 1 | `46-seguranca-AUDITORIA-GERAL-somente-leitura.sql` | Não |
| 2 | `46b-seguranca-CONFERIR-FUNCAO-EMPRESA-somente-leitura.sql` | Não (termina em "erro" de propósito) |
| 3 | `47-seguranca-correcoes.sql` | Sim: permissões e política. **Só com autorização** |
| — | `47-seguranca-correcoes-reverter.sql` | Sim: desfaz o 47 exatamente |

## 5. Testes (detalhe em RELATORIO-TESTES-ETAPA0.11.txt)
| Bateria | Resultado |
|---|---|
| Backend (`npm test`, Node 22) | **346/346** |
| **Novo:** ciclo 46/46b/47/47-reverter em PostgreSQL 16 local (RLS, isolamento, permissões de tabela **e de coluna**, concedente diferente, ERP, backend, P13, migração/reversão exata, idempotência, travas, READ ONLY imposto pelo próprio 46/46b no modo de execução do Supabase) | **273/273** |
| Etapa 0 (SQL 30–35) | ok, sem erro |
| Conferência do SQL 33 | 0 falhas |
| Etapa 0.10 (37–39) | 54/54 |
| Etapa 1: SQL / JS com PostgreSQL real | ok / 34/34 |
| **Node 20** | **Não executado:** bloqueado pelo modo automático |
| Qualquer coisa no Supabase real | **Não executado** (pendência 1) |

## 6. Riscos residuais
| Risco | Classe | Por que continua | Mitigação |
|---|---|---|---|
| Senhas do login antigo legíveis pela chave pública, se existirem usuários antigos | CRÍTICO condicional | O ERP do login antigo depende disso; mudar exige o frontend | Migrar os usuários antigos (fluxo existente) e rodar o 47 de novo |
| Senhas antigas legíveis guardadas para usuários migrados | MÉDIO | Apagar é mudança de dados e desliga o "desfazer migração" | Passo 0.7 com sua autorização. Depois do 47, só o backend lê |
| Tokens legíveis pelo navegador logado | ALTO | `select('*')` do ERP | Modo cofre + limpar legado (0.10) |
| Funções e políticas reais não vistas | — | Sem acesso ao banco | 46/46b |
| Testes em banco simulado, não no Supabase | — | Regra da fase | O 46 depois do 47 é a prova em produção |

## 7. Pendências que exigem sua autorização
Ver PENDENCIAS-E-AUTORIZACOES.md (9 itens, com a ordem recomendada).

## 8. Instruções para a futura publicação em lote (quando você autorizar)
1. **GitHub** (`tmp10-backend-v2`, branch `main`) → Add file → Upload files → arraste o **conteúdo** do `TMP10-Etapa0.11-somente-alterados.zip` (pastas `docs` e `TMP10-Etapa0.11`). Envie o `.env.example` **separado**: arquivos com ponto costumam não ir no arrastar.
   - Commit: `Etapa 0.11: auditoria e correções de permissões (SQL 46/46b/47) — sem mudança de código`.
   - O Railway fará um deploy sem mudança de comportamento, porque nenhum `.js` mudou. Conferir no log: `modo: legado` e a Central/Testemunha desligadas.
2. **Supabase** (só com sua autorização, um arquivo por vez):
   - 46 → 46b → me enviar → (decisão) → migrar os usuários do login antigo → **47** → 46 de novo → me enviar.
3. **Teste do ERP logo depois do 47** (5 minutos):
   - entrar com e-mail;
   - entrar com usuário (login técnico);
   - tela Usuários (listar; criar/editar pelo botão, que vai pelo backend);
   - Financeiro → saldo inicial do caixa;
   - Revenda → configurações (logo, PIX, parcelas) e um pedido de revenda, conferindo a comissão;
   - Contas ML/Shopee abrindo normalmente.
4. **Se o 47 abortar** com "sobrou acesso proibido … Concedentes que não consegui assumir: X": nada mudou. Me envie a mensagem; ver PENDENCIAS, item 10.
5. **Se algo quebrar depois de aplicado:** rode `47-seguranca-correcoes-reverter.sql`. Ele volta exatamente ao estado anterior e confere isso antes de confirmar.
