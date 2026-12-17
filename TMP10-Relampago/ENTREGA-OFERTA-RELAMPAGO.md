# TMP10 — Oferta Relâmpago automática + 3 correções da Central de Promoções

Entrega de 17/12/2026. **Nada foi aplicado em produção.** O SQL só pode rodar com a sua autorização, e a publicação é sua.

## O que muda

### Correções na Central (causaram as 61 recusas de 16/12)
1. **Desconto próprio já ativo agora bloqueia.** O anúncio aparece como inelegível com o motivo "já tem desconto próprio ativo no Mercado Livre (o ML aceita só um por anúncio)". Antes ele passava, ia no lote e o ML recusava com "No candidates found for item".
2. **Tela atualizada depois de cada envio.** Depois de um lote, os anúncios enviados são consultados de novo no ML e a tela mostra as promoções reais.
3. **Custo de envio abaixo de R$ 79.** Antes contava zero. Agora usa a **mediana do custo de envio real** dos pedidos do próprio anúncio nos últimos 60 dias (`ml_orders.shipping_cost_ml`). Sem histórico, usa o piso `PROMOCOES_CUSTO_ENVIO_PISO`, que vale R$ 6,95 se a variável não existir. **Consequência:** a margem mostrada na Central para anúncios baratos vai **cair**, porque agora conta um custo que antes ficava de fora.

### Oferta Relâmpago (aba nova "⚡ Ofertas Relâmpago" na Central)
- **Convites:** acha os convites de Oferta Relâmpago (LIGHTNING) da conta pela API oficial.
- **Cálculo:** calcula o lucro **no preço da oferta**, com a mesma fórmula da Central: comissão do ML nesse preço, taxas, envio, imposto da empresa, custo, embalagem e outros.
- **Quando entra:** só com **margem ≥ margem mínima da conta (padrão 10%; o alvo de 15% fica anotado na tela)**. Prejuízo nunca entra, e o próprio banco recusa uma adesão com lucro negativo.
- **Preço:** o **maior** que o ML aceita na faixa da oferta, ou seja, o menor desconto possível.
- **Estoque reservado:** até **100 unidades**. Se o anúncio tiver menos, usa o que tiver, respeitando o mínimo e o máximo que o ML pede.
- **Rodada automática:** **a cada 30 min, das 7h às 23h** (Brasília), só nas contas com a chave ligada.
- **Proteções contra duplicar e repetir:**
  - Antes de enviar, consulta o anúncio **ao vivo**. Se já estiver na oferta, não envia.
  - Um índice único no banco impede duas adesões do mesmo anúncio na mesma oferta.
  - O que o ML recusou não é enviado de novo por 24 h.
- **Limites e pausa:** limite por rodada (20) e por dia (100), botão **Pausar** e histórico de cada adesão.
- **Botões:** "Avaliar agora" (não envia nada) e "Entrar agora" (mesma regra do automático, só para administrador).
- **Atenção:** pela documentação do ML, **uma Oferta Relâmpago ativada não pode ser apagada**, só pausando o anúncio. Por isso o cálculo de lucro é feito antes de enviar.

## Arquivos (mesmos caminhos do repositório)
| Arquivo | O que é |
|---|---|
| src/promocoes/relampago.js | **novo** — serviço da Oferta Relâmpago |
| src/promocoes/calculo.js | + `calcularNoPreco` (lucro num preço final) |
| src/promocoes/classificar.js | bloqueia desconto próprio já ativo; lê estoque mínimo/máximo dos convites |
| src/promocoes/mercadoLivre.js | + `participarRelampago` (POST deal_price + stock + LIGHTNING) |
| src/promocoes/servico.js | custo de envio real; tela atualizada depois do envio; funções compartilhadas |
| src/promocoes/rotas.js | rotas `/api/promocoes/contas/:conta/relampago*` e o agendador |
| src/promocoes/pagina.js | aba "Ofertas Relâmpago" |
| server.js | **1 linha**: passa `cron, rotinas` para a Central de Promoções |
| docs/sql/54-*.sql | pré-teste, SQL 54 e reverter |
| test/promocoes-relampago.test.js | **novo** — 8 testes |
| test/helpers.js, test/promocoes.test.js, test/promocoes-execucao-real.test.js | ajustes (ver abaixo) |

**Testes:** `npm test` → **455 de 455** (os 447 antigos + 8 novos). Ver RESULTADO-testes.txt.
Três testes antigos foram ajustados porque **esperavam o defeito**: tratavam como elegível um anúncio que já tinha desconto próprio ativo. O ajuste está comentado em cada lugar. O helpers.js fixa o piso de envio em 0 só nos testes antigos, que foram escritos com o frete zero.

**SQL 54:** testado em PostgreSQL 16 local montado como o Supabase. Ver RESULTADO-sql54.txt.

## Passo a passo (na ordem)
1. **Pré-teste:** rode `docs/sql/54-pre-teste-somente-leitura.sql` no SQL Editor do Supabase e me mande o resultado. As linhas P precisam sair `ok = true`.
2. **SQL 54:** com a sua autorização, rode `docs/sql/54-oferta-relampago.sql`. Ele só cria 2 tabelas novas, e tudo começa desligado.
3. **GitHub:** suba os arquivos deste pacote nos mesmos caminhos.
4. **Railway → Variables:**
   - `PROMOCOES_RELAMPAGO_AUTOMATICO=1` → liga o agendador de 30 em 30 min.
   - `PROMOCOES_RELAMPAGO_EXECUCAO_REAL=0` → **comece em SIMULAÇÃO**. Nada é enviado.
   - `PROMOCOES_CUSTO_ENVIO_PISO=6.95` → opcional, já é o padrão.
5. **Simulação (1 dia):**
   - Na Central, abra a aba ⚡, marque "Automático ligado" numa conta e salve.
   - Clique em "Avaliar agora" e confira a lista: lucro, margem e motivo de cada anúncio.
6. **Piloto real:**
   - Em **uma conta**, baixe os limites para 5 por rodada e 5 por dia.
   - Troque para `PROMOCOES_RELAMPAGO_EXECUCAO_REAL=1`.
   - Acompanhe o "Histórico de adesões" e as Ofertas Relâmpago no próprio ML.
7. **Liberação:** com o piloto certo, aumente os limites e ligue nas outras contas.

**Para parar:** botão **Pausar** na conta, ou `PROMOCOES_RELAMPAGO_EXECUCAO_REAL=0`, ou `PROMOCOES_RELAMPAGO_AUTOMATICO=0`.
**Para desfazer o banco:** `docs/sql/54-oferta-relampago-reverter.sql`. As ofertas já ativadas no ML não são desfeitas.

## O que NÃO está nesta entrega
- **Substituir um desconto próprio ativo** por outro maior. Os 61 anúncios de 16/12 continuam com o desconto atual até ele terminar.
- **Adesão a outras campanhas** (DEAL, campanhas do ML). Continua só leitura.
- **Primeiro envio real ao ML:** a resposta do ML no mundo real só será vista no piloto (passo 6). Por isso ele começa numa conta e com limite baixo.
