// CENTRAL DE PROMOÇÕES — página /promocoes (mesmo padrão da /central: sem dados no HTML, tudo pelas rotas com sessão).
// Sessão só na memória da aba. Todo texto vindo do servidor entra com textContent (nada de innerHTML com dados).

// Entrada direta pelo ERP: o ERP abre esta página e entrega a sessão por postMessage. Só é aceita mensagem da janela
// que abriu esta página (window.opener) E de uma origem oficial do ERP (origensErp). O token nunca vai na URL.
function paginaPromocoes({ habilitada, origensErp = [] }) {
  return `<!DOCTYPE html>
<html lang="pt-BR" translate="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>TMP10 · Central de Promoções</title>
<style>
.aviso.real{background:#fef2f2;border-color:#fca5a5;color:#991b1b}
:root{--f:#0f172a;--m:#64748b;--b:#e2e8f0;--a:#1d4ed8;--y:#facc15;--ok:#15803d;--er:#b91c1c;--av:#a16207}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--f);background:#f8fafc}
header{background:var(--f);color:#fff;padding:12px 18px;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
header b{font-size:17px}header b span{color:var(--y)}main{max-width:1500px;margin:0 auto;padding:14px}
section{background:#fff;border:1px solid var(--b);border-radius:10px;padding:12px 14px;margin:0 0 12px}
h2{font-size:15px;margin:0 0 8px}.muted{color:var(--m);font-size:12.5px}
input,select,button{font:inherit;padding:7px 9px;border:1px solid var(--b);border-radius:8px;background:#fff}
input[type=number]{width:90px}button{background:var(--a);color:#fff;border:0;cursor:pointer}button.sec{background:#fff;color:var(--f);border:1px solid var(--b)}
button.perigo{background:var(--er)}button.grande{background:#16a34a;font-weight:700;padding:11px 18px;font-size:15px}button:disabled{opacity:.5;cursor:default}
.linha{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:5px 0}
.tabela{overflow:auto;max-height:70vh;border:1px solid var(--b);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:12.5px}th{position:sticky;top:0;background:#f1f5f9;z-index:1;text-align:right;white-space:nowrap}
td,th{border-bottom:1px solid var(--b);padding:5px 6px}td{text-align:right;white-space:nowrap}td.t,th.t{text-align:left;white-space:normal;min-width:200px}
tr.lucro td.res{color:var(--ok);font-weight:700}tr.prejuizo{background:#fef2f2}tr.prejuizo td.res{color:var(--er);font-weight:700}
tr.abaixo_minimo{background:#fefce8}tr.abaixo_minimo td.res{color:var(--av);font-weight:700}tr.indisponivel td.res{color:#94a3b8}
tr.bloq td{background:#fff7ed;color:#9a3412;text-align:left;white-space:normal}.tag.ok{background:#dcfce7;color:#166534}
.tag.av{background:#fef3c7;color:#92400e}
.caixaPrej{border:2px solid #f59e0b;background:#fffbeb;border-radius:10px;padding:10px;margin:8px 0}.caixaBloq{border:2px solid #dc2626;background:#fef2f2;color:#991b1b;border-radius:10px;padding:10px;margin:8px 0}.tag.bl{background:#fee2e2;color:#991b1b}
tr.alerta td{background:#fee2e2;color:#7f1d1d;text-align:left;white-space:normal}tr.ruim td{background:#fee2e2;color:#7f1d1d}
.tag{display:inline-block;font-size:11px;padding:1px 7px;border-radius:999px;background:#eef2ff;color:#3730a3}.tag.sem{background:#f1f5f9;color:#475569}
.tag.cof{background:#dcfce7;color:#166534}.tag.camp{background:#fef3c7;color:#92400e}
.cont{font-weight:700;font-size:15px}.aviso{background:#fef3c7;color:#78350f;padding:9px;border-radius:8px}
#msg{position:sticky;top:0;z-index:5}#msg div{padding:9px 12px;border-radius:8px;margin-bottom:8px}.e{background:#fee2e2;color:#7f1d1d}.s{background:#dcfce7;color:#14532d}
.oculto{display:none}.rolar{overflow-x:auto}.barra{height:10px;background:#e2e8f0;border-radius:6px;overflow:hidden}.barra div{height:10px;background:#16a34a;width:0}
#modal{position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;z-index:9}
#modal.oculto{display:none}#modal .caixa{background:#fff;border-radius:10px;padding:16px;max-width:460px;width:92%}
.grade{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px}
.grade div{border:1px solid var(--b);border-radius:8px;padding:6px 8px}.grade b{display:block;font-size:16px}
@media(max-width:700px){main{padding:8px}td.t{min-width:150px}}
</style></head><body>
<header><b>TMP10 · <span>Central de Promoções</span></b><button id="bShopee" style="background:#ee4d2d;font-weight:700">🟠 Shopee: anúncios, promoções e estoque</button><span id="quem" class="muted" style="color:#cbd5e1"></span></header>
<script src="/promocoes/editor.js" defer></script>
<main>
<div id="msg"></div>
${habilitada ? '' : '<section><div class="aviso">A Central de Promoções está <b>desligada</b> neste servidor.</div></section>'}
<section id="secModo" class="oculto"><div class="aviso" id="avisoModo"></div></section>

<section id="secEntrando" class="oculto"><p class="muted">Entrando com a sua sessão do TMP10…</p></section>
<section id="secLogin"><h2>Entrar</h2><p class="muted">Mesmo login do TMP10. A sessão fica só nesta aba. (Aberta pelo botão PROMOÇÕES do sistema, a entrada é automática.)</p>
<div class="linha"><input id="lu" placeholder="e-mail ou usuário" autocomplete="username"><input id="ls" type="password" placeholder="senha" autocomplete="current-password"><button id="bEntrar">Entrar</button></div></section>

<div id="area" class="oculto">
<section><div class="linha"><b>Conta</b><select id="conta"></select><button class="sec" id="bSinc">Atualizar anúncios do Mercado Livre</button><span id="sinc" class="muted"></span></div>
<div id="contaAviso" class="aviso oculto"></div></section>

<section><h2>Promoção</h2>
<div class="linha"><b>Qual promoção?</b> <select id="pSel" style="min-width:320px"><option value="">Desconto próprio — você escolhe o %</option></select> <span id="pSelInfo" class="muted"></span></div>
<div id="blocoProprio">
<div class="linha">Desconto geral <input id="dGeral" type="number" step="0.01" min="5" max="79.99" placeholder="%"> % <span class="muted">(Mercado Livre: de 5% a 79,99%)</span>
 · início <input id="dIni" type="date"> · término <input id="dFim" type="date"> <span class="muted">(desconto próprio: até 14 dias)</span>
 · margem mínima <input id="dMin" type="number" step="0.1" placeholder="%"> % <button id="bGeral">Aplicar</button></div>
<div class="muted">O desconto individual (na lista) tem prioridade sobre o geral. Trocar o geral nunca apaga ajustes individuais sem perguntar.</div></div></section>
<section id="secCampSel" class="oculto"><div id="campSel"><h2 id="campTit"></h2><p class="muted" id="campInfo"></p>
<div class="linha"><button class="sec" id="cTodos">Marcar os 50 de maior lucro</button><button class="sec" id="cNenhum">Desmarcar</button><button class="sec" id="cReav">Reavaliar agora (sem enviar)</button><span id="cN" class="muted"></span></div>
<div class="rolar"><table id="campTab"></table></div>
<div class="linha" style="margin-top:10px"><button class="grande" id="cEntrar">ATIVAR NESTA PROMOÇÃO</button><span class="muted">confere cada anúncio de novo no Mercado Livre e só envia os que dão lucro (até 50 por vez)</span></div><div id="campRes"></div></div></section>

<section id="secPesq"><h2>Pesquisa</h2>
<div class="linha"><input id="q" placeholder="nome, SKU, código do anúncio, categoria ou marca" style="flex:1;min-width:220px">
<select id="filtro"><option value="todos">Todos os anúncios</option><option value="sem_promocao">Sem promoção</option><option value="em_promocao">Já em promoção</option>
<option value="com_campanhas">Com campanhas disponíveis</option><option value="elegiveis">Elegíveis</option><option value="inelegiveis">Inelegíveis</option><option value="encerradas">Promoção encerrada/inativa</option></select>
<select id="fEstoque" title="estoque disponível no Mercado Livre"><option value="todos">Todos os produtos</option><option value="com_estoque">Somente com estoque</option><option value="sem_estoque">Somente sem estoque</option></select>
<button id="bPesq">Pesquisar</button><button class="sec" id="bMais">Mais filtros</button><button class="sec" id="bTipo">Premium para Clássico</button></div>
<div id="maisFiltros" class="linha oculto"><input id="fCat" placeholder="categoria (ID)" size="12"><input id="fMarca" placeholder="marca" size="12"><input id="fSku" placeholder="SKU" size="10">
preço <input id="fPmin" type="number" placeholder="mín"><input id="fPmax" type="number" placeholder="máx"> estoque <input id="fEmin" type="number" placeholder="mín"><input id="fEmax" type="number" placeholder="máx">
margem atual % <input id="fMmin" type="number" placeholder="mín"><input id="fMmax" type="number" placeholder="máx"></div>
<div class="linha"><span class="cont"><span id="nSel">0</span> selecionado(s)</span> <span id="nAprov" class="muted"></span> ·
<button class="sec" id="sPag">Selecionar a página</button><button class="sec" id="sFiltro">Selecionar todos do filtro (<span id="nFiltro">0</span>)</button>
<button class="sec" id="sSem">Selecionar todos sem promoção</button><button class="sec" id="sEleg" title="só anúncios APROVADOS pela regra (sem campanha, margem e custo ok)">Selecionar só elegíveis</button>
<button class="sec" id="rFiltro">Tirar os do filtro</button><button class="sec" id="sLimpar">Limpar seleção</button></div>
<div id="resumoPag" class="linha muted"></div>
<div class="tabela"><table><thead><tr><th class="t"><input type="checkbox" id="chkPag" title="página"></th><th class="t">Produto</th><th class="t">SKU</th><th class="t">Promoção atual</th>
<th>Preço</th><th>Desconto %</th><th>Preço promo</th><th>Lucro R$</th><th>Margem %</th><th>R$ desc.</th><th>Custo</th><th>Comissão</th><th>Taxas</th><th>Frete</th><th>Embalagem</th><th>Impostos</th><th>Outros</th>
<th>Líquido a receber</th></tr></thead><tbody id="lista"><tr><td class="t" colspan="18">—</td></tr></tbody></table></div>
<div class="linha"><button class="sec" id="pAnt">‹ Anterior</button><span id="pInfo" class="muted"></span><button class="sec" id="pProx">Próxima ›</button></div></section>

<section id="secAtivar"><div class="linha"><button class="grande" id="bAtivar">ATIVAR PROMOÇÕES</button><span class="muted">revalida cada anúncio no Mercado Livre, mostra o resumo e os alertas de prejuízo, e só envia depois que você confirmar</span></div>
<div id="painel" class="oculto"><div class="barra"><div id="barra"></div></div><div id="pTxt" class="muted" style="margin:6px 0"></div><div class="grade" id="grade"></div><div class="linha" id="pAcoes"></div><div id="pItens"></div></div></section>

<section><h2>Campanhas do Mercado Livre para esta conta</h2><div class="linha"><button class="sec" id="bCamp">Consultar campanhas</button><span class="muted">lista das promoções da conta; "Ver anúncios" abre a promoção lá em cima, no campo "Qual promoção?"</span></div><div id="camp" class="muted"></div></section>
<section id="secRel"><h2>⚡ Promoções automáticas do Mercado Livre</h2>
<p class="muted">Entra SÓ nas promoções que deixam a margem mínima livre (descontando comissão, taxas, envio, imposto, custo e embalagem): Oferta Relâmpago, campanhas do ML (Natal, Férias…), campanhas cofinanciadas (o ML paga parte do desconto) e as campanhas criadas pela loja. Prejuízo nunca entra. Quando o ML deixa escolher o preço, usa o maior aceito (menor desconto). Rodada automática 3 vezes por dia: 1h, 13h e 17h. Desconto próprio continua pela Central, acima.<span id="rTipos"></span></p>
<div id="relModo" class="aviso"></div>
<div class="linha"><label><input type="checkbox" id="rLig"> Automático ligado nesta conta</label>
· margem mínima <input type="number" id="rMin" step="0.5" min="0" max="90">%
· alvo <input type="number" id="rAlvo" step="0.5" min="0" max="90">%
· estoque por Relâmpago até <input type="number" id="rEst" step="1" min="1" max="10000"> un.
· limite <input type="number" id="rLimR" step="1" min="1" max="200"> por rodada / <input type="number" id="rLimD" step="1" min="1" max="5000"> por dia
<button id="rSalvar">Salvar</button></div>
<div class="linha"><button class="sec" id="rAval">Avaliar agora (não envia)</button><button id="rRodar">Entrar agora</button><button class="perigo" id="rPausa">Pausar</button><span id="rStatus" class="muted"></span></div>
<div id="rResumo" class="grade" style="margin:8px 0"></div>
<div class="linha"><b>Última avaliação</b><select id="rFiltro"><option value="">todas</option><option value="ok">com lucro / entrou</option><option value="bloqueado">bloqueadas</option></select></div>
<div id="rLista" class="tabela muted">—</div>
<div style="margin-top:12px;border-top:1px solid #e2e8f0;padding-top:10px"><b>Desconto próprio automático</b> <span class="muted">todo dia às 2h30: anúncio ativo sem nenhuma promoção recebe de 5% a 20% de desconto por 30 dias, sempre com 30% livre</span>
<div class="linha" style="margin-top:6px"><button class="sec" id="daAval">Conferir agora (não envia)</button><button id="daRodar">Conferir e colocar agora</button><span id="daStatus" class="muted"></span></div>
<div id="daLista" class="tabela muted">—</div></div>
<div style="margin-top:12px;border-top:1px solid #e2e8f0;padding-top:10px"><b>Anúncios parados</b> <span class="muted">30 dias sem vender: baixa até sobrar 30% livre já com o Ads, mesmo em campanha. O preço cheio não muda.</span>
<div class="linha" style="margin-top:6px"><label for="paAds">Peso do Ads nesta conta</label> <input type="number" id="paAds" step="0.5" min="0" max="60" style="width:80px">% <label for="paModo">Até onde baixar</label> <select id="paModo"><option value="normal">30% livre com o Ads</option><option value="liberar">Liberar: tudo que não der prejuízo</option></select> <button class="sec" id="paConf">Conferir agora (não envia)</button><button id="paBaixar">Baixar os marcados</button><button class="sec" id="paLigar">Ligar todo dia às 2h</button></div>
<div class="linha oculto" id="paGrupos" style="margin-top:6px"><b>Marcar:</b><button class="sec" id="paG1">Grupo 1 · com Ads</button><button class="sec" id="paG2">Grupo 2 · só fora do Ads</button><button class="sec" id="paG3">Grupo 3 · só fora do Ads, sobra mínima</button><button class="sec" id="paCopiar">Copiar códigos marcados</button></div>
<div id="paStatus" class="muted" style="margin-top:6px"></div><div id="paLista" class="tabela muted">—</div></div>
<div style="margin-top:12px;border-top:1px solid #e2e8f0;padding-top:10px"><b>Promoção de fim de semana · telas de ralo</b> <span class="muted">toda sexta, sábado e domingo: todos os anúncios de tela de ralo, com 10% livre já com o Ads. Na segunda o preço volta. O preço cheio não muda.</span>
<div class="linha" style="margin-top:6px"><label for="fsAds">Peso do Ads nesta conta</label> <input type="number" id="fsAds" step="0.5" min="0" max="60" style="width:80px">% <button class="sec" id="fsConf">Conferir agora (não envia)</button><button id="fsLigar">Ligar todo fim de semana</button><button class="sec oculto" id="fsSalvar">Salvar os marcados</button><button class="sec oculto" id="fsColocar">Colocar agora</button><button class="perigo oculto" id="fsEncerrar">Desligar e voltar os preços</button></div>
<div id="fsStatus" class="muted" style="margin-top:6px"></div><div id="fsLista" class="tabela muted">—</div></div>
<div class="linha" style="margin-top:8px"><b>Histórico de adesões</b><button class="sec" id="rHist">Atualizar</button></div>
<div id="rHistLista" class="tabela muted">—</div>
</section>
<section><h2>Histórico</h2><div class="linha"><button class="sec" id="bHist">Atualizar histórico</button></div><div id="hist" class="muted">—</div></section>
</div>
</main>
<div id="modal" class="oculto"><div class="caixa"><div id="mTxt"></div><div class="linha" id="mAcoes" style="justify-content:flex-end;margin-top:12px"></div></div></div>
<script>
(function(){
var progresso=null, token=null, conta=null, pagina=1, porPagina=50, totalFiltro=0, linhas=[], loteAtual=null, timerLote=null, timerSinc=null;
function $(i){return document.getElementById(i)}
function el(t,txt,cls){var e=document.createElement(t);if(txt!==undefined&&txt!==null)e.textContent=String(txt);if(cls)e.className=cls;return e}
function msg(t,ok){var m=$('msg');m.textContent='';var d=el('div',t,ok?'s':'e');m.appendChild(d);setTimeout(function(){if(m.firstChild===d)m.textContent=''},9000)}
function api(metodo,caminho,corpo){var h={'content-type':'application/json'};if(token)h.authorization='Bearer '+token;
  return fetch(caminho,{method:metodo,headers:h,body:corpo?JSON.stringify(corpo):undefined}).then(function(r){return r.json().catch(function(){return {ok:false,error:'Resposta inválida'}}).then(function(j){j._status=r.status;return j})})}
function brl(v){return v===null||v===undefined?'—':Number(v).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})}
function pct(v){return v===null||v===undefined?'—':Number(v).toLocaleString('pt-BR',{maximumFractionDigits:2})+'%'}
function modal(texto,botoes,campo){var t=$('mTxt');t.textContent='';String(texto).split('\\n').forEach(function(l){t.appendChild(el('p',l))});var inp=null;
  if(campo){inp=el('input');inp.placeholder=campo;inp.style.width='100%';t.appendChild(inp)}
  var a=$('mAcoes');a.textContent='';botoes.forEach(function(b){var x=el('button',b[0],b[2]||'');x.onclick=function(){$('modal').classList.add('oculto');if(b[1])b[1](inp?inp.value:null)};a.appendChild(x)});$('modal').classList.remove('oculto');if(inp)inp.focus()}
function u(p){return '/api/promocoes/contas/'+encodeURIComponent(conta)+p}
function filtros(){var f={q:$('q').value,filtro:$('filtro').value,estoque:$('fEstoque').value,categoria:$('fCat').value,marca:$('fMarca').value,sku:$('fSku').value,preco_min:$('fPmin').value,preco_max:$('fPmax').value,estoque_min:$('fEmin').value,estoque_max:$('fEmax').value,margem_min:$('fMmin').value,margem_max:$('fMmax').value};
  Object.keys(f).forEach(function(k){if(f[k]===''||f[k]===null)delete f[k]});return f}
function qs(o){return Object.keys(o).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(o[k])}).join('&')}

$('bEntrar').onclick=function(){var us=$('lu').value.trim(),s=$('ls').value;if(!us||!s)return msg('Preencha login e senha.');
  api('POST',us.indexOf('@')>=0?'/api/comandos/entrar':'/api/conta/entrar-usuario',{usuario:us,senha:s}).then(function(j){$('ls').value='';
    if(!j.ok||!j.sessao)return msg(j.error||'Não foi possível entrar.');entrarComToken(j.sessao.access_token)})};
// ── entrada direta pelo ERP (postMessage) ──
var ORIGENS_ERP=${JSON.stringify(origensErp)}, entrou=false;
function pedirSessaoAoErp(){if(!window.opener||window.opener.closed)return false;
  ORIGENS_ERP.forEach(function(o){try{window.opener.postMessage({tipo:'tmp10-promocoes-pronta'},o)}catch(e){}});return true}
window.addEventListener('message',function(e){
  if(ORIGENS_ERP.indexOf(e.origin)<0||!window.opener||e.source!==window.opener)return;
  var d=e.data||{};if(d.tipo!=='tmp10-sessao'||typeof d.access_token!=='string'||d.access_token.length<20)return;
  if(entrou){token=d.access_token;return} // renovação da sessão (o ERP renova sozinho)
  entrarComToken(d.access_token)});
// Central Shopee: página do MESMO servidor, aberta por este botão; recebe a sessão só da janela que a abriu e só desta origem
var janShopee=null;$('bShopee').onclick=function(){janShopee=window.open('/shopee-central')};
window.addEventListener('message',function(e){if(e.origin!==location.origin||!janShopee||e.source!==janShopee||!token)return;
  if((e.data||{}).tipo==='tmp10-shopee-pronta')janShopee.postMessage({tipo:'tmp10-sessao',access_token:token},location.origin)});
if(pedirSessaoAoErp()){$('secEntrando').classList.remove('oculto');$('secLogin').classList.add('oculto');
  setTimeout(function(){if(!entrou){$('secEntrando').classList.add('oculto');$('secLogin').classList.remove('oculto')}},6000)}
setInterval(function(){if(entrou)pedirSessaoAoErp()},20*60*1000); // pede a sessão renovada ao ERP a cada 20 min
var modoAtual='simulacao';
function mostrarModo(){api('GET','/api/promocoes/execucao').then(function(j){if(!j.ok)return;modoAtual=j.execucao;var a=$('avisoModo');a.textContent='';
  var t={real:['ATIVAÇÃO REAL: ','ao clicar em Confirmar, os descontos são ENVIADOS ao Mercado Livre (sem PIN e sem aprovação de outra pessoa). As travas de custo, margem mínima e limite de prejuízo continuam valendo.'],
    simulacao:['Modo SIMULAÇÃO: ','confirmar não envia nada ao Mercado Livre. Para ativar de verdade, o administrador põe "Ativar promoções" em modo ativo na Central de Comandos.'],
    bloqueada_servidor:['Envio real bloqueado no servidor: ','a ação está em modo ativo, mas o servidor ainda não permite execução real. A confirmação será recusada sem enviar nada.'],
    desligada:['Ativação desligada: ','a Central de Comandos ou a ação "Ativar promoções" está desligada.']}[j.execucao];
  if(!t)return;a.appendChild(el('b',t[0]));a.appendChild(document.createTextNode(t[1]));a.className='aviso'+(j.execucao==='real'?' real':'');$('secModo').classList.remove('oculto')})}
function entrarComToken(tk){token=tk;entrou=true;$('secEntrando').classList.add('oculto');
    return api('GET','/api/conta/me').then(function(m){if(m.ok)$('quem').textContent=(m.usuario&&m.usuario.name||'')+' · '+(m.empresa&&m.empresa.nome_empresa||'');
      return api('GET','/api/promocoes/contas')}).then(function(c){if(!c||!c.ok)return msg(c&&c.error||'Sem acesso.');
      $('secLogin').classList.add('oculto');$('area').classList.remove('oculto');var s=$('conta');s.textContent='';
      c.contas.forEach(function(x){var o=el('option',x.apelido+' — '+(x.plataforma==='shopee'?'Shopee':'Mercado Livre')+(x.suportada?'':' (não suportada ainda)'));o.value=x.id;o.dataset.aviso=x.aviso||'';o.dataset.ok=x.suportada?'1':'';s.appendChild(o)});
      trocarConta();mostrarModo()})}
$('conta').onchange=trocarConta;
function trocarConta(){var o=$('conta').selectedOptions[0];if(!o)return;conta=o.value;$('contaAviso').textContent=o.dataset.aviso;$('contaAviso').classList.toggle('oculto',!o.dataset.aviso);
  if(!o.dataset.ok){$('lista').textContent='';return}pagina=1;verSinc();carregar();historico();atualizarResumo();relampago();descontoAuto();$('paAds').value='';$('paModo').value='normal';paModoLido=false;$('paGrupos').classList.add('oculto');$('paLista').textContent='—';paradosTela();$('fsAds').value='';$('fsLista').textContent='—';fsVisto=null;fsTela();carregarPromocoes()}

// sincronização
$('bSinc').onclick=function(){api('POST',u('/sincronizar')).then(function(j){if(!j.ok)return msg(j.error);msg(j.ja_em_andamento?'A atualização já está em andamento.':'Atualização iniciada.',true);verSinc()})};
function verSinc(){clearTimeout(timerSinc);api('GET',u('/sincronizacao')).then(function(j){var s=j.sincronizacao;if(!j.ok||!s){$('sinc').textContent='Ainda não atualizado: clique em "Atualizar anúncios".';return}
  $('sinc').textContent=s.estado==='em_andamento'?('Atualizando: '+s.processados+' de '+s.total+' anúncios…'):(s.estado==='concluida'?('Atualizado em '+new Date(s.concluido_em).toLocaleString('pt-BR')+' · '+s.total+' anúncios'+(s.erros?' · '+s.erros+' com erro':'')):('Falhou: '+(s.mensagem||'')));
  if(s.estado==='em_andamento')timerSinc=setTimeout(function(){verSinc();carregar()},4000)})}

// rascunho (desconto geral)
$('bGeral').onclick=function(){gravarGeral(undefined)};
function gravarGeral(substituir){var b={desconto_geral:$('dGeral').value===''?null:Number($('dGeral').value),inicio:$('dIni').value,fim:$('dFim').value,margem_minima:$('dMin').value===''?null:Number($('dMin').value)};
  if(substituir!==undefined)b.substituir_individuais=substituir;
  api('PUT',u('/rascunho'),b).then(function(j){if(j.pede_confirmacao)return modal(j.error,[['Substituir os ajustes individuais',function(){gravarGeral(true)},'perigo'],['Manter os individuais',function(){gravarGeral(false)}],['Cancelar',null,'sec']]);
    if(!j.ok)return msg(j.error);msg('Desconto geral gravado.',true);carregar();atualizarResumo()})}

// pesquisa
$('bTipo').onclick=function(){if(!conta)return msg('Escolha a conta.');if(!window.TMP10Editor||!window.TMP10Editor.tipos)return msg('A tela não carregou. Recarregue a página.');window.TMP10Editor.tipos({api:api,conta:conta,aoMudar:carregar})};
$('bPesq').onclick=function(){pagina=1;carregar()};$('fEstoque').onchange=function(){pagina=1;carregar()};$('q').onkeydown=function(e){if(e.key==='Enter'){pagina=1;carregar()}};
$('bMais').onclick=function(){$('maisFiltros').classList.toggle('oculto')};
$('pAnt').onclick=function(){if(pagina>1){pagina--;carregar()}};$('pProx').onclick=function(){if(pagina*porPagina<totalFiltro){pagina++;carregar()}};
function carregar(){if(!conta)return;var f=filtros();f.pagina=pagina;f.por_pagina=porPagina;
  api('GET',u('/anuncios?'+qs(f))).then(function(j){if(!j.ok)return msg(j.error);linhas=j.anuncios;totalFiltro=j.total;$('nFiltro').textContent=j.total;$('nSel').textContent=j.selecionados;
    var r=j.rascunho||{};if(document.activeElement!==$('dGeral'))$('dGeral').value=r.desconto_geral===null||r.desconto_geral===undefined?'':r.desconto_geral;$('dIni').value=r.inicio||'';$('dFim').value=r.fim||'';$('dMin').value=r.margem_minima===null||r.margem_minima===undefined?'':r.margem_minima;
    $('pInfo').textContent='Página '+j.pagina+' de '+Math.max(1,Math.ceil(j.total/porPagina))+' · '+j.total+' anúncio(s) no filtro';desenhar({});
    if(linhas.length)api('POST',u('/calcular'),{item_ids:linhas.map(function(a){return a.item_id})}).then(function(c){if(!c.ok)return msg(c.error);var m={};c.itens.forEach(function(i){m[i.item_id]=i});desenhar(m)})})}
function tagPromo(a){var cls=a.situacao_promo==='sem_promocao'?'sem':(a.situacao_promo==='compartilhado'||a.situacao_promo==='financiada_marketplace'?'cof':'camp');var s=el('span',a.rotulo_promo||'não consultado','tag '+cls);
  var at=(a.ativas||[]).map(function(p){var n=TIPOS_MANUAIS[p.tipo_ml]||(p.tipo_ml==='PRICE_DISCOUNT'?'Desconto próprio':p.tipo_ml);return p.nome?p.nome+' ('+n+')':n});
  if(!at.length)return s;var w=el('span');w.appendChild(s);w.appendChild(el('div','Em: '+at.join(' · '),'muted'));return w}
function desenhar(calcs){var tb=$('lista');tb.textContent='';if(!linhas.length){var tr=el('tr');var td=el('td','Nenhum anúncio. Atualize os anúncios ou mude o filtro.','t');td.colSpan=18;tr.appendChild(td);tb.appendChild(tr);return}
  linhas.forEach(function(a){var c=calcs[a.item_id],k=c&&c.calculo,tr=el('tr',null,k?k.situacao:'indisponivel');
    var tdc=el('td',null,'t'),chk=el('input');chk.type='checkbox';chk.checked=a.selecionado;chk.onchange=function(){selecionar(chk.checked?'adicionar':'remover',{ids:[a.item_id],modo:'individual'})};tdc.appendChild(chk);tr.appendChild(tdc);
    var tdp=el('td',null,'t');tdp.appendChild(el('div',a.titulo));tdp.appendChild(el('div',a.item_id+(a.elegivel===false?' · inelegível: '+(a.motivo_inelegivel||''):'')+(a.qtd_candidatas?' · '+a.qtd_candidatas+' campanha(s) disponível(is)':''),'muted'));
    var be=el('button','Editar anúncio','sec');be.style.cssText='font-size:12px;padding:3px 9px;margin-top:4px';be.onclick=function(){if(!window.TMP10Editor)return msg('A tela de edição não carregou. Recarregue a página.');window.TMP10Editor.abrir({api:api,token:function(){return token},conta:conta,item:a.item_id,aoMudar:carregar})};tdp.appendChild(be);tr.appendChild(tdp);
    tr.appendChild(el('td',a.sku||'—','t'));var tdt=el('td',null,'t');tdt.appendChild(tagPromo(a));
    if(c&&c.calculo!==undefined&&c.aprovado!==undefined){tdt.appendChild(el('div'));tdt.appendChild(el('span',c.aprovado?'APROVADO':(c.bloqueio==='prejuizo'?'PREJUÍZO — confirma no envio':'BLOQUEADO'),'tag '+(c.aprovado?'ok':(c.bloqueio==='prejuizo'?'av':'bl'))))}tr.appendChild(tdt);
    tr.appendChild(el('td',brl(a.preco)));
    var tdd=el('td'),inp=el('input');inp.type='number';inp.step='0.01';inp.min='5';inp.max='79.99';inp.style.width='72px';
    inp.value=a.desconto_individual!==null&&a.desconto_individual!==undefined?a.desconto_individual:(k?k.desconto_pct:'');inp.title=a.desconto_individual!==null?'desconto individual':'desconto geral';
    if(a.desconto_individual!==null&&a.desconto_individual!==undefined)inp.style.borderColor='#1d4ed8';inp.disabled=!a.selecionado;if(!a.selecionado)inp.title='selecione o anúncio para ajustar';
    inp.onchange=function(){ajustar(a.item_id,{desconto:inp.value===''?null:Number(inp.value)})};tdd.appendChild(inp);tr.appendChild(tdd);
    tr.appendChild(el('td',brl(k&&k.preco_promocional)));tr.appendChild(el('td',brl(k&&k.lucro),'res'));tr.appendChild(el('td',k?pct(k.margem_pct):'—','res'));
    [k&&k.valor_desconto,k&&k.custo_produto,k&&k.comissao,k&&k.taxas,k?(k.frete===null?null:k.frete+(k.frete_produto||0)):null,k&&k.embalagem,k&&k.impostos,k&&k.outros,k&&k.liquido_receber].forEach(function(v){tr.appendChild(el('td',brl(v)))});tb.appendChild(tr);
    if(k&&k.situacao==='indisponivel'){var ti=el('tr',null,'bloq');var d0=el('td',c.motivo_bloqueio||('Cálculo indisponível: '+k.pendencias.join('; ')),'t');d0.colSpan=18;ti.appendChild(d0);tb.appendChild(ti)}
    if(c&&c.bloqueio==='inelegivel'){var tn=el('tr',null,'bloq');var dn=el('td',c.motivo_bloqueio,'t');dn.colSpan=18;tn.appendChild(dn);tb.appendChild(tn)}
    if(c&&c.bloqueio==='margem_minima'&&k&&k.situacao!=='prejuizo'){var tm=el('tr',null,'bloq');var dm=el('td',c.motivo_bloqueio+' Reduza o desconto no campo da linha ou ajuste a margem mínima.','t');dm.colSpan=18;tm.appendChild(dm);tb.appendChild(tm)}
    if(k&&k.situacao==='prejuizo'){var ta=el('tr',null,'alerta');var d=el('td');d.colSpan=18;d.appendChild(el('b','ATENÇÃO — ESTE PRODUTO TERÁ PREJUÍZO'));
      d.appendChild(el('span',' · Desconto atual: '+pct(k.desconto_pct)+' · Resultado previsto: '+pct(k.margem_pct)+' de margem líquida (R$ '+brl(k.lucro)+'). Altere o desconto no campo da linha acima'+(a.selecionado&&c.bloqueio!=='margem_minima'?' ou ':'.')));
      if(c.bloqueio==='margem_minima'){d.appendChild(el('b',' '+c.motivo_bloqueio+' A margem mínima configurada bloqueia este anúncio mesmo confirmando o prejuízo.'))}
      else if(c.bloqueio==='prejuizo_limite'){d.appendChild(el('b',' '+c.motivo_bloqueio+' Nenhuma confirmação libera: reduza o desconto.'))}
      else if(a.selecionado){d.appendChild(el('b',' Dentro do limite: entra no lote, e você vê este valor no alerta e confirma (ou não) na hora de enviar.'))}
      ta.appendChild(d);tb.appendChild(ta)}
    if(c&&c.avisos&&c.avisos.length&&k&&k.situacao!=='indisponivel'){var tw=el('tr');var dw=el('td',c.avisos.join(' · '),'t');dw.colSpan=18;dw.className='t muted';tw.appendChild(dw);tb.appendChild(tw)}
  });$('chkPag').checked=linhas.length&&linhas.every(function(a){return a.selecionado});
  var ap=0,bm=0,bc=0,bp=0,bd=0,bi=0,tot=0;linhas.forEach(function(a){var c=calcs[a.item_id];if(!c||c.aprovado===undefined)return;tot++;if(c.aprovado)ap++;else if(c.bloqueio==='margem_minima')bm++;else if(c.bloqueio==='sem_custo')bc++;else if(c.bloqueio==='prejuizo')bp++;else if(c.bloqueio==='inelegivel')bi++;else bd++});
  $('resumoPag').textContent=tot?('Nesta página: '+ap+' aprovado(s) · '+(tot-ap)+' bloqueado(s) — margem abaixo da mínima: '+bm+' · sem custo cadastrado: '+bc+' · prejuízo sem autorização: '+bp+' · inelegível/em campanha: '+bi+' · outros dados: '+bd):''}
function ajustar(item,b){api('PUT',u('/anuncios/'+encodeURIComponent(item)),b).then(function(j){if(!j.ok)return msg(j.error);
  var a=linhas.filter(function(x){return x.item_id===item})[0];if(a&&'desconto' in b)a.desconto_individual=b.desconto;if(a)a.selecionado=true;
  atualizarResumo();var m={};var calc=j.item;api('POST',u('/calcular'),{item_ids:linhas.map(function(x){return x.item_id})}).then(function(c){if(c.ok)c.itens.forEach(function(i){m[i.item_id]=i});if(calc)m[item]=calc;desenhar(m)})})}

// seleção
var MOTIVOS={inelegivel:'em campanha/promoção do ML ou inelegível',margem_minima:'margem abaixo da mínima',sem_custo:'sem custo cadastrado',prejuizo:'prejuízo (você confirma no envio)',prejuizo_limite:'prejuízo acima do limite máximo',dados:'dados insuficientes',sem_desconto:'sem desconto definido'};
function txtMotivos(m){return Object.keys(m||{}).map(function(k){return (MOTIVOS[k]||k)+': '+m[k]}).join(' · ')}
function mostrarResumo(r){if(!r)return;$('nSel').textContent=r.selecionados;$('nAprov').textContent='('+r.aprovados+' aprovado(s) · '+r.bloqueados+' bloqueado(s)'+(r.bloqueados?' — '+txtMotivos(r.por_motivo):'')+')'}
function atualizarResumo(){if(!conta)return;api('GET',u('/selecao/resumo')).then(function(j){if(j.ok)mostrarResumo(j.resumo)})}
function selecionar(acao,extra){var b={acao:acao};if(extra.ids)b.ids=extra.ids;if(extra.filtro)b.filtro=extra.filtro;if(extra.modo)b.modo=extra.modo;
  api('POST',u('/selecao'),b).then(function(j){if(!j.ok)return msg(j.error);mostrarResumo(j.resumo||{selecionados:j.selecionados,aprovados:0,bloqueados:0});
    if(j.aviso)msg(j.aviso);
    else if(acao==='adicionar'&&(extra.filtro||extra.modo==='pagina'))msg('Selecionados (só aprovados): '+j.afetados+(j.ignorados?' · ignorados por estarem bloqueados: '+j.ignorados+' — '+txtMotivos(j.ignorados_por_motivo):''),!j.ignorados);
    else if(acao==='remover'&&extra.filtro)msg('Retirados: '+j.afetados,true);else if(acao==='limpar')msg('Seleção limpa',true);
    else if(j.validacao&&j.validacao.aviso)msg(j.validacao.aviso);carregar()})}
$('chkPag').onchange=function(){selecionar($('chkPag').checked?'adicionar':'remover',{ids:linhas.map(function(a){return a.item_id}),modo:'pagina'})};
$('sPag').onclick=function(){selecionar('adicionar',{ids:linhas.map(function(a){return a.item_id}),modo:'pagina'})};
$('sFiltro').onclick=function(){selecionar('adicionar',{filtro:filtros()})};
$('sSem').onclick=function(){var f=filtros();f.filtro='sem_promocao';selecionar('adicionar',{filtro:f})};
$('sEleg').onclick=function(){var f=filtros();f.filtro='elegiveis';selecionar('adicionar',{filtro:f})};
$('rFiltro').onclick=function(){selecionar('remover',{filtro:filtros()})};
$('sLimpar').onclick=function(){modal('Limpar toda a seleção desta conta (inclusive descontos individuais)?',[['Limpar',function(){selecionar('limpar',{})},'perigo'],['Cancelar',null,'sec']])};

// ATIVAR
$('bAtivar').onclick=function(){modal('Preparar as promoções dos anúncios selecionados?\\nO TMP10 vai revalidar cada anúncio no Mercado Livre, deixar de fora o que não passa nas travas (custo, margem mínima, limite máximo de prejuízo, campanhas) e mostrar o resumo. NADA é enviado sem a sua confirmação.',
  [['Preparar e conferir',function(){api('POST',u('/lotes')).then(function(j){if(!j.ok){if(j.lote_id){acompanhar(j.lote_id)}return msg(j.error)}acompanhar(j.lote.id)})},''],['Cancelar',null,'sec']])};
function acompanhar(id){loteAtual=id;$('painel').classList.remove('oculto');clearTimeout(timerLote);
  api('GET','/api/promocoes/lotes/'+id).then(function(j){if(!j.ok)return msg(j.error);var l=j.lote,t=l.totais||{},c=j.contagem;
    $('barra').style.width=(l.estado==='preparando'?Math.round((t.selecionados||0)/Math.max(1,t.selecionados||1)*50):j.percentual)+'%';
    var txt={preparando:'Preparando: revalidando no Mercado Livre ('+(t.selecionados||0)+' conferidos)…',pronto:'Lote pronto: confira o resumo abaixo e confirme o envio.',sem_itens:'Nenhum anúncio ficou apto: veja os motivos.',
      aguardando_aprovacao:'Aguardando aprovação na Central de Comandos: outra pessoa autorizada aprova com o PIN em /central.',simulado:'Confirmado e SIMULADO: nada foi enviado ao Mercado Livre (modo simulação).',
      executando:(l.pausado?'PAUSADO — ':'')+'Enviando ao Mercado Livre: '+(c.ativado+c.rejeitado+c.erro)+' de '+(c.pendente+c.enviando+c.ativado+c.rejeitado+c.erro)+' anúncio(s) processado(s)…',
      concluido:'Concluído: '+c.ativado+' anúncio(s) com desconto ATIVADO no Mercado Livre.',
      parcial:'Concluído em parte: '+c.ativado+' ativado(s), '+c.rejeitado+' recusado(s) pelo Mercado Livre, '+c.erro+' com erro. Veja os motivos na lista.',
      recusado:'Recusado'+(j.comando&&j.comando.erro?': '+j.comando.erro:(l.erro?': '+l.erro:'.')),cancelado:'Cancelado.'+(l.erro?' '+l.erro:''),falhou:(l.comando_id?'Nenhum anúncio foi ativado: ':'A preparação falhou: ')+(l.erro||(j.comando&&j.comando.erro)||'veja os motivos na lista.')}[l.estado]||l.estado;
    $('pTxt').textContent=txt;var g=$('grade');g.textContent='';
    [['Selecionados',t.selecionados],['Incluídos no lote',c.incluido+c.simulado+c.pendente+c.enviando+c.ativado+c.rejeitado+c.erro],['Ativados no ML',c.ativado],['Rejeitados pelo ML',c.rejeitado],['Inelegíveis',c.inelegivel],
     ['Bloqueados: margem mínima',t.fora_margem||0],['Bloqueados: sem custo',t.fora_custo||0],['Bloqueados: limite de prejuízo',(t.fora_limite||0)+(t.fora_prejuizo||0)],['Fora: outros dados',t.fora_dados||0],['Com erro',c.erro],['Pendentes',c.pendente+c.enviando],['Simulados',c.simulado],['Com prejuízo (a confirmar)',(t.prejuizo_autorizado||0)+(t.prejuizo_total?' · R$ '+brl(t.prejuizo_total):'')],['Lucro previsto R$',brl(t.lucro_previsto)],['Conclusão',j.percentual+'%']]
      .forEach(function(x){var d=el('div');d.appendChild(el('span',x[0],'muted'));d.appendChild(el('b',x[1]===undefined?0:x[1]));g.appendChild(d)});
    var ac=$('pAcoes');ac.textContent='';
    if(l.estado==='pronto'){painelConfirmacao(l,t,ac)}
    if(l.estado==='aguardando_aprovacao'){var a=el('a','Abrir a Central de Comandos');a.href='/central';a.target='_blank';ac.appendChild(a)}
    if(l.estado==='executando'&&!l.pausado){var pz=el('button','Pausar envio','perigo');pz.onclick=function(){api('POST','/api/promocoes/lotes/'+id+'/pausar').then(function(r){msg(r.ok?'Envio pausado: o que falta fica pendente até você retomar.':r.error,r.ok);acompanhar(id)})};ac.appendChild(pz)}
    if(l.estado==='executando'&&l.pausado){var rp=el('button','Retomar envio','');rp.onclick=function(){api('POST','/api/promocoes/lotes/'+id+'/retomar').then(function(r){msg(r.ok?'Retomando (o que já foi ativado não é reenviado).':r.error,r.ok);acompanhar(id)})};ac.appendChild(rp)}
    if(l.estado==='executando'){var nProc=c.ativado+c.rejeitado+c.erro;if(!progresso||progresso.id!==id||progresso.n!==nProc)progresso={id:id,n:nProc,t:Date.now()}}
    if(l.estado==='executando'&&!l.pausado&&progresso&&Date.now()-progresso.t>3*60*1000){var rt=el('button','Retomar envio interrompido','sec');rt.onclick=function(){api('POST','/api/promocoes/lotes/'+id+'/retomar').then(function(r){msg(r.ok?'Retomando o envio (o que já foi ativado não é reenviado).':r.error,r.ok);acompanhar(id)})};ac.appendChild(rt)}
    if(['sem_itens','pronto','falhou'].indexOf(l.estado)>=0){var cx=el('button','Cancelar lote','sec');cx.onclick=function(){api('POST','/api/promocoes/lotes/'+id+'/cancelar').then(function(){acompanhar(id)})};ac.appendChild(cx)}
    if(l.estado!=='preparando')listarItensLote(id);else $('pItens').textContent='';
    if(['preparando','aguardando_aprovacao','executando'].indexOf(l.estado)>=0)timerLote=setTimeout(function(){acompanhar(id)},4000);else historico()})}

// LISTA DOS ANÚNCIOS DO LOTE (o que o botão "Ver" do histórico mostra): cada anúncio, preço, desconto, lucro, situação e motivo.
var itensLote={id:null,pagina:1,estado:''};
var NOME_ESTADO={incluido:'no lote (não enviado)',ativado:'ATIVADO no ML',rejeitado:'recusado pelo ML',erro:'erro no envio',pendente:'aguardando envio',enviando:'enviando',simulado:'simulado',fora_prejuizo:'fora: prejuízo',fora_dados:'fora: dados/erro do ML',inelegivel:'inelegível'};
function listarItensLote(id){
  if(itensLote.id!==id)itensLote={id:id,pagina:1,estado:''};
  var q='?pagina='+itensLote.pagina+(itensLote.estado?'&estado='+encodeURIComponent(itensLote.estado):'');
  api('GET','/api/promocoes/lotes/'+id+'/itens'+q).then(function(j){if(loteAtual!==id)return;var box=$('pItens');box.textContent='';
    if(!j.ok)return box.appendChild(el('div',j.error,'muted'));
    var topo=el('div',null,'linha');topo.style.margin='10px 0 4px';topo.appendChild(el('b','Anúncios deste lote: '+j.total));
    var f=el('select');[['','Todas as situações']].concat(Object.keys(NOME_ESTADO).map(function(k){return [k,NOME_ESTADO[k]]})).forEach(function(o){var op=el('option',o[1]);op.value=o[0];if(o[0]===itensLote.estado)op.selected=true;f.appendChild(op)});
    f.onchange=function(){itensLote.estado=f.value;itensLote.pagina=1;listarItensLote(id)};topo.appendChild(f);box.appendChild(topo);
    if(!j.itens.length)return box.appendChild(el('div','Nenhum anúncio nesta situação.','muted'));
    var w=el('div','','tabela'),t=el('table'),h=el('tr');
    [['Anúncio','t'],['Preço',''],['Desconto',''],['Preço promocional',''],['Lucro previsto R$',''],['Margem',''],['Situação','t'],['Motivo / resposta do ML','t']].forEach(function(x){h.appendChild(el('th',x[0],x[1]))});t.appendChild(h);
    j.itens.forEach(function(it){var k=it.calculo||{},r=el('tr'),a=el('td',null,'t');
      a.appendChild(el('div',it.titulo||'—'));a.appendChild(el('div',it.item_id+(it.sku?' · '+it.sku:''),'muted'));r.appendChild(a);
      [brl(it.preco_original),pct(it.desconto_pct),brl(it.preco_promocional),brl(k.lucro),pct(k.margem_pct)].forEach(function(v){r.appendChild(el('td',v))});
      var st=el('td',null,'t'),tg=el('span',NOME_ESTADO[it.estado]||it.estado,'tag'+(it.estado==='ativado'?' ok':''));st.appendChild(tg);r.appendChild(st);
      r.appendChild(el('td',it.erro||it.motivo||(it.estado==='ativado'?'Desconto ativo no Mercado Livre.':'—'),'t'));
      if(['rejeitado','erro'].indexOf(it.estado)>=0||(k.lucro!==undefined&&k.lucro<0))r.className='ruim';
      t.appendChild(r)});
    w.appendChild(t);box.appendChild(w);
    var pags=Math.ceil(j.total/100);if(pags>1){var nav=el('div',null,'linha');
      var ant=el('button','‹ Anterior','sec');ant.disabled=itensLote.pagina<=1;ant.onclick=function(){itensLote.pagina--;listarItensLote(id)};
      var prox=el('button','Próxima ›','sec');prox.disabled=itensLote.pagina>=pags;prox.onclick=function(){itensLote.pagina++;listarItensLote(id)};
      nav.appendChild(ant);nav.appendChild(el('span','Página '+itensLote.pagina+' de '+pags,'muted'));nav.appendChild(prox);box.appendChild(nav)}})}

// CONFIRMAÇÃO EXPLÍCITA (sem PIN, sem segunda pessoa). O servidor confere tudo de novo.
function painelConfirmacao(l,t,ac){
  var caixa=el('div');caixa.style.flex='1 1 100%';caixa.style.minWidth='0';ac.appendChild(caixa);
  caixa.appendChild(el('p',t.incluidos+' anúncio(s) no lote · período '+l.inicio+' a '+l.fim+' · lucro previsto total R$ '+brl(t.lucro_previsto)+' · limite de prejuízo: '+pct(t.limite_prejuizo_item_pct)+' por anúncio e R$ '+brl(t.limite_prejuizo_lote)+' no lote'));
  if(t.bloqueio_lote){var bq=el('div',null,'caixaBloq');bq.appendChild(el('b','ENVIO BLOQUEADO. '));bq.appendChild(document.createTextNode(t.bloqueio_lote));caixa.appendChild(bq);
    return}
  var temPrej=(t.prejuizo_autorizado||0)>0,ciente=null;
  function botoes(){var bt=el('button',modoAtual==='real'?'CONFIRMAR E ENVIAR AO MERCADO LIVRE':'Confirmar (SIMULAÇÃO — nada é enviado)',temPrej?'perigo':'grande');
    if(temPrej){bt.disabled=true;ciente.onchange=function(){bt.disabled=!ciente.checked}}
    bt.onclick=function(){bt.disabled=true;api('POST','/api/promocoes/lotes/'+l.id+'/confirmar',{confirmar:true,itens_hash:l.itens_hash,aceito_prejuizo:!!(ciente&&ciente.checked)}).then(function(r){
      if(!r.ok){msg(r.error);if(r.problemas)$('pTxt').textContent=r.error+' '+r.problemas.slice(0,10).join(' | ');bt.disabled=false}else msg((r.comando&&r.comando.estado==='executando'?'Confirmado: enviando ao Mercado Livre.':'Confirmado.')+(r.excluidos&&r.excluidos.length?' '+r.excluidos.length+' anúncio(s) ficaram fora porque o Mercado Livre deu erro ao conferir: '+r.excluidos.map(function(x){return x.item_id}).join(', ')+'.':''),true);acompanhar(l.id)})};
    caixa.appendChild(bt)}
  if(!temPrej)return botoes();
  api('GET','/api/promocoes/lotes/'+l.id+'/itens?prejuizo=1').then(function(j){var pz=el('div',null,'caixaPrej');
    pz.appendChild(el('b','ATENÇÃO: '+t.prejuizo_autorizado+' anúncio(s) com PREJUÍZO — total R$ '+brl(t.prejuizo_total)+' (dentro do limite máximo de R$ '+brl(t.limite_prejuizo_lote)+').'));
    pz.appendChild(el('p','Motivo: com o desconto escolhido, o preço promocional não cobre custo do produto, comissão, taxas, frete e impostos.','muted'));
    var tab=el('table'),h=el('tr');['Anúncio','Preço','Desconto','Preço promocional','Custo','Resultado','Margem'].forEach(function(x){h.appendChild(el('th',x,'t'))});tab.appendChild(h);
    ((j&&j.itens)||[]).forEach(function(i){var k=i.calculo||{},r=el('tr');[i.item_id+' '+(i.titulo||''),'R$ '+brl(i.preco_original),pct(i.desconto_pct),'R$ '+brl(i.preco_promocional),'R$ '+brl(k.custo_produto),'R$ '+brl(k.lucro),pct(k.margem_pct)].forEach(function(v,n){r.appendChild(el('td',v,n===0?'t':''))});tab.appendChild(r)});
    var w=el('div');w.style.overflowX='auto';w.appendChild(tab);pz.appendChild(w);
    var lb=el('label');ciente=el('input');ciente.type='checkbox';lb.appendChild(ciente);lb.appendChild(document.createTextNode(' Estou ciente do prejuízo de R$ '+brl(t.prejuizo_total)+' e quero continuar.'));pz.appendChild(lb);
    caixa.appendChild(pz);botoes()})}

$('bCamp').onclick=function(){api('GET',u('/campanhas')).then(function(j){var d=$('camp');d.textContent='';if(!j.ok)return d.textContent=j.error;if(!j.campanhas.length)return d.textContent='Nenhuma campanha disponível para esta conta agora.';
  var t=el('table'),h=el('tr');['','Campanha','Tipo','Situação','Período','Prazo de adesão','Participação ML / loja','Anúncios convidados'].forEach(function(x){h.appendChild(el('th',x,'t'))});t.appendChild(h);
  j.campanhas.forEach(function(c){var r=el('tr');var b=c.beneficios||{};var tdb=el('td',null,'t');if(TIPOS_MANUAIS[c.tipo]){var bv=el('button','Ver anúncios','sec');bv.onclick=function(){escolherPromo(c)};tdb.appendChild(bv)}else tdb.appendChild(el('span',c.tipo==='PRICE_DISCOUNT'?'use o Desconto acima':'não disponível','muted'));r.appendChild(tdb);[c.nome||c.id,c.tipo,c.status,(c.inicio||'').slice(0,10)+' → '+(c.fim||'').slice(0,10),(c.prazo_adesao||'').slice(0,10),
    (b.meli_percent!==undefined?b.meli_percent+'% / '+b.seller_percent+'%':'—'),c.candidatos_na_conta].forEach(function(x){r.appendChild(el('td',x,'t'))});
    t.appendChild(r)});var rl=el('div',null,'rolar');rl.appendChild(t);d.appendChild(rl)})};
// ── ESCOLHA MANUAL DE CAMPANHA ──
var TIPOS_MANUAIS={LIGHTNING:'Oferta Relâmpago',SMART_LIGHTNING:'Relâmpago cofinanciada',DEAL:'Campanha do ML',SELLER_CAMPAIGN:'Campanha da loja',SMART:'Campanha cofinanciada',PRICE_MATCHING:'Preço competitivo',UNHEALTHY_STOCK:'Estoque parado (Full)'};
var campAtual=null,campItens=[],campMarc={};
var SIT_CAMP={aprovado:['dá lucro','ok'],bloqueado:['bloqueado','bl'],recusado:['recusado pelo ML','bl'],ativado:['JÁ ESTÁ','ok'],ja_na_oferta:['já está em outra','sem']};
function abrirCampanha(c){campAtual=c;campMarc={};$('campTit').textContent=(c.nome?c.nome+' — ':'')+(TIPOS_MANUAIS[c.tipo]||c.tipo);$('campRes').textContent='';carregarCampanha()}
// campo "Qual promoção?" (topo): desconto próprio ou uma promoção do ML
var promosConta={};
function mostrarPromo(id){var c=promosConta[id];var proprio=!c;$('blocoProprio').classList.toggle('oculto',!proprio);$('secPesq').classList.toggle('oculto',!proprio);$('secAtivar').classList.toggle('oculto',!proprio);$('secCampSel').classList.toggle('oculto',proprio);
  $('pSelInfo').textContent=proprio?'':((c.fim?'até '+new Date(c.fim).toLocaleDateString('pt-BR')+' · ':'')+(c.prazo_adesao?'entrar até '+new Date(c.prazo_adesao).toLocaleDateString('pt-BR')+' · ':'')+'o preço vem da regra do Mercado Livre');if(c)abrirCampanha(c)}
$('pSel').onchange=function(){mostrarPromo($('pSel').value)};
function carregarPromocoes(){var sel=$('pSel');sel.length=1;sel.value='';promosConta={};mostrarPromo('');if(!conta)return;
  api('GET',u('/campanhas')).then(function(j){if(!j.ok)return;(j.campanhas||[]).forEach(function(c){if(!TIPOS_MANUAIS[c.tipo])return;promosConta[c.id]=c;var o=document.createElement('option');o.value=c.id;o.textContent=(c.nome?c.nome+' — '+TIPOS_MANUAIS[c.tipo]:TIPOS_MANUAIS[c.tipo])+(c.candidatos_na_conta?' · '+c.candidatos_na_conta+' convidados':'');sel.appendChild(o)})})}
function escolherPromo(c){promosConta[c.id]=c;var sel=$('pSel');if(![].some.call(sel.options,function(o){return o.value===c.id})){var o=document.createElement('option');o.value=c.id;o.textContent=(c.nome||c.id)+' — '+(TIPOS_MANUAIS[c.tipo]||c.tipo);sel.appendChild(o)}sel.value=c.id;mostrarPromo(c.id);window.scrollTo(0,$('pSel').getBoundingClientRect().top+window.scrollY-80)}
function carregarCampanha(){var c=campAtual;if(!c)return;$('campInfo').textContent='carregando…';
  api('GET',u('/campanhas/convidados?'+qs({campanha:c.id,tipo:c.tipo}))).then(function(j){if(!j.ok){$('campInfo').textContent=j.error;return}campItens=j.itens||[];
    var n={aprovado:0,ativado:0,bloqueado:0};campItens.forEach(function(a){n[a.situacao]=(n[a.situacao]||0)+1});
    $('campInfo').textContent=campItens.length?('Conta feita na última avaliação'+(j.avaliado_em?' ('+new Date(j.avaliado_em).toLocaleString('pt-BR')+')':'')+': '+n.ativado+' já estão nesta promoção, '+n.aprovado+' dão lucro e podem entrar, '+(n.bloqueado||0)+' bloqueados. Antes de enviar, cada anúncio escolhido é conferido de novo no Mercado Livre. O automático só entra com margem de '+brl(j.margem_minima_automatico)+'% ou mais; aqui você pode escolher qualquer um com lucro.'):'Nenhum anúncio desta promoção na última avaliação. Clique em "Reavaliar agora" e abra de novo em alguns minutos.';
    desenharCampanha()})}
function desenharCampanha(){var t=$('campTab');t.textContent='';var h=el('tr');['','Anúncio','Situação / motivo','Lucro','Margem','Preço atual','Preço na promoção','Desconto'].forEach(function(x){h.appendChild(el('th',x,'t'))});t.appendChild(h);
  campItens.forEach(function(a){var r=el('tr'),sit=SIT_CAMP[a.situacao]||[a.situacao,'sem'];var tdc=el('td',null,'t');
    if(a.situacao==='aprovado'){var ck=el('input');ck.type='checkbox';ck.checked=!!campMarc[a.item_id];ck.onchange=function(){if(ck.checked)campMarc[a.item_id]=1;else delete campMarc[a.item_id];contarCamp()};tdc.appendChild(ck)}r.appendChild(tdc);
    var tt=el('td',null,'t');tt.appendChild(el('span',a.item_id+' '));tt.appendChild(el('span',a.titulo||'','muted'));r.appendChild(tt);
    var ts=el('td',null,'t');ts.appendChild(el('span',sit[0],'tag '+sit[1]));if(a.motivo&&a.situacao!=='aprovado')ts.appendChild(el('div',a.motivo,'muted'));r.appendChild(ts);
    [a.lucro===null||a.lucro===undefined?'—':'R$ '+brl(a.lucro),a.margem_pct===null||a.margem_pct===undefined?'—':brl(a.margem_pct)+'%',a.preco_atual===null||a.preco_atual===undefined?'—':'R$ '+brl(a.preco_atual),a.preco_oferta?'R$ '+brl(a.preco_oferta):'—',a.desconto_pct===null||a.desconto_pct===undefined?'—':brl(a.desconto_pct)+'%'].forEach(function(x){r.appendChild(el('td',x,'t'))});t.appendChild(r)});contarCamp()}
function contarCamp(){var ids=Object.keys(campMarc),l=0;campItens.forEach(function(a){if(campMarc[a.item_id]&&a.lucro)l+=a.lucro});$('cN').textContent=ids.length+' selecionado(s)'+(ids.length?' · lucro previsto R$ '+brl(l)+' (uma venda de cada)':'')}
$('cTodos').onclick=function(){campMarc={};var n=0;campItens.slice().filter(function(a){return a.situacao==='aprovado'}).sort(function(a,b){return (b.lucro||0)-(a.lucro||0)}).forEach(function(a){if(n<50){campMarc[a.item_id]=1;n++}});desenharCampanha()};
$('cNenhum').onclick=function(){campMarc={};desenharCampanha()};
$('cReav').onclick=function(){api('POST',u('/relampago/avaliar'),{}).then(function(j){if(!j.ok)return msg(j.error);msg('Reavaliação iniciada (nada é enviado). Abra a campanha de novo em alguns minutos.',true)})};
$('cEntrar').onclick=function(){var ids=Object.keys(campMarc);if(!campAtual||!ids.length)return msg('Marque pelo menos um anúncio que dá lucro (na lista desta promoção).');if(ids.length>50)return msg('No máximo 50 anúncios por vez.');
  if(!confirm('ENTRAR em "'+(campAtual.nome||campAtual.id)+'" com '+ids.length+' anúncio(s)? Cada um é conferido de novo no Mercado Livre antes de enviar; com prejuízo não entra.'+(campAtual.tipo==='LIGHTNING'?' Oferta Relâmpago ativada não pode ser apagada (só pausando o anúncio).':'')))return;
  $('cEntrar').disabled=true;$('campRes').textContent='enviando…';
  api('POST',u('/campanhas/entrar'),{campanha_id:campAtual.id,tipo:campAtual.tipo,itens:ids}).then(function(j){$('cEntrar').disabled=false;var d=$('campRes');d.textContent='';if(!j.ok){d.textContent=j.error;return}
    var ok=j.resultado.filter(function(x){return x.estado==='ativado'||x.estado==='simulado'}).length;d.appendChild(el('p',(j.real?'':'SIMULAÇÃO — nada foi enviado ao ML. ')+ok+' de '+j.resultado.length+' entraram.'));
    var t=el('table'),h=el('tr');['Anúncio','Resultado','Preço','Lucro','Margem'].forEach(function(x){h.appendChild(el('th',x,'t'))});t.appendChild(h);
    j.resultado.forEach(function(x){var r=el('tr');[x.item_id,(x.estado==='ativado'?'ENTROU':x.estado)+(x.mensagem?' — '+x.mensagem:''),x.preco_oferta?'R$ '+brl(x.preco_oferta):'—',x.lucro===null||x.lucro===undefined?'—':'R$ '+brl(x.lucro),x.margem_pct===null||x.margem_pct===undefined?'—':brl(x.margem_pct)+'%'].forEach(function(v){r.appendChild(el('td',v,'t'))});t.appendChild(r)});d.appendChild(t);campMarc={};carregarCampanha()})};
// ── OFERTAS RELÂMPAGO ──
var relDados=null,timerRel=null;
var SIT_REL={aprovado:['com lucro','ok'],simulado:['entraria (simulação)','ok'],ativado:['ENTROU','ok'],aprovado_fora_limite:['com lucro — limite atingido','av'],recusado:['recusado pelo ML','bl'],erro:['erro (confere na próxima)','bl'],bloqueado:['bloqueado','bl'],ja_na_oferta:['já na oferta','sem'],sem_convite:['sem convite','sem']};
function relampago(){if(!conta)return;clearTimeout(timerRel);api('GET',u('/relampago')).then(function(j){if(!j.ok){$('relModo').textContent=j.error;return}relDados=j;var c=j.config||{};
  $('rLig').checked=!!c.ligado;$('rMin').value=c.margem_minima;$('rAlvo').value=c.margem_alvo;$('rEst').value=c.estoque_max;$('rLimR').value=c.limite_rodada;$('rLimD').value=c.limite_dia;
  $('rPausa').textContent=c.pausado?'Tirar a pausa':'Pausar';$('rPausa').className=c.pausado?'':'perigo';
  var m=$('relModo');m.textContent=(j.execucao_real?'ENVIO REAL ligado no servidor: as adesões vão para o Mercado Livre.':'SIMULAÇÃO: o envio real da Oferta Relâmpago está desligado no servidor — nada é enviado.')+(j.automatico_no_servidor?' Agendador ligado no servidor.':' Agendador DESLIGADO no servidor (só o botão "Entrar agora").')+(c.pausado?' Esta conta está PAUSADA.':'');
  m.className='aviso'+(j.execucao_real?' real':'');
  $('rStatus').textContent=j.em_andamento?'rodada em andamento…':'';$('rTipos').textContent=j.tipos&&j.tipos.length?' Liberadas: '+j.tipos.map(function(t){return t.nome}).join(', ')+'.':'';
  var rs=j.ultima_rodada,g=$('rResumo');g.textContent='';
  if(rs){[['Última rodada',new Date(rs.em).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'})+' · '+({automatico:'automática',manual:'manual',avaliacao:'só avaliação'}[rs.origem]||rs.origem)],['Anúncios convidados',rs.anuncios!==undefined?rs.anuncios:rs.convites],['Convites',rs.convites],['Com lucro',rs.aprovados],['Entraram',rs.ativados],['Simulados',rs.simulados],['Recusados pelo ML',rs.recusados],['Bloqueados',rs.bloqueados],['Já na oferta',rs.ja_na_oferta]].forEach(function(x){var d=el('div');d.appendChild(el('span',x[0],'muted'));d.appendChild(el('b',x[1]));g.appendChild(d)})}
  desenharRel();if(j.em_andamento)timerRel=setTimeout(relampago,4000)})}
function desenharRel(){var d=$('rLista');d.textContent='';var l=(relDados&&relDados.ultima_avaliacao)||[];var f=$('rFiltro').value;
  if(f==='ok')l=l.filter(function(a){return ['aprovado','simulado','ativado','aprovado_fora_limite'].indexOf(a.situacao)>=0});
  if(f==='bloqueado')l=l.filter(function(a){return ['bloqueado','recusado','erro'].indexOf(a.situacao)>=0});
  if(!l.length){d.textContent='Nenhuma avaliação ainda. Clique em "Avaliar agora".';return}
  var t=el('table'),h=el('tr');['Anúncio','Promoção','Situação / motivo','Lucro','Margem','Preço atual','Preço na promoção','Desconto','Estoque','Período'].forEach(function(x){h.appendChild(el('th',x,'t'))});t.appendChild(h);
  l.forEach(function(a){var sit=SIT_REL[a.situacao]||[a.situacao,'sem'],r=el('tr'),tt=el('td',null,'t');tt.appendChild(el('span',a.item_id+' '));tt.appendChild(el('span',a.titulo||'','muted'));r.appendChild(tt);var tp=el('td',null,'t');tp.appendChild(el('span',a.tipo_nome||(a.tipo?a.tipo:'—')));if(a.campanha)tp.appendChild(el('div',a.campanha,'muted'));r.appendChild(tp);
    var ts=el('td',null,'t');ts.appendChild(el('span',sit[0],'tag '+sit[1]));if(a.motivo){ts.appendChild(el('div',a.motivo,'muted'))}r.appendChild(ts);
    var tl=el('td',a.lucro===null||a.lucro===undefined?'—':'R$ '+brl(a.lucro),'res');tl.style.fontWeight='700';tl.style.color=a.lucro<0?'#b91c1c':(a.lucro>0?'#15803d':'');r.appendChild(tl);
    [pct(a.margem_pct),'R$ '+brl(a.preco_atual),a.preco_oferta?'R$ '+brl(a.preco_oferta):'—',pct(a.desconto_pct),a.estoque===null||a.estoque===undefined?'—':a.estoque].forEach(function(v){r.appendChild(el('td',v))});
    r.appendChild(el('td',(a.inicio||'').slice(0,16).replace('T',' ')+(a.fim?' → '+a.fim.slice(0,16).replace('T',' '):''),'t'));t.appendChild(r)});d.appendChild(t)}
$('rFiltro').onchange=desenharRel;
$('rSalvar').onclick=function(){api('PUT',u('/relampago'),{ligado:$('rLig').checked,margem_minima:Number($('rMin').value),margem_alvo:Number($('rAlvo').value),estoque_max:Number($('rEst').value),limite_rodada:Number($('rLimR').value),limite_dia:Number($('rLimD').value)}).then(function(j){if(!j.ok)return msg(j.error);msg('Configuração da Oferta Relâmpago salva'+(j.config.ligado?' — automático LIGADO nesta conta.':' — automático desligado nesta conta.'),true);relampago()})};
$('rPausa').onclick=function(){var p=!(relDados&&relDados.config&&relDados.config.pausado);api('PUT',u('/relampago'),{pausado:p}).then(function(j){if(!j.ok)return msg(j.error);msg(p?'Oferta Relâmpago PAUSADA nesta conta: nada novo é enviado.':'Pausa retirada.',true);relampago()})};
$('rAval').onclick=function(){api('POST',u('/relampago/avaliar')).then(function(j){if(!j.ok)return msg(j.error);msg('Avaliação iniciada (nada é enviado). A lista atualiza sozinha.',true);setTimeout(relampago,1500)})};
$('rRodar').onclick=function(){var real=relDados&&relDados.execucao_real;modal((real?'ENTRAR AGORA nas promoções desta conta?\\nVai ENVIAR ao Mercado Livre os anúncios que deixam a margem mínima livre, em todas as promoções liberadas. Oferta Relâmpago ativada não pode ser apagada (só pausando o anúncio).':'Rodar agora em SIMULAÇÃO?\\nO envio real está desligado no servidor: nada é enviado.'),[[real?'Entrar agora':'Simular',function(){api('POST',u('/relampago/rodar')).then(function(j){if(!j.ok)return msg(j.error);msg('Rodada iniciada. A lista atualiza sozinha.',true);setTimeout(relampago,1500)})},real?'perigo':''],['Cancelar',null,'sec']])};
var timerDa=null,SIT_DA={ativado:'COLOCADO',aprovado:'pode colocar',bloqueado:'fora',recusado:'recusado pelo ML',erro:'erro'};
function descontoAuto(){if(!conta)return;clearTimeout(timerDa);var c0=conta;api('GET',u('/desconto-automatico')).then(function(j){if(c0!==conta)return;var d=$('daLista'),r=j.resumo;d.textContent='';if(!j.ok){$('daStatus').textContent=j.error;return}
  $('daStatus').textContent=(j.em_andamento?'conferindo (pode levar alguns minutos)… ':'')+(j.agendado&&j.ligado?'Ligado nesta conta.':'DESLIGADO nesta conta.');if(j.em_andamento)timerDa=setTimeout(descontoAuto,5000);
  if(!r){d.textContent='Nenhuma conferência ainda.';return}
  d.appendChild(el('div','Última: '+new Date(r.em).toLocaleString('pt-BR')+' · '+r.anuncios_ativos+' ativos · '+r.com_promocao+' com promoção · '+r.ativados+' colocados agora · '+r.aprovados+' podem receber · '+r.sem_margem+' não chegam a '+r.margem+'% livre · '+r.sem_custo+' sem custo cadastrado · '+r.recusados+' recusados · '+r.erros+' com erro'));
  if(!r.lista||!r.lista.length)return;var t=el('table'),h=el('tr');['Anúncio','Situação','Motivo','Preço','Desconto','Fica por','Lucro','Margem'].forEach(function(x){h.appendChild(el('th',x,'t'))});t.appendChild(h);
  r.lista.forEach(function(a){var l=el('tr');[a.item_id+' '+(a.titulo||''),SIT_DA[a.situacao]||a.situacao,a.motivo||'','R$ '+brl(a.preco_atual),a.desconto_pct?pct(a.desconto_pct):'—',a.preco_oferta?'R$ '+brl(a.preco_oferta):'—',a.lucro===undefined||a.lucro===null?'—':'R$ '+brl(a.lucro),a.margem_pct===undefined||a.margem_pct===null?'—':pct(a.margem_pct)].forEach(function(x){l.appendChild(el('td',x,'t'))});t.appendChild(l)});d.appendChild(t)})}
function pedirDa(acao){api('POST',u('/desconto-automatico/'+acao),{}).then(function(j){if(!j.ok)return msg(j.error);msg('Conferência iniciada. A lista atualiza sozinha.',true);setTimeout(descontoAuto,1500)})}
$('daAval').onclick=function(){pedirDa('avaliar')};
$('daRodar').onclick=function(){modal('Conferir todos os anúncios desta conta e COLOCAR o desconto nos que estão sem promoção?\\nDe 5% a 20%, por 30 dias, só onde sobra 30% livre.',[['Conferir e colocar',function(){pedirDa('rodar')},'perigo'],['Cancelar',null,'sec']])};
var timerPa=null,paDados=null,paModoLido=false,GR_PA={1:'1 · com Ads',2:'2 · FORA do Ads',3:'3 · FORA do Ads, mínimo'},SIT_PA={ativado:'BAIXADO',aprovado:'pode baixar',conferir:'CONFERIR CUSTO',simulado:'simulado',mudou:'mudou',recusado:'recusado pelo ML',erro:'erro'};
function paradosTela(){if(!conta)return;clearTimeout(timerPa);var c0=conta;api('GET',u('/parados')).then(function(j){if(c0!==conta)return;var d=$('paLista'),r=j.resumo;if(!j.ok){$('paStatus').textContent=j.error;return}paDados=j;
  if($('paAds').value===''&&j.ads_pct!==null)$('paAds').value=j.ads_pct;
  $('paLigar').textContent=j.ligado?'Desligar o automático':'Ligar todo dia às 2h';
  $('paStatus').textContent=(j.em_andamento?'Conferindo (pode levar alguns minutos)… ':'')+(j.falha?'Não terminou: '+j.falha+' ':'')+'Automático '+(j.ligado?(j.pausado?'ligado, mas a conta está PAUSADA.':(j.agendado?'LIGADO nesta conta.':'ligado, mas desligado no servidor.')):'desligado nesta conta.');
  if(j.em_andamento){timerPa=setTimeout(paradosTela,5000);return}
  var lib=!!r&&r.modo==='liberar';if(r&&!paModoLido){$('paModo').value=lib?'liberar':'normal';paModoLido=true}$('paGrupos').classList.toggle('oculto',!lib);
  d.textContent='';if(!r){d.textContent='Nenhuma conferência ainda.';return}
  if(lib)d.appendChild(el('div','Modo LIBERAR · grupo 1: '+r.grupos[1]+' (10% livre já com o Ads) · grupo 2: '+r.grupos[2]+' (10% livre só FORA do Ads) · grupo 3: '+r.grupos[3]+' (3% livre só FORA do Ads)'));
  d.appendChild(el('div','Última: '+new Date(r.em).toLocaleString('pt-BR')+' · Ads '+pct(r.ads_pct)+(r.escolhidos?' · '+r.escolhidos+' escolhidos':' · '+r.anuncios_ativos+' ativos')+' · '+r.parados+' parados · '+r.ativados+' baixados agora · '+r.aprovados+' podem baixar · '+r.conferir+' para conferir o custo · '+r.ja_mais_baratos+' já estão mais baratos · '+r.sem_margem+(lib?' dariam prejuízo ou quase nada · ':' não chegam a '+r.livre+'% com o Ads · ')+r.sem_custo+' sem custo · '+r.ja_tem_desconto+' já com desconto próprio · '+r.recusados+' recusados · '+r.erros+' com erro'));
  if(!r.lista||!r.lista.length)return;var t=el('table'),h=el('tr'),th=el('th'),todos=el('input');todos.type='checkbox';todos.id='paTodos';todos.setAttribute('aria-label','Marcar todos os que podem baixar');th.appendChild(todos);h.appendChild(th);
  ['Anúncio',lib?'Grupo':'Situação','Hoje','Fica por','Desconto',lib?'Livre':'Livre com Ads','Sobra','Preço cheio','Promoções de hoje','Motivo'].forEach(function(x,i){h.appendChild(el('th',x,i===0||i>7?'t':''))});t.appendChild(h);
  r.lista.forEach(function(a){var l=el('tr'),c=el('td');if(a.situacao==='aprovado'||a.situacao==='conferir'){var x=el('input');x.type='checkbox';x.className='paIt';x.checked=a.situacao==='aprovado'&&(!lib||a.grupo===1);x.dataset.sit=a.situacao;x.dataset.grupo=a.grupo||0;x.dataset.id=a.item_id;x.dataset.preco=a.preco_novo;x.setAttribute('aria-label','Marcar '+a.item_id);c.appendChild(x)}l.appendChild(c);
    [a.item_id+' '+(a.titulo||''),(SIT_PA[a.situacao]||a.situacao)+(lib&&a.grupo?' · '+GR_PA[a.grupo]:''),'R$ '+brl(a.preco_hoje),a.preco_novo?'R$ '+brl(a.preco_novo):'—',pct(a.desconto_pct),pct(a.livre_pct),'R$ '+brl(a.sobra),'R$ '+brl(a.preco_cheio),a.promocoes||'—',a.motivo||''].forEach(function(v,i){l.appendChild(el('td',v,i===0||i>7?'t':''))});t.appendChild(l)});
  todos.checked=true;todos.onchange=function(){document.querySelectorAll('.paIt').forEach(function(x){if(x.dataset.sit==='aprovado'&&(!lib||!todos.checked||x.dataset.grupo==='1'))x.checked=todos.checked})};d.appendChild(t)})}
$('paConf').onclick=function(){if($('paAds').value==='')return msg('Informe quanto o Ads pesa nesta conta.');api('POST',u('/parados/conferir'),{ads_pct:Number($('paAds').value),modo:$('paModo').value}).then(function(j){if(!j.ok)return msg(j.error);msg('Conferência iniciada. Nada é enviado. A lista atualiza sozinha.',true);setTimeout(paradosTela,1500)})};
$('paBaixar').onclick=function(){var l=[].slice.call(document.querySelectorAll('.paIt')).filter(function(x){return x.checked}).map(function(x){return {item_id:x.dataset.id,preco_novo:Number(x.dataset.preco),c:x.dataset.sit==='conferir',f:x.dataset.grupo==='2'||x.dataset.grupo==='3'}});if(!l.length)return msg('Marque pelo menos um anúncio da lista.');
  if(!paDados||!paDados.resumo||Number($('paAds').value)!==paDados.ads_pct)return msg('O Ads mudou depois da última conferência. Clique em Conferir agora primeiro.');
  if((paDados.resumo.modo||'normal')!==$('paModo').value)return msg('Você mudou até onde baixar. Clique em Conferir agora primeiro.');
  if(l.length>200)return msg('Marque no máximo 200 por vez.');
  var nf=l.filter(function(x){return x.f}).length,nc=l.filter(function(x){return x.c}).length,real=paDados.execucao_real;
  modal((real?'BAIXAR o preço de '+l.length+' anúncio(s) no Mercado Livre?':'Simular '+l.length+' anúncio(s)? O envio real está desligado no servidor.')+'\\nEntra como desconto por porcentagem, por 30 dias. O preço cheio não muda.'+(nc?'\\nATENÇÃO: '+nc+' deles estão em CONFERIR CUSTO, com mais de 50% de desconto.':'')+(nf?'\\nATENÇÃO: '+nf+' deles só dão lucro FORA do Ads. Tire do Ads antes, senão a venda dá prejuízo.':''),[[real?'Baixar':'Simular',function(){api('POST',u('/parados/baixar'),{confirmar:true,modo:paDados.resumo.modo||'normal',itens:l.map(function(x){return {item_id:x.item_id,preco_novo:x.preco_novo}})}).then(function(j){if(!j.ok)return msg(j.error);msg('Envio iniciado. A lista atualiza sozinha.',true);setTimeout(paradosTela,1500)})},'perigo'],['Cancelar',null,'sec']])};
[1,2,3].forEach(function(g){$('paG'+g).onclick=function(){document.querySelectorAll('.paIt').forEach(function(x){x.checked=x.dataset.sit==='aprovado'&&x.dataset.grupo===String(g)})}});
$('paCopiar').onclick=function(){var c=[].slice.call(document.querySelectorAll('.paIt')).filter(function(x){return x.checked}).map(function(x){return x.dataset.id});if(!c.length)return msg('Marque pelo menos um anúncio da lista.');navigator.clipboard.writeText(c.join('\\n')).then(function(){msg(c.length+' códigos copiados.',true)},function(){msg('O navegador não deixou copiar.')})};
$('paLigar').onclick=function(){var lig=!(paDados&&paDados.ligado),ir=function(){api('PUT',u('/parados'),{ligado:lig}).then(function(j){if(!j.ok)return msg(j.error);msg(lig?'Automático LIGADO: todo dia às 2h.':'Automático desligado.',true);paradosTela()})};if(!lig)return ir();
  modal('Ligar todo dia às 2h nesta conta?\\nO TMP10 baixa sozinho os anúncios há 30 dias sem vender, sempre com 30% livre, usando Ads de '+pct(paDados&&paDados.ads_pct)+'. Os que estão em CONFERIR CUSTO não entram.',[['Ligar',ir,'perigo'],['Cancelar',null,'sec']])};
var timerFs=null,fsDados=null,fsVisto=null,SIT_FS={aprovado:'entra',ativado:'NO AR',simulado:'simulado',bloqueado:'fora',ja_mais_barato:'já mais barato',ja_entrou:'já entrou',recusado:'recusado pelo ML',erro:'erro'};
function diaBr(s){return s?s.slice(8,10)+'/'+s.slice(5,7):'—'}
function fsTela(){if(!conta)return;clearTimeout(timerFs);var c0=conta;api('GET',u('/fim-de-semana')).then(function(j){if(c0!==conta)return;if(!j.ok){$('fsStatus').textContent=j.error;return}fsDados=j;var r=j.resumo,d=$('fsLista'),f=j.fim_de_semana;
  if($('fsAds').value===''&&j.ads_pct!==null)$('fsAds').value=j.ads_pct;
  $('fsLigar').classList.toggle('oculto',j.ligado);$('fsSalvar').classList.toggle('oculto',!j.ligado);$('fsColocar').classList.toggle('oculto',!(j.ligado&&f.valendo));$('fsEncerrar').classList.toggle('oculto',!j.ligado);
  var e=j.envio,t0=(j.em_andamento?'Trabalhando (pode levar alguns minutos)… ':'')+(j.falha?'Não terminou: '+j.falha+' ':'')+(j.ligado?(j.pausado?'Ligada, mas a conta está PAUSADA.':(j.agendado?'LIGADA. ':'Ligada, mas desligada no servidor. ')+(f.valendo?'Valendo até domingo, ':'Próxima: ')+diaBr(f.sexta)+' a '+diaBr(f.domingo)+'.'):'Desligada nesta conta.');
  if(e)t0+=' Último envio '+new Date(e.em).toLocaleString('pt-BR')+': '+e.ativados+' colocados, '+e.ja_entraram+' já estavam, '+e.recusados+' recusados, '+e.erros+' com erro.';if(j.volta)t0+=' Última volta '+new Date(j.volta.em).toLocaleString('pt-BR')+': '+j.volta.voltaram+' descontos anteriores voltaram'+(j.volta.erros?', '+j.volta.erros+' com erro (tenta de novo sozinho)':'')+'.';
  $('fsStatus').textContent=t0;if(j.em_andamento){timerFs=setTimeout(fsTela,5000);return}
  if(!r){d.textContent='Nenhuma conferência ainda.';return}if(fsVisto===r.em)return;fsVisto=r.em;d.textContent='';var fora=j.excluidos;
  d.appendChild(el('div','Conferido em '+new Date(r.em).toLocaleString('pt-BR')+' · Ads '+pct(r.ads_pct)+' · '+r.telas+' telas · '+r.aprovados+' entram · '+r.ja_mais_baratos+' já mais baratas · '+r.sem_margem+' não chegam a '+r.livre+'% livre · '+r.sem_custo+' sem custo · '+r.erros+' com erro'));
  var t=el('table'),h=el('tr');h.appendChild(el('th'));['Anúncio','Situação','Preço hoje','No fim de semana','Desconto','Livre','Sobra hoje','Sobra no fim de semana','Preço cheio','Observação'].forEach(function(x,i){h.appendChild(el('th',x,i===0||i===9?'t':''))});t.appendChild(h);
  r.lista.forEach(function(a){var l=el('tr'),c=el('td'),x=el('input');x.type='checkbox';x.className='fsIt';x.dataset.id=a.item_id;x.checked=fora.indexOf(a.item_id)<0;x.setAttribute('aria-label','Participa '+a.item_id);c.appendChild(x);l.appendChild(c);
    [a.item_id+' '+(a.titulo||''),SIT_FS[a.situacao]||a.situacao,'R$ '+brl(a.preco_hoje),a.preco_novo?'R$ '+brl(a.preco_novo):'—',pct(a.desconto_pct),pct(a.livre_pct),'R$ '+brl(a.sobra_hoje),'R$ '+brl(a.sobra),'R$ '+brl(a.preco_cheio),(a.motivo||'')+(a.troca&&a.situacao==='aprovado'?'já tem desconto próprio: segunda ele volta':'')].forEach(function(v,i){l.appendChild(el('td',v,i===0||i===9?'t':''))});t.appendChild(l)});d.appendChild(t)})}
function fsFora(){return [].slice.call(document.querySelectorAll('.fsIt')).filter(function(x){return !x.checked}).map(function(x){return x.dataset.id})}
function fsPut(ligado,texto){var c={ligado:ligado};if(document.querySelector('.fsIt'))c.excluidos=fsFora();api('PUT',u('/fim-de-semana'),c).then(function(j){if(!j.ok)return msg(j.error);msg(texto,true);fsTela()})}
function fsPost(acao,corpo,texto){api('POST',u('/fim-de-semana/'+acao),corpo).then(function(j){if(!j.ok)return msg(j.error);msg(texto,true);setTimeout(fsTela,1500)})}
$('fsConf').onclick=function(){if($('fsAds').value==='')return msg('Informe quanto o Ads pesa nesta conta.');fsPost('conferir',{ads_pct:Number($('fsAds').value)},'Conferência iniciada. Nada é enviado.')};
$('fsLigar').onclick=function(){if(!fsDados||!fsDados.resumo)return msg('Clique em Conferir agora primeiro e veja a lista.');if(Number($('fsAds').value)!==fsDados.ads_pct)return msg('O Ads mudou. Clique em Conferir agora primeiro.');var n=document.querySelectorAll('.fsIt:checked').length,f=fsDados.fim_de_semana;
  modal('Ligar a promoção de fim de semana nesta conta?\\nToda sexta 0h05 os anúncios marcados ('+n+') entram com '+fsDados.livre+'% livre já com o Ads de '+pct(fsDados.ads_pct)+', até domingo. Tela nova entra sozinha.\\nQuem já tem desconto próprio troca na sexta e volta ao de antes na segunda.\\n'+(f.valendo?'Hoje já é fim de semana: use Colocar agora depois de ligar.':'Primeira vez: '+diaBr(f.sexta)+' a '+diaBr(f.domingo)+'.'),[['Ligar',function(){fsPut(true,'Promoção de fim de semana LIGADA.')},'perigo'],['Cancelar',null,'sec']])};
$('fsSalvar').onclick=function(){fsPut(true,'Lista salva. Vale para os próximos envios.')};
$('fsColocar').onclick=function(){modal('Colocar agora no Mercado Livre os anúncios marcados e salvos, até domingo?',[['Colocar',function(){fsPost('colocar',{confirmar:true},'Envio iniciado.')},'perigo'],['Cancelar',null,'sec']])};
$('fsEncerrar').onclick=function(){modal('Desligar a promoção de fim de semana?\\nO que estiver no ar sai agora e o desconto anterior volta.',[['Desligar',function(){fsPost('encerrar',{confirmar:true},'Desligada. Os preços estão voltando.')},'perigo'],['Cancelar',null,'sec']])};
$('rHist').onclick=function(){api('GET',u('/relampago/historico')).then(function(j){var d=$('rHistLista');d.textContent='';if(!j.ok)return d.textContent=j.error;if(!j.adesoes.length)return d.textContent='Nenhuma adesão ainda.';
  var t=el('table'),h=el('tr');['Quando','Anúncio','Promoção','Campanha','Preço na promoção','Estoque','Lucro previsto','Margem','Origem','Situação','Erro'].forEach(function(x){h.appendChild(el('th',x,'t'))});t.appendChild(h);
  j.adesoes.forEach(function(a){var r=el('tr');[new Date(a.criado_em).toLocaleString('pt-BR'),a.item_id,a.tipo_nome||a.tipo||'—',a.oferta_id||'—','R$ '+brl(a.preco_oferta),a.estoque_reservado===null||a.estoque_reservado===undefined?'—':a.estoque_reservado,'R$ '+brl(a.lucro_previsto),pct(a.margem_prevista),a.origem,a.estado,a.erro||''].forEach(function(x){r.appendChild(el('td',x,'t'))});t.appendChild(r)});d.appendChild(t)})};
$('bHist').onclick=historico;
function historico(){if(!conta)return;api('GET',u('/historico')).then(function(j){var d=$('hist');d.textContent='';if(!j.ok)return d.textContent=j.error;if(!j.lotes.length)return d.textContent='Nenhuma promoção preparada ainda.';
  var t=el('table'),h=el('tr');['Criado em','Situação','Desconto geral','Período','Incluídos','Fora','Prejuízo autorizado','Lucro previsto','Aprovação',''].forEach(function(x){h.appendChild(el('th',x,'t'))});t.appendChild(h);
  j.lotes.forEach(function(l){var tt=l.totais||{},r=el('tr');[new Date(l.criado_em).toLocaleString('pt-BR'),l.estado,l.desconto_geral===null?'—':pct(l.desconto_geral),l.inicio+' → '+l.fim,tt.incluidos||0,(tt.fora_prejuizo||0)+(tt.fora_dados||0)+(tt.inelegiveis||0)+(tt.fora_margem||0)+(tt.fora_custo||0),tt.prejuizo_autorizado||0,brl(tt.lucro_previsto),
    l.comando?(l.comando.estado+(l.comando.aprovado_em?' em '+new Date(l.comando.aprovado_em).toLocaleString('pt-BR'):'')):'—'].forEach(function(x){r.appendChild(el('td',x,'t'))});
    var td=el('td',null,'t'),b=el('button',loteAtual===l.id?'Vendo':'Ver','sec');if(loteAtual===l.id)r.style.background='#e0f2fe';b.onclick=function(){itensLote={id:l.id,pagina:1,estado:''};acompanhar(l.id);$('painel').scrollIntoView({behavior:'smooth',block:'start'})};td.appendChild(b);r.appendChild(td);t.appendChild(r)});d.appendChild(t)})}
})();
</script></body></html>`
}

module.exports = { paginaPromocoes }
