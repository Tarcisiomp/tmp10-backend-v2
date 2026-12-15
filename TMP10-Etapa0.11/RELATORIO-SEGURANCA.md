# TMP10 — Etapa 0.11 — Relatório de segurança (diagnóstico final) — Revisão 4.2

**Base:** GitHub `main` = **b548a93** (12/12/2026 15:57), com a Etapa 0.10 publicada.
**Evidências usadas:**
- o repositório;
- os relatórios das etapas 0, 0.9, 0.10 e 1;
- o código **publicado hoje** do ERP (sistema.tmp10.com.br, 1,1 MB), do Super Admin e do site, lido só em leitura;
- o diagnóstico de `metas_financeiras` que você rodou no Supabase.

**Limite honesto:** eu não tenho acesso ao Supabase real. Tudo o que depende do estado do banco de produção (definição real das funções, políticas das 50 tabelas, permissões de `users`/`empresas`) está marcado como **A CONFERIR**. A conferência é feita pelo SQL 46 e pelo 46b, que são somente leitura. Nada abaixo foi "dado como certo" só porque existe um arquivo SQL.

Classificação: **CRÍTICO** · **ALTO** · **MÉDIO** · **BAIXO**. "Condicional" = a gravidade depende do resultado do 46 em produção.

---

## Revisão 4.2 (13/12/2026) — SQL 46 como um único SELECT robusto

O `set transaction read only` descrito na Revisão 4 abaixo **foi retirado do 46** a pedido (um único SELECT). A garantia de somente leitura passou a ser: único comando SELECT, sem escrita em `WITH` e sem chamar funções do TMP10 (só funções nativas de leitura do catálogo), provada por T14.12, T15.7 e T15.8. O 46b continua com o `set transaction read only`. Causa do erro no editor, mudanças e testes: **RELATORIO-R4.2-SQL46.md**.

**`fin_ajustar_saldo`:** auditoria só de leitura do ERP publicado: 7 chamadas `sb.rpc('fin_ajustar_saldo', …)` do navegador, todas na tela Fluxo de Caixa (novo lançamento, edição, transferência, pagamento de contas e de fatura). O backend, o Super Admin e o site não a usam. O ERP **não confere o erro** dessas chamadas: se a função falhar, o lançamento é gravado e o saldo não muda. Decisão registrada: não revogar EXECUTE de `authenticated` (nem de `anon` antes de acabar o login antigo). O 47 não toca nessa função (T4.20c).

## Revisão 4 (12/12/2026) — o próprio SQL 46 impõe SOMENTE LEITURA

**Correção de uma afirmação minha:** na Revisão 3 escrevi que o 46 "roda inteiro em transação READ ONLY". Isso era **impreciso**: quem abria a transação READ ONLY era o **teste** (T1 e T14.11 rodavam `begin transaction read only` → 46 → `commit` por fora). O arquivo em si não tinha proteção. Agora tem.

**Como o SQL Editor do Supabase executa** (verificado localmente, em PostgreSQL 16, reproduzindo o mesmo jeito de enviar):
- o editor manda o **texto inteiro de uma vez**, como um único comando. O PostgreSQL trata isso como **uma transação implícita**;
- ele mostra **só o último resultado**. Por isso, das 7 consultas do 46 antigo, você só veria a 7ª (o mesmo motivo de só ter chegado a 2ª consulta do SQL 35);
- `set transaction read only;` como **1º comando** desse texto protege todo o resto: qualquer INSERT/UPDATE/DELETE/DDL é recusado pelo banco ("cannot execute … in a read-only transaction") e nada é gravado. As leituras funcionam normalmente;
- **não** usei `BEGIN … COMMIT`: com eles o último resultado passa a ser o COMMIT e a tabela não aparece;
- **não** usei `SET SESSION CHARACTERISTICS`: valeria para a conexão inteira do editor, contaminando o que você rodasse depois.

**O que mudou:**

| Arquivo | Mudança |
|---|---|
| 46 | 1º comando: `set transaction read only;`. As 7 consultas viraram **um único SELECT** com as mesmas colunas (`secao, item, ok, esperado_agora, detalhe`). Checklist primeiro (E0 numerado E01–E12, M, U, EM, F, P, X, R, C, AG) e depois os detalhes: **D2** tabelas, **D3** funções (desde a R4.1, só metadados: nome, SECURITY DEFINER/INVOKER, `search_path`, retorno e quem executa — **sem o código**), **D4** políticas, **D5** agendamentos, **D6** permissões por coluna com concedente, **D7** repasses (`esperado_agora` = "sim (bloqueia o 47)" / "não (informativo)"). Nenhuma regra de verificação mudou |
| 46b | 1º comando: `set transaction read only;`. O bloco continua igual (fingir a sessão com `set local role` e `set_config` é permitido em transação somente leitura) |
| 47 e reverter | **Não alterados** (não havia necessidade técnica). Conferido por soma de verificação contra a R3 |

**Se alguém rodar o 46 com "Run selected" só em parte do texto**, a proteção vale apenas se a seleção incluir a 1ª linha. Recomendação: sempre rodar o arquivo inteiro.

**Provas (T15, no modo de execução do Supabase = arquivo inteiro num único comando):** sem erro nem aviso; a tabela única traz todas as seções do checklist e os detalhes; o arquivo tem exatamente 2 comandos; uma escrita injetada logo depois da 1ª linha é **recusada** e nada é gravado (46 e 46b); com o 47 aplicado o 46 continua respondendo. T1 e T14.11 continuam provando que ele também roda dentro de uma transação READ ONLY externa.

**Limite:** testado em PostgreSQL 16 local enviando o texto do mesmo jeito que o editor envia. A tela do Supabase em si não foi usada.

## Revisão 3 (12/12/2026, 18:10) — escopo do item X02 (pedido do ChatGPT)

**A diferença de escopo era intencional?** Em parte. O X02 olhava todo o `public` de propósito, como diagnóstico amplo, mas misturava dois assuntos diferentes num item só.

**O X02 podia acusar objetos que o 47 não altera?** Sim. Um repasse feito por `anon` ou `authenticated` em `products`, por exemplo, deixava o X02 em `false`, embora o 47 nem toque nessa tabela.

**Isso podia impedir o 47 desnecessariamente?** Não diretamente: o 47 tem a própria checagem, limitada aos objetos que ele altera. Mas o `false` no X02 levaria quem lê a achar que o 47 abortaria. Ajustei também o 47: a checagem dele nas funções agora considera só as `p13_*` **de gatilho**, exatamente as que ele altera.

**Como ficou:**

| Item | Escopo | Efeito |
|---|---|---|
| **X02a** | Só `users`, `empresas`, `metas_financeiras` e funções `p13_*` de gatilho, o mesmo escopo do 47 | `false` = o 47 **aborta** (sem CASCADE) |
| **X02b** | Todos os outros objetos de `public` | **Informativo**: não bloqueia o 47, e o 47 não toca neles |
| **Consulta 7** (nova) | Todos os repasses | Uma linha por repasse com `tratado_pelo_47` (sim/não), objeto, tipo (tabela/coluna/função), privilégio, concedente, beneficiário e se pode repassar. Só nomes de objetos e papéis: sem dados, tokens ou senhas |

**Provas (T14):**
- repasse fora do escopo: X02a `true`, X02b `false`, o 47 aplica e não toca no repasse;
- repasse em `users`: X02a `false`, a consulta 7 (desde a R4: detalhe D7) marca "sim (bloqueia o 47)" e o 47 aborta;
- o 46 continua **100% somente leitura**: não tem comando de escrita e a saída não traz token nem senha. *(Correção na Revisão 4: a frase original dizia que ele "roda inteiro em transação READ ONLY"; na R3 quem impunha isso era o teste, não o arquivo. Desde a R4 o próprio arquivo impõe.)*

## Revisão 2 (12/12/2026, 17:51) — concedente na reversão e CASCADE

Os dois pontos levantados na revisão externa procedem e foram corrigidos:

| Ponto | Como estava | Como ficou | Prova |
|---|---|---|---|
| **Concedente na reversão** | A foto guardava o concedente, mas a conferência final do reverter **não o comparava**. Havia um "plano B" que concedia como quem executa quando o concedente original falhava | A conferência final compara também o **concedente**. O concedente original é **obrigatório**: se não der para conceder como ele (papel inexistente, sem como assumi-lo, ou sem direito de conceder), a reversão **aborta** e nada muda. Não há mais plano B | T13.14–T13.20 |
| **CASCADE** | As retiradas usavam CASCADE, que derrubaria em silêncio o que `anon`/`authenticated` tivessem **repassado** a terceiros, fora da foto | Todas as retiradas usam **RESTRICT**. O 47 e o reverter **checam antes** se existe concessão repassada por `anon`/`authenticated` e, se houver, **abortam antes de qualquer mudança**, listando cada uma. A permissão do terceiro fica intacta | T13.1–T13.8; grant option **sem** dependentes continua funcionando (T13.9–T13.13) |
| Auditoria | — | Novo item **X02** no 46: acusa qualquer concessão repassada por `anon`/`authenticated` em `public` | T13.1 |

## Revisão 1 (12/12/2026, 17:40) — permissões por coluna

O problema que você apontou é real. Os testes locais (PostgreSQL 16) mostram exatamente o comportamento:

| Fato | Prova |
|---|---|
| REVOKE de tabela retira a permissão de coluna **só quando o mesmo papel a concedeu** (normalmente o dono) | Ciclo T11.0 |
| Permissão de coluna concedida por **outro papel** **sobrevive** ao REVOKE de tabela **e** ao REVOKE de coluna feito pelo dono | Ciclo T11.2 |
| `REVOKE ... GRANTED BY outro` só funciona se quem executa **for** esse papel | Teste local (erro "grantor must be current user") — por isso o 47 assume o papel concedente |
| `has_table_privilege` **não enxerga** permissão de coluna. O 46 antigo dizia "seguro" (U05, M04, M06, EM02, EM03, C03) com um UPDATE/INSERT de coluna ativo | Ciclo T10 [1]: `has_table_privilege` = false, `has_any_column_privilege` = true |

**Correções:**
- **47:** retira cada permissão, de tabela e de coluna, lendo a lista real do catálogo (Revisão 2: sem CASCADE). A dada por outro papel é retirada assumindo esse papel. No fim, confere o acesso **efetivo** (tabela + coluna + PUBLIC): se sobrar qualquer acesso proibido, **aborta tudo** e diz o que sobrou e quem concedeu (ciclo T12).
- **47-reverter:** primeiro zera tudo (tabela e coluna, de qualquer concedente) e confere que zerou. Depois devolve a foto com grant option e com o concedente original. Por fim confere que o resultado é **idêntico** à foto e às políticas; se não for, aborta. *(Na Revisão 2: o concedente passou a ser obrigatório e comparado, e o CASCADE saiu — ver acima.)*
- **46:** todos os itens de escrita usam acesso efetivo por coluna. Novos: **X01** (permissão de coluna dada por papel diferente do dono), **C04/C05** (cofre e clientes_saas sem nenhum privilégio de coluna) e a **consulta 6**, que lista toda permissão de coluna dos papéis do navegador com o concedente.

---

## 1. Etapa 0 / SQL 35

| Ponto | Evidência | Situação |
|---|---|---|
| SQL 31, 32, 33 | SQL 36: 22/22 (você confirmou) | Feito |
| SQL 34 (metas) | O seu diagnóstico mostra exatamente o estado final do 34: política por empresa, anon sem acesso, `authenticated` com S/I/U/D | **Feito** (confirmado pelo diagnóstico) |
| 1ª consulta do SQL 35 | **Nunca recebi o resultado** | **Pendente.** Ela está dentro do SQL 46 (seção E0, mesmos 12 itens). Esperado: 11 `true` e só "nenhum token real na tabela (fase final)" `false` |
| SQL 37/38/39 (Etapa 0.10) | Publicados, **não executados** | Pendente da sua autorização (plano da 0.10) |

## 2. `metas_financeiras`

Fatos: sem uso no ERP, no Super Admin, no site e no backend; 0 linhas; sem gatilho, função, visão ou realtime.

| # | Classe | Achado | Decisão |
|---|---|---|---|
| M1 | **MÉDIO** | A política não bloqueia o vendedor externo (as outras tabelas bloqueiam). A omissão foi minha, no SQL 34 | **Corrigido no 47-A:** a política passa a exigir `not sou_vendedor_externo()` |
| M2 | **BAIXO** | `authenticated` com INSERT/UPDATE/DELETE numa tabela sem uso | **Fechado no 47-A:** fica só SELECT da própria empresa. Quando existir a tela de metas, decide-se quem grava (de preferência pelo backend) |
| M3 | **BAIXO** | `empresa_id` aceita vazio | **47-A:** vira NOT NULL. Só é aplicado se não houver linha sem empresa; com linha sem empresa, nada é apagado e o aviso aparece |

**Fechar os privilégios agora?** Sim, só a escrita. Não há quem use, então não quebra nada (provado no ciclo T4). E impede que alguém grave ou apague metas pela chave do navegador. A leitura ficou, porque não traz risco e evita mexer de novo quando a tela existir.

## 3. Permissões desnecessárias de `authenticated` (o navegador logado)

| Onde | O ERP publicado usa? | Ação no 47 |
|---|---|---|
| `metas_financeiras` I/U/D (tabela e coluna); anon/PUBLIC qualquer privilégio (tabela e coluna) | Não | Retirado |
| `users` I/U/D, inclusive por coluna | **Não**. O ERP só lê `users` (4 consultas). Criar, alterar e desativar usuário é feito pelo backend (rotas `/api/conta/*`, `service_role`) | Retirado |
| `users.password` (leitura, inclusive por coluna) | **Não** com sessão. O ERP pede `CAMPOS_USUARIO_ERP`, sem password | Retirado (as outras colunas continuam legíveis — T10 [4]) |
| `empresas` UPDATE fora de 13 colunas, inclusive por coluna | **Não**. Os 4 UPDATEs do ERP tocam só `caixa_saldo_inicial` e 12 colunas `revenda_*` | Fica UPDATE só nessas 13 |
| `empresas` INSERT (inclusive por coluna)/DELETE | Não (o cadastro vai pelo backend) | Retirado |
| funções `p13_*` | Não (única RPC do ERP: `fin_ajustar_saldo`) | EXECUTE retirado |

## 4. Proteção contra vendedores externos

- `metas_financeiras`: corrigido (M1).
- Demais tabelas: a consulta 2 do SQL 46 mostra, tabela por tabela, se a política usa `sou_vendedor_externo()` (coluna `bloqueia_vendedor_externo`). **A CONFERIR** com o resultado de produção. Não alterei nenhuma outra política sem ver o estado real.

## 5. `users`

| # | Classe | Achado | Evidência | Situação |
|---|---|---|---|---|
| U-A | **CRÍTICO (condicional: item U11 do 46)** | O **login antigo do ERP** lê `users` **com a chave pública**, pede a coluna `password` e compara a senha **em texto puro no navegador**. Se o banco permite isso (política de anon + permissão na coluna), qualquer pessoa com a chave pública (que fica no código do site) lê as senhas dos usuários do login antigo | ERP publicado: `conferirUsuarioAntigo()` → `sb.from('users').select(CAMPOS_USUARIO_ERP + ', password').eq('active', true)` … `data.password !== filtro.senha` | **47-C retira a leitura da chave pública automaticamente quando não houver mais nenhum usuário ativo no login antigo.** Se houver, ela é **mantida** (senão eles não entram), o 47 avisa e o item fica pendente: migrar esses usuários pelo fluxo que já existe no Super Admin e rodar o 47 de novo. O ERP não precisa mudar |
| U-B | **CRÍTICO (condicional: U06/U12)** | Se `authenticated` puder alterar o próprio cadastro, um funcionário se promove a admin (`role`) ou vira outro vendedor; mudar `empresa_id`/`auth_id` levaria a ver outra empresa | Ciclo T2.2 reproduz no banco simulado | **47-C fecha** independentemente do estado atual: o navegador perde INSERT/UPDATE/DELETE em `users` (T4.5–T4.7) |
| U-C | **ALTO (condicional: U04)** | Colegas da mesma empresa conseguiriam ler `password` (senha antiga legível de usuário migrado; ver U-D) | — | **47-C fecha** (T4.4) |
| U-D | **MÉDIO** | Usuários migrados **ainda guardam a senha antiga legível** em `users.password`. O backend mantém de propósito para "desfazer a migração" (`src/conta/loginUsuario.js`, linhas 150–200; `src/conta/rotas.js`: "some no 0.7") | Item U10 do 46 conta quantos | **Não corrigido aqui:** apagar essas senhas é alteração de DADOS e desliga o "desfazer migração". Fica como passo 0.7, com sua autorização. Depois do 47, só o backend (`service_role`) lê essa coluna |

## 6. Funções `minha_empresa_id()` e `sou_vendedor_externo()`

A definição real só existe no banco; o repositório tem apenas versões simuladas. Desenho aprovado: `auth.uid()` → `users.auth_id` → `users.empresa_id`.

- **SQL 46 (F01–F06):**
  - a função existe;
  - usa `auth.uid()`;
  - filtra usuário ativo;
  - se for SECURITY DEFINER, tem `search_path` fixo;
  - a RPC `fin_ajustar_saldo` confere a empresa da sessão.
- **SQL 46b (teste de comportamento, sem gravar nada):** finge a sessão de **cada** login real e confere se a função devolve a empresa do cadastro, NULL para inativo e NULL sem login. Também confere se `sou_vendedor_externo()` bate com o cadastro.
- **Não reescrevi as funções.** Sem ver a definição real, reescrever poderia mudar o comportamento de 50 tabelas. Qualquer correção sai do resultado do 46/46b.

## 7. Funções P13

São funções de **gatilho** (verificado pelo P01 do 46) e executáveis pela chave pública. Chamá-las direto dá erro ("só podem ser chamadas como gatilho"), então o risco real é **BAIXO**. Mesmo assim, o **47-B retira o EXECUTE** do navegador, e o ciclo prova que os gatilhos continuam calculando comissão e estoque (T4.17–T4.18).

## 8. Gatilhos e políticas RLS / agendamentos

- **Políticas:** o 46 lista, em todas as tabelas de `public`:
  - RLS desligado (R01);
  - política aberta `true` (R02);
  - política de tabela com `empresa_id` que não usa `minha_empresa_id()` (R03);
  - política para o papel `public` (R04).
  - A consulta 2 detalha tabela por tabela.
- **`cron.job` não existe:** o `pg_cron` não está instalado. As outras formas de agendamento ou chamada automática **dentro do banco** estão na seção AG e na consulta 5 do 46:
  - extensões `pg_net`/`http`/`pg_timetable`/`pgmq`;
  - **Database Webhooks** (`supabase_functions.hooks`);
  - gatilhos que chamam HTTP;
  - event triggers.
- **Fora do banco:**
  - agendamentos de Edge Functions só aparecem no painel do Supabase (pendência: conferir no painel);
  - as 21 rotinas agendadas do backend (`cron.schedule`: 17 em `server.js` e 4 em `src/comandos`, estas desligadas com a Central e a Testemunha) foram lidas: **nenhuma usa `metas_financeiras`**.

## 9. Isolamento entre empresas nas 50 tabelas

- **Testado localmente, no banco simulado, para as tabelas tocadas pelo 47:**
  - admin A não vê nem altera dados de B em `users`, `empresas` e `metas`;
  - a RPC não mexe na conta de outra empresa;
  - o vendedor externo não lê metas (T4.3, T4.11–T4.14, T4.21).
- **Nas 50 tabelas de produção: A CONFERIR** pelas consultas R01–R04 e pela consulta 2 do 46.

## 10. Cofre de tokens / Etapa 0.10

| Ponto | Situação |
|---|---|
| Publicação da 0.10 (b548a93) | **20 de 21 arquivos idênticos ao pacote testado.** Faltou o `.env.example` (arquivo com ponto). Ele vai neste pacote. Só documentação, sem efeito no funcionamento |
| `TOKENS_MODO` | `legado` (não mexido) |
| **ALTO (conhecido)**: o navegador logado ainda **lê os tokens em `ml_accounts`** (item C02 do 46) | O ERP faz `select('*')` em `ml_accounts`. Tirar a leitura das colunas de token **quebraria a tela de contas**. Fecha no **modo cofre + "limpar legado"** (plano da 0.10), quando a tabela passa a guardar só o marcador. Até lá, o vendedor externo já está bloqueado pela política de `ml_accounts` (conferir na consulta 2) |

## 11. Regressão

Ver `RELATORIO-TESTES-ETAPA0.11.txt`:
- backend: 346/346;
- SQL da Etapa 0: ok;
- conferência do SQL 33: 0 falhas;
- Etapa 0.10: 54/54;
- Etapa 1: SQL ok e 34/34 com PostgreSQL real;
- **novo ciclo da 0.11: 273/273** (R4.2: 46 em SELECT único, robusto a texto sem quebras de linha; T4.20b/c de `fin_ajustar_saldo`)
- *(histórico)* ciclo anterior: 268/268 (R4: + T15, READ ONLY imposto pelo próprio 46/46b; R4.1: T15.13–T15.15, D3 sem código) (inclui os cenários de permissão por coluna da Revisão 1 e de concedente/CASCADE da Revisão 2);
- **Node 20 não rodou** (bloqueado pelo modo automático do ambiente).

## Achado extra fora da lista (empresas)

| Classe | Achado | Situação |
|---|---|---|
| **ALTO (condicional: EM01)** | Se `authenticated` puder alterar **qualquer** coluna da própria empresa, um usuário mexe em `status`, `plano`, `trial_fim`, `dia_vencimento_fatura`, `modulos`: contorna cobrança e bloqueio | **47-D:** UPDATE só nas 13 colunas que o ERP usa (T4.8–T4.10) |
| **MÉDIO (condicional: R02)** | Se houver política de leitura de `empresas` para a chave pública (usada pelo login antigo), a lista de empresas fica pública | O 47-C retira junto com a de `users`, na mesma condição (0 usuários no login antigo) |
