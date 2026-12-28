// CENTRAL SHOPEE — página /shopee-central (sem dados no HTML; tudo pelas rotas com sessão). O código da tela está em navegador.js.
'use strict'
const pagina = ({ ligada }) => `<!DOCTYPE html>
<html lang="pt-BR" translate="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>TMP10 · Central Shopee</title>
<style>
:root{--f:#0f172a;--m:#64748b;--b:#e2e8f0;--a:#ee4d2d;--ok:#15803d;--er:#b91c1c}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--f);background:#f8fafc}
header{background:var(--f);color:#fff;padding:12px 18px;display:flex;gap:12px;align-items:center;justify-content:space-between}header b{font-size:17px}header b span{color:#fb923c}
main{max-width:1500px;margin:0 auto;padding:14px 14px 90px}section{background:#fff;border:1px solid var(--b);border-radius:10px;padding:12px 14px;margin:0 0 12px}
h2{font-size:15px;margin:0 0 8px}.muted{color:var(--m);font-size:12.5px}.linha{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:5px 0}
input,select,button,textarea{font:inherit;padding:7px 9px;border:1px solid var(--b);border-radius:8px;background:#fff;color:inherit}input[type=number]{width:92px}textarea{width:100%;min-height:190px}
button{background:var(--a);color:#fff;border:0;cursor:pointer}button.sec{background:#fff;color:var(--f);border:1px solid var(--b)}button.min{padding:3px 9px;font-size:12px}button:disabled{opacity:.5;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid #1d4ed8;outline-offset:1px}
.abas button{background:#fff;color:var(--f);border:1px solid var(--b)}.abas button.on{background:var(--f);color:#fff}
.tabela{overflow:auto;border:1px solid var(--b);border-radius:8px}table{border-collapse:collapse;width:100%;font-size:12.5px}th{background:#f1f5f9;text-align:right;white-space:nowrap}
td,th{border-bottom:1px solid var(--b);padding:6px}td{text-align:right;white-space:nowrap}td.t,th.t{text-align:left;white-space:normal;min-width:230px}td.c,th.c{text-align:left;width:34px}tr.v td{background:#fafafa}
td img{width:42px;height:42px;object-fit:cover;border-radius:6px;float:left;margin:2px 8px 2px 0}td .ac{display:flex;flex-direction:column;gap:4px;align-items:stretch}
.bom{color:var(--ok);font-weight:700}.ruim{color:var(--er);font-weight:700}.meio{color:#a16207;font-weight:700}
.tag{display:inline-block;font-size:11px;padding:1px 7px;border-radius:999px;background:#eef2ff;color:#3730a3;margin:1px 2px 1px 0}.tag.a{background:#fef3c7;color:#92400e}.tag.r{background:#fee2e2;color:#991b1b}.tag.v{background:#dcfce7;color:#166534}
.aviso{background:#fef3c7;color:#78350f;padding:9px;border-radius:8px;margin:6px 0}#msg{position:sticky;top:0;z-index:30}#msg div{padding:10px 12px;border-radius:8px;margin-bottom:8px}.e{background:#fee2e2;color:#7f1d1d}.s{background:#dcfce7;color:#14532d}
.oculto{display:none!important}#barra{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid var(--b);padding:10px 16px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;z-index:5}
#modal{position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;z-index:20}#caixa{background:#fff;border-radius:12px;padding:18px;width:min(980px,95vw);max-height:92vh;overflow:auto}
.fotos{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px;margin:6px 0}.fotos div{border:1px solid var(--b);border-radius:8px;padding:5px;text-align:center}.fotos img{width:100%;height:96px;object-fit:contain}
label.bl{display:block;margin:10px 0 3px;font-weight:600}.pe{display:flex;gap:8px;justify-content:flex-end;margin-top:14px;position:sticky;bottom:-18px;background:#fff;padding:10px 0}
</style></head><body>
<header><b>TMP10 · <span>Central Shopee</span></b><span id="quem" class="muted" style="color:#cbd5e1"></span></header>
<main><div id="msg" role="status" aria-live="polite"></div>
${ligada ? '' : '<section><div class="aviso">A Central Shopee está <b>desligada</b> neste servidor.</div></section>'}
<section id="secEntrar"><p id="entrando" class="muted">Entrando com a sua sessão do TMP10…</p><p id="semSessao" class="aviso oculto">Abra esta página pelo botão <b>🟠 Shopee</b>, dentro de PROMOÇÕES no TMP10.</p></section>
<div id="area" class="oculto">
<section><div class="linha"><label for="loja"><b>Loja</b></label><select id="loja"></select><button id="bAt">Atualizar anúncios da Shopee</button><span id="sit" class="muted"></span></div><div id="taxa" class="muted"></div><div id="avisoEst" class="aviso oculto"></div>
<div class="linha abas"><button id="abaA" class="on">Anúncios</button><button id="abaP">Promoções no ar</button><button id="abaH">Histórico</button></div></section>
<section id="pA"><div class="linha"><input id="q" placeholder="título, SKU ou código" aria-label="Pesquisar" style="flex:1;min-width:220px"><select id="f" aria-label="Filtro"><option value="">Todos os anúncios</option><option value="prejuizo">Com prejuízo</option><option value="baixa">Menos de 30% livre</option><option value="boa">30% livre ou mais</option><option value="semcusto">Sem custo cadastrado</option><option value="sempromo">Sem promoção</option><option value="promo">Em promoção</option><option value="semvinculo">Estoque não ligado ao TMP10</option><option value="semestoque">Sem estoque na Shopee</option><option value="pausado">Pausados</option></select><span id="cont" class="muted"></span></div>
<div id="resumo" class="linha"></div>
<div class="tabela"><table><thead><tr><th class="c"><input type="checkbox" id="todos" aria-label="Selecionar a página"></th><th class="t">Anúncio</th><th>Preço cheio</th><th>Vende por</th><th>Custo</th><th>Taxa Shopee</th><th>Lucro</th><th>Livre</th><th>Estoque Shopee</th><th>Estoque TMP10</th><th></th></tr></thead><tbody id="lista"></tbody></table></div>
<div class="linha"><button class="sec" id="ant">‹ Anterior</button><span id="pag" class="muted"></span><button class="sec" id="prox">Próxima ›</button></div></section>
<section id="pP" class="oculto"><h2>Promoção automática</h2><div id="auto"></div><h2 style="margin-top:16px">Promoções da loja (descontos)</h2><div id="promos"></div></section>
<section id="pH" class="oculto"><h2>O que foi enviado à Shopee</h2><div id="hist" class="tabela"></div></section>
</div></main>
<div id="barra" class="oculto"><b><span id="nSel">0</span> selecionado(s)</b><button class="sec" id="selFiltro">Selecionar todos do filtro</button><button class="sec" id="selLimpa">Limpar</button><button id="bPromo">Colocar promoção</button><button id="bPreco">Ajustar preço</button><button class="sec" id="bVinc">Ligar estoque ao TMP10</button></div>
<div id="modal" class="oculto"><div id="caixa" role="dialog" aria-modal="true"></div></div>
<script src="/shopee-central/tela.js"></script></body></html>`
module.exports = { pagina }
