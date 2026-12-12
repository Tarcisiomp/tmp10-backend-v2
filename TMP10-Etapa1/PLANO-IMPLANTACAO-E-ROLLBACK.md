# TMP10 — Plano de implantação e rollback (Etapa 0 e Etapa 1)

Regras que valem para tudo:
- **Nada vai para produção sem autorização expressa do Tarcisio**, com o OK do revisor.
- Um passo por vez. Só se avança com o critério de "pronto" cumprido.
- Antes de cada passo: confirmar que o GitHub está no commit esperado e anotar a data do último backup do Supabase.
- **Ninguém apaga backup sem autorização.**

---

## ETAPA 0 — Segurança e cofre de tokens (detalhes no `LEIA-ME-ETAPA0.md` do pacote)

| Passo | O que fazer | Pronto quando | Rollback |
|---|---|---|---|
| 0.1 Backup | Conferir o backup diário do Supabase; rodar `30` (só leitura) e `31` | quantidades original = backup | nada a desfazer (só acrescenta) |
| 0.2 Código em modo legado | Subir o ZIP **somente-alterados** no GitHub (sobre o commit `d15f9c0`; se o GitHub mudou, **pare** e peça nova comparação); sem variáveis novas | log `modo: legado`; pedidos entrando por 30 min | subir de novo o commit anterior |
| 0.3 SQL | `32` → `33` → `34` → `35` | itens do `35` ok (menos "token na tabela" e os 2 itens de marcador — access e refresh —, que fecham na 0.6) | o `-reverter` de cada arquivo, na ordem 34 → 33 → 32. O `33-reverter` **recusa** enquanto houver token só no cofre ou renovação pendente (faça antes `duplo` → restaurar legado → `legado`); o `32-reverter` exige confirmação escrita (reexpõe a senha) |
| 0.4 Duplo + piloto | `TOKENS_CHAVE` (gerada e guardada pelo Tarcisio) + `TOKENS_MODO=duplo`; migrar só a **TARCISIOMORAISPEREIRA** | leitura, renovação (cerca de 6 h) e reconexão OAuth ok; as outras 4 contas idênticas | `TOKENS_MODO=legado` |
| 0.5 Demais contas | Migrar todas | 5 conectadas / 5 no cofre / 0 divergentes, 8 h estável | `TOKENS_MODO=legado` |
| 0.6 Modo cofre | `TOKENS_MODO=cofre`, 24 h; depois "Limpar tokens antigos" (a reconciliação de cada minuto também protege qualquer linha que ainda tenha token) | `35` com os 12 itens `true`; 0 pendentes; 0 linhas aguardando proteção | `duplo` → restaurar legado → `legado` |
| 0.7 CORS / push / isolamento | 3 dias em *report* → `enforce`; `PUSH_EXIGIR_SESSAO=1`; teste com usuários das 2 empresas | nenhuma origem legítima bloqueada; push ok; nenhuma empresa vê a outra | apagar a variável |
| 0.8 Ensaios | Restauração (consulta + impressão da chave) e troca de chave | registrados no LEIA-ME | — |

**Emergências da Etapa 0**
- *Conta em "reconectar" ou "pendente":* não reinicie o backend se houver pendente; reconecte pelo ERP (Contas → Conectar).
- *Log "BLOQUEADO":* a chave está ausente ou errada. Corrija `TOKENS_CHAVE` ou volte `TOKENS_MODO=legado`, se ainda estiver antes da limpeza.
- *Chave perdida:* configure chave nova e **reconecte** as 5 contas.

---

## ETAPA 1 — Central de Comandos IA (só depois da Etapa 0 concluída)

| Passo | O que fazer | Pronto quando | Rollback |
|---|---|---|---|
| 1.0 Aprovação do desenho | Tarcisio + revisor aprovam `ETAPA1-DESENHO-DEFINITIVO.md` | aprovado por escrito | — |
| 1.1 SQL | Backup; `40` (pré, só leitura) → `41` → `44` → `42` → `45` → `43` | `40` 10 de 10; `42` 23 de 23 `true`; `45` 8 de 8 `true`; `43` = "íntegra" | `44-…-reverter.sql` e **depois** `41-…-reverter.sql` (o 41-reverter recusa se o 44 ainda estiver instalado) |
| 1.2 Backend desligado | Subir a camada da Etapa 1 (hoje: só a testemunha, `TESTEMUNHA_HABILITADA=0`; motor/rotas da Central ainda **não implementados**, entram depois da aprovação do desenho com `COMANDOS_HABILITADO=0`) | log `[TESTEMUNHA] desligada`; mesmas 55 rotas e 16 rotinas da Etapa 0; 273 testes do backend passam | subir de novo o commit anterior |
| 1.3 PIN e permissões | Ligar `COMANDOS_HABILITADO=1`; o Tarcisio cadastra o PIN (com a senha) na página da Central; conceder permissões só para ele | catálogo mostra só as leituras; ações de escrita `desligado` | `COMANDOS_HABILITADO=0` |
| 1.4 Consultas | Usar as ações de leitura pela página e pelo Claude | números iguais aos do ERP (DRE, vendas, estoque); eventos registrados | `COMANDOS_HABILITADO=0` |
| 1.5 Escrita interna | Ligar `alertas.resolver`, `memoria.anotar`, `compras.preparar_rascunho` | eventos e resultados corretos | voltar as ações para `desligado` |
| 1.6 Primeira escrita com aprovação | `estoque.ajustar_sku` em **piloto**: 1 SKU de teste, na empresa e conta combinadas | prévia → aprovação com PIN → execução → confirmação → auditoria completa; repetir o pedido não duplica | ação para `desligado`; o ajuste é desfeito por um novo ajuste (movimento rastreável) |
| 1.6b Testemunha da auditoria | Configurar `BREVO_API_KEY`, `TESTEMUNHA_EMAIL_DE`, `TESTEMUNHA_EMAIL_PARA` e `TESTEMUNHA_HABILITADA=1` (pode vir antes do 1.3: só usa os SQL 41/44) | 3 recibos diários recebidos; `GET /api/seguranca/testemunha/situacao` sem alertas; cada e-mail colado em `POST …/testemunha/confirmar` = confirmado; `43` = "íntegra" | `TESTEMUNHA_HABILITADA=0` (recibos, envios e confirmações já gravados ficam) |
| 1.7 Funcionários | Conceder permissões individuais (negar por padrão) | cada funcionário vê e pede só o concedido | revogar em `permissoes_usuario` |

**Emergência da Etapa 1:** a **pausa geral** (página da Central ou `PUT /api/comandos/config`) recusa na hora todo comando novo. `COMANDOS_HABILITADO=0` desliga a Central inteira. Nenhum dos dois apaga histórico.

**Depois da Etapa 1 (cada uma com desenho, testes e aprovação próprios):**
- Etapa 2: responder perguntas.
- Etapa 3: preços com margem mínima.
- Etapa 4: promoções.
- Etapa 5: pausar/reativar anúncios.
- Etapa 6: estoque inteligente e compras.
- Etapa 7: anúncios.
- Etapa 8: financeiro por foto.
- Etapa 9: publicidade.
