// TMP10 — tela "Editar anúncio" (roda no navegador, aberta pela Central de Promoções).
// Todo dado do servidor entra com textContent/value (nunca innerHTML). Nada é enviado sem conferir e confirmar.
(function () {
  'use strict'
  var CSS = '#edt{position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:8;overflow:auto;padding:12px}#edt .cx{background:#fff;border-radius:12px;max-width:900px;margin:0 auto;padding:14px 16px}' +
    '#edt h3{font-size:15px;margin:16px 0 6px;border-top:1px solid #e2e8f0;padding-top:12px}#edt textarea,#edt input[type=text]{width:100%;font:inherit;padding:8px 9px;border:1px solid #cbd5e1;border-radius:8px}' +
    '#edt .topo{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}#edt .num{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px;margin:8px 0}#edt .num div{border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px}#edt .num b{display:block;font-size:16px}' +
    '#edt .fotos{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px}#edt .ft{border:1px solid #e2e8f0;border-radius:8px;padding:5px;text-align:center}#edt .ft img{width:100%;height:110px;object-fit:contain}#edt .ft button{padding:5px 9px;margin:2px}' +
    '#edt .fic{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px}#edt label{font-size:12.5px;color:#475569;display:block}#edt .trava{color:#92400e;font-size:12.5px}#edt .er{background:#fee2e2;color:#7f1d1d;padding:9px;border-radius:8px;margin:8px 0}#edt .bom{background:#dcfce7;color:#14532d;padding:9px;border-radius:8px;margin:8px 0}' +
    '#edt .av{background:#fef3c7;color:#78350f;padding:9px;border-radius:8px;margin:6px 0}#edt .dif{border:1px solid #e2e8f0;border-radius:8px;padding:8px;margin:6px 0;white-space:pre-wrap;word-break:break-word}#edt .pe{position:sticky;bottom:-12px;background:#fff;border-top:1px solid #e2e8f0;padding:10px 0;margin-top:14px;display:flex;gap:8px;flex-wrap:wrap}#edt table{font-size:13px}#edt td,#edt th{text-align:left}'
  var S = { active: 'Ativo', paused: 'Pausado', closed: 'Encerrado' }
  var EST = { aplicado: 'Aplicado', parcial: 'Aplicado em parte', recusado: 'Recusado', erro: 'Erro', enviando: 'Enviando' }
  function el(t, x, c) { var e = document.createElement(t); if (x !== undefined && x !== null) e.textContent = String(x); if (c) e.className = c; return e }
  function brl(v) { return v === null || v === undefined ? '—' : 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
  function pct(v) { return v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%' }
  function lerAds(conta) { try { var v = localStorage.getItem('tmp10-ads-' + conta); return v === null ? '' : v } catch (e) { return '' } }
  function guardarAds(conta, v) { try { localStorage.setItem('tmp10-ads-' + conta, v) } catch (e) { /* sem armazenamento: vale só agora */ } }

  function abrir(o) {
    if (!document.getElementById('edtCss')) { var st = el('style', CSS); st.id = 'edtCss'; document.head.appendChild(st) }
    var velho = document.getElementById('edt'); if (velho) velho.remove()
    var raiz = el('div'); raiz.id = 'edt'; var cx = el('div', null, 'cx'); raiz.appendChild(cx); document.body.appendChild(raiz)
    var base = '/api/promocoes/contas/' + encodeURIComponent(o.conta) + '/editar/', u = base + encodeURIComponent(o.item)
    var d = null, fotos = [], campos = {}, ocupado = false
    function mudou() { return d && Object.keys(alteracoes()).length > 0 }
    function fechar() { if (ocupado) return; if (mudou() && !window.confirm('Fechar sem enviar? O que você digitou será perdido.')) return; raiz.remove() }
    function cabeca(t) { var h = el('div', null, 'topo'), b = el('button', 'Fechar', 'sec'); b.onclick = fechar; h.appendChild(t); h.appendChild(b); return h }
    function carregar(aviso) {
      cx.textContent = ''; cx.appendChild(cabeca(el('b', 'TMP10 · Editar anúncio ' + o.item))); cx.appendChild(el('p', 'Lendo o anúncio no Mercado Livre…', 'muted'))
      o.api('GET', u).then(function (j) {
        if (!j.ok) { cx.lastChild.remove(); cx.appendChild(el('div', j.error || 'Não foi possível abrir.', 'er')); return }
        d = j; fotos = j.fotos.slice(); campos = {}; desenhar(aviso)
      })
    }
    function alteracoes(so) {
      if (so) return so
      var a = {}, e = d.estado
      if (campos.titulo && campos.titulo.value.trim() !== e.titulo) a.titulo = campos.titulo.value
      if (campos.preco && campos.preco.value !== '' && Number(campos.preco.value) !== e.preco) a.preco = Number(campos.preco.value)
      if (campos.descricao && campos.descricao.value.trim() !== e.descricao.trim()) a.descricao = campos.descricao.value
      if (campos.ficha) { var f = {}; Object.keys(campos.ficha).forEach(function (k) { var v = campos.ficha[k].value.trim(); if (v !== (e.ficha[k] || '')) f[k] = v }); if (Object.keys(f).length) a.ficha = f }
      var ids = fotos.map(function (x) { return x.id }); if (JSON.stringify(ids) !== JSON.stringify(e.fotos)) a.fotos = ids
      return a
    }
    function secao(nome, campo) { cx.appendChild(el('h3', nome)); var t = !d.pode_alterar ? 'só um administrador pode alterar' : d.bloqueios[campo]; if (t) cx.appendChild(el('div', 'Travado: ' + t + '.', 'trava')); return !t }
    function quadro(l) { var g = el('div', null, 'num'); l.forEach(function (x) { var c = el('div'); c.appendChild(el('span', x[0], 'muted')); c.appendChild(el('b', x[1])); g.appendChild(c) }); return g }
    function linhaConta(k, ads) {
      if (!k) return el('p', 'Não consegui calcular agora.', 'muted')
      if (k.lucro === null) return el('div', k.motivo || 'Falta dado para calcular.', 'av')
      var l = [['Custo + embalagem', brl((k.custo || 0) + (k.embalagem || 0) + (k.outros || 0))], ['Comissão + taxa', brl((k.comissao || 0) + (k.taxas || 0))], ['Envio', brl(k.envio)], ['Imposto', brl(k.imposto)], ['Livre', brl(k.lucro) + ' (' + pct(k.margem_pct) + ')']]
      if (ads !== '' && Number(ads) > 0) { var s = k.lucro - k.preco * Number(ads) / 100; l.push(['Livre depois do Ads', brl(s) + ' (' + pct(s / k.preco * 100) + ')']) }
      return quadro(l)
    }
    function desenhar(aviso) {
      var e = d.estado, v = d.vendas; cx.textContent = ''
      var t = el('div'); t.appendChild(el('b', 'TMP10 · Editar anúncio')); t.appendChild(el('div', e.titulo)); t.appendChild(el('div', d.item_id + ' · ' + d.conta + ' · ' + (S[e.situacao] || e.situacao) + (d.catalogo ? ' · catálogo' : ''), 'muted')); cx.appendChild(cabeca(t))
      if (d.revisao) { var rv = el('div', null, 'av'); rv.id = 'ed-revisao'; rv.appendChild(el('b', 'Aviso do Mercado Livre')); d.revisao.avisos.forEach(function (m) { if (m.motivo) rv.appendChild(el('div', m.motivo)); if (m.solucao) rv.appendChild(el('div', 'O que fazer: ' + m.solucao)) }); if (!d.revisao.avisos.some(function (m) { return m.motivo || m.solucao })) rv.appendChild(el('div', 'O motivo não veio na consulta. Código: ' + (d.revisao.detalhe.join(', ') || 'não informado') + '. Veja em Anúncios, no Mercado Livre.')); cx.appendChild(rv) }
      if (aviso) cx.appendChild(aviso)
      cx.appendChild(quadro([['Dias sem vender', !v ? '—' : v.dias_sem_vender === null ? 'mais de 1 ano' : v.dias_sem_vender], ['Unidades em 30 dias', v ? v.unidades_30d : '—'], ['Visitas em 30 dias', d.visitas_30d === null ? '—' : d.visitas_30d], ['Vendidos no total', d.vendidos === null ? '—' : d.vendidos], ['Estoque', d.estoque === null ? '—' : d.estoque]]))
      if (d.visitas_30d > 0 && v) cx.appendChild(el('p', 'De cada 100 visitas, ' + (v.unidades_30d / d.visitas_30d * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' viram unidade vendida.', 'muted'))
      if (v && v.meses.length) { var tb = el('table'), h = el('tr');['Mês', 'Pedidos', 'Unidades', 'Preço médio'].forEach(function (x) { h.appendChild(el('th', x)) }); tb.appendChild(h); v.meses.forEach(function (m) { var r = el('tr');[m.mes.split('-').reverse().join('/'), m.pedidos, m.unidades, brl(m.preco_medio)].forEach(function (x) { r.appendChild(el('td', x)) }); tb.appendChild(r) }); var w = el('div', null, 'tabela'); w.appendChild(tb); cx.appendChild(w) }

      // preço
      var pode = secao('Preço cheio', 'preco')
      if (d.promocoes && d.promocoes.length) cx.appendChild(el('p', 'Em promoção: ' + d.promocoes.map(function (p) { return p.nome + (p.preco ? ' ' + brl(p.preco) : '') + (p.status === 'started' ? '' : ' (programada)') }).join(' · '), 'muted'))
      var lp = el('div', null, 'linha'), ip = el('input'); ip.type = 'number'; ip.step = '0.01'; ip.min = '0'; ip.value = e.preco; ip.disabled = !pode; ip.setAttribute('aria-label', 'Preço cheio')
      var ia = el('input'); ia.type = 'number'; ia.min = '0'; ia.max = '90'; ia.value = lerAds(o.conta); ia.placeholder = 'ex.: 17'; ia.setAttribute('aria-label', 'Porcentagem do Ads')
      var bc = el('button', 'Calcular', 'sec'); lp.appendChild(el('span', 'R$')); lp.appendChild(ip); lp.appendChild(el('span', 'Ads %')); lp.appendChild(ia); lp.appendChild(bc); cx.appendChild(lp); if (pode) campos.preco = ip
      var conta = el('div'), ult = d.calculo; function mostrar() { conta.textContent = ''; if (ult) conta.appendChild(el('p', 'Conta para ' + brl(ult.preco) + ':', 'muted')); conta.appendChild(linhaConta(ult, ia.value)) }
      cx.appendChild(conta); mostrar()
      ia.onchange = function () { guardarAds(o.conta, ia.value); mostrar() }
      bc.onclick = function () { bc.disabled = true; o.api('POST', u + '/calcular', { preco: Number(ip.value) }).then(function (j) { bc.disabled = false; if (!j.ok) { conta.textContent = ''; conta.appendChild(el('div', j.error, 'er')); return } ult = j.calculo; mostrar() }) }

      // título
      pode = secao('Título', 'titulo'); var it = el('input'); it.type = 'text'; it.value = e.titulo; it.maxLength = d.limite_titulo; it.disabled = !pode; it.setAttribute('aria-label', 'Título'); cx.appendChild(it); if (pode) campos.titulo = it
      var ct = el('div', e.titulo.length + ' de ' + d.limite_titulo + ' letras', 'muted'); it.oninput = function () { ct.textContent = it.value.length + ' de ' + d.limite_titulo + ' letras' }; cx.appendChild(ct)

      // fotos
      var podeF = secao('Fotos', 'fotos'); cx.appendChild(el('p', 'A primeira é a capa.', 'muted')); var gf = el('div', null, 'fotos'); cx.appendChild(gf)
      function grade() {
        gf.textContent = ''; fotos.forEach(function (f, i) {
          var c = el('div', null, 'ft'), im = el('img'); im.src = f.url || ''; im.alt = 'Foto ' + (i + 1); c.appendChild(im); c.appendChild(el('div', (i === 0 ? 'Capa' : 'Foto ' + (i + 1)) + (f.tamanho ? ' · ' + f.tamanho : ''), 'muted'))
          if (podeF) [['◀', 'Mover para antes', i > 0, function () { fotos.splice(i - 1, 0, fotos.splice(i, 1)[0]) }], ['▶', 'Mover para depois', i < fotos.length - 1, function () { fotos.splice(i + 1, 0, fotos.splice(i, 1)[0]) }], ['Tirar', 'Tirar foto', fotos.length > 1, function () { fotos.splice(i, 1) }]].forEach(function (b) { var x = el('button', b[0], 'sec'); x.title = b[1]; x.setAttribute('aria-label', b[1] + ' ' + (i + 1)); x.disabled = !b[2]; x.onclick = function () { b[3](); grade() }; c.appendChild(x) })
          gf.appendChild(c)
        })
      }
      grade()
      if (podeF) {
        var la = el('label', 'Adicionar foto (JPG ou PNG, de preferência 1200×1200): '), fi = el('input'); fi.type = 'file'; fi.accept = 'image/jpeg,image/png'; la.appendChild(fi); cx.appendChild(la); var sf = el('div', null, 'muted'); cx.appendChild(sf)
        fi.onchange = function () {
          var a = fi.files[0]; if (!a) return; if (a.size > 10 * 1024 * 1024) { sf.textContent = 'A foto passa de 10 MB.'; return }
          sf.textContent = 'Enviando a foto…'; ocupado = true
          fetch(base + 'foto', { method: 'POST', headers: { 'content-type': a.type, authorization: 'Bearer ' + o.token() }, body: a }).then(function (r) { return r.json() }).catch(function () { return { ok: false, error: 'Falha ao enviar a foto.' } }).then(function (j) { ocupado = false; fi.value = ''; if (!j.ok) { sf.textContent = j.error; return } if (!j.foto.url) j.foto.url = URL.createObjectURL(a); fotos.push(j.foto); sf.textContent = 'Foto pronta no fim da lista. Ela só entra no anúncio depois de confirmar.'; grade() })
        }
      }

      // descrição
      pode = secao('Descrição', 'descricao'); var id = el('textarea'); id.rows = 12; id.value = e.descricao; id.disabled = !pode; id.setAttribute('aria-label', 'Descrição'); cx.appendChild(id); if (pode) campos.descricao = id

      // ficha técnica
      pode = secao('Ficha técnica', 'ficha'); var fic = el('div', null, 'fic'), vazios = []; if (pode) campos.ficha = {}
      function item(a) { var l = el('label', a.nome + (a.obrigatorio ? ' *' : '')), i = el('input'); i.type = 'text'; i.value = a.valor; i.disabled = !pode; if (a.opcoes.length) { var dl = el('datalist'); dl.id = 'dl-' + a.id; a.opcoes.forEach(function (x) { var op = el('option'); op.value = x; dl.appendChild(op) }); l.appendChild(dl); i.setAttribute('list', dl.id) } l.appendChild(i); if (pode) campos.ficha[a.id] = i; return l }
      d.ficha.forEach(function (a) { if (a.valor || a.obrigatorio) fic.appendChild(item(a)); else vazios.push(a) }); cx.appendChild(fic)
      if (vazios.length && pode) { var bv = el('button', 'Mostrar ' + vazios.length + ' itens em branco', 'sec'); bv.onclick = function () { vazios.forEach(function (a) { fic.appendChild(item(a)) }); bv.remove() }; var lv = el('div', null, 'linha'); lv.appendChild(bv); cx.appendChild(lv) }

      if (d.pode_alterar && e.situacao === 'active') {
        cx.appendChild(el('h3', 'Desconto em todas as promoções')); cx.appendChild(el('p', 'Coloca a mesma porcentagem no desconto próprio e em cada campanha aberta para este anúncio. O preço cheio não muda e nada entra com prejuízo.', 'muted'))
        var ld = el('div', null, 'linha'), pd = el('input'), bd = el('button', 'Conferir desconto', 'sec'), rd = el('div'); pd.type = 'number'; pd.min = '5'; pd.max = '70'; pd.value = '10'; pd.id = 'edt-desc'; pd.setAttribute('aria-label', 'Desconto em %'); ld.appendChild(pd); ld.appendChild(bd); cx.appendChild(ld); cx.appendChild(rd)
        var ud = '/api/promocoes/contas/' + encodeURIComponent(o.conta) + '/desconto-escolhido/', SP = { entrar: 'vai entrar', trocar: 'vai trocar', ja_esta: 'já está', nao_entra: 'não entra', entrou: 'ENTROU', trocou: 'TROCOU', recusado: 'recusado pelo Mercado Livre', erro: 'erro' }
        var lista = function (j) { var i = j.itens[0]; rd.textContent = ''; if (i.preco) rd.appendChild(el('div', 'Preço: ' + brl(i.preco) + (i.lucro === null ? '' : ' · livre ' + brl(i.lucro) + ' (' + pct(i.margem_pct) + '), sem contar o Ads'), 'dif')); if (i.motivo) rd.appendChild(el('div', i.motivo, 'er')); if (!i.motivo && !i.promocoes.length) rd.appendChild(el('div', 'Nenhuma promoção aberta para este anúncio agora.', 'av')); i.promocoes.forEach(function (p) { rd.appendChild(el('div', p.nome + ': ' + (SP[p.situacao] || p.situacao) + (p.motivo ? ' (' + p.motivo + ')' : ''), 'dif')) }); return i }
        bd.onclick = function () {
          if (ocupado) return; var ped = { itens: [o.item], desconto_pct: Number(pd.value) }; bd.disabled = true; rd.textContent = 'Conferindo…'
          o.api('POST', ud + 'conferir', ped).then(function (j) {
            bd.disabled = false; if (!j.ok) { rd.textContent = ''; rd.appendChild(el('div', j.error, 'er')); return }
            var i = lista(j); if (!i.promocoes.some(function (p) { return p.situacao === 'entrar' || p.situacao === 'trocar' })) return
            var bc = el('button', 'COLOCAR ' + j.desconto_pct + '% DE DESCONTO'); rd.appendChild(bc)
            bc.onclick = function () { bc.disabled = bd.disabled = true; bc.textContent = 'Enviando…'; ocupado = true; ped.digital = j.digital; ped.confirmar = true; o.api('POST', ud + 'aplicar', ped).then(function (x) { ocupado = false; bd.disabled = false; if (!x.ok) { rd.textContent = ''; rd.appendChild(el('div', x.error, 'er')); return } lista(x); if (o.aoMudar) o.aoMudar() }) }
          })
        }
      }

      // histórico
      cx.appendChild(el('h3', 'Histórico de alterações')); var hi = el('div', 'Carregando…', 'muted'); cx.appendChild(hi)
      o.api('GET', u + '/historico').then(function (j) {
        hi.textContent = ''; if (!j.ok) { hi.textContent = j.error; return } if (j.falta_sql) { hi.appendChild(el('div', 'Falta rodar o SQL 59 no Supabase. Até lá dá para ver o anúncio, mas nada é alterado.', 'av')); return }
        if (!j.alteracoes.length) { hi.textContent = 'Nenhuma alteração feita pelo TMP10 ainda.'; return }
        j.alteracoes.forEach(function (a) { var l = el('div', null, 'linha'); l.appendChild(el('span', new Date(a.criado_em).toLocaleString('pt-BR') + ' · ' + a.campos.join(', ') + ' · ' + (EST[a.estado] || a.estado))); if (a.voltar && d.pode_alterar && ['aplicado', 'parcial', 'erro'].indexOf(a.estado) >= 0) { var b = el('button', 'Voltar como era antes', 'sec'); b.onclick = function () { conferir(a.voltar) }; l.appendChild(b) } hi.appendChild(l) })
      })

      if (d.pode_alterar) {
        var pe = el('div', null, 'pe'), b1 = el('button', 'Conferir alterações'); b1.onclick = function () { conferir() }; pe.appendChild(b1)
        if (!d.bloqueios.situacao) { var b2 = el('button', e.situacao === 'paused' ? 'Reativar anúncio' : 'Pausar anúncio', 'sec'); b2.onclick = function () { if (mudou() && !window.confirm('O que você digitou nos outros campos não vai junto. Continuar?')) return; conferir({ situacao: e.situacao === 'paused' ? 'active' : 'paused' }) }; pe.appendChild(b2) }
        if (!d.catalogo && !e.variacoes.length) { var b3 = el('button', 'Criar anúncio novo a partir deste', 'sec'); b3.onclick = function () { if (mudou() && !window.confirm('O que você digitou não vai para este anúncio. Continuar?')) return; novo() }; pe.appendChild(b3) }
        cx.appendChild(pe)
      }
    }
    // anúncio NOVO usando este como modelo: preencher → conferir → criar
    function novo(guardado) {
      if (ocupado) return
      var tela = el('div', null, 'cx'), n = {}, e = d.estado, fs = (guardado ? guardado.fotos : d.fotos).slice(); cx.style.display = 'none'; raiz.appendChild(tela); raiz.scrollTop = 0
      function voltar() { if (ocupado) return; tela.remove(); cx.style.display = '' }
      function campo(nome, chave, tipo, v) { var l = el('label', nome), i = el(tipo === 'texto' ? 'textarea' : 'input'); if (tipo === 'texto') i.rows = 14; else i.type = tipo === 'numero' ? 'number' : 'text'; if (tipo === 'numero') { i.min = '0'; i.step = chave === 'estoque' ? '1' : '0.01' } i.value = v; i.id = 'nv-' + chave; l.appendChild(i); tela.appendChild(l); n[chave] = i; return i }
      tela.appendChild(el('b', 'Criar anúncio novo a partir de ' + o.item)); tela.appendChild(el('p', 'Modelo: ' + e.titulo + '. Vendas, avaliações, promoções e Ads não são copiados.', 'muted'))
      var g = guardado || {}, ti = campo('Título (diferente de todos os que você já tem)', 'titulo', 'linha', g.titulo || ''), ct = el('div', '', 'muted'); ti.maxLength = 60; ti.oninput = function () { ct.textContent = ti.value.length + ' de 60 letras' }; ti.oninput(); tela.appendChild(ct)
      var dl = el('label', 'Criar em qual conta'), ds = el('select'), dv = el('div', '', 'muted'), o0 = el('option', d.conta + ' (esta conta)'); ds.id = 'nv-destino'; o0.value = o.conta; ds.appendChild(o0); dl.appendChild(ds); tela.appendChild(dl); tela.appendChild(dv)
      function outra() { return ds.value !== o.conta }
      ds.onchange = function () { dv.textContent = outra() ? 'O anúncio nasce em ' + ds.options[ds.selectedIndex].textContent + '. Só passa se essa conta ainda não tiver o produto e se o texto for próprio. O modelo não muda.' : '' }
      o.api('GET', '/api/promocoes/contas').then(function (j) { (j.contas || []).forEach(function (c) { if (c.id === o.conta || !c.suportada) return; var x = el('option', c.apelido); x.value = c.id; ds.appendChild(x) }); if (g.destino) { ds.value = g.destino; if (!ds.value) ds.value = o.conta; ds.onchange() } })
      var lk = el('label', 'Código de barras'), kt = el('select'); kt.id = 'nv-codigo'; [['', 'O mesmo do modelo'], ['kit', 'É kit: sem código de barras']].forEach(function (v) { var x = el('option', v[1]); x.value = v[0]; kt.appendChild(x) }); kt.value = g.codigo_barras || ''; lk.appendChild(kt); tela.appendChild(lk)
      var ge = g.embalagem || {}; tela.appendChild(el('p', 'Embalagem pronta para envio. Em branco = a do modelo ou de outro anúncio do mesmo produto.', 'muted'))
      campo('Altura da embalagem (cm)', 'altura', 'numero', ge.altura || ''); campo('Largura da embalagem (cm)', 'largura', 'numero', ge.largura || ''); campo('Comprimento da embalagem (cm)', 'comprimento', 'numero', ge.comprimento || ''); campo('Peso com a embalagem (gramas)', 'peso', 'numero', ge.peso_g || '')
      campo('SKU (em branco = o mesmo do modelo)', 'sku', 'linha', g.sku || ''); campo('Preço cheio (R$)', 'preco', 'numero', g.preco || e.preco); campo('Estoque', 'estoque', 'numero', g.estoque || '')
      tela.appendChild(el('h3', 'Fotos')); tela.appendChild(el('p', 'A primeira é a capa.', 'muted')); var gf = el('div', null, 'fotos'); tela.appendChild(gf)
      function grade() { gf.textContent = ''; fs.forEach(function (f, i) { var c = el('div', null, 'ft'), im = el('img'); im.src = f.url || ''; im.alt = 'Foto ' + (i + 1); c.appendChild(im); c.appendChild(el('div', i === 0 ? 'Capa' : 'Foto ' + (i + 1), 'muted'));
        [['◀', i > 0, function () { fs.splice(i - 1, 0, fs.splice(i, 1)[0]) }], ['▶', i < fs.length - 1, function () { fs.splice(i + 1, 0, fs.splice(i, 1)[0]) }], ['Tirar', fs.length > 1, function () { fs.splice(i, 1) }]].forEach(function (b) { var x = el('button', b[0], 'sec'); x.setAttribute('aria-label', b[0] + ' foto nova ' + (i + 1)); x.disabled = !b[1]; x.onclick = function () { b[2](); grade() }; c.appendChild(x) }); gf.appendChild(c) }) }
      grade()
      tela.appendChild(el('h3', 'Descrição')); campo('Texto simples', 'descricao', 'texto', g.descricao || '')
      tela.appendChild(el('h3', 'Ficha técnica (palavras-chave)')); var fic = el('div', null, 'fic'), cf = {}; tela.appendChild(fic)
      d.ficha.filter(function (a) { return a.valor }).forEach(function (a) { var l = el('label', a.nome), i = el('input'); i.type = 'text'; i.value = g.ficha && a.id in g.ficha ? g.ficha[a.id] : a.valor; i.dataset.id = a.id; l.appendChild(i); fic.appendChild(l); cf[a.id] = i })
      var ret = el('div'); tela.appendChild(ret); var pe = el('div', null, 'pe'), b1 = el('button', 'Conferir anúncio novo'), b2 = el('button', 'Cancelar', 'sec'); b2.onclick = voltar; pe.appendChild(b1); pe.appendChild(b2); tela.appendChild(pe)
      function falha(m) { ret.textContent = ''; ret.appendChild(el('div', m, 'er')); b1.disabled = ds.disabled = false }
      b1.onclick = function () {
        if (ocupado) return; var ficha = {}; Object.keys(cf).forEach(function (k) { var v = cf[k].value.trim(), a = d.ficha.filter(function (x) { return x.id === k })[0]; if (v !== a.valor) ficha[k] = v })
        var pedido = { titulo: n.titulo.value, sku: n.sku.value.trim() || undefined, preco: Number(n.preco.value), estoque: Number(n.estoque.value), descricao: n.descricao.value, fotos: fs.map(function (f) { return f.id }), ficha: ficha }
        if (outra()) pedido.conta_origem = o.conta
        if (kt.value) pedido.codigo_barras = kt.value
        if (n.altura.value || n.largura.value || n.comprimento.value || n.peso.value) pedido.embalagem = { altura: n.altura.value, largura: n.largura.value, comprimento: n.comprimento.value, peso_g: n.peso.value }
        var ud = '/api/promocoes/contas/' + encodeURIComponent(ds.value) + '/editar/' + encodeURIComponent(o.item)
        ds.disabled = ocupado = true; b1.disabled = true; ret.textContent = 'Conferindo título, preço e ficha…'
        o.api('POST', ud + '/novo/preparar', { anuncio: pedido }).then(function (j) {
          ocupado = false; if (!j.ok) return falha(j.error || 'Não foi possível conferir.')
          var c = el('div', null, 'cx'), r = j.resumo; tela.style.display = 'none'; raiz.appendChild(c); raiz.scrollTop = 0
          c.appendChild(el('b', 'Confira o anúncio NOVO')); c.appendChild(el('div', 'Conta onde vai ser criado: ' + r.conta + (r.conta_origem ? '\nModelo da conta: ' + r.conta_origem : '') + '\nTítulo: ' + r.titulo + '\nSKU: ' + r.sku + (r.produto ? ' (' + r.produto + ')' : '') + '\nPreço cheio: ' + brl(r.preco) + '\nEstoque: ' + r.estoque + '\nFotos: ' + r.fotos.length, 'dif')); c.appendChild(linhaConta(j.calculo, lerAds(o.conta)))
          c.appendChild(el('div', r.descricao, 'dif')); c.appendChild(el('div', Object.keys(r.ficha).map(function (k) { var a = d.ficha.filter(function (x) { return x.id === k })[0]; return (a ? a.nome : k) + ': ' + r.ficha[k] }).join('\n'), 'dif')); j.avisos.forEach(function (a) { c.appendChild(el('div', a, 'av')) })
          var p2 = el('div', null, 'pe'), ok = el('button', 'CRIAR ANÚNCIO NO MERCADO LIVRE', 'grande'), no = el('button', 'Voltar e corrigir', 'sec'); p2.appendChild(ok); p2.appendChild(no); c.appendChild(p2); no.onclick = function () { if (ocupado) return; c.remove(); tela.style.display = ''; ret.textContent = ''; b1.disabled = ds.disabled = false }
          ok.onclick = function () {
            ok.disabled = no.disabled = true; ok.textContent = 'Criando…'; ocupado = true
            o.api('POST', ud + '/novo/criar', { anuncio: pedido, digital: j.digital, confirmar: true }).then(function (x) {
              ocupado = false; if (!x.ok) { ok.remove(); no.disabled = false; c.insertBefore(el('div', x.error || 'Não foi possível criar.', 'er'), p2); return }
              var z = x.criado, av = el('div', null, z.problemas.length ? 'er' : 'bom'); av.id = 'nv-criado'; av.appendChild(el('b', 'Anúncio criado em ' + r.conta + ': ' + z.novo_item)); av.appendChild(el('div', z.titulo + ' · ' + (S[z.situacao] || z.situacao) + ' · ' + brl(z.preco) + ' · ' + z.fotos + ' foto(s)')); z.problemas.forEach(function (m) { av.appendChild(el('div', 'Atenção: ' + m)) })
              c.remove(); tela.remove(); cx.style.display = ''; carregar(av)
            })
          }
        })
      }
    }
    function mostrarValor(campo, v) { if (v === null || v === undefined || v === '') return '(em branco)'; if (campo === 'preco') return brl(v); if (campo === 'situacao') return S[v] || v; if (campo === 'fotos') return v.length + ' foto(s)'; return String(v) }
    // tela 2: antes → depois, e só então o botão de confirmar
    function conferir(so) {
      var alt = alteracoes(so); if (!Object.keys(alt).length) { window.alert('Você ainda não mudou nada.'); return }
      if (ocupado) return; ocupado = true
      var tela = el('div', null, 'cx'); cx.style.display = 'none'; raiz.appendChild(tela); raiz.scrollTop = 0; tela.appendChild(el('b', 'Conferindo com o Mercado Livre…'))
      function voltar() { if (ocupado) return; tela.remove(); cx.style.display = '' }
      o.api('POST', u + '/preparar', { alteracoes: alt }).then(function (j) {
        ocupado = false; tela.textContent = ''; tela.appendChild(el('b', 'Confira antes de enviar · ' + o.item)); var pe = el('div', null, 'pe'), bv = el('button', 'Voltar e corrigir', 'sec'); bv.onclick = voltar
        if (!j.ok) { tela.appendChild(el('div', j.error, 'er')); pe.appendChild(bv); tela.appendChild(pe); return }
        j.resumo.forEach(function (r) {
          tela.appendChild(el('h3', r.nome))
          if (r.campo === 'fotos') { var g = el('div', null, 'fotos'); r.depois.forEach(function (id, i) { var f = fotos.concat(d.fotos).filter(function (x) { return x.id === id })[0], c = el('div', null, 'ft'); if (f && f.url) { var im = el('img'); im.src = f.url; im.alt = 'Foto ' + (i + 1); c.appendChild(im) } c.appendChild(el('div', (i === 0 ? 'Capa' : 'Foto ' + (i + 1)) + (r.antes.indexOf(id) < 0 ? ' · NOVA' : ''), 'muted')); g.appendChild(c) }); tela.appendChild(el('p', 'Antes: ' + r.antes.length + ' foto(s). Como vai ficar:', 'muted')); tela.appendChild(g); return }
          if (r.campo === 'ficha') { Object.keys(r.depois).forEach(function (k) { var n = d.ficha.filter(function (x) { return x.id === k })[0]; tela.appendChild(el('div', (n ? n.nome : k) + '\nAntes: ' + mostrarValor('', r.antes[k]) + '\nDepois: ' + mostrarValor('', r.depois[k]), 'dif')) }); return }
          tela.appendChild(el('div', 'Antes:\n' + mostrarValor(r.campo, r.antes), 'dif')); tela.appendChild(el('div', 'Depois:\n' + mostrarValor(r.campo, r.depois), 'dif'))
        })
        if (j.calculo) { tela.appendChild(el('p', 'Conta no preço novo:', 'muted')); tela.appendChild(linhaConta(j.calculo.depois, lerAds(o.conta))) }
        j.avisos.forEach(function (a) { tela.appendChild(el('div', a, 'av')) })
        var bc = el('button', 'CONFIRMAR E ENVIAR AO MERCADO LIVRE', 'grande'); pe.appendChild(bc); pe.appendChild(bv); tela.appendChild(pe)
        bc.onclick = function () {
          bc.disabled = bv.disabled = true; bc.textContent = 'Enviando…'; ocupado = true
          o.api('POST', u + '/aplicar', { alteracoes: alt, digital: j.digital, confirmar: true }).then(function (x) {
            ocupado = false
            if (!x.ok) { bv.disabled = false; bc.remove(); tela.insertBefore(el('div', x.error || 'Não foi possível enviar.', 'er'), pe); return }
            var r = el('div', null, x.estado === 'aplicado' ? 'bom' : 'er'); r.appendChild(el('b', EST[x.estado] || x.estado))
            x.etapas.forEach(function (e) { r.appendChild(el('div', e.nome + ': ' + (e.ok ? (e.conferido === false ? 'enviado, mas o Mercado Livre ainda mostra o valor antigo — confira de novo em alguns minutos' : e.conferido ? 'alterado e conferido' : 'enviado') : e.mensagem))) })
            if (x.ficha_perdida && x.ficha_perdida.length) r.appendChild(el('div', 'Atenção: estes itens da ficha sumiram: ' + x.ficha_perdida.join(', ')))
            tela.remove(); cx.style.display = ''; carregar(r); if (o.aoMudar) o.aoMudar()
          })
        }
      })
    }
    carregar()
  }
  // Premium → Clássico na conta inteira: conferir → marcar → confirmar → enviar em blocos
  function tipos(o) {
    if (!document.getElementById('edtCss')) { var st = el('style', CSS); st.id = 'edtCss'; document.head.appendChild(st) }
    var velho = document.getElementById('edt'); if (velho) velho.remove()
    var raiz = el('div'), cx = el('div', null, 'cx'), h = el('div', null, 'topo'), bf = el('button', 'Fechar', 'sec'), corpo = el('div', 'Lendo todos os anúncios da conta…'), enviando = false, u = '/api/promocoes/contas/' + encodeURIComponent(o.conta) + '/tipo-anuncio/'
    raiz.id = 'edt'; bf.onclick = function () { if (!enviando) raiz.remove() }; h.appendChild(el('b', 'TMP10 · Premium para Clássico')); h.appendChild(bf); cx.appendChild(h); cx.appendChild(corpo); raiz.appendChild(cx); document.body.appendChild(raiz)
    o.api('POST', u + 'conferir', {}).then(function (j) {
      corpo.textContent = ''; if (!j.ok) { corpo.appendChild(el('div', j.error, 'er')); return }
      corpo.appendChild(el('p', j.conta + ': ' + j.itens.length + ' Premium e ' + j.classicos + ' Clássico.' + (j.nao_lidos ? ' ' + j.nao_lidos + ' anúncio(s) não puderam ser lidos agora.' : '')))
      if (!j.itens.length) return
      corpo.appendChild(el('div', 'No Clássico a comissão é menor, mas o comprador perde o parcelamento sem juros do Premium. Preço, título, fotos e estoque não são enviados.', 'av'))
      var tb = el('table'), tr = el('tr'), cel = {}; ['', 'Anúncio', 'Preço', 'Comissão', 'Resultado'].forEach(function (x) { tr.appendChild(el('th', x)) }); tb.appendChild(tr)
      j.itens.forEach(function (i) { var l = el('tr'), t0 = el('td'), c = el('input'), t = el('td'); c.type = 'checkbox'; c.checked = true; c.setAttribute('aria-label', 'Trocar ' + i.item_id); t0.appendChild(c); l.appendChild(t0); t.appendChild(el('div', i.titulo)); t.appendChild(el('div', i.item_id + ' · ' + (S[i.situacao] || i.situacao), 'muted')); l.appendChild(t); l.appendChild(el('td', brl(i.preco))); l.appendChild(el('td', i.comissao_hoje_pct === null ? '—' : pct(i.comissao_hoje_pct) + ' → ' + pct(i.comissao_nova_pct))); var r = el('td', ''); l.appendChild(r); tb.appendChild(l); cel[i.item_id] = { c: c, r: r } })
      var w = el('div', null, 'tabela'); w.appendChild(tb); corpo.appendChild(w)
      var pe = el('div', null, 'pe'), b = el('button', 'Trocar os marcados para Clássico'), an = el('span', '', 'muted'); pe.appendChild(b); pe.appendChild(an); corpo.appendChild(pe)
      b.onclick = function () {
        var ids = j.itens.map(function (i) { return i.item_id }).filter(function (i) { return cel[i].c.checked }), n = { trocado: 0, outros: 0 }; if (!ids.length || enviando) return
        if (!window.confirm('Trocar ' + ids.length + ' anúncio(s) de Premium para Clássico no Mercado Livre?')) return
        enviando = true; b.disabled = bf.disabled = true
        var fim = function (m) { enviando = false; bf.disabled = false; an.textContent = m; if (o.aoMudar) o.aoMudar() }
        var passo = function (k) {
          if (k >= ids.length) return fim('Terminou: ' + n.trocado + ' trocado(s), ' + n.outros + ' não.')
          an.textContent = 'Enviando ' + k + ' de ' + ids.length + '…'
          o.api('POST', u + 'trocar', { itens: ids.slice(k, k + j.max_por_envio), para: 'classico', confirmar: true }).then(function (x) {
            if (!x.ok) return fim('Parou em ' + k + ' de ' + ids.length + ': ' + x.error)
            x.resultado.forEach(function (y) { var bom = y.situacao === 'trocado' || y.situacao === 'ja_estava'; n[bom ? 'trocado' : 'outros']++; cel[y.item_id].r.textContent = bom ? 'Clássico' + (y.aviso ? ' (' + y.aviso + ')' : '') : (y.motivo || y.situacao) }); passo(k + j.max_por_envio)
          })
        }
        passo(0)
      }
    })
  }
  window.TMP10Editor = { abrir: abrir, tipos: tipos }
})()
