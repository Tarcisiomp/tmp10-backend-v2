// CENTRAL SHOPEE — tela. Sessão só na memória da aba; todo texto do servidor entra com textContent.
(function () {
  'use strict'
  var token = null, loja = null, dados = { itens: [], promocoes: [] }, sel = new Set(), pg = 1, POR = 40, admin = false, lojas = [], timer = null
  var $ = function (i) { return document.getElementById(i) }
  function el(t, txt, cls, pai) { var e = document.createElement(t); if (txt !== null && txt !== undefined) e.textContent = String(txt); if (cls) e.className = cls; if (pai) pai.appendChild(e); return e }
  function bt(txt, fn, cls, pai) { var b = el('button', txt, cls, pai); b.type = 'button'; b.onclick = fn; return b }
  var brl = function (v) { return v === null || v === undefined ? '—' : 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
  var pct = function (v) { return v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%' }
  var cor = function (m) { return m === null || m === undefined ? '' : m < 0 ? 'ruim' : m < 30 ? 'meio' : 'bom' }
  function msg(t, ok) { var m = $('msg'); m.textContent = ''; var d = el('div', t, ok ? 's' : 'e', m); setTimeout(function () { if (d.parentNode) d.remove() }, ok ? 7000 : 14000) }
  function pedir(met, cam, corpo, cru) {
    var h = { authorization: 'Bearer ' + token }; if (!cru) h['content-type'] = 'application/json'; else h['content-type'] = corpo.type
    return fetch('/api/shopee-central' + cam, { method: met, headers: h, body: corpo ? (cru ? corpo : JSON.stringify(corpo)) : undefined }).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'O servidor não respondeu direito. Tente de novo.' } }) }).catch(function () { return { ok: false, error: 'Sem conexão com o servidor.' } })
      .then(function (j) { if (!j.ok) { var e = new Error(j.error || 'Não deu certo.'); e.dados = j; throw e } return j })
  }
  var L = function (c) { return '/lojas/' + loja + c }
  // Criação em lote (usada junto com a Central de Promoções aberta): mesma sessão, mesmas travas do servidor. Não entrega a sessão, só o envio.
  window.TMP10Shopee = { pedir: function (met, cam, corpo, cru) { return token ? pedir(met, cam, corpo, cru) : Promise.reject(new Error('Sem sessão nesta aba.')) }, loja: function () { return loja } }

  // ── sessão: vem da janela que abriu esta página (mesma origem) ──
  function pedirSessao() { if (window.opener && !window.opener.closed) { try { window.opener.postMessage({ tipo: 'tmp10-shopee-pronta' }, location.origin) } catch (e) { /* sem acesso */ } } }
  window.addEventListener('message', function (e) { if (e.origin !== location.origin || e.source !== window.opener) return; var d = e.data || {}; if (d.tipo !== 'tmp10-sessao' || typeof d.access_token !== 'string') return; var nova = !token; token = d.access_token; if (nova) entrar() })
  pedirSessao(); setInterval(pedirSessao, 10 * 60 * 1000); setTimeout(function () { if (!token) { $('entrando').classList.add('oculto'); $('semSessao').classList.remove('oculto') } }, 5000)

  function entrar() {
    pedir('GET', '/lojas').then(function (j) {
      admin = j.pode_enviar; lojas = j.lojas; $('secEntrar').classList.add('oculto'); $('area').classList.remove('oculto')
      if (!lojas.length) return msg('Nenhuma loja da Shopee conectada nesta empresa.')
      lojas.forEach(function (x) { var o = el('option', x.apelido + (x.liberada ? '' : x.conectada ? ' (aplicativo desligado)' : ' (não conectada)'), null, $('loja')); o.value = x.id; o.disabled = !x.liberada })
      if (!j.estoque_ligado) { $('avisoEst').classList.remove('oculto'); $('avisoEst').textContent = 'O envio de estoque para a Shopee está DESLIGADO no servidor. Para ligar: Railway → Variables → ESTOQUE_SHOPEE_ENVIO_HABILITADO = 1.' }
      ;[].forEach.call(document.querySelectorAll('#bPromo,#bPreco,#bVinc'), function (b) { b.disabled = !admin })
      trocar()
    }).catch(function (e) { $('entrando').textContent = e.message })
  }
  $('loja').onchange = trocar
  function trocar() { loja = $('loja').value; sel.clear(); pg = 1; dados = { itens: [], promocoes: [] }; desenhar(); carregar(true); if (!$('pP').classList.contains('oculto')) automatica() }
  function carregar(primeira) {
    clearTimeout(timer); var minha = loja
    return pedir('GET', L('/anuncios')).then(function (j) {
      if (minha !== loja) return; var s = j.situacao; dados = j; $('bAt').disabled = s.estado === 'em_andamento'
      $('sit').textContent = s.estado === 'vazia' ? 'Lendo os anúncios da Shopee…' : s.estado === 'em_andamento' ? 'Lendo ' + s.feitos + ' de ' + (s.total || '…') + ' anúncios…' : s.estado === 'erro' ? 'Não consegui ler: ' + s.mensagem : 'Atualizado às ' + new Date(s.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ' · ' + j.itens.length + ' anúncios' + (s.erros ? ' · ' + s.erros + ' não lidos' : '') + (s.promo_erro ? ' · promoções não lidas: ' + s.promo_erro : '')
      if (j.taxa) $('taxa').textContent = 'Conta usada: taxa da Shopee' + (j.taxa.extra ? ' + ' + pct(j.taxa.extra) + ' que esta loja paga a mais (medido em ' + j.taxa.amostra + ' vendas)' : j.taxa.medida ? '' : ' (poucas vendas para medir taxa extra)') + ' + imposto de ' + pct(j.taxa.imposto) + ' + custo e embalagem.'
      if (s.estado === 'vazia' && primeira) return pedir('POST', L('/atualizar')).then(function () { timer = setTimeout(carregar, 1500) })
      if (s.estado === 'em_andamento') timer = setTimeout(carregar, 2500)
      desenhar(); promocoes()
    }).catch(function (e) { msg(e.message) })
  }
  $('bAt').onclick = function () { pedir('POST', L('/atualizar')).then(function () { $('bAt').disabled = true; carregar() }).catch(function (e) { msg(e.message) }) }

  // ── promoção automática: todo dia, só anúncio sem promoção ──
  function automatica(avisar) {
    var d = $('auto'), minha = loja
    pedir('GET', L('/promocao-automatica')).then(function (c) {
      if (minha !== loja) return; d.textContent = ''
      el('p', 'Todo dia às 3h, o anúncio ativo sem promoção recebe o maior desconto que ainda deixa a margem desejada. Se não der, usa a margem mínima. Se nem assim, fica de fora e aparece aqui. Nunca vende com prejuízo e não mexe em promoção que já existe.', 'muted', d)
      var l = el('div', null, 'linha', d), campos = {}
      ;[['margem', 'Margem desejada %', 5, 60], ['margem_minima', 'Margem mínima %', 5, 60], ['maximo', 'Desconto máximo %', 5, 50], ['dias', 'Dias', 2, 179]].forEach(function (x) { var r = el('label', x[1] + ' ', null, l), i = el('input', null, null, r); i.type = 'number'; i.min = x[2]; i.max = x[3]; i.value = c[x[0]]; i.disabled = !admin; campos[x[0]] = i })
      function salvar(ligado) { var b = { ligado: ligado }; Object.keys(campos).forEach(function (k) { b[k] = Number(campos[k].value) }); return pedir('PUT', L('/promocao-automatica'), b).then(function () { msg(ligado ? 'Promoção automática ligada.' : 'Promoção automática desligada.', true); automatica() }).catch(function (e) { msg(e.message) }) }
      if (admin) { bt(c.ligado ? 'Salvar regra' : 'Ligar todo dia', function () { salvar(true) }, null, l); if (c.ligado) { bt('Desligar', function () { salvar(false) }, 'sec', l); var ro = bt(c.em_andamento ? 'Conferindo…' : 'Conferir e colocar agora', function () { ro.disabled = true; pedir('POST', L('/promocao-automatica/rodar'), {}).then(function () { msg('Conferindo a loja. Leva alguns minutos.', true); setTimeout(function () { automatica(true) }, 4000) }).catch(function (e) { ro.disabled = false; msg(e.message) }) }, 'sec', l); ro.disabled = c.em_andamento } }
      el('span', c.ligado ? (c.agendado ? 'LIGADA' : 'ligada, mas o agendador do servidor está desligado') : 'desligada', 'tag ' + (c.ligado && c.agendado ? 'v' : 'a'), l)
      var s = c.resumo; if (s) { el('p', 'Última conferência: ' + new Date(c.ultima_rodada).toLocaleString('pt-BR') + ' · ' + s.entraram + ' opções entraram (' + s.com_desejada + ' na margem desejada, ' + s.com_minima + ' na mínima) · ' + s.ja_tinham + ' já tinham · ' + s.sem_margem + ' sem margem · ' + s.sem_custo + ' sem custo · ' + s.recusados + ' recusadas pela Shopee' + (s.prejuizo ? ' · ' + s.prejuizo + ' COM PREJUÍZO' : '') + (s.erro ? ' · parou: ' + s.erro : ''), null, d)
        if (s.lista && s.lista.length) { var de = el('details', null, null, d); el('summary', 'Ver o que ficou de fora (' + s.lista.length + ')', null, de); s.lista.forEach(function (x) { el('div', (x.sku ? x.sku + ' · ' : '') + x.titulo + (x.nome ? ' · ' + x.nome : '') + ' — ' + x.motivo, 'muted', de) }) } }
      if (c.em_andamento) setTimeout(function () { if (minha === loja && !$('pP').classList.contains('oculto')) automatica(true) }, 6000); else if (avisar) { msg('Conferência terminada.', true); carregar() }
    }).catch(function (e) { d.textContent = ''; el('p', e.message, 'aviso', d) })
  }

  // ── abas ──
  ;['A', 'P', 'H'].forEach(function (a) { $('aba' + a).onclick = function () { ['A', 'P', 'H'].forEach(function (x) { $('aba' + x).classList.toggle('on', x === a); $('p' + x).classList.toggle('oculto', x !== a) }); if (a === 'H') historico(); if (a === 'P') automatica(); barra() } })

  // ── lista ──
  var TESTE = { prejuizo: function (m) { return m.lucro !== null && m.lucro < 0 }, baixa: function (m) { return m.margem !== null && m.margem < 30 }, boa: function (m) { return m.margem !== null && m.margem >= 30 }, semcusto: function (m) { return m.custo === null }, sempromo: function (m) { return !m.promo }, promo: function (m) { return !!m.promo }, semvinculo: function (m) { return m.vinculo !== 'sim' }, semestoque: function (m) { return !(m.estoque > 0) } }
  function filtrados() {
    var q = $('q').value.trim().toLowerCase(), f = $('f').value
    return dados.itens.filter(function (i) { return (f === 'pausado' ? i.situacao !== 'NORMAL' : !f || (i.situacao === 'NORMAL' && i.modelos.some(TESTE[f]))) && (!q || (i.titulo + ' ' + i.item_id + ' ' + i.modelos.map(function (m) { return m.sku }).join(' ')).toLowerCase().indexOf(q) >= 0) })
  }
  $('q').oninput = $('f').onchange = function () { pg = 1; desenhar() }
  $('ant').onclick = function () { pg--; desenhar() }; $('prox').onclick = function () { pg++; desenhar() }
  function faixa(l, campo, fmt) { var v = l.map(function (m) { return m[campo] }).filter(function (x) { return x !== null && x !== undefined }); if (!v.length) return '—'; var a = Math.min.apply(null, v), z = Math.max.apply(null, v); return a === z ? fmt(a) : fmt(a) + ' a ' + fmt(z) }
  var inteiro = function (v) { return Number(v).toLocaleString('pt-BR') }
  function celulas(tr, l) {
    el('td', faixa(l, 'preco', brl), null, tr); el('td', faixa(l, 'preco_atual', brl), null, tr); el('td', faixa(l, 'custo', brl), l.some(function (m) { return m.custo === null }) ? 'ruim' : '', tr); el('td', faixa(l, 'taxa', brl), null, tr)
    var ms = l.map(function (m) { return m.margem }).filter(function (x) { return x !== null }), pior = ms.length ? Math.min.apply(null, ms) : null
    el('td', faixa(l, 'lucro', brl), cor(pior), tr); el('td', faixa(l, 'margem', pct), cor(pior), tr)
    el('td', faixa(l, 'estoque', inteiro), null, tr); var t = el('td', faixa(l, 'estoque_tmp10', inteiro), null, tr), n = l.filter(function (m) { return m.vinculo === 'sim' }).length
    el('div', n === l.length ? 'ligado' : n ? n + ' de ' + l.length + ' ligados' : 'não ligado', 'tag ' + (n === l.length ? 'v' : 'a'), t)
  }
  var abertos = new Set()
  function desenhar() {
    var l = filtrados(), n = Math.max(1, Math.ceil(l.length / POR)); pg = Math.min(Math.max(1, pg), n); var tb = $('lista'); tb.textContent = ''
    $('cont').textContent = l.length + ' anúncio(s)'; $('pag').textContent = 'página ' + pg + ' de ' + n; $('ant').disabled = pg <= 1; $('prox').disabled = pg >= n
    var ms = [].concat.apply([], dados.itens.filter(function (i) { return i.situacao === 'NORMAL' }).map(function (i) { return i.modelos })), r = $('resumo'); r.textContent = ''
    if (ms.length) [['com prejuízo', TESTE.prejuizo, 'r'], ['com menos de 30% livre', TESTE.baixa, 'a'], ['com 30% ou mais', TESTE.boa, 'v'], ['sem custo', TESTE.semcusto, 'r'], ['em promoção', TESTE.promo, '']].forEach(function (x) { el('span', ms.filter(x[1]).length + ' ' + x[0], 'tag ' + x[2], r) }), el('span', '(contando cada variação dos anúncios ativos)', 'muted', r)
    var p = l.slice((pg - 1) * POR, pg * POR)
    if (!p.length) { var v = el('td', dados.itens.length ? 'Nenhum anúncio neste filtro.' : 'Os anúncios aparecem aqui quando a leitura terminar.', 't', el('tr', null, null, tb)); v.colSpan = 11 }
    p.forEach(function (i) {
      var tr = el('tr', null, null, tb), c = el('input', null, null, el('td', null, 'c', tr)); c.type = 'checkbox'; c.checked = sel.has(i.item_id); c.setAttribute('aria-label', 'Selecionar ' + i.titulo); c.onchange = function () { c.checked ? sel.add(i.item_id) : sel.delete(i.item_id); barra() }
      var t = el('td', null, 't', tr); if (i.imagem) { var im = el('img', null, null, t); im.src = i.imagem; im.alt = ''; im.loading = 'lazy' }
      el('b', i.titulo, null, t); var d = el('div', i.item_id + (i.tem_variacao ? '' : ' · ' + (i.sku || 'sem SKU')), 'muted', t); if (i.situacao !== 'NORMAL') el('span', 'pausado', 'tag r', d)
      if (i.modelos.some(function (m) { return m.promo })) el('span', 'em promoção', 'tag v', d); if (i.modelos.some(function (m) { return m.custo === null })) el('span', 'falta custo', 'tag r', d)
      if (i.tem_variacao) bt((abertos.has(i.item_id) ? 'Esconder' : 'Ver') + ' ' + i.modelos.length + ' variações', function () { abertos.has(i.item_id) ? abertos.delete(i.item_id) : abertos.add(i.item_id); desenhar() }, 'sec min', d)
      celulas(tr, i.modelos); var a = el('div', null, 'ac', el('td', null, null, tr)); if (admin) { bt('Editar', function () { editar(i) }, 'sec min', a); bt('Criar parecido', function () { novo(i) }, 'sec min', a) }
      if (abertos.has(i.item_id)) i.modelos.forEach(function (m) { var r = el('tr', null, 'v', tb); el('td', null, 'c', r); var x = el('td', null, 't', r); el('span', m.nome || '—', null, x); var y = el('div', m.sku || 'sem SKU', 'muted', x); if (m.sku_custo) el('span', 'custo de ' + m.sku_custo, 'tag a', y); if (m.promo) el('span', m.promo.nome + (m.promo.situacao === 'upcoming' ? ' (agendada)' : '') + ' ' + brl(m.promo.preco), 'tag v', y); if (m.vinculo === 'outro') el('span', 'SKU ligado a outro anúncio', 'tag a', y); celulas(r, [m]); el('td', null, null, r) })
    })
    $('todos').checked = p.length > 0 && p.every(function (i) { return sel.has(i.item_id) }); $('todos').onchange = function () { var s = $('todos').checked; p.forEach(function (i) { s ? sel.add(i.item_id) : sel.delete(i.item_id) }); desenhar() }
    barra()
  }
  function barra() { $('nSel').textContent = sel.size; $('barra').classList.toggle('oculto', !dados.itens.length || $('pA').classList.contains('oculto')); ['bPromo', 'bPreco', 'bVinc'].forEach(function (b) { $(b).disabled = !admin || !sel.size }) }
  $('selFiltro').onclick = function () { filtrados().forEach(function (i) { sel.add(i.item_id) }); desenhar() }; $('selLimpa').onclick = function () { sel.clear(); desenhar() }

  // ── janela ──
  var ocupado = false
  function janela(titulo) { $('msg').textContent = ''; var c = $('caixa'); c.textContent = ''; el('h2', titulo, null, c); $('modal').classList.remove('oculto'); return c }
  function fechar() { if (ocupado) return msg('Espere terminar o envio.'); $('modal').classList.add('oculto') }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('modal').classList.contains('oculto')) fechar() })
  function campo(c, rot, tipo, val, attrs) { var id = 'c' + Math.random().toString(36).slice(2), lb = el('label', rot, 'bl', c); lb.htmlFor = id; var i = el(tipo === 'area' ? 'textarea' : tipo === 'sel' ? 'select' : 'input', null, null, c); i.id = id; if (tipo !== 'area' && tipo !== 'sel') i.type = tipo; if (val !== undefined && tipo !== 'sel') i.value = val; Object.keys(attrs || {}).forEach(function (k) { i.setAttribute(k, attrs[k]) }); return i }
  function blocos(l, n) { var o = []; for (var i = 0; i < l.length; i += n) o.push(l.slice(i, i + n)); return o }
  // confere/aplica em blocos de 25 anúncios, um depois do outro
  function emBlocos(ids, st, rot, fn) { var bs = blocos(ids, 25), out = [], n = 0; ocupado = true; return bs.reduce(function (p, b, k) { return p.then(function () { st.textContent = rot + ' ' + n + ' de ' + ids.length + ' anúncios…'; return fn(b, k, out) }).then(function (r) { out.push(r); n += b.length }) }, Promise.resolve()).then(function () { ocupado = false; st.textContent = ''; return out }, function (e) { ocupado = false; st.textContent = ''; e.feitos = out; throw e }) }
  var SIT = { entrar: ['vai entrar', 'v'], trocar: ['troca o preço', 'v'], ja_esta: ['já está assim', ''], nao_entra: ['fica de fora', 'a'], entrou: ['entrou', 'v'], trocou: ['trocou', 'v'], recusado: ['recusado', 'r'], conferir: ['conferir', 'a'], mudar: ['vai mudar', 'v'], nao_muda: ['não muda', 'a'], mudou: ['mudou', 'v'] }
  function tabelaPlano(c, linhas, de) {
    var h = {}; linhas.forEach(function (l) { h[l.situacao] = (h[l.situacao] || 0) + 1 }); var r = el('div', null, 'linha', c); Object.keys(h).forEach(function (k) { el('span', h[k] + ' ' + SIT[k][0], 'tag ' + SIT[k][1], r) })
    var d = el('div', null, 'tabela', c), t = el('table', null, null, d); d.style.maxHeight = '46vh'; var th = el('tr', null, null, el('thead', null, null, t)); [['Anúncio', 't'], [de === 'preco' ? 'Preço hoje' : 'Preço cheio'], [de === 'preco' ? 'Preço novo' : 'Na promoção'], ['Lucro'], ['Livre'], ['Resultado', 't']].forEach(function (x) { el('th', x[0], x[1], th) })
    var tb = el('tbody', null, null, t); linhas.slice(0, 600).forEach(function (l) { var tr = el('tr', null, null, tb), a = el('td', l.titulo, 't', tr); el('div', [l.nome, l.sku].filter(Boolean).join(' · '), 'muted', a); var pc = el('td', brl(de === 'preco' ? l.antes : l.cheio), null, tr); if (l.promo && l.promo.preco) el('div', 'na promoção de hoje: ' + brl(l.promo.preco), 'muted', pc); var mostra = l.preco && l.situacao !== 'nao_muda'; el('td', mostra ? brl(l.preco) + (l.desconto ? ' (−' + l.desconto + '%)' : '') : '—', null, tr); el('td', l.situacao === 'nao_muda' ? '—' : brl(l.lucro), cor(l.margem), tr); var mg = l.situacao === 'nao_muda' ? l.margem_antes : l.margem; el('td', pct(mg), cor(mg), tr); var s = el('td', null, 't', tr); el('span', SIT[l.situacao][0], 'tag ' + SIT[l.situacao][1], s); if (l.motivo) el('div', l.motivo, 'muted', s) })
    if (linhas.length > 600) el('p', 'Mostrando 600 de ' + linhas.length + ' linhas.', 'muted', c)
  }

  // ── promoção ──
  $('bPromo').onclick = function () {
    var ids = Array.from(sel), c = janela('Colocar promoção em ' + ids.length + ' anúncio(s)')
    el('p', 'Usa o maior desconto que ainda deixa a sua margem livre. O que não chega na margem fica de fora. Nunca entra com prejuízo.', 'muted', c)
    var ln = el('div', null, 'linha', c), modo = el('select', null, null, ln); [['margem', 'Deixar livre'], ['pct', 'Desconto fixo']].forEach(function (x) { el('option', x[1], null, modo).value = x[0] }); modo.setAttribute('aria-label', 'Modo')
    var v = el('input', null, null, ln); v.type = 'number'; v.value = 30; v.setAttribute('aria-label', 'Porcentagem'); el('span', '%', null, ln); var bx = el('span', null, 'linha', ln); el('span', '· desconto de no máximo', null, bx); var mx = el('input', null, null, bx); mx.type = 'number'; mx.value = 20; mx.setAttribute('aria-label', 'Desconto máximo'); el('span', '%', null, bx)
    el('span', '· por', null, ln); var ds = el('input', null, null, ln); ds.type = 'number'; ds.value = 30; ds.setAttribute('aria-label', 'Dias'); el('span', 'dias', null, ln)
    modo.onchange = function () { bx.classList.toggle('oculto', modo.value === 'pct'); v.value = modo.value === 'pct' ? 10 : 30 }
    el('p', 'A Shopee só deixa a promoção começar 1 hora depois de enviada.', 'muted', c); var res = el('div', null, null, c), st = el('p', null, 'muted', c), pe = el('div', null, 'pe', c); bt('Fechar', fechar, 'sec', pe)
    var plano = null, corpo = function (b) { return { itens: b, modo: modo.value, margem: Number(v.value), desconto_pct: Number(v.value), maximo: Number(mx.value), dias: Number(ds.value) } }
    var env = bt('Enviar para a Shopee', function () {
      env.disabled = conf.disabled = true; var pid = null, n = plano.filter(function (p) { return p.linhas.some(function (l) { return l.situacao === 'entrar' || l.situacao === 'trocar' }) }), linhas = [].concat.apply([], plano.filter(function (p) { return n.indexOf(p) < 0 }).map(function (p) { return p.linhas })), feitos = 0; ocupado = true
      n.reduce(function (pr, p) { return pr.then(function () { st.textContent = 'Enviando ' + feitos + ' de ' + n.length + ' blocos…'; return pedir('POST', L('/promocao/aplicar'), Object.assign({}, p.corpo, { digital: p.digital, confirmar: true, promocao_id: pid })) }).then(function (j) { pid = j.promocao_id || pid; linhas = linhas.concat(j.linhas); feitos++ }).catch(function (e) { feitos++; linhas = linhas.concat(p.linhas.map(function (l) { return Object.assign({}, l, l.situacao === 'entrar' || l.situacao === 'trocar' ? { situacao: 'recusado', motivo: e.message } : {}) })) }) }, Promise.resolve())
        .then(function () { ocupado = false; st.textContent = 'Pronto. Conferido na Shopee.'; res.textContent = ''; tabelaPlano(res, linhas); conf.disabled = false; carregar() })
    }); env.disabled = true
    var conf = bt('Conferir (não envia)', function () {
      conf.disabled = env.disabled = true; res.textContent = ''
      emBlocos(ids, st, 'Conferindo', function (b) { var k = corpo(b); return pedir('POST', L('/promocao/conferir'), k).then(function (j) { j.corpo = k; return j }) }).then(function (o) { plano = o; var l = [].concat.apply([], o.map(function (x) { return x.linhas })); tabelaPlano(res, l); conf.disabled = false; env.disabled = !l.some(function (x) { return x.situacao === 'entrar' || x.situacao === 'trocar' }) }).catch(function (e) { conf.disabled = false; msg(e.message) })
    }, 'sec'); pe.appendChild(conf); pe.appendChild(env)
    ;[modo, v, mx, ds].forEach(function (x) { x.addEventListener('change', function () { env.disabled = true }) })
  }
  // ── preço ──
  $('bPreco').onclick = function () {
    var ids = Array.from(sel), c = janela('Ajustar o preço de ' + ids.length + ' anúncio(s)'); el('p', 'Sobe o preço cheio até sobrar a margem que você escolher. Quem já tem essa margem não muda. O que está em promoção fica de fora.', 'muted', c)
    var ln = el('div', null, 'linha', c); el('span', 'Deixar', null, ln); var v = el('input', null, null, ln); v.type = 'number'; v.value = 30; v.setAttribute('aria-label', 'Margem'); el('span', '% livre', null, ln)
    var res = el('div', null, null, c), st = el('p', null, 'muted', c), pe = el('div', null, 'pe', c), plano = null; bt('Fechar', fechar, 'sec', pe)
    var env = bt('Mudar os preços na Shopee', function () { env.disabled = conf.disabled = true; ocupado = true; var linhas = [], k = 0; plano.reduce(function (p, x) { return p.then(function () { st.textContent = 'Enviando ' + k + ' de ' + plano.length + ' blocos…'; if (!x.linhas.some(function (l) { return l.situacao === 'mudar' })) return { linhas: x.linhas }; return pedir('POST', L('/preco/aplicar'), Object.assign({}, x.corpo, { digital: x.digital, confirmar: true })) }).then(function (j) { linhas = linhas.concat(j.linhas); k++ }).catch(function (e) { k++; linhas = linhas.concat(x.linhas.map(function (l) { return l.situacao === 'mudar' ? Object.assign({}, l, { situacao: 'recusado', motivo: e.message }) : l })) }) }, Promise.resolve()).then(function () { ocupado = false; st.textContent = 'Pronto. Conferido na Shopee.'; res.textContent = ''; tabelaPlano(res, linhas, 'preco'); conf.disabled = false; carregar() }) }); env.disabled = true
    var conf = bt('Conferir (não envia)', function () { conf.disabled = env.disabled = true; res.textContent = ''; emBlocos(ids, st, 'Conferindo', function (b) { var k = { itens: b, margem: Number(v.value) }; return pedir('POST', L('/preco/conferir'), k).then(function (j) { j.corpo = k; return j }) }).then(function (o) { plano = o; var l = [].concat.apply([], o.map(function (x) { return x.linhas })); tabelaPlano(res, l, 'preco'); conf.disabled = false; env.disabled = !l.some(function (x) { return x.situacao === 'mudar' }) }).catch(function (e) { conf.disabled = false; msg(e.message) }) }, 'sec'); pe.appendChild(conf); pe.appendChild(env); v.onchange = function () { env.disabled = true }
  }
  // ── estoque ──
  $('bVinc').onclick = function () {
    var ids = Array.from(sel), c = janela('Ligar o estoque de ' + ids.length + ' anúncio(s) ao TMP10'); el('p', 'Liga cada SKU da Shopee ao mesmo SKU do TMP10. Depois disso, toda venda em qualquer conta atualiza a quantidade na Shopee.', null, c); el('p', 'O número que vale é o do TMP10. Produto sem estoque informado no TMP10 não é enviado.', 'muted', c)
    var res = el('div', null, null, c), st = el('p', null, 'muted', c), pe = el('div', null, 'pe', c); bt('Fechar', fechar, 'sec', pe)
    var env = bt('Ligar agora', function () { env.disabled = true; emBlocos(ids, st, 'Ligando', function (b) { return pedir('POST', L('/vincular'), { itens: b, confirmar: true }) }).then(function (o) { var s = function (f) { return o.reduce(function (t, x) { return t + f(x) }, 0) }; el('p', s(function (x) { return x.ligados }) + ' SKU(s) ligados · ' + s(function (x) { return x.na_fila }) + ' na fila de envio', 's aviso', res)
      var cad = [].concat.apply([], o.map(function (x) { return x.cadastrados })), se = [].concat.apply([], o.map(function (x) { return x.sem_estoque })), f = [].concat.apply([], o.map(function (x) { return x.fora })); if (o.some(function (x) { return !x.envio_ligado })) el('p', 'O envio à Shopee ainda está desligado no servidor: por enquanto fica só na fila.', 'aviso', res)
      if (cad.length) el('p', 'Cadastrei no TMP10, com o custo do SKU igual: ' + cad.join(', '), 'muted', res); if (se.length) el('p', 'Falta informar o estoque no TMP10: ' + se.join(', '), 'muted', res); if (f.length) { el('b', f.length + ' ficaram de fora:', null, res); f.slice(0, 80).forEach(function (x) { el('div', (x.sku || x.item_id) + ' — ' + x.motivo, 'muted', res) }) } carregar() }).catch(function (e) { msg(e.message); env.disabled = false }) }, null, pe)
  }

  // ── fotos (editar e criar) ──
  function quadroFotos(c, lista, aviso) {
    var g = el('div', null, 'fotos', c)
    function pinta() { g.textContent = ''; lista.forEach(function (f, n) { var d = el('div', null, null, g), im = el('img', null, null, d); im.src = f.url || ''; im.alt = 'Foto ' + (n + 1); var x = el('div', null, null, d); if (n) bt('◀', function () { lista.splice(n - 1, 0, lista.splice(n, 1)[0]); pinta() }, 'sec min', x).setAttribute('aria-label', 'Mover para a esquerda'); bt('Tirar', function () { lista.splice(n, 1); pinta() }, 'sec min', x) }) }
    pinta(); var lb = el('label', 'Adicionar foto (JPG ou PNG, quadrada): ', null, c), fi = el('input', null, null, lb); fi.type = 'file'; fi.accept = 'image/jpeg,image/png'; fi.multiple = true; var st = el('span', null, 'muted', c)
    fi.onchange = function () { var fs = Array.from(fi.files); fs.reduce(function (p, f) { return p.then(function () { if (lista.length >= 9) throw new Error('A Shopee aceita até 9 fotos.'); st.textContent = ' Enviando ' + f.name + '…'; return pedir('POST', L('/foto'), f, true).then(function (j) { lista.push({ id: j.foto.id, url: URL.createObjectURL(f), nova: true }); pinta() }) }) }, Promise.resolve()).then(function () { st.textContent = '' }).catch(function (e) { st.textContent = ' ' + e.message }); fi.value = '' }
  }
  function contador(i, max) { var s = el('span', null, 'muted'); i.after(s); var f = function () { s.textContent = i.value.length + ' de ' + max + ' letras' }; i.addEventListener('input', f); f() }

  // ── editar ──
  function editar(i) {
    var c = janela('Editar anúncio'); el('p', 'Abrindo…', 'muted', c)
    pedir('GET', L('/anuncios/' + i.item_id)).then(function (j) {
      c = janela('Editar anúncio ' + i.item_id); var t = campo(c, 'Título', 'text', j.item.titulo, { maxlength: 120, style: 'width:100%' }); contador(t, 120); var d = campo(c, 'Descrição', 'area', j.descricao); d.disabled = j.descricao_com_fotos; if (j.descricao_com_fotos) el('p', 'Esta descrição tem fotos no meio do texto. Mude pela Shopee.', 'muted', c)
      var s = campo(c, 'Situação', 'sel'); [['NORMAL', 'Ativo'], ['UNLIST', 'Pausado (escondido)']].forEach(function (x) { el('option', x[1], null, s).value = x[0] }); if (['NORMAL', 'UNLIST'].indexOf(j.item.situacao) < 0) { el('option', j.item.situacao, null, s).value = j.item.situacao } s.value = j.item.situacao
      el('div', 'Fotos (a primeira é a capa)', 'bl', c); var fotos = j.fotos.slice(); quadroFotos(c, fotos)
      el('label', 'Preço cheio', 'bl', c); var dv = el('div', null, 'tabela', c), tb = el('table', null, null, dv), precos = {}; j.item.modelos.forEach(function (m) { var tr = el('tr', null, null, tb), a = el('td', m.nome || j.item.titulo, 't', tr); el('div', m.sku, 'muted', a); var inp = el('input', null, null, el('td', null, null, tr)); inp.type = 'number'; inp.step = '0.01'; inp.value = m.preco; inp.setAttribute('aria-label', 'Preço de ' + (m.nome || 'anúncio')); precos[m.model_id] = [inp, m.preco]; el('td', 'custo ' + brl(m.custo), 'muted', tr); el('td', m.promo ? 'em promoção: tire antes de mudar' : pct(m.margem) + ' livre hoje', 'muted', tr) })
      var st = el('p', null, 'muted', c), pe = el('div', null, 'pe', c); bt('Fechar', fechar, 'sec', pe)
      var sv = bt('Salvar na Shopee', function () {
        var alt = { titulo: t.value, situacao: s.value, fotos: fotos.map(function (f) { return f.id }) }; if (!d.disabled) alt.descricao = d.value; var novos = {}, mudou = false; Object.keys(precos).forEach(function (k) { var x = Number(precos[k][0].value); if (Math.abs(x - precos[k][1]) > 0.004) { novos[k] = x; mudou = true } })
        var pp = {}; pp[i.item_id] = novos; var cp = { itens: [i.item_id], precos: pp }, eds = '/anuncios/' + i.item_id; sv.disabled = true; st.textContent = 'Conferindo…'; ocupado = true
        var fim = function (m, ok) { ocupado = false; sv.disabled = false; st.textContent = ''; msg(m, ok); if (ok) { fechar(); carregar() } }
        pedir('POST', L(eds + '/conferir'), { alteracoes: alt }).catch(function (e) { if (e.message === 'Nada mudou.' && mudou) return null; throw e })
          .then(function (x) { if (!mudou) return [x, null]; return pedir('POST', L('/preco/conferir'), cp).then(function (y) { var r = y.linhas.find(function (l) { return l.situacao !== 'mudar' }); if (r) throw new Error('Preço de ' + (r.nome || 'anúncio') + ': ' + r.motivo); return [x, y] }) })
          .then(function (z) { st.textContent = 'Enviando à Shopee…'; return (z[0] ? pedir('POST', L(eds + '/aplicar'), { alteracoes: alt, digital: z[0].digital, confirmar: true }) : Promise.resolve({ difere: [] })).then(function (r) { if (!z[1]) return r; return pedir('POST', L('/preco/aplicar'), Object.assign({}, cp, { digital: z[1].digital, confirmar: true })).then(function (y) { var ru = y.linhas.find(function (l) { return l.situacao === 'recusado' }); if (ru) throw new Error('A Shopee recusou o preço: ' + ru.motivo); return r }) }) })
          .then(function (r) { fim(r.difere.length ? 'Enviado. A Shopee ainda está atualizando: ' + r.difere.join(', ') + '.' : 'Anúncio atualizado e conferido na Shopee.', true) }).catch(function (e) { fim(e.message) })
      }, null, pe)
    }).catch(function (e) { fechar(); msg(e.message) })
  }

  // ── criar a partir de um modelo ──
  function novo(i) {
    var origem = loja, c = janela('Criar anúncio parecido'); el('p', 'Abrindo…', 'muted', c)
    pedir('GET', L('/anuncios/' + i.item_id)).then(function (j) {
      c = janela('Criar anúncio a partir de ' + i.item_id); el('p', 'Copia categoria, ficha técnica, marca, peso, medidas, dados fiscais e envio. Título, descrição, fotos, SKU e preço são seus.', 'muted', c)
      var dl = campo(c, 'Criar em qual loja?', 'sel'); lojas.filter(function (x) { return x.liberada }).forEach(function (x) { var o = el('option', x.apelido, null, dl); o.value = x.id }); var outra = lojas.find(function (x) { return x.liberada && x.id !== origem }); if (outra) dl.value = outra.id
      var t = campo(c, 'Título (diferente do modelo)', 'text', '', { maxlength: 120, style: 'width:100%', placeholder: j.item.titulo }); contador(t, 120); var d = campo(c, 'Descrição', 'area', j.descricao)
      el('div', 'Fotos (a primeira é a capa)', 'bl', c); var fotos = j.fotos.slice(); quadroFotos(c, fotos); el('p', 'Foto nova vai para a loja que está aberta. Para usar foto nova em outra loja, abra essa loja primeiro.', 'muted', c)
      el('div', j.item.tem_variacao ? 'Variações' : 'SKU, preço e estoque', 'bl', c); var dv = el('div', null, 'tabela', c), tb = el('table', null, null, dv), h = el('tr', null, null, tb), cs = []; [['', 'c'], ['Variação', 't'], ['SKU', 't'], ['Preço'], ['Estoque'], ['Livre']].forEach(function (x) { el('th', x[0], x[1], h) })
      j.item.modelos.forEach(function (m) { var tr = el('tr', null, null, tb), k = el('input', null, null, el('td', null, 'c', tr)); k.type = 'checkbox'; k.checked = true; k.setAttribute('aria-label', 'Usar ' + (m.nome || 'produto')); if (!j.item.tem_variacao) k.disabled = true; el('td', m.nome || '—', 't', tr); var inp = function (tp, v, r) { var x = el('input', null, null, el('td', null, tp === 'text' ? 't' : null, tr)); x.type = tp; x.value = v === null ? '' : v; x.setAttribute('aria-label', r); return x }; var sk = inp('text', m.sku, 'SKU'), pr = inp('number', m.preco, 'Preço'), es = inp('number', m.estoque_tmp10 === null ? m.estoque : m.estoque_tmp10, 'Estoque'); pr.step = '0.01'; cs.push({ m: m, k: k, sk: sk, pr: pr, es: es, liv: el('td', '—', null, tr) }) })
      var st = el('p', null, 'muted', c), pe = el('div', null, 'pe', c), dig = null; bt('Fechar', fechar, 'sec', pe)
      var corpo = function () { return { modelo: { conta: origem, item: i.item_id }, titulo: t.value, descricao: d.value, fotos: fotos.map(function (f) { return f.id }), modelos: cs.filter(function (x) { return x.k.checked }).map(function (x) { return { model_id: x.m.model_id, sku: x.sk.value, preco: Number(x.pr.value), estoque: x.es.value === '' ? null : Number(x.es.value) } }) } }
      var R = function (p) { return '/lojas/' + dl.value + p }
      var preparada = function () { return pedir('GET', R('/anuncios')).then(function (x) { if (x.situacao.estado === 'pronta' && !x.situacao.erros) return; if (x.situacao.estado !== 'em_andamento') return pedir('POST', R('/atualizar')).then(espera); return espera() }) }
      var espera = function () { return new Promise(function (ok, ko) { var f = function () { pedir('GET', R('/anuncios')).then(function (x) { var s = x.situacao; st.textContent = 'Lendo os anúncios da loja de destino: ' + s.feitos + ' de ' + (s.total || '…'); if (s.estado === 'pronta') ok(); else if (s.estado === 'erro') ko(new Error(s.mensagem)); else setTimeout(f, 2500) }).catch(ko) }; f() }) }
      var cr = bt('Criar na Shopee', function () { cr.disabled = cf.disabled = true; ocupado = true; st.textContent = 'Criando na Shopee. Pode levar até 1 minuto…'; pedir('POST', R('/novo/criar'), { anuncio: dig.a, digital: dig.d, confirmar: true }).then(function (x) { ocupado = false; fechar(); msg('Criado: ' + x.novo_item + (x.problemas.length ? ' · atenção: ' + x.problemas.join(' · ') : ' · ativo na Shopee'), !x.problemas.length); carregar() }).catch(function (e) { ocupado = false; cf.disabled = false; st.textContent = ''; msg(e.message) }) }); cr.disabled = true
      var cf = bt('Conferir (não envia)', function () { cf.disabled = cr.disabled = true; st.textContent = 'Conferindo…'; var a = corpo(); preparada().then(function () { st.textContent = 'Conferindo…'; return pedir('POST', R('/novo/conferir'), { anuncio: a }) }).then(function (x) { dig = { a: a, d: x.digital }; cs.forEach(function (z) { var y = x.variacoes.find(function (w) { return w.model_id === z.m.model_id }); z.liv.textContent = y ? pct(y.margem) : '—'; z.liv.className = y ? cor(y.margem) : '' }); st.textContent = x.avisos.length ? x.avisos.join(' ') : 'Tudo certo para criar.'; cf.disabled = cr.disabled = false }).catch(function (e) { st.textContent = ''; cf.disabled = false; msg(e.message) }) }, 'sec'); pe.appendChild(cf); pe.appendChild(cr); c.addEventListener('input', function () { cr.disabled = true })
    }).catch(function (e) { fechar(); msg(e.message) })
  }

  // ── promoções no ar ──
  function promocoes() {
    var p = $('promos'); p.textContent = ''; if (!dados.promocoes.length) return el('p', 'Nenhuma promoção (desconto) no ar ou agendada nesta loja.', 'muted', p)
    dados.promocoes.forEach(function (x) { var d = el('div', null, null, p), l = el('div', null, 'linha', d); el('b', x.nome, null, l); el('span', x.situacao === 'ongoing' ? 'no ar' : 'agendada', 'tag ' + (x.situacao === 'ongoing' ? 'v' : 'a'), l); el('span', x.itens + ' variações · de ' + new Date(x.inicio).toLocaleString('pt-BR') + ' até ' + new Date(x.fim).toLocaleDateString('pt-BR'), 'muted', l); var q = el('div', null, null, d)
      bt('Ver itens', function () { if (q.firstChild) { q.textContent = ''; return } pedir('GET', L('/promocao/' + x.id)).then(function (j) { var t = el('table', null, null, el('div', null, 'tabela', q)); j.itens.forEach(function (i) { var tr = el('tr', null, null, t), a = el('td', i.titulo, 't', tr); el('div', i.nome, 'muted', a); el('td', brl(i.cheio), null, tr); el('td', brl(i.preco), 'bom', tr); if (admin) bt('Tirar', function (ev) { if (!confirm('Tirar "' + (i.nome || i.titulo) + '" desta promoção?')) return; ev.target.disabled = true; pedir('POST', L('/promocao/tirar'), { promocao_id: x.id, item_id: i.item_id, model_id: i.model_id, confirmar: true }).then(function () { tr.remove(); msg('Tirado da promoção.', true); carregar() }).catch(function (e) { ev.target.disabled = false; msg(e.message) }) }, 'sec min', el('td', null, null, tr)) }) }).catch(function (e) { msg(e.message) }) }, 'sec min', l)
      if (admin) bt('Encerrar', function (ev) { if (!confirm('Encerrar a promoção "' + x.nome + '"? Os preços voltam ao normal.')) return; ev.target.disabled = true; pedir('POST', L('/promocao/tirar'), { promocao_id: x.id, confirmar: true }).then(function () { msg('Promoção encerrada.', true); carregar() }).catch(function (e) { ev.target.disabled = false; msg(e.message) }) }, 'sec min', l) })
  }
  var TIPO = { promocao: 'Promoção', tirar_da_promocao: 'Tirou da promoção', encerrar_promocao: 'Encerrou promoção', preco: 'Preço', editar: 'Edição', criar: 'Anúncio novo', vincular: 'Ligou estoque' }, EST = { aplicado: ['feito', 'v'], parcial: ['em parte', 'a'], recusado: ['recusado', 'r'], enviando: ['sem resposta', 'a'] }
  function historico() { pedir('GET', L('/historico')).then(function (j) { var h = $('hist'); h.textContent = ''; if (!j.historico.length) return el('p', 'Nada enviado ainda.', 'muted', h); var t = el('table', null, null, h); j.historico.forEach(function (x) { var tr = el('tr', null, null, t); el('td', new Date(x.criado_em).toLocaleString('pt-BR'), null, tr); var a = el('td', TIPO[x.tipo] + ': ' + (x.resumo || ''), 't', tr); if (x.item_id) el('div', x.item_id, 'muted', a); if (x.resultado && x.resultado.mensagem) el('div', x.resultado.mensagem, 'muted', a); el('span', EST[x.estado][0], 'tag ' + EST[x.estado][1], el('td', null, null, tr)) }) }).catch(function (e) { msg(e.message) }) }
})()
