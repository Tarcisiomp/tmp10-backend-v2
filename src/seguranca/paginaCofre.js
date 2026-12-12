// ETAPA 0 — Página de administração do cofre de tokens: https://<backend>/seguranca/cofre
// A página não contém nenhum dado: ela só chama as rotas /api/seguranca/tokens/* com o X-Admin-Token que a pessoa
// digitar. O token de administração fica só na memória da aba (some ao fechar). Nenhuma rota devolve token de conta.
function paginaCofre() {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>TMP10 · Cofre de tokens</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f4f6fb;color:#0f1d3a}
  header{background:#0f1d3a;color:#fff;padding:16px 24px;display:flex;align-items:center;gap:12px}
  header b{background:#f5c400;color:#0f1d3a;border-radius:6px;padding:2px 8px}
  main{max-width:980px;margin:24px auto;padding:0 16px}
  .card{background:#fff;border-radius:12px;padding:16px 20px;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
  input{padding:10px;border:1px solid #c9d1e3;border-radius:8px;width:100%;max-width:520px;font-size:15px}
  button{padding:10px 14px;border:0;border-radius:8px;background:#0f1d3a;color:#fff;font-size:14px;cursor:pointer;margin:4px 6px 4px 0}
  button.amarelo{background:#f5c400;color:#0f1d3a} button.perigo{background:#b42318}
  table{border-collapse:collapse;width:100%;font-size:13px} th,td{border-bottom:1px solid #e6e9f2;padding:6px;text-align:left}
  .ok{color:#067647;font-weight:600} .nao{color:#b42318;font-weight:600} pre{white-space:pre-wrap;font-size:12px;background:#f4f6fb;padding:10px;border-radius:8px}
  small{color:#5b6787}
</style></head><body>
<header><b>TMP 10</b><span>Cofre de tokens dos marketplaces — administração</span></header>
<main>
  <div class="card">
    <p>Digite o <b>ADMIN_API_TOKEN</b> (o mesmo do Railway). Ele fica só nesta aba e não é salvo.</p>
    <input id="tk" type="password" autocomplete="off" placeholder="ADMIN_API_TOKEN">
    <div style="margin-top:10px">
      <button onclick="status()">1. Ver status</button>
      <select id="conta" style="padding:9px;border-radius:8px;border:1px solid #c9d1e3"><option value="">Todas as contas</option></select>
      <button class="amarelo" onclick="migrar()">2. Migrar para o cofre</button>
      <button class="perigo" onclick="acao('limpar-legado','Trocar os tokens da tabela ml_accounts por marcadores? Só roda com TOKENS_MODO=cofre e só nas contas conferidas.')">3. Limpar tokens antigos</button>
    </div>
    <div style="margin-top:6px">
      <button onclick="acao('recifrar','Recifrar tudo com a chave NOVA (TOKENS_CHAVE)? Use na troca de chave, com TOKENS_CHAVE_ANTERIOR configurada.')">Trocar chave (recifrar)</button>
      <button onclick="acao('restaurar-legado','Copiar os tokens do cofre de volta para ml_accounts? Só funciona com TOKENS_MODO=duplo. Use só para voltar ao modo legado.')">Voltar (restaurar legado)</button>
    </div>
    <small>Ordem: TOKENS_MODO=duplo → Status → Migrar UMA conta → testar → Migrar todas → Status (tudo verde) → TOKENS_MODO=cofre → testar → Limpar.</small>
  </div>
  <div class="card" id="saida"><small>Nenhuma consulta feita.</small></div>
</main>
<script>
  const base = location.origin
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
  const sim = (v) => v === true ? '<span class="ok">sim</span>' : v === false ? '<span class="nao">não</span>' : '—'
  async function chamar(metodo, caminho, corpo) {
    const tk = document.getElementById('tk').value.trim()
    if (!tk) { alertar('Digite o ADMIN_API_TOKEN.'); return null }
    const r = await fetch(base + caminho, { method: metodo, headers: { 'x-admin-token': tk, 'content-type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined })
    const j = await r.json().catch(() => ({ ok: false, error: 'resposta inválida (HTTP ' + r.status + ')' }))
    return j
  }
  function alertar(msg) { document.getElementById('saida').innerHTML = '<p class="nao">' + esc(msg) + '</p>' }
  async function status() {
    const j = await chamar('GET', '/api/seguranca/tokens/status'); if (!j) return
    if (!j.ok) return alertar(j.error)
    const r = j.resumo
    let h = j.bloqueado ? '<p class="nao">⛔ BLOQUEADO: ' + esc(j.erro_config) + ' — nenhuma operação com token está rodando. Corrija a variável no Railway ou volte TOKENS_MODO=legado.</p>' : ''
    h += '<p>Modo: <b>' + esc(j.modo) + '</b> · Chave: ' + sim(j.chave_configurada) + (j.impressao_chave ? ' (impressão ' + esc(j.impressao_chave) + ')' : '') + ' · Chave anterior: ' + sim(j.chave_anterior_configurada) + '</p>'
    h += '<p>Contas: ' + r.total + ' · conectadas: <b>' + r.conectadas + '</b> · no cofre OK: <b>' + r.no_cofre_ok + '</b> · faltam no cofre: <b>' + r.faltam_no_cofre + '</b> · divergentes: <b>' + r.divergentes + '</b> · token real na tabela: <b>' + r.token_real_na_tabela + '</b> · na chave anterior: <b>' + r.com_chave_anterior + '</b></p>'
    if (r.linhas_aguardando_protecao) h += '<p class="nao">⚠️ ' + r.linhas_aguardando_protecao + ' conta(s) BLOQUEADA(s): o cofre tem o token, mas a tabela ainda tem credencial real. O TMP10 tenta proteger a cada minuto.</p>'
        if (r.pendentes_em_memoria) h += '<p class="nao">⚠️ ' + r.pendentes_em_memoria + ' conta(s) com token PENDENTE só na memória — NÃO reinicie o backend até zerar (o TMP10 tenta gravar a cada minuto).</p>'
    h += '<table><tr><th>Conta</th><th>Plataforma</th><th>Ativa</th><th>Token na tabela</th><th>Marcador</th><th>No cofre</th><th>Cofre decifra</th><th>Cofre = tabela</th><th>Chave</th><th>Pendente</th><th>Validade</th></tr>'
    const sel = document.getElementById('conta'); sel.innerHTML = '<option value="">Todas as contas</option>'
    for (const c of j.contas) {
      h += '<tr><td>' + esc(c.conta) + '</td><td>' + esc(c.plataforma) + '</td><td>' + sim(c.ativa) + '</td><td>' + sim(c.linha_tem_token_real) + '</td><td>' + sim(c.linha_tem_marcador) + '</td><td>' + sim(c.no_cofre) + '</td><td>' + sim(c.cofre_decifra) + '</td><td>' + sim(c.cofre_igual_linha) + '</td><td>' + esc(c.chave || '—') + '</td><td>' + (c.pendente_em_memoria ? '<span class="nao">SIM</span>' : '—') + '</td><td>' + esc(c.cofre_expires_at || c.expires_at || '') + '</td></tr>'
      if (c.linha_tem_token_real) sel.innerHTML += '<option value="' + esc(c.id) + '">' + esc(c.conta) + ' (' + esc(c.plataforma) + ')</option>'
    }
    document.getElementById('saida').innerHTML = h + '</table>'
  }
  function migrar() {
    const sel = document.getElementById('conta'); const id = sel.value
    const nome = id ? sel.options[sel.selectedIndex].text : 'TODAS as contas'
    return acao('migrar', 'Copiar para o cofre (criptografado) os tokens de: ' + nome + '? Nada é apagado.', id ? { conta_id: id } : {})
  }
  async function acao(nome, pergunta, extra) {
    if (!confirm(pergunta)) return
    const j = await chamar('POST', '/api/seguranca/tokens/' + nome, Object.assign({ confirmar: true }, extra || {})); if (!j) return
    document.getElementById('saida').innerHTML = j.ok ? '<p class="ok">Concluído (modo ' + esc(j.modo) + ')</p><pre>' + esc(JSON.stringify(j.resultado, null, 2)) + '</pre>' : '<p class="nao">' + esc(j.error) + '</p>'
  }
</script>
</body></html>`
}

module.exports = { paginaCofre }
