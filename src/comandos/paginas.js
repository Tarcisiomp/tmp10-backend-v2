// ETAPA 1 — Página da Central de Comandos (/central): aprovação humana + painel.
//
// • A página NÃO tem dados: tudo vem das rotas /api/comandos/* com a sessão da PESSOA que entrou aqui.
// • A sessão fica só na memória desta aba (nada em localStorage/cookie); fechar a aba = sair.
// • O PIN é digitado pela pessoa e enviado só para aprovar/administrar; o campo é limpo logo depois. A IA não tem
//   o PIN e nenhuma rota o devolve.
// • Todo texto vindo do servidor entra com textContent (nada de innerHTML com dados).

function paginaCentral({ habilitada }) {
  return `<!DOCTYPE html>
<html lang="pt-BR" translate="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>TMP10 · Central de Comandos</title>
<style>
:root{--f:#0f172a;--m:#64748b;--b:#e2e8f0;--a:#1d4ed8;--ok:#15803d;--er:#b91c1c;--av:#b45309}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--f);background:#f8fafc}
header{background:var(--f);color:#fff;padding:14px 20px;display:flex;gap:12px;align-items:center;justify-content:space-between}
header b{font-size:17px}main{max-width:980px;margin:0 auto;padding:18px}
section{background:#fff;border:1px solid var(--b);border-radius:10px;padding:16px;margin:0 0 16px}
h2{font-size:16px;margin:0 0 10px}.muted{color:var(--m);font-size:13px}
input,select,textarea,button{font:inherit;padding:8px 10px;border:1px solid var(--b);border-radius:8px}
button{background:var(--a);color:#fff;border:0;cursor:pointer}button.sec{background:#fff;color:var(--f);border:1px solid var(--b)}
button.perigo{background:var(--er)}button:disabled{opacity:.5;cursor:default}
.linha{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0}
.card{border:1px solid var(--b);border-radius:8px;padding:12px;margin:10px 0}
.tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;background:#eef2ff;color:#3730a3}
.tag.simulado{background:#fef3c7;color:#92400e}.tag.concluido{background:#dcfce7;color:#166534}.tag.recusado,.tag.cancelado,.tag.expirado{background:#fee2e2;color:#991b1b}
pre{background:#f1f5f9;padding:8px;border-radius:6px;overflow:auto;font-size:12.5px;margin:6px 0}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid var(--b);padding:6px;text-align:left}
#msg{position:sticky;top:0;z-index:2}#msg div{padding:10px 14px;border-radius:8px;margin-bottom:10px}
.e{background:#fee2e2;color:#7f1d1d}.s{background:#dcfce7;color:#14532d}.aviso{background:#fef3c7;color:#78350f;padding:10px;border-radius:8px}
.oculto{display:none}
</style></head><body>
<header><b>TMP10 · Central de Comandos</b><span id="quem" class="muted" style="color:#cbd5e1"></span></header>
<main>
<div id="msg"></div>
${habilitada ? '' : '<section><div class="aviso">A Central de Comandos está <b>desligada</b> neste servidor.</div></section>'}
<section><div class="aviso"><b>Etapa 1.0:</b> as alterações são só <b>SIMULADAS</b>. Nada é enviado ao Mercado Livre ou à Shopee e nada é alterado no TMP10. Consultas leem os dados do TMP10.</div></section>

<section id="secLogin"><h2>Entrar</h2>
<p class="muted">Use o mesmo login do TMP10. A sessão fica só nesta aba.</p>
<div class="linha"><input id="lu" placeholder="e-mail ou usuário" autocomplete="username"><input id="ls" type="password" placeholder="senha" autocomplete="current-password"><button id="bEntrar">Entrar</button></div>
</section>

<div id="area" class="oculto">
<section><h2>Pausa geral</h2><div id="pausa" class="muted">—</div>
<div class="linha adm oculto"><button class="perigo" id="bPausar">Pausar a Central agora</button><button class="sec" id="bDespausar">Tirar a pausa (pede PIN)</button></div></section>

<section><h2>Aguardando a sua aprovação</h2><div id="aprov" class="muted">Carregando…</div></section>

<section><h2>Novo pedido</h2><p class="muted">Normalmente quem pede é a IA. Aqui você também pode pedir, para testar.</p>
<div class="linha"><select id="nAcao"></select><input id="nChave" placeholder="chave de idempotência (automática)" size="34"></div>
<textarea id="nPar" rows="3" style="width:100%" placeholder='parâmetros em JSON, ex.: {"sku":"ABC-1"}'></textarea>
<div class="linha"><button id="bPedir">Enviar pedido</button></div></section>

<section><h2>Pedidos recentes</h2><div class="linha"><button class="sec" id="bAtual">Atualizar</button></div><div id="hist" class="muted">—</div></section>

<section><h2>Meu PIN de aprovação</h2><div id="pinSit" class="muted">—</div>
<p class="muted">6 a 12 números, sem repetição nem sequência. Para cadastrar ou trocar, confirme a sua senha de login.</p>
<div class="linha"><input id="pSenha" type="password" placeholder="senha de login" autocomplete="current-password"><input id="pPin" type="password" inputmode="numeric" placeholder="novo PIN" autocomplete="off"><input id="pPin2" type="password" inputmode="numeric" placeholder="repita o PIN" autocomplete="off"><button id="bPin">Gravar PIN</button></div></section>

<section class="adm oculto"><h2>Administração (só administrador; cada mudança pede o seu PIN)</h2>
<div class="linha"><input id="aPin" type="password" inputmode="numeric" placeholder="seu PIN" autocomplete="off"><span class="muted">usado nas mudanças abaixo e limpo depois de cada uma</span></div>
<h2 style="margin-top:14px">Modo das ações</h2><div id="cfg">—</div>
<h2 style="margin-top:14px">Permissões por usuário</h2><div id="perm">—</div></section>
</div>
</main>
<script>
(function(){
var token=null, eu=null, admin=false, aprovar=[];
function $(i){return document.getElementById(i)}
function el(t,txt,cls){var e=document.createElement(t);if(txt!==undefined&&txt!==null)e.textContent=String(txt);if(cls)e.className=cls;return e}
function msg(t,ok){var m=$('msg');m.textContent='';var d=el('div',t,ok?'s':'e');m.appendChild(d);setTimeout(function(){if(m.firstChild===d)m.textContent=''},8000)}
function api(metodo,caminho,corpo){
  var h={'content-type':'application/json'};if(token)h.authorization='Bearer '+token;
  return fetch(caminho,{method:metodo,headers:h,body:corpo?JSON.stringify(corpo):undefined}).then(function(r){return r.json().catch(function(){return {ok:false,error:'Resposta inválida'}}).then(function(j){j._status=r.status;return j})})
}
function chave(){var a=new Uint8Array(12);crypto.getRandomValues(a);return 'pagina-'+Array.prototype.map.call(a,function(x){return ('0'+x.toString(16)).slice(-2)}).join('')}
$('bEntrar').onclick=function(){
  var u=$('lu').value.trim(), s=$('ls').value;if(!u||!s)return msg('Preencha login e senha.');
  var url=u.indexOf('@')>=0?'/api/comandos/entrar':'/api/conta/entrar-usuario';
  api('POST',url,{usuario:u,senha:s}).then(function(j){$('ls').value='';
    if(!j.ok||!j.sessao)return msg(j.error||'Não foi possível entrar.');
    token=j.sessao.access_token;return api('GET','/api/conta/me').then(function(m){
      if(!m.ok)return msg(m.error||'Sem acesso.');eu=m.usuario;admin=eu.role==='admin';
      $('quem').textContent=(eu.name||'')+' · '+(m.empresa&&m.empresa.nome_empresa||'');
      $('secLogin').classList.add('oculto');$('area').classList.remove('oculto');
      Array.prototype.forEach.call(document.querySelectorAll('.adm'),function(x){x.classList.toggle('oculto',!admin)});carregar()})})
};
function tag(estado){return el('span',estado,'tag '+estado)}
function caixa(rotulo,obj){var d=el('div');d.appendChild(el('div',rotulo,'muted'));d.appendChild(el('pre',JSON.stringify(obj,null,2)));return d}
function carregar(){
  api('GET','/api/comandos/acoes').then(function(j){if(!j.ok)return msg(j.error);var s=$('nAcao');s.textContent='';
    j.acoes.forEach(function(a){var o=el('option',a.rotulo+' ('+a.acao+') — '+a.modo);o.value=a.acao;if(a.bloqueada||a.modo==='desligado')o.disabled=true;s.appendChild(o)})});
  api('GET','/api/comandos/pausa').then(function(j){if(j.ok)$('pausa').textContent=j.pausa.pausa_geral?('PAUSADA desde '+j.pausa.desde+' — '+(j.pausa.motivo||'')):'Funcionando (sem pausa).'});
  api('GET','/api/comandos/pin').then(function(j){if(j.ok)$('pinSit').textContent=j.pin.cadastrado?(j.pin.bloqueado_ate?'PIN bloqueado até '+j.pin.bloqueado_ate:'PIN cadastrado.'):'Você ainda não tem PIN.'});
  carregarAprov();carregarHist();if(admin){carregarCfg();carregarPerm()}
}
function carregarAprov(){api('GET','/api/comandos/aprovacoes').then(function(j){var d=$('aprov');d.textContent='';if(!j.ok)return d.textContent=j.error;
  if(!j.aprovacoes.length)return d.textContent='Nada aguardando a sua aprovação.';
  j.aprovacoes.forEach(function(c){var k=el('div',null,'card');k.appendChild(el('b',c.rotulo));k.appendChild(el('div',(c.previa&&c.previa.resumo)||'','')) ;
    if(c.previa){k.appendChild(caixa('Antes',c.previa.antes));k.appendChild(caixa('Depois (previsto)',c.previa.depois))}
    k.appendChild(el('div','Pedido em '+c.criado_em+' · prévia vale até '+c.previa_expira_em+' · resultado: SIMULAÇÃO (nada é enviado)','muted'));
    var l=el('div',null,'linha'), p=el('input');p.type='password';p.inputMode='numeric';p.placeholder='seu PIN';p.autocomplete='off';
    var b=el('button','Aprovar (simulação)'), x=el('button','Recusar / cancelar','sec');
    b.onclick=function(){var v=p.value;p.value='';if(!v)return msg('Digite o PIN.');b.disabled=true;
      api('POST','/api/comandos/'+c.id+'/aprovar',{pin:v,previa_hash:c.previa_hash}).then(function(r){b.disabled=false;
        if(r.ok&&r.comando)msg('Aprovado. Resultado: '+r.comando.estado+' (nada foi enviado ao marketplace).',true);else msg(r.error||'Não aprovado.');carregar()})};
    x.onclick=function(){api('POST','/api/comandos/'+c.id+'/cancelar').then(function(r){msg(r.ok?'Cancelado.':(r.error||'Erro'),r.ok);carregar()})};
    l.appendChild(p);l.appendChild(b);l.appendChild(x);k.appendChild(l);d.appendChild(k)})})}
function carregarHist(){api('GET','/api/comandos').then(function(j){var d=$('hist');d.textContent='';if(!j.ok)return d.textContent=j.error;
  if(!j.comandos.length)return d.textContent='Nenhum pedido ainda.';var t=el('table'),h=el('tr');['Quando','Ação','Situação','Resultado / motivo'].forEach(function(x){h.appendChild(el('th',x))});t.appendChild(h);
  j.comandos.forEach(function(c){var r=el('tr');r.appendChild(el('td',c.criado_em));r.appendChild(el('td',c.rotulo));var s=el('td');s.appendChild(tag(c.estado));r.appendChild(s);
    r.appendChild(el('td',c.erro||(c.resultado?(c.resultado.mensagem||JSON.stringify(c.resultado.resposta||c.resultado)):'')));t.appendChild(r)});d.appendChild(t)})}
function adminPin(){var v=$('aPin').value;$('aPin').value='';return v}
function carregarCfg(){api('GET','/api/comandos/config').then(function(j){var d=$('cfg');d.textContent='';if(!j.ok)return d.textContent=j.error;var t=el('table');
  j.acoes.forEach(function(a){var r=el('tr');r.appendChild(el('td',a.rotulo+' ('+a.acao+')'));var td=el('td');
    if(a.bloqueada){td.textContent='bloqueada (nunca executa)'}else{var s=el('select');(a.execucao_real?['desligado','simulacao','ativo']:['desligado','simulacao']).forEach(function(m){var o=el('option',m==='ativo'?'ativo (EXECUÇÃO REAL)':m);o.value=m;if(a.modo===m)o.selected=true;s.appendChild(o)});
      s.onchange=function(){if(s.value==='ativo'&&!confirm('Execução REAL: depois da aprovação com PIN, '+a.rotulo+' será enviado de verdade ao marketplace. Confirmar?')){carregarCfg();return}
        api('PUT','/api/comandos/config',{acao:a.acao,modo:s.value,pin:adminPin()}).then(function(r){msg(r.ok?'Modo gravado.':(r.error||'Erro'),r.ok);carregarCfg()})};td.appendChild(s)}
    r.appendChild(td);t.appendChild(r)});d.appendChild(t)})}
function carregarPerm(){api('GET','/api/comandos/permissoes').then(function(j){var d=$('perm');d.textContent='';if(!j.ok)return d.textContent=j.error;var t=el('table'),h=el('tr');h.appendChild(el('th','Usuário'));
  j.permissoes.forEach(function(p){h.appendChild(el('th',p))});t.appendChild(h);
  j.usuarios.forEach(function(u){var r=el('tr');r.appendChild(el('td',u.nome+' ('+u.papel+(u.ativo?'':', inativo')+')'));
    j.permissoes.forEach(function(p){var td=el('td'),c=el('input');c.type='checkbox';c.checked=u.permitidas.indexOf(p)>=0;c.disabled=!u.pode_usar_central;
      c.onchange=function(){api('PUT','/api/comandos/permissoes',{usuario_id:u.id,permissao:p,permitido:c.checked,pin:adminPin()}).then(function(r){msg(r.ok?'Permissão gravada.':(r.error||'Erro'),r.ok);carregarPerm()})};
      td.appendChild(c);r.appendChild(td)});t.appendChild(r)});d.appendChild(t)})}
$('bAtual').onclick=carregar;
$('bPedir').onclick=function(){var par={};var txt=$('nPar').value.trim();if(txt){try{par=JSON.parse(txt)}catch(e){return msg('Parâmetros: JSON inválido.')}}
  api('POST','/api/comandos',{acao:$('nAcao').value,parametros:par,chave_idempotencia:$('nChave').value.trim()||chave()}).then(function(r){
    msg(r.comando?('Pedido '+r.comando.estado+(r.comando.erro?' — '+r.comando.erro:'')):(r.error||'Erro'),!!(r.comando&&['recusado','cancelado'].indexOf(r.comando.estado)<0));$('nChave').value='';carregar()})};
$('bPin').onclick=function(){var s=$('pSenha').value,a=$('pPin').value,b=$('pPin2').value;$('pSenha').value='';$('pPin').value='';$('pPin2').value='';
  if(a!==b)return msg('Os dois PINs não são iguais.');api('PUT','/api/comandos/pin',{senha:s,pin:a}).then(function(r){msg(r.ok?'PIN gravado.':(r.error||'Erro'),r.ok);carregar()})};
$('bPausar').onclick=function(){api('POST','/api/comandos/pausa/ligar',{motivo:'pausa pela página da Central'}).then(function(r){msg(r.ok?'Central PAUSADA.':(r.error||'Erro'),r.ok);carregar()})};
$('bDespausar').onclick=function(){api('POST','/api/comandos/pausa/desligar',{pin:adminPin()}).then(function(r){msg(r.ok?'Pausa retirada.':(r.error||'Erro'),r.ok);carregar()})};
})();
</script></body></html>`
}

module.exports = { paginaCentral }
