# TMP10 — Etapa 0.11 — Pendências que dependem do Supabase real ou da sua autorização

Nada abaixo foi executado. Cada item diz **quem faz** e **o que destrava**.

| # | Pendência | Quem / o quê | Por que não fiz | Destrava |
|---|---|---|---|---|
| 1 | Rodar **SQL 46** (auditoria geral, somente leitura) e **46b** (função de empresa, somente leitura) no Supabase e me enviar os resultados | Você, no SQL Editor | Não tenho (nem devo ter) acesso ao Supabase real | Fecha a Etapa 0 (a seção E0 é a 1ª consulta do SQL 35); classifica os itens "condicionais" (U-A, U-B, EM, R02/R03); confirma as funções e as 50 tabelas |
| 2 | Autorizar e rodar o **SQL 47** (correções de permissão) | Você, depois de analisarmos o 46/46b | Exige sua autorização explícita; altera permissões em produção | Fecha metas, users (escrita/password), empresas (colunas sensíveis), P13 |
| 3 | **Migrar os usuários que ainda usam o login antigo** (item U09 do 46) pelo fluxo que já existe no Super Admin ("migrar login por usuário") e rodar o **47 de novo** | Você (Super Admin) | É operação em contas reais; precisa de você | Só então o 47 retira a leitura de `users`/`empresas` pela chave pública, fechando o risco de senhas legíveis pela chave do site (U-A) |
| 4 | **Passo 0.7**: apagar a senha antiga legível de usuários já migrados (item U10) | Sua decisão | É alteração de DADOS e desliga o "desfazer migração" do backend | Elimina senhas legíveis até para o backend. Se autorizar, preparo o SQL com cópia de segurança e reversão |
| 5 | **Tokens legíveis pelo navegador logado** em `ml_accounts` (item C02) | Plano da Etapa 0.10 (Fases C a F, depois modo cofre + limpar legado), com sua autorização a cada passo | O ERP faz `select('*')` em `ml_accounts`; tirar as colunas quebraria a tela de contas | Some quando a tabela guardar só o marcador |
| 6 | Conferir no painel do Supabase se há **agendamento de Edge Function** | Você (painel → Edge Functions / Integrations) | Fica fora do banco; o 46 não enxerga | Fecha a investigação de agendamentos (no banco: seção AG e detalhe D5 do 46) |
| 7 | Rodar `npm ci && npm test` com **Node 20** (versão do Railway) | Você, no seu computador, ou autorizar aqui | Baixar o Node 20 neste ambiente foi **bloqueado pelo modo automático** (motivo informado: "Undermining Oversight") | Confirma a suíte na versão do Railway (rodou em Node 22: 346/346) |
| 8 | Publicar este pacote no GitHub | Você (ou eu, se vincular o GitHub ao Claude) | Regra desta fase: não publicar | Deixa os SQLs e relatórios versionados. Não muda o comportamento do backend (só documentação, SQL e `.env.example`) |
| 9 | Etapa 0.10, Fases C–F (SQL 37/38/39, chave, modo duplo, piloto) | Você, com autorização a cada passo | Fora do escopo desta fase | Migração dos tokens para o cofre |
| 10 | **Se o 47 abortar** citando um concedente que não pôde assumir | Sua decisão, com a mensagem do 47 e a detalhe D6 do 46 | No Supabase, `postgres` não é superusuário: se uma permissão de coluna foi concedida por outro papel, só esse papel (ou quem pode assumi-lo) a retira. O 47 **não** a deixa para trás: aborta sem mudar nada | Duas saídas, cada uma com sua autorização: (a) rodar o 47 como esse papel; (b) retirar o direito de repassar desse papel (`revoke grant option ... cascade`), que também derruba o que ele concedeu. Preparo o SQL exato quando soubermos qual é o papel |
| 11 | **Se o 47 abortar** com "anon/authenticated repassaram permissões a outros papéis" (ou o item **X02a** do 46 vier false; o X02b é só informativo) | Sua decisão, com a lista que a mensagem mostra | Retirar exigiria CASCADE, que derrubaria permissões de **terceiros** fora da foto. O 47 não faz isso | Analisar cada concessão repassada (quem recebeu e se é usada) e decidir caso a caso. Preparo o SQL específico, com a própria foto e reversão |
| 14 | **`fin_ajustar_saldo` (RPC do ERP)**: o EXECUTE de `authenticated` **não pode** ser revogado; o de `anon` só depois de acabar o login antigo; o de `PUBLIC` pode sair no futuro, preservando as permissões diretas | Decisão registrada | O ERP chama a função pelo navegador em 5 operações do Fluxo de Caixa. O 47 não mexe nela | Só mexer depois de existir a substituição (item 15) |
| 15 | **Erro silencioso no financeiro do ERP**: as 7 chamadas não conferem o `error`; o lançamento pode ser gravado sem o saldo mudar | Etapa própria, com sua autorização (mudança de frontend e, idealmente, uma função ou rota que grave lançamento e saldo juntos, de forma atômica) | Fora do escopo da 0.11 e exige mexer no ERP | Extrato e saldo deixam de poder divergir; abre caminho para fechar o EXECUTE de `fin_ajustar_saldo` |
| 12 | **Se a reversão abortar** citando o concedente original | Sua decisão | A reversão não concede "como outro papel", para não declarar uma restauração que não é idêntica | Confirmar o papel concedente e rodar a reversão como ele |
| 13 | **SQL 37 e 39 da Etapa 0.10 têm várias consultas** | Eu, numa próxima etapa, com sua autorização | No SQL Editor do Supabase só a última consulta aparece (mesmo motivo do 35 e do 46 antigo). Não alterei agora para não mexer no pacote da 0.10 já publicado | Antes de usá-los: juntar cada um num único resultado e, nos de leitura, `set transaction read only` |

## Ordem recomendada
1. 46 + 46b → me enviar — colar o arquivo inteiro (R4.2: um único SELECT, funciona mesmo sem quebras de linha) e mandar a tabela única via "Download CSV" (inclui D6 e D7: permissões por coluna e repasses, com o concedente).
2. Analisamos juntos.
3. Se aprovado: migrar os usuários do login antigo (3).
4. 47.
5. 46 de novo.
6. Teste rápido do ERP (ver ETAPA0.11-ENTREGA.md, seção 8).
7. Decidir os itens 4 e 5.
