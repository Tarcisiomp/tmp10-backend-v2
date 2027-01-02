// CENTRAL SHOPEE — anúncios, preços, promoções e estoque da Shopee pelo TMP10.
//   • a lista fica na memória do servidor (atualizada pelo botão); antes de CONFERIR e de APLICAR, os anúncios são relidos ao vivo;
//   • tudo em dois passos: conferir (só lê e mostra) → aplicar com confirmar=true e a MESMA impressão digital;
//   • nunca com prejuízo e nunca sem custo cadastrado (promoção, preço e anúncio novo);
//   • cada envio fica em shopee_alteracoes (SQL 60). Sem o registro, nada é enviado.
'use strict'
const crypto = require('crypto')
const { calcular, precoParaMargem, descontoParaMargem, precoComDesconto, medirExtra, r2, num } = require('./calculo')
const { criarApi } = require('./api')

const erro = (m, status = 400, extra = {}) => Object.assign(new Error(m), { status, ...extra })
const MAX = 50, HORA = 3600, igual = (a, b) => a !== null && b !== null && Math.abs(a - b) < 0.005
const chaveTitulo = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').sort().join(' ')
const digitalDe = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex')
const hostDaShopee = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(shopee\.com\.br|susercontent\.com|shopeemobile\.com)$/i.test(x.hostname) } catch (e) { return false } }

function criarServicoShopee({ sb, shopee, estoque, liberada = () => true, http, agora = () => Date.now(), log = console.log, esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const api = criarApi(shopee), memoria = new Map(), ocupadas = new Set()
  const iso = () => new Date(agora()).toISOString(), seg = () => Math.floor(agora() / 1000)
  const q = async (p, oque) => { const { data, error } = await p; if (error) throw erro(`Não consegui ler ${oque} agora.`, 500); return data }
  const todos = async (f, oque) => { const o = []; for (let i = 0; i < 40000; i += 1000) { const d = await q(f().range(i, i + 999), oque); o.push(...(d || [])); if (!d || d.length < 1000) break } return o }

  async function contas(empresaId) {
    const l = await q(sb.from('ml_accounts').select('*').eq('empresa_id', empresaId).eq('active', true).eq('platform', 'shopee'), 'as lojas da Shopee')
    return (l || []).map((c) => ({ id: c.id, apelido: c.nickname, loja: String(c.ml_user_id), liberada: !!liberada(c) && /^\d+$/.test(String(c.ml_user_id)), conectada: /^\d+$/.test(String(c.ml_user_id)) })).sort((a, z) => Number(z.liberada) - Number(a.liberada))
  }
  async function contaDe(empresaId, id) {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw erro('Loja inválida.')
    const l = await q(sb.from('ml_accounts').select('*').eq('empresa_id', empresaId).eq('id', id).eq('active', true).eq('platform', 'shopee').limit(1), 'a loja')
    if (!l || !l[0]) throw erro('Loja da Shopee não encontrada nesta empresa.', 404)
    if (!liberada(l[0])) throw erro(`O aplicativo da Shopee da loja ${l[0].nickname} está desligado no servidor.`, 503)
    return l[0]
  }

  // ── custos, impostos e taxa real da loja ──
  async function base(empresaId, conta) {
    const [ps, cfg, vendas, links] = await Promise.all([
      todos(() => sb.from('products').select('sku, custo_produto, custo_embalagem, custo_saquinho, custo_frete, custo_outros, estoque_atual').eq('empresa_id', empresaId).order('sku'), 'os produtos'),
      q(sb.from('config_financeiro').select('imposto_global').eq('empresa_id', empresaId).limit(1), 'o imposto'),
      todos(() => sb.from('ml_orders').select('id, total_amount, sale_fee, items').eq('empresa_id', empresaId).eq('platform', 'shopee').eq('account_nickname', conta.nickname).gte('created_at', new Date(agora() - 30 * 864e5).toISOString()).order('id'), 'as vendas'),
      todos(() => sb.from('product_shopee_links').select('sku, item_id, model_id').eq('empresa_id', empresaId).eq('shop_id', String(conta.ml_user_id)).order('sku'), 'os vínculos')])
    const exato = new Map(), parecido = new Map()
    for (const p of ps) {
      const s = String(p.sku || '').trim(); if (!s) continue
      const c = num(p.custo_produto) > 0 ? r2(['custo_produto', 'custo_embalagem', 'custo_saquinho', 'custo_frete', 'custo_outros'].reduce((t, k) => t + (num(p[k]) || 0), 0)) : null
      const x = { sku: s, custo: c, estoque: num(p.estoque_atual), bruto: p }; exato.set(s, x)
      if (c !== null) { const k = s.toLowerCase(); parecido.set(k, [...(parecido.get(k) || []), x]) }
    }
    const v1 = vendas.map((o) => ({ o, i: typeof o.items === 'string' ? JSON.parse(o.items) : o.items || [] })).filter((x) => x.i.length === 1 && Number(x.i[0].qty || 1) === 1).map((x) => ({ preco: Number(x.o.total_amount), taxa: Number(x.o.sale_fee) }))
    const ex = medirExtra(v1)
    return { exato, parecido, imposto: num(cfg && cfg[0] && cfg[0].imposto_global) || 0, extra: ex.extra ?? 0, amostra: ex.amostra, medida: ex.extra !== null,
      vinculos: new Map(links.map((l) => [String(l.sku).trim(), `${l.item_id}:${l.model_id || '0'}`])) }
  }
  // custo pelo SKU igual; sem ele, pelo SKU que só muda maiúscula/minúscula — e só se todos os parecidos custam o mesmo
  function produtoDe(b, sku) {
    const e = b.exato.get(sku); if (e && e.custo !== null) return { ...e, cadastrado: true }
    const l = b.parecido.get(String(sku).toLowerCase()) || []
    if (l.length && l.every((x) => igual(x.custo, l[0].custo))) return { sku: l[0].sku, custo: l[0].custo, estoque: e ? e.estoque : null, cadastrado: !!e, parecido: l[0].sku, bruto: l[0].bruto }
    return { sku, custo: null, estoque: e ? e.estoque : null, cadastrado: !!e }
  }
  const conta1 = (b, preco, custo) => calcular({ preco, custo, imposto: b.imposto, extra: b.extra })

  // ── lista ──
  async function lerItens(conta, ids) {
    const brutos = await api.brutos(conta, ids), out = [], fila = ids.map(String).filter((i) => brutos.has(i))
    await Promise.all(Array.from({ length: 4 }, async () => { for (;;) { const id = fila.shift(); if (!id) return; const x = brutos.get(id); out.push(api.montar(x, x.has_model ? await api.modelos(conta, id) : null)) } }))
    const pos = new Map(ids.map((i, n) => [String(i), n])); return out.sort((a, z) => pos.get(a.item_id) - pos.get(z.item_id))
  }
  async function promosDaLoja(conta) {
    const l = [...await api.descontos(conta, 'ongoing'), ...await api.descontos(conta, 'upcoming')], mapa = new Map()
    for (const d of l) { const it = await api.itensDoDesconto(conta, d.id); d.itens = it.length; for (const x of it) { const k = `${x.item_id}:${x.model_id}`; if (!mapa.has(k) || mapa.get(k).situacao !== 'ongoing') mapa.set(k, { id: d.id, nome: d.nome, situacao: d.situacao, preco: x.preco, fim: d.fim }) } }
    return { lista: l, mapa }
  }
  async function atualizar(empresaId, contaId) {
    const conta = await contaDe(empresaId, contaId), a = memoria.get(conta.id)
    if (a && a.estado === 'em_andamento') return situacaoLista(a)
    const m = { estado: 'em_andamento', feitos: 0, total: 0, itens: (a && a.itens) || [], promos: (a && a.promos) || { lista: [], mapa: new Map() }, em: a && a.em, erros: 0 }; memoria.set(conta.id, m)
    m.fim = (async () => {
      try {
        const ids = [...await api.idsDaLoja(conta, 'NORMAL'), ...await api.idsDaLoja(conta, 'UNLIST')]; m.total = ids.length; const novo = []
        for (const l of api.lotes(ids, 50)) { try { novo.push(...await lerItens(conta, l)) } catch (e) { m.erros += l.length; log(`[SHOPEE-CENTRAL] ${conta.nickname}: lote não lido — ${e.message}`) } m.feitos += l.length }
        if (ids.length && !novo.length) throw new Error('a Shopee não devolveu os anúncios')
        m.itens = novo; try { m.promos = await promosDaLoja(conta); m.promo_erro = null } catch (e) { m.promo_erro = e.message }
        m.em = iso(); m.estado = 'pronta'
      } catch (e) { m.estado = 'erro'; m.mensagem = String(e.message).slice(0, 300); log(`[SHOPEE-CENTRAL] ${conta.nickname}: ${m.mensagem}`) }
    })()
    return situacaoLista(m)
  }
  const situacaoLista = (m) => (m ? { estado: m.estado, feitos: m.feitos, total: m.total, em: m.em || null, erros: m.erros, mensagem: m.mensagem || null, promo_erro: m.promo_erro || null } : { estado: 'vazia' })

  function vestir(b, promos, i) {
    return { ...i, modelos: i.modelos.map((m) => {
      const p = produtoDe(b, m.sku), pr = promos.mapa.get(`${i.item_id}:${m.model_id}`) || null, k = m.preco_atual ? conta1(b, m.preco_atual, p.custo) : null, v = b.vinculos.get(m.sku)
      return { ...m, custo: p.custo, sku_custo: p.parecido || null, cadastrado: p.cadastrado, estoque_tmp10: p.estoque, taxa: k && k.taxa, lucro: k && k.lucro, margem: k && k.margem, promo: pr, vinculo: !m.sku ? 'sem_sku' : !v ? 'nao' : v === `${i.item_id}:${m.model_id}` ? 'sim' : 'outro' }
    }) }
  }
  async function lista(empresaId, contaId) {
    const conta = await contaDe(empresaId, contaId), m = memoria.get(conta.id), s = situacaoLista(m)
    if (!m || !m.itens.length) return { situacao: s, itens: [], promocoes: [] }
    const b = await base(empresaId, conta)
    return { situacao: s, taxa: { extra: b.extra, amostra: b.amostra, medida: b.medida, imposto: b.imposto }, itens: m.itens.map((i) => vestir(b, m.promos, i)), promocoes: m.promos.lista }
  }
  function guardar(conta, itens) { const m = memoria.get(conta.id); if (!m) return; for (const i of itens) { const p = m.itens.findIndex((x) => x.item_id === i.item_id); if (p >= 0) m.itens[p] = i; else m.itens.unshift(i) } }
  async function reler(conta, ids, comPromo) { try { guardar(conta, await lerItens(conta, ids)); if (comPromo && memoria.get(conta.id)) memoria.get(conta.id).promos = await promosDaLoja(conta) } catch (e) { log(`[SHOPEE-CENTRAL] não releu ${conta.nickname}: ${e.message}`) } }

  // ── registro + trava ──
  async function registrar(empresaId, usuario, conta, tipo, itemId, resumo, antes, depois) {
    const { data, error } = await sb.from('shopee_alteracoes').insert({ empresa_id: empresaId, conta_id: conta.id, tipo, item_id: itemId || null, resumo: String(resumo || '').slice(0, 300), antes: antes || {}, depois: depois || {}, estado: 'enviando', usuario_id: usuario.id }).select('id')
    if (error) throw erro(/shopee_alteracoes/.test(String(error.message)) && /exist|find|schema/i.test(String(error.message)) ? 'Falta rodar o SQL 60 no Supabase: sem o histórico, nada é enviado à Shopee.' : 'Não foi possível gravar o histórico. Nada foi enviado à Shopee.', 503)
    const id = (Array.isArray(data) ? data[0] : data).id
    return async (estado, resultado) => { const { error: e } = await sb.from('shopee_alteracoes').update({ estado, resultado, atualizado_em: iso() }).eq('id', id); if (e) log(`[SHOPEE-CENTRAL] resultado não gravado: ${e.message}`) }
  }
  async function comTrava(conta, fn) { if (ocupadas.has(conta.id)) throw erro('Já existe um envio em andamento nesta loja. Espere terminar.', 409); ocupadas.add(conta.id); try { return await fn() } finally { ocupadas.delete(conta.id) } }
  const confirmado = (p, digital, atual) => { if (p.confirmar !== true) throw erro('Confirme antes de enviar.'); if (!digital || digital !== atual) throw erro('Algo mudou desde que você conferiu. Nada foi enviado: confira de novo.', 409, { conferir_de_novo: true }) }
  const idsValidos = (l, max = MAX) => { const o = [...new Set((Array.isArray(l) ? l : []).map(String))]; if (!o.length || o.length > max || o.some((i) => !/^\d{4,20}$/.test(i))) throw erro(`Escolha de 1 a ${max} anúncios.`); return o }
  const soModelos = (p, i, m) => { const s = p.modelos && p.modelos[i.item_id]; return !Array.isArray(s) || s.map(String).includes(m.model_id) }

  // ── PROMOÇÃO ──
  async function planoPromo(empresaId, contaId, p) {
    const conta = await contaDe(empresaId, contaId), ids = idsValidos(p.itens), modo = p.modo === 'pct' ? 'pct' : 'margem'
    const margem = num(p.margem) ?? 30, max = num(p.maximo) ?? 20, pct = num(p.desconto_pct), dias = num(p.dias) ?? 30
    if (modo === 'pct' && (!Number.isInteger(pct) || pct < 1 || pct > 70)) throw erro('Informe o desconto: um número inteiro de 1 a 70.')
    const piso = p.margem_minima === undefined || p.margem_minima === null ? null : num(p.margem_minima)
    if (p.margem_minima !== undefined && p.margem_minima !== null && (piso === null || piso < 1 || piso > margem)) throw erro('A margem mínima precisa ser de 1 até a margem desejada.')
    if (modo === 'margem' && (margem < 0 || margem > 90 || !Number.isInteger(max) || max < 5 || max > 70)) throw erro('Margem de 0 a 90 e desconto máximo de 5 a 70.')
    if (!Number.isInteger(dias) || dias < 1 || dias > 179) throw erro('A promoção pode durar de 1 a 179 dias.')
    const [itens, b, promos] = await Promise.all([lerItens(conta, ids), base(empresaId, conta), promosDaLoja(conta)]), linhas = []
    for (const i of itens) for (const m of i.modelos) {
      if (!soModelos(p, i, m)) continue
      const l = { item_id: i.item_id, model_id: m.model_id, titulo: i.titulo, nome: m.nome, sku: m.sku, cheio: m.preco, situacao: 'nao_entra', motivo: null }; linhas.push(l)
      const c = produtoDe(b, m.sku), pr = promos.mapa.get(`${i.item_id}:${m.model_id}`)
      if (i.situacao !== 'NORMAL') { l.motivo = 'o anúncio está pausado'; continue }
      if (!(m.preco > 0)) { l.motivo = 'sem preço na Shopee'; continue }
      if (c.custo === null) { l.motivo = 'sem custo cadastrado'; continue }
      if (pr && p.so_sem_promocao === true) { const k = conta1(b, pr.preco, c.custo); Object.assign(l, { situacao: 'tem_promocao', promo: pr, preco: pr.preco, lucro: k.lucro, margem: k.margem, motivo: 'já está em promoção' }); continue }
      const d = { imposto: b.imposto, extra: b.extra, custo: c.custo }
      let r = modo === 'pct' ? { desconto: pct, preco: precoComDesconto(m.preco, pct) } : descontoParaMargem({ ...d, preco: m.preco, margem, max })
      if (!r && piso !== null) r = descontoParaMargem({ ...d, preco: m.preco, margem: piso, max })
      if (!r) { const k = conta1(b, m.preco, c.custo); l.motivo = `não sobra ${piso ?? margem}% nem com 5% de desconto (no preço cheio sobra ${k.margem}%)`; l.margem = k.margem; continue }
      const k = conta1(b, r.preco, c.custo); Object.assign(l, { desconto: r.desconto, preco: r.preco, lucro: k.lucro, margem: k.margem })
      if (!(k.lucro > 0)) { l.motivo = `daria prejuízo de R$ ${Math.abs(k.lucro).toFixed(2)}`; continue }
      if (pr) { l.promo = pr; if (igual(pr.preco, r.preco)) { l.situacao = 'ja_esta'; continue } l.situacao = 'trocar'; continue }
      l.situacao = 'entrar'
      // a Shopee não aceita o mesmo anúncio em duas promoções: se outra variação dele já está em uma, esta entra NA MESMA
      const irma = i.modelos.map((y) => promos.mapa.get(`${i.item_id}:${y.model_id}`)).find(Boolean); if (irma) l.na_promo = { id: irma.id, nome: irma.nome, fim: irma.fim }
    }
    return { conta, linhas, dias, nome: String(p.nome || '').trim().slice(0, 25) || `TMP10 ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(new Date(agora()))}`,
      digital: digitalDe([conta.id, dias, linhas.map((l) => [l.item_id, l.model_id, l.situacao, l.preco, (l.promo || l.na_promo || {}).id])]) }
  }
  const promoConferir = async (e, c, p) => { const x = await planoPromo(e, c, p); return { linhas: x.linhas, digital: x.digital, dias: x.dias, nome: x.nome } }
  async function promoAplicar(empresaId, usuario, contaId, p) {
    const conta = await contaDe(empresaId, contaId)
    return comTrava(conta, async () => {
      const x = await planoPromo(empresaId, contaId, p); confirmado(p, p.digital, x.digital)
      const juntas = x.linhas.filter((l) => l.situacao === 'entrar' && l.na_promo), novas = x.linhas.filter((l) => l.situacao === 'entrar' && !l.na_promo), trocas = x.linhas.filter((l) => l.situacao === 'trocar')
      if (!novas.length && !trocas.length && !juntas.length) return { linhas: x.linhas, promocao_id: null }
      let id = p.promocao_id ? String(p.promocao_id) : null
      if (id && !(await api.descontos(conta, 'upcoming')).some((d) => d.id === id)) throw erro('A promoção informada não está mais agendada. Confira de novo.', 409)
      const fechar = await registrar(empresaId, usuario, conta, 'promocao', null, `${novas.length + juntas.length} entram, ${trocas.length} trocam o preço · ${x.nome}`, trocas.map((l) => [l.item_id, l.model_id, l.promo.id, l.promo.preco]), x.linhas.filter((l) => l.preco && l.situacao !== 'nao_entra').map((l) => [l.item_id, l.model_id, l.preco]))
      const marcar = (ls, falhas, ok) => { for (const l of ls) { const f = falhas.find((y) => y.item_id === l.item_id && (!y.model_id || y.model_id === l.model_id)); l.situacao = f ? 'recusado' : ok; if (f) l.motivo = f.motivo } }
      // a prova é a releitura: só conta como "entrou" o que aparece na promoção com o preço certo
      const provar = async (pid, ls) => { try { const m = new Map((await api.itensDoDesconto(conta, pid)).map((y) => [`${y.item_id}:${y.model_id}`, y])); for (const l of ls) if (l.situacao === 'entrou') { const y = m.get(`${l.item_id}:${l.model_id}`); if (!y) { l.situacao = 'recusado'; l.motivo = 'a Shopee não mostrou este item na promoção' } else if (y.preco !== null && !igual(y.preco, l.preco)) { l.situacao = 'conferir'; l.motivo = `a Shopee mostra R$ ${y.preco}` } } return m.size } catch (e) { log(`[SHOPEE-CENTRAL] releitura da promoção: ${e.message}`); return null } }
      let criada = false
      try {
        for (const pid of [...new Set(trocas.map((l) => l.promo.id))]) { const ls = trocas.filter((l) => l.promo.id === pid); try { marcar(ls, await api.mudarDesconto(conta, pid, ls), 'trocou') } catch (e) { for (const l of ls) { l.situacao = 'recusado'; l.motivo = e.message } } }
        for (const pid of [...new Set(juntas.map((l) => l.na_promo.id))]) {
          const ls = juntas.filter((l) => l.na_promo.id === pid), por = async (f, l) => { try { return await f(conta, pid, l) } catch (e) { return l.map((y) => ({ item_id: y.item_id, model_id: y.model_id, motivo: e.message })) } }
          marcar(ls, await por(api.porEmDesconto, ls), 'entrou')
          const nao = ls.filter((l) => l.situacao === 'recusado'); if (nao.length) { for (const l of nao) l.motivo = null; marcar(nao, await por(api.mudarDesconto, nao), 'entrou') }
          await provar(pid, ls)
        }
        if (novas.length) {
          // a Shopee exige começar pelo menos 1 hora depois de agora
          if (!id) { id = await api.criarDesconto(conta, x.nome, seg() + HORA + 300, seg() + HORA + 300 + x.dias * 86400); if (!id) throw new Error('a Shopee não devolveu o código da promoção'); criada = true }
          marcar(novas, await api.porEmDesconto(conta, id, novas), 'entrou')
        }
      } catch (e) { for (const l of novas) if (l.situacao === 'entrar') { l.situacao = 'recusado'; l.motivo = e.message } }
      if (id && (await provar(id, novas)) === 0 && criada) { try { await api.apagarDesconto(conta, id) } catch (e) { /* fica vazia */ } id = null }
      const ok = x.linhas.filter((l) => ['entrou', 'trocou'].includes(l.situacao)).length, ruim = x.linhas.filter((l) => ['recusado', 'conferir'].includes(l.situacao)).length
      await fechar(!ok ? 'recusado' : ruim ? 'parcial' : 'aplicado', { ok, recusados: x.linhas.filter((l) => l.situacao === 'recusado').map((l) => [l.item_id, l.model_id, l.motivo]).slice(0, 100), promocao_id: id })
      log(`[SHOPEE-CENTRAL][auditoria] ${conta.nickname}: promoção ${id || '-'} · ${ok} ok, ${ruim} com problema — ${usuario.id}`)
      await reler(conta, [...new Set(x.linhas.map((l) => l.item_id))], true)
      return { linhas: x.linhas, promocao_id: id }
    })
  }
  async function promoTirar(empresaId, usuario, contaId, p) {
    const conta = await contaDe(empresaId, contaId); if (p.confirmar !== true) throw erro('Confirme antes de enviar.')
    return comTrava(conta, async () => {
      const id = String(p.promocao_id || ''), d = [...await api.descontos(conta, 'ongoing'), ...await api.descontos(conta, 'upcoming')].find((x) => x.id === id); if (!d) throw erro('Esta promoção não está mais no ar.', 404)
      const alvo = p.item_id ? (await api.itensDoDesconto(conta, id)).filter((x) => x.item_id === String(p.item_id) && (!p.model_id || x.model_id === String(p.model_id))) : null
      if (alvo && !alvo.length) throw erro('Este anúncio não está nesta promoção.', 404)
      const fechar = await registrar(empresaId, usuario, conta, alvo ? 'tirar_da_promocao' : 'encerrar_promocao', p.item_id, d.nome, alvo || d, {})
      try { let f = []; if (alvo) for (const x of alvo) f.push(...await api.tirarDoDesconto(conta, id, x)); else if (d.situacao === 'ongoing') await api.encerrarDesconto(conta, id); else await api.apagarDesconto(conta, id)
        await fechar(f.length ? 'parcial' : 'aplicado', { falhas: f }); if (memoria.get(conta.id)) await reler(conta, alvo ? [String(p.item_id)] : [], true); if (f.length) throw erro(f[0].motivo, 409); return { feito: true }
      } catch (e) { if (!e.status || e.status !== 409) await fechar('recusado', { mensagem: e.message }); throw e.status ? e : erro(e.message, 409) }
    })
  }

  // ── PROMOÇÃO AUTOMÁTICA (SQL 61) ── todo dia: anúncio ativo SEM promoção recebe o maior desconto (5% a máximo) que ainda deixa a margem
  // desejada (30%); se não der, a margem mínima (20%); se nem assim, fica de fora e aparece na lista. Nunca mexe em promoção que já existe.
  const PADRAO_AUTO = { ligado: false, margem: 30, margem_minima: 20, maximo: 20, dias: 30 }, rodando = new Map()
  const semTabela = (e) => (/shopee_promo_auto/.test(String(e.message)) && /exist|find|schema/i.test(String(e.message)) ? erro('Falta rodar o SQL 61 no Supabase para usar a promoção automática.', 503) : erro('Não consegui ler a promoção automática agora.', 500))
  async function autoLer(empresaId, contaId) {
    const conta = await contaDe(empresaId, contaId), { data, error } = await sb.from('shopee_promo_auto').select('*').eq('empresa_id', empresaId).eq('conta_id', conta.id).maybeSingle(); if (error) throw semTabela(error)
    const c = data || PADRAO_AUTO; return { ligado: c.ligado === true, margem: num(c.margem), margem_minima: num(c.margem_minima), maximo: num(c.maximo), dias: num(c.dias), ultima_rodada: c.ultima_rodada || null, resumo: c.resumo || null, em_andamento: rodando.has(conta.id) }
  }
  async function autoSalvar(empresaId, usuario, contaId, p) {
    const conta = await contaDe(empresaId, contaId), a = await autoLer(empresaId, contaId), n = { ligado: p.ligado === undefined ? a.ligado : p.ligado === true, margem: num(p.margem ?? a.margem), margem_minima: num(p.margem_minima ?? a.margem_minima), maximo: num(p.maximo ?? a.maximo), dias: num(p.dias ?? a.dias) }
    if (!(n.margem >= 5 && n.margem <= 60) || !(n.margem_minima >= 5 && n.margem_minima <= n.margem)) throw erro('A margem desejada vai de 5 a 60, e a mínima, de 5 até a desejada.')
    if (!Number.isInteger(n.maximo) || n.maximo < 5 || n.maximo > 50 || !Number.isInteger(n.dias) || n.dias < 2 || n.dias > 179) throw erro('Desconto máximo de 5 a 50 e duração de 2 a 179 dias.')
    const { error } = await sb.from('shopee_promo_auto').upsert({ empresa_id: empresaId, conta_id: conta.id, ...n, usuario_id: usuario.id, atualizado_em: iso() }, { onConflict: 'conta_id' }); if (error) throw semTabela(error)
    log(`[SHOPEE-CENTRAL][auditoria] promoção automática ${n.ligado ? 'LIGADA' : 'desligada'} em ${conta.nickname} por ${usuario.id}`); return autoLer(empresaId, contaId)
  }
  async function autoRodada(empresaId, contaId, usuario, signal) {
    const conta = await contaDe(empresaId, contaId), cfg = await autoLer(empresaId, contaId); if (rodando.has(conta.id)) throw erro('Já existe uma conferência em andamento nesta loja.', 409)
    rodando.set(conta.id, true); const s = { anuncios: 0, entraram: 0, com_desejada: 0, com_minima: 0, ja_tinham: 0, sem_margem: 0, sem_custo: 0, prejuizo: 0, recusados: 0, erros: 0, lista: [] }
    const gravar = (erroMsg) => sb.from('shopee_promo_auto').update({ ultima_rodada: iso(), resumo: { ...s, lista: s.lista.slice(0, 300), ...(erroMsg ? { erro: erroMsg } : {}) } }).eq('empresa_id', empresaId).eq('conta_id', conta.id)
    try {
      const ids = await api.idsDaLoja(conta, 'NORMAL'); s.anuncios = ids.length; let promo = null
      for (const l of api.lotes(ids, MAX)) {
        if (signal && signal.aborted) throw erro('a conferência passou do tempo e parou')
        const p = { itens: l, modo: 'margem', margem: cfg.margem, margem_minima: cfg.margem_minima, maximo: cfg.maximo, dias: cfg.dias, so_sem_promocao: true, nome: `Auto TMP10 ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(new Date(agora()))}` }
        try {
          let linhas = null
          // preço, taxa ou promoção pode mudar entre a conferência e o envio: confere de novo, até 3 vezes
          for (let t = 1; !linhas; t++) { const c = await promoConferir(empresaId, contaId, p); if (!c.linhas.some((x) => x.situacao === 'entrar')) { linhas = c.linhas; break }
            try { const r = await promoAplicar(empresaId, usuario, contaId, { ...p, promocao_id: promo, confirmar: true, digital: c.digital }); linhas = r.linhas; promo = r.promocao_id || promo } catch (e) { if (!e.conferir_de_novo || t >= 3) throw e } }
          for (const x of linhas) {
            const nota = (motivo) => s.lista.push({ item_id: x.item_id, titulo: String(x.titulo || '').slice(0, 80), nome: x.nome, sku: x.sku, margem: x.margem ?? null, motivo })
            if (x.lucro !== undefined && x.lucro !== null && x.lucro < 0) { s.prejuizo++; nota('vendendo com prejuízo na promoção atual') }
            if (x.situacao === 'entrou') { s.entraram++; x.margem >= cfg.margem ? s.com_desejada++ : s.com_minima++ } else if (x.situacao === 'tem_promocao') s.ja_tinham++
            else if (x.situacao === 'nao_entra') { if (/sem custo/.test(x.motivo)) { s.sem_custo++; nota('sem custo cadastrado') } else { s.sem_margem++; nota(x.motivo) } } else { s.recusados++; nota(x.motivo || x.situacao) }
          }
        } catch (e) { s.erros += l.length; log(`[SHOPEE-CENTRAL] promoção automática ${conta.nickname}: lote não feito — ${e.message}`); s.lista.push({ titulo: `${l.length} anúncios não conferidos`, motivo: String(e.message).slice(0, 200) }) }
      }
      await gravar(); log(`[SHOPEE-CENTRAL] promoção automática ${conta.nickname}: ${s.entraram} entraram, ${s.ja_tinham} já tinham, ${s.sem_margem} sem margem, ${s.erros} não conferidos`); return s
    } catch (e) { await gravar(String(e.message).slice(0, 200)); throw e } finally { rodando.delete(conta.id) }
  }
  async function autoIniciar(empresaId, usuario, contaId) { const a = await autoLer(empresaId, contaId); if (a.em_andamento) throw erro('Já existe uma conferência em andamento nesta loja.', 409); if (!a.ligado) throw erro('Ligue a promoção automática nesta loja primeiro.', 409); autoRodada(empresaId, contaId, usuario).catch((e) => log(`[SHOPEE-CENTRAL] promoção automática: ${e.message}`)); return { iniciado: true } }
  async function autoTodas({ signal } = {}) {
    const { data, error } = await sb.from('shopee_promo_auto').select('empresa_id, conta_id').eq('ligado', true); if (error) { log(`[SHOPEE-CENTRAL] promoção automática: ${error.message}`); return }
    for (const c of data || []) { if (signal && signal.aborted) return; try { await autoRodada(c.empresa_id, c.conta_id, { id: null }, signal) } catch (e) { log(`[SHOPEE-CENTRAL] promoção automática ${c.conta_id}: ${e.message}`) } }
  }

  // ── PROMOÇÕES DO ANÚNCIO ── todas, inclusive as que não são desconto comum. Só leitura.
  async function promocoesDe(empresaId, contaId, p) { const conta = await contaDe(empresaId, contaId); return { promocoes: await api.promocoesDoItem(conta, idsValidos(p.itens)) } }

  // ── PREÇO ──
  async function planoPreco(empresaId, contaId, p) {
    const conta = await contaDe(empresaId, contaId), ids = idsValidos(p.itens), porMargem = !p.precos, margem = num(p.margem) ?? 30
    if (porMargem && (margem < 1 || margem > 60)) throw erro('Margem de 1 a 60.')
    const [itens, b, promos] = await Promise.all([lerItens(conta, ids), base(empresaId, conta), promosDaLoja(conta)]), linhas = []
    for (const i of itens) for (const m of i.modelos) {
      if (!soModelos(p, i, m)) continue
      const dado = porMargem ? null : num((p.precos[i.item_id] || {})[m.model_id]); if (!porMargem && dado === null) continue
      const c = produtoDe(b, m.sku), k0 = m.preco ? conta1(b, m.preco, c.custo) : null
      const l = { item_id: i.item_id, model_id: m.model_id, titulo: i.titulo, nome: m.nome, sku: m.sku, antes: m.preco, margem_antes: k0 && k0.margem, situacao: 'nao_muda', motivo: null }; linhas.push(l)
      if (c.custo === null) { l.motivo = 'sem custo cadastrado'; continue }
      const novo = porMargem ? precoParaMargem({ margem, imposto: b.imposto, extra: b.extra, custo: c.custo }) : r2(dado)
      if (!(novo > 0)) { l.motivo = 'preço inválido'; continue }
      const k = conta1(b, novo, c.custo); Object.assign(l, { preco: novo, lucro: k.lucro, margem: k.margem })
      if (!(k.lucro > 0)) { l.motivo = `daria prejuízo de R$ ${Math.abs(k.lucro).toFixed(2)}`; continue }
      if (igual(novo, m.preco) || (porMargem && novo < m.preco)) { l.motivo = 'o preço de hoje já deixa essa margem'; continue }
      if (promos.mapa.has(`${i.item_id}:${m.model_id}`)) { l.motivo = 'está em promoção: tire da promoção antes de mudar o preço cheio'; continue }
      l.situacao = 'mudar'
    }
    return { conta, linhas, digital: digitalDe([conta.id, linhas.map((l) => [l.item_id, l.model_id, l.situacao, l.preco, l.antes])]) }
  }
  const precoConferir = async (e, c, p) => { const x = await planoPreco(e, c, p); return { linhas: x.linhas, digital: x.digital } }
  async function precoAplicar(empresaId, usuario, contaId, p) {
    const conta = await contaDe(empresaId, contaId)
    return comTrava(conta, async () => {
      const x = await planoPreco(empresaId, contaId, p); confirmado(p, p.digital, x.digital); const muda = x.linhas.filter((l) => l.situacao === 'mudar')
      for (const id of [...new Set(muda.map((l) => l.item_id))]) {
        const ls = muda.filter((l) => l.item_id === id), fechar = await registrar(empresaId, usuario, conta, 'preco', id, ls[0].titulo, ls.map((l) => [l.model_id, l.antes]), ls.map((l) => [l.model_id, l.preco]))
        let f = []; try { f = await api.mudarPrecos(conta, id, ls) } catch (e) { f = ls.map((l) => ({ model_id: l.model_id, motivo: e.message })) }
        for (const l of ls) { const y = f.find((z) => (z.model_id || '0') === l.model_id); l.situacao = y ? 'recusado' : 'mudou'; if (y) l.motivo = y.motivo }
        await fechar(!f.length ? 'aplicado' : f.length < ls.length ? 'parcial' : 'recusado', { falhas: f })
      }
      if (muda.length) { const ids = [...new Set(muda.map((l) => l.item_id))]; await esperar(1500); await reler(conta, ids)
        try { const vivos = new Map((await lerItens(conta, ids)).flatMap((i) => i.modelos.map((m) => [`${i.item_id}:${m.model_id}`, m.preco]))); for (const l of muda) if (l.situacao === 'mudou' && !igual(vivos.get(`${l.item_id}:${l.model_id}`) ?? null, l.preco)) { l.situacao = 'conferir'; l.motivo = 'a Shopee ainda mostra outro preço' } } catch (e) { /* já registrado */ } }
      return { linhas: x.linhas }
    })
  }

  // ── EDITAR ──
  async function abrir(empresaId, contaId, itemId) {
    const conta = await contaDe(empresaId, contaId), [id] = idsValidos([itemId], 1), x = (await api.brutos(conta, [id])).get(id); if (!x) throw erro('Anúncio não encontrado nesta loja.', 404)
    const det = x.has_model ? await api.modelos(conta, id) : null, b = await base(empresaId, conta), im = x.image || {}
    const texto = x.description_type === 'extended' ? (((x.description_info || {}).extended_description || {}).field_list || []).filter((f) => f.field_type === 'text').map((f) => f.text).join('\n') : x.description
    const promos = (memoria.get(conta.id) || {}).promos || { mapa: new Map() }
    return { item: vestir(b, promos, api.montar(x, det)), descricao: texto || '', descricao_com_fotos: x.description_type === 'extended', fotos: (im.image_id_list || []).map((f, n) => ({ id: f, url: (im.image_url_list || [])[n] || null })), peso: num(x.weight), medidas: x.dimension || null, marca: (x.brand || {}).original_brand_name || null }
  }
  function lerAlteracoes(a, atual) {
    const d = {}, t = a.titulo === undefined ? null : String(a.titulo).replace(/\s+/g, ' ').trim(), s = a.descricao === undefined ? null : String(a.descricao).replace(/\r\n?/g, '\n').trim()
    if (t !== null && t !== atual.item.titulo) { if (t.length < 10 || t.length > 120) throw erro(`O título precisa ter de 10 a 120 letras (tem ${t.length}).`); d.titulo = t }
    if (s !== null && s !== atual.descricao.trim()) { if (atual.descricao_com_fotos) throw erro('Esta descrição tem fotos no meio do texto. Mude pela Shopee para não perder as fotos.', 409); if (s.length < 20 || s.length > 5000) throw erro('A descrição precisa ter de 20 a 5.000 letras.'); d.descricao = s }
    if (a.fotos !== undefined) { const f = fotosValidas(a.fotos); if (JSON.stringify(f) !== JSON.stringify(atual.fotos.map((x) => x.id))) d.fotos = f }
    if (a.fotos_opcoes !== undefined) { const ids = new Set(atual.item.modelos.map((m) => m.model_id)), l = Object.entries(a.fotos_opcoes || {}).map(([k, v]) => [String(k), String(v)]); if (!atual.item.tem_variacao) throw erro('Este anúncio não tem opções.')
      if (!l.length || l.some(([k, v]) => !ids.has(k) || !/^[\w-]{8,120}$/.test(v))) throw erro('Foto de opção inválida.'); d.fotos_opcoes = Object.fromEntries(l) }
    if (a.situacao !== undefined && a.situacao !== atual.item.situacao) { if (!['NORMAL', 'UNLIST'].includes(a.situacao)) throw erro('Situação inválida.'); d.situacao = a.situacao }
    if (!Object.keys(d).length) throw erro('Nada mudou.')
    return d
  }
  const fotosValidas = (l) => { const f = (Array.isArray(l) ? l : []).map(String); if (!f.length || f.length > 9 || new Set(f).size !== f.length || f.some((x) => !/^[\w-]{8,120}$/.test(x))) throw erro('Escolha de 1 a 9 fotos, sem repetir.'); return f }
  // relê as opções na hora do envio e devolve tudo igual, mudando só a foto. A foto fica na 1ª variação (ex.: Quantidade)
  async function trocarFotosDasOpcoes(conta, itemId, mapa) {
    const det = await api.modelos(conta, itemId), tv = det.tier_variation || [], st = det.standardise_tier_variation || [], nova = new Map()
    for (const m of det.model || []) { const f = mapa[String(m.model_id)]; if (f) nova.set(m.tier_index[0], f) }
    const op = (o, i, t) => (t === 0 && nova.get(i)) || (o.image || {}).image_id || null
    if (tv.length && !tv[0].option_list.every((o, i) => op(o, i, 0))) throw new Error('a Shopee exige foto em todas as opções')
    const model_list = det.model.map((m) => ({ tier_index: m.tier_index, model_id: Number(m.model_id) })), item_id = Number(itemId)
    const padrao = { item_id, standardise_tier_variation: tv.map((t, n) => ({ variation_id: (st[n] || {}).variation_id || 0, variation_group_id: (st[n] || {}).variation_group_id || 0, variation_name: t.name, variation_option_list: t.option_list.map((o, i) => { const f = op(o, i, n); return { variation_option_id: (((st[n] || {}).variation_option_list || [])[i] || {}).variation_option_id || 0, variation_option_name: o.option, ...(f ? { image_id: f } : {}) } }) })), model_list }
    const antigo = { item_id, tier_variation: tv.map((t, n) => ({ name: t.name, option_list: t.option_list.map((o, i) => { const f = op(o, i, n); return { option: o.option, ...(f ? { image: { image_id: f } } : {}) } }) })), model_list }
    try { await api.mudarVariacoes(conta, padrao) } catch (e) { if (e.tipo === 'temporario') throw e; try { await api.mudarVariacoes(conta, antigo) } catch (e2) { throw Object.assign(e2, { message: e2.message === e.message ? e2.message : `${e2.message} / ${e.message}` }) } }
    const dep = await api.modelos(conta, itemId), k = (l) => JSON.stringify(l.map((m) => [String(m.model_id), m.model_sku]).sort()); if (k(dep.model || []) !== k(det.model)) throw new Error('as opções mudaram depois da troca: confira o anúncio')
  }
  async function editarConferir(e, c, id, p) { const a = await abrir(e, c, id), d = lerAlteracoes(p.alteracoes || {}, a); return { mudancas: d, antes: { titulo: a.item.titulo, descricao: a.descricao, situacao: a.item.situacao }, digital: digitalDe([id, d, a.item.titulo, a.descricao, a.item.situacao, a.fotos.map((f) => f.id)]) } }
  async function editarAplicar(empresaId, usuario, contaId, itemId, p) {
    const conta = await contaDe(empresaId, contaId)
    return comTrava(conta, async () => {
      const x = await editarConferir(empresaId, contaId, itemId, p); confirmado(p, p.digital, x.digital); const d = x.mudancas, falhas = []
      const fechar = await registrar(empresaId, usuario, conta, 'editar', itemId, x.antes.titulo, x.antes, d)
      const corpo = { ...(d.titulo ? { item_name: d.titulo } : {}), ...(d.descricao ? { description: d.descricao, description_type: 'normal' } : {}), ...(d.fotos ? { image: { image_id_list: d.fotos } } : {}) }
      if (Object.keys(corpo).length) try { await api.mudarItem(conta, itemId, corpo) } catch (e) { falhas.push(e.message) }
      if (d.fotos_opcoes) try { await trocarFotosDasOpcoes(conta, itemId, d.fotos_opcoes) } catch (e) { falhas.push(`fotos das opções: ${e.message}`) }
      if (d.situacao) try { falhas.push(...(await api.listar(conta, itemId, d.situacao === 'NORMAL')).map((f) => f.motivo)) } catch (e) { falhas.push(e.message) }
      await esperar(1500); let v = null; try { v = await abrir(empresaId, contaId, itemId) } catch (e) { /* sem releitura */ }
      const difere = v ? [d.titulo && v.item.titulo !== d.titulo && 'título', d.descricao && v.descricao.trim() !== d.descricao && 'descrição', d.situacao && v.item.situacao !== d.situacao && 'situação'].filter(Boolean) : ['não consegui reler']
      await fechar(falhas.length ? (Object.keys(d).length > falhas.length ? 'parcial' : 'recusado') : 'aplicado', { falhas, difere }); await reler(conta, [String(itemId)])
      if (falhas.length) throw erro(`A Shopee recusou: ${falhas.join(' · ')}`, 409)
      return { feito: true, difere }
    })
  }

  // ── TROCAR SKU das opções (30/12/2026): muda só o SKU na Shopee e passa a ligação do estoque para o SKU novo ──
  async function trocarSku(empresaId, usuario, contaId, itemId, p) {
    if (p.confirmar !== true) throw erro('Confirme antes de enviar.')
    const conta = await contaDe(empresaId, contaId), [id] = idsValidos([itemId], 1), l = (Array.isArray(p.trocas) ? p.trocas : []).map((t) => ({ model_id: String((t || {}).model_id || ''), de: String((t || {}).sku_atual || '').trim(), sku: String((t || {}).novo_sku || '').trim() }))
    if (!l.length || l.length > 50 || new Set(l.map((t) => t.model_id)).size !== l.length || new Set(l.map((t) => t.sku)).size !== l.length) throw erro('Informe de 1 a 50 trocas, sem repetir opção nem SKU.')
    return comTrava(conta, async () => {
      const [i] = await lerItens(conta, [id]); if (!i) throw erro('Anúncio não encontrado nesta loja.', 404); if (!i.tem_variacao) throw erro('Este anúncio não tem opções: o SKU dele não é trocado aqui.', 409)
      const b = await base(empresaId, conta)
      for (const t of l) {
        const m = i.modelos.find((x) => x.model_id === t.model_id); if (!m) throw erro('Opção não encontrada neste anúncio.', 404)
        if (!t.sku || t.sku.length > 100 || t.sku === t.de) throw erro('SKU novo inválido.')
        if (m.sku !== t.de && m.sku !== t.sku) throw erro(`O SKU da opção "${m.nome}" é ${m.sku || '(vazio)'}, e não ${t.de}. Nada foi enviado.`, 409)
        if (!b.exato.has(t.sku)) throw erro(`O SKU ${t.sku} não está cadastrado nos produtos do TMP10.`, 409)
        const v = b.vinculos.get(t.sku); if (v && v !== `${id}:${t.model_id}`) throw erro(`O SKU ${t.sku} já está ligado a outro anúncio desta loja.`, 409)
        t.enviar = m.sku !== t.sku; t.ligado = !!v
      }
      const enviar = l.filter((t) => t.enviar), fechar = await registrar(empresaId, usuario, conta, 'editar', id, i.titulo, { skus: l.map((t) => [t.model_id, t.de]) }, { skus: l.map((t) => [t.model_id, t.sku]) })
      let falha = null; if (enviar.length) try { await api.mudarSkus(conta, id, enviar) } catch (e) { falha = e.message }
      let vivo = null; for (let n = 0; n < 4; n++) { if (n || enviar.length) await esperar(1500); try { vivo = (await lerItens(conta, [id]))[0] || vivo } catch (e) { /* tenta de novo */ } if (vivo && l.every((t) => (vivo.modelos.find((m) => m.model_id === t.model_id) || {}).sku === t.sku)) break; if (falha) break }
      const linhas = []
      for (const t of l) {
        const mudou = !!vivo && (vivo.modelos.find((m) => m.model_id === t.model_id) || {}).sku === t.sku, x = { model_id: t.model_id, antes: t.de, sku: t.sku, mudou, estoque_ligado: t.ligado }; linhas.push(x); if (!mudou || t.ligado) continue
        // só passa a ligação que já existia para esta mesma opção; sem ligação antiga, fica para o botão "Ligar estoque"
        const { data, error } = await sb.from('product_shopee_links').update({ sku: t.sku }).eq('empresa_id', empresaId).eq('shop_id', String(conta.ml_user_id)).eq('item_id', Number(id)).eq('model_id', Number(t.model_id)).eq('sku', t.de).select('sku')
        x.estoque_ligado = !error && !!data && data.length > 0
      }
      const ok = linhas.filter((x) => x.mudou).length; await fechar(ok === l.length ? 'aplicado' : ok ? 'parcial' : 'recusado', { linhas, falha }); await reler(conta, [id])
      if (!ok) throw erro(falha ? `A Shopee recusou: ${falha}` : 'A Shopee ainda mostra os SKUs antigos. Confira daqui a pouco.', 409)
      return { linhas }
    })
  }

  // ── CRIAR (a partir de um anúncio modelo da mesma loja ou de outra loja Shopee da empresa) ──
  async function modeloDe(empresaId, m) { const conta = await contaDe(empresaId, m && m.conta), [id] = idsValidos([m && m.item], 1), x = (await api.brutos(conta, [id])).get(id); if (!x) throw erro('O anúncio modelo não foi encontrado.', 404); return { conta, x, det: x.has_model ? await api.modelos(conta, id) : null, item: null } }
  // DO ZERO: o anúncio modelo (da mesma loja) empresta só os envios e os dados fiscais; categoria, ficha, pacote e variações vêm do pedido.
  async function doZero(conta, md, z) {
    if (md.conta.id !== conta.id) throw erro('Para criar do zero, o anúncio de referência precisa ser da mesma loja.')
    const cat = Number(z.categoria_id), pac = (o, nome) => { const p = num(o && o.peso), d = (o && o.medidas) || {}, m = { package_height: num(d.altura), package_length: num(d.comprimento), package_width: num(d.largura) }
      if (!(p > 0 && p <= 100) || Object.values(m).some((v) => !Number.isInteger(v) || v < 1 || v > 200)) throw erro(`Informe peso (kg) e medidas (cm, número inteiro) do pacote de ${nome}.`); return { weight: p, dimension: m } }
    if (!Number.isInteger(cat) || cat <= 0) throw erro('Escolha a categoria da Shopee.')
    const ops = Array.isArray(z.opcoes) ? z.opcoes : [], nomeVar = String(z.variacao || '').trim(); if (!ops.length || ops.length > 50) throw erro('Informe de 1 a 50 opções.')
    const nomes = ops.map((o) => String(o.nome || '').replace(/\s+/g, ' ').trim())
    if (ops.length > 1 && (!nomeVar || nomeVar.length > 14 || nomes.some((n) => !n || n.length > 30) || new Set(nomes.map((n) => n.toLowerCase())).size !== nomes.length)) throw erro('Cada opção precisa de um nome próprio, de até 30 letras, e a variação, de um nome de até 14.')
    const comFoto = ops.filter((o) => o.foto).length; if (ops.length > 1 && comFoto && comFoto !== ops.length) throw erro('Ponha foto em todas as opções ou em nenhuma.')
    for (const o of ops) if (o.foto && !/^[\w-]{8,120}$/.test(String(o.foto))) throw erro('Foto de opção inválida.')
    const atr = (Array.isArray(z.atributos) ? z.atributos : []).map((t) => ({ attribute_id: Number(t.id), attribute_value_list: (t.valores || []).map((v) => ({ value_id: Number(v.id) || 0, original_value_name: String(v.nome || '').slice(0, 100), ...(v.unidade ? { value_unit: String(v.unidade).slice(0, 20) } : {}) })) }))
    const falta = (await api.atributos(conta, cat)).filter((t) => t.mandatory && !atr.some((y) => y.attribute_id === t.attribute_id && y.attribute_value_list.length)); if (falta.length) throw erro(`A Shopee exige nesta categoria: ${falta.map((t) => ((t.multi_lang || []).find((l) => /pt/i.test(l.language)) || {}).value || t.name).join(', ')}.`)
    const ncm = String(z.ncm || '').replace(/\D/g, ''), cest = String(z.cest || '').replace(/\D/g, ''); if (ncm ? ncm.length !== 8 : !(md.x.tax_info || {}).ncm) throw erro('Informe o NCM (8 números).'); if (cest && cest.length !== 7) throw erro('O CEST tem 7 números.')
    const fis = { ...(md.x.tax_info || {}) }; if (ncm) { fis.ncm = ncm; if (cest) fis.cest = cest; else delete fis.cest }  // sem NCM no pedido: vale o do anúncio de referência
    const p0 = pac(ops[0], `"${nomes[0] || 'produto'}"`), simples = ops.length === 1
    const x = { item_id: md.x.item_id, item_name: '', has_model: !simples, item_sku: '', category_id: cat, attribute_list: atr, brand: { brand_id: Number((z.marca || {}).id) || 0, original_brand_name: String((z.marca || {}).nome || 'NoBrand').slice(0, 100) }, logistic_info: md.x.logistic_info, tax_info: fis, condition: 'NEW', pre_order: { is_pre_order: false }, ...p0 }
    const det = simples ? null : { tier_variation: [{ name: nomeVar, option_list: ops.map((o, i) => ({ option: nomes[i], ...(o.foto ? { image: { image_id: String(o.foto) } } : {}) })) }], model: ops.map((o, i) => ({ model_id: String(i + 1), tier_index: [i], model_sku: '', ...pac(o, `"${nomes[i]}"`) })) }
    return { conta: md.conta, x, det, zero: true, pedido: { modelos: ops.map((o, i) => ({ model_id: simples ? '0' : String(i + 1), sku: o.sku, preco: o.preco, estoque: o.estoque })), extra: ops.map((o, i) => [nomes[i], o.foto || null, o.peso, o.medidas]) } }
  }
  let arvore = null
  async function categorias(empresaId, contaId, p) {
    const conta = await contaDe(empresaId, contaId), t = String(p.titulo || '').trim().slice(0, 120), ids = p.categoria ? [Number(p.categoria)] : t.length >= 5 ? (await api.categoriasSugeridas(conta, t, p.foto)).slice(0, 3) : []; if (!ids.length || !ids.every((i) => i > 0)) throw erro('Escreva o nome do produto.')
    if (!arvore || agora() - arvore.em > 864e5) arvore = { em: agora(), m: new Map((await api.categorias(conta)).map((c) => [c.category_id, c])) }
    const caminho = (id) => { const o = []; for (let c = arvore.m.get(id); c && o.length < 8; c = arvore.m.get(c.parent_category_id)) o.unshift(c.display_category_name || c.original_category_name); return o.join(' > ') }, l = []
    for (const id of ids) { const at = await api.atributos(conta, id); let lim = null; try { lim = await api.limites(conta, id) } catch (e) { /* só informativo */ }
      l.push({ id, nome: caminho(id), limites: lim, atributos: at.map((x) => ({ id: x.attribute_id, nome: ((x.multi_lang || []).find((y) => /pt/i.test(y.language)) || {}).value || x.name, obrigatorio: !!x.mandatory, tipo: (x.attribute_info || {}).input_type, formato: (x.attribute_info || {}).format_type, unidades: (x.attribute_info || {}).attribute_unit_list, valores: (x.attribute_value_list || []).slice(0, 200).map((v) => ({ id: v.value_id, nome: ((v.multi_lang || []).find((y) => /pt/i.test(y.language)) || {}).value || v.name })) })) }) }
    return { categorias: l }
  }
  async function planoNovo(empresaId, contaId, a) {
    const conta = await contaDe(empresaId, contaId); let md = await modeloDe(empresaId, a.modelo); if (a.zero) { md = await doZero(conta, md, a.zero); a = { ...a, modelos: md.pedido.modelos } }
    const outra = md.conta.id !== conta.id, b = await base(empresaId, conta), x = md.x
    const titulo = String(a.titulo || '').replace(/\s+/g, ' ').trim(), descricao = String(a.descricao || '').replace(/\r\n?/g, '\n').trim()
    if (titulo.length < 10 || titulo.length > 120) throw erro(`O título precisa ter de 10 a 120 letras (tem ${titulo.length}).`)
    if (descricao.length < 20 || descricao.length > 5000) throw erro('A descrição precisa ter de 20 a 5.000 letras.')
    const mem = memoria.get(conta.id); if (!mem || !mem.em || mem.estado === 'em_andamento') throw erro('Atualize a lista de anúncios desta loja antes de criar.', 409)
    if (mem.erros) throw erro('Alguns anúncios desta loja não foram lidos. Clique em "Atualizar anúncios da Shopee" e confira de novo, para não criar repetido.', 409)
    const rep = mem.itens.find((i) => chaveTitulo(i.titulo) === chaveTitulo(titulo)); if (rep) throw erro(`Esta loja já tem um anúncio com este título (${rep.item_id}). Mude as palavras: trocar só a ordem não conta.`, 409)
    if (!md.zero && chaveTitulo(x.item_name) === chaveTitulo(titulo)) throw erro('Use um título diferente do anúncio modelo.', 409)
    const fotos = fotosValidas(a.fotos), item = api.montar(x, md.det), ped = new Map((Array.isArray(a.modelos) ? a.modelos : []).map((m) => [String(m.model_id), m])), vs = [], avisos = []
    for (const m of item.modelos) {
      const e = ped.get(m.model_id); if (!e) { if (item.modelos.length === 1) throw erro('Informe SKU, preço e estoque.'); continue }
      const sku = String(e.sku || '').trim(), preco = num(e.preco), est = num(e.estoque), nome = m.nome || titulo, c = produtoDe(b, sku)
      if (!sku || sku.length > 100) throw erro(`Informe o SKU de "${nome}".`)
      if (!(preco > 0)) throw erro(`Informe o preço de "${nome}".`)
      if (!Number.isInteger(est) || est < 0 || est > 999999) throw erro(`Informe o estoque de "${nome}".`)
      if (c.custo === null) throw erro(`O SKU ${sku} está sem custo cadastrado no TMP10.`, 409)
      const k = conta1(b, preco, c.custo); if (!(k.lucro > 0)) throw erro(`"${nome}" a R$ ${preco.toFixed(2)} daria prejuízo de R$ ${Math.abs(k.lucro).toFixed(2)}.`, 409)
      const dono = mem.itens.find((i) => i.modelos.some((y) => y.sku && y.sku.toLowerCase() === sku.toLowerCase()))
      vs.push({ model_id: m.model_id, nome: m.nome, sku, preco: r2(preco), estoque: est, lucro: k.lucro, margem: k.margem, ja_existe: dono ? dono.item_id : null, mesmo: sku.toLowerCase() === m.sku.toLowerCase() })
    }
    if (!vs.length) throw erro('Escolha ao menos uma variação.')
    if (new Set(vs.map((v) => v.sku)).size !== vs.length) throw erro('Há SKU repetido entre as variações.')
    const existem = vs.filter((v) => v.ja_existe)
    if (existem.length === vs.length && a.permitir_repetido !== true) throw erro(`Esta loja já vende ${vs.length === 1 ? 'este produto' : 'todos estes produtos'} (anúncio ${existem[0].ja_existe}). A Shopee pode punir anúncio repetido: melhore o que já existe.`, 409, { ja_existe: existem[0].ja_existe })
    if (existem.length) avisos.push(`${existem.length} variação(ões) já existem em outro anúncio desta loja. O estoque automático segue um anúncio por SKU em cada loja.`)
    if (x.description_type === 'extended') avisos.push('A descrição do modelo tem fotos no meio do texto; o anúncio novo sai só com o texto.')
    if (!b.medida) avisos.push('Poucas vendas nesta loja para medir a taxa extra: a conta usou só a tabela da Shopee.')
    let canais = (x.logistic_info || []).filter((l) => l.enabled).map((l) => ({ logistic_id: l.logistic_id, enabled: true, ...(l.size_id ? { size_id: l.size_id } : {}), ...(l.is_free !== undefined ? { is_free: !!l.is_free } : {}) }))
    if (outra) { const lig = (await api.canais(conta)).filter((c) => c.enabled && !c.mask_channel_id), ids = new Set(lig.map((c) => c.logistics_channel_id)); canais = canais.filter((c) => ids.has(c.logistic_id)); if (!canais.length) canais = lig.filter((c) => !['SIZE_SELECTION', 'CUSTOM_PRICE'].includes(c.fee_type)).map((c) => ({ logistic_id: c.logistics_channel_id, enabled: true })) }
    if (!canais.length) throw erro('Nenhum tipo de envio disponível para este anúncio nesta loja.', 409)
    const m1 = ((md.det || {}).model || [])[0] || {}, peso = num(x.weight) || num(m1.weight), dim = x.dimension && num(x.dimension.package_height) ? x.dimension : m1.dimension
    if (!peso) throw erro('O anúncio modelo está sem peso.', 409)
    const limpo = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== null && v !== '' && v !== undefined && !(typeof v === 'object' && !Object.values(v).some((z) => z !== null && z !== '')))), fiscal = limpo(x.tax_info), gt = (g, mesmo) => (mesmo && /^\d{8,14}$/.test(String(g || '')) ? String(g) : '00')
    const simples = !item.tem_variacao
    const corpo = { item_name: titulo, description: descricao, description_type: 'normal', category_id: x.category_id, original_price: Math.min(...vs.map((v) => v.preco)), weight: peso, item_status: 'UNLIST', condition: x.condition || 'NEW', image: { image_id_list: fotos }, logistic_info: canais,
      attribute_list: (x.attribute_list || []).filter((t) => (t.attribute_value_list || []).length).map((t) => ({ attribute_id: t.attribute_id, attribute_value_list: t.attribute_value_list.map((v) => ({ value_id: v.value_id || 0, original_value_name: v.original_value_name, ...(v.value_unit ? { value_unit: v.value_unit } : {}) })) })),
      brand: { brand_id: (x.brand || {}).brand_id || 0, original_brand_name: (x.brand || {}).original_brand_name || 'NoBrand' }, ...(dim ? { dimension: { package_height: num(dim.package_height), package_length: num(dim.package_length), package_width: num(dim.package_width) } } : {}),
      ...(x.pre_order ? { pre_order: x.pre_order.is_pre_order ? { is_pre_order: true, days_to_ship: x.pre_order.days_to_ship } : { is_pre_order: false } } : {}), ...(Object.keys(fiscal).length ? { tax_info: fiscal } : {}),
      seller_stock: [{ stock: simples ? vs[0].estoque : 0 }], ...(simples ? { item_sku: vs[0].sku, gtin_code: gt(x.gtin_code, vs[0].mesmo) } : { item_sku: String(a.sku_principal || x.item_sku || '').slice(0, 100) }) }
    return { conta, md, outra, corpo, vs, avisos, simples, digital: digitalDe([conta.id, md.x.item_id, { ...corpo, logistic_info: canais.map((c) => c.logistic_id).sort() }, vs.map((v) => [v.model_id, v.sku, v.preco, v.estoque]), md.zero ? md.pedido.extra : null]) }
  }
  const novoConferir = async (e, c, p) => { const x = await planoNovo(e, c, p.anuncio || {}); return { variacoes: x.vs, avisos: x.avisos, fiscal: x.corpo.tax_info || null, envios: x.corpo.logistic_info, digital: x.digital } }
  async function baixar(url) { if (!hostDaShopee(url)) throw new Error('endereço de foto não permitido'); const r = await http.get(url, { responseType: 'arraybuffer', timeout: 30000, maxContentLength: 10 * 1024 * 1024, maxRedirects: 0 }); const b = Buffer.from(r.data); return { b, tipo: b.slice(0, 4).toString('hex') === '89504e47' ? 'image/png' : 'image/jpeg' } }
  // variações do anúncio novo: só as opções escolhidas, com as fotos das opções
  async function variacoes(x) {
    const det = x.md.det, tv = det.tier_variation || [], st = det.standardise_tier_variation || [], porId = new Map(det.model.map((m) => [String(m.model_id), m])), esc = x.vs.map((v) => ({ v, m: porId.get(v.model_id) }))
    const usados = tv.map((_, i) => [...new Set(esc.map((e) => e.m.tier_index[i]))].sort((a, z) => a - z)), tiers = []
    for (let i = 0; i < tv.length; i++) { const ops = []
      for (const ix of usados[i]) { const o = tv[i].option_list[ix], so = ((st[i] || {}).variation_option_list || [])[ix] || {}; let img = (o.image || {}).image_id || null
        if (img && x.outra) { const f = await baixar(o.image.image_url); img = (await api.foto(x.conta, f.b, f.tipo)).id }
        ops.push({ nome: o.option, id: so.variation_option_id || 0, img }) }
      tiers.push({ nome: tv[i].name, id: (st[i] || {}).variation_id || 0, grupo: (st[i] || {}).variation_group_id || 0, ops }) }
    const model = esc.map(({ v, m }) => ({ tier_index: m.tier_index.map((ix, i) => usados[i].indexOf(ix)), original_price: v.preco, model_sku: v.sku, seller_stock: [{ stock: v.estoque }], gtin_code: v.mesmo && /^\d{8,14}$/.test(String(m.gtin_code || '')) ? String(m.gtin_code) : '00',
      ...(num(m.weight) && m.dimension && num(m.dimension.package_height) ? { weight: num(m.weight), dimension: m.dimension } : {}) }))
    return { padrao: { standardise_tier_variation: tiers.map((t) => ({ variation_id: t.id, variation_group_id: t.grupo, variation_name: t.nome, variation_option_list: t.ops.map((o) => ({ variation_option_id: o.id, variation_option_name: o.nome, ...(o.img ? { image_id: o.img } : {}) })) })), model },
      antigo: { tier_variation: tiers.map((t) => ({ name: t.nome, option_list: t.ops.map((o) => ({ option: o.nome, ...(o.img ? { image: { image_id: o.img } } : {}) })) })), model } }
  }
  async function novoCriar(empresaId, usuario, contaId, p) {
    const conta = await contaDe(empresaId, contaId)
    return comTrava(conta, async () => {
      const a = p.anuncio || {}, x = await planoNovo(empresaId, contaId, a); confirmado(p, p.digital, x.digital)
      const fechar = await registrar(empresaId, usuario, conta, 'criar', null, x.corpo.item_name, { modelo: String(x.md.x.item_id), loja: x.md.conta.nickname }, { variacoes: x.vs, preco: x.corpo.original_price }); let novo = null, etapa = 'fotos'
      try {
        if (x.outra) { const im = x.md.x.image || {}, url = new Map((im.image_id_list || []).map((f, n) => [f, (im.image_url_list || [])[n]])), ids = []
          for (const f of x.corpo.image.image_id_list) { if (!url.get(f)) { ids.push(f); continue } const y = await baixar(url.get(f)); ids.push((await api.foto(conta, y.b, y.tipo)).id) } x.corpo.image.image_id_list = ids }
        const vars = x.simples ? null : await variacoes(x)
        etapa = 'anúncio'; const r = await api.criarItem(conta, x.corpo); novo = r.item_id ? String(r.item_id) : null; if (!novo) throw new Error('a Shopee não devolveu o código do anúncio')
        // nasce ESCONDIDO; só aparece para o cliente depois de as variações estarem certas
        if (vars) { etapa = 'variações'; await esperar(5000); try { await api.criarVariacoes(conta, { item_id: Number(novo), ...vars.padrao }) } catch (e) { if (e.tipo === 'temporario') throw e; try { await api.criarVariacoes(conta, { item_id: Number(novo), ...vars.antigo }) } catch (e2) { throw Object.assign(e2, { message: e2.message === e.message ? e2.message : `${e2.message} / ${e.message}` }) } } }
      } catch (e) {
        let msg = `A Shopee recusou (${etapa}): ${e.message}`
        if (novo) { try { await api.apagarItem(conta, novo); msg += ' — o anúncio incompleto foi apagado' } catch (e2) { msg += ` — ATENÇÃO: o anúncio ${novo} ficou escondido e incompleto: apague na Shopee` } }
        await fechar('recusado', { mensagem: msg.slice(0, 600), item: novo }); throw erro(msg, 409)
      }
      const problemas = []
      if (a.publicar !== false) { await esperar(2000); try { problemas.push(...(await api.listar(conta, novo, true)).map((f) => f.motivo)) } catch (e) { problemas.push(e.message) } }
      await esperar(1500); let v = null; try { v = (await lerItens(conta, [novo]))[0]; if (v) guardar(conta, [v]) } catch (e) { problemas.push('não consegui reler o anúncio novo') }
      const vinc = await vincularInterno(empresaId, conta, usuario, v ? [v] : []).catch((e) => ({ erro: e.message }))
      await fechar(problemas.length ? 'parcial' : 'aplicado', { item: novo, problemas }); log(`[SHOPEE-CENTRAL][auditoria] ${conta.nickname}: criou ${novo} — ${usuario.id}`)
      return { novo_item: novo, situacao: v ? v.situacao : null, variacoes: v ? v.modelos.length : null, problemas, vinculo: vinc }
    })
  }

  // ── ESTOQUE: liga o SKU ao anúncio; o envio usa a MESMA fila e as mesmas proteções do estoque central ──
  async function vincularInterno(empresaId, conta, usuario, itens) {
    const b = await base(empresaId, conta), feitos = [], fora = [], uso = new Map(), criados = []
    for (const i of (memoria.get(conta.id) || { itens }).itens) for (const m of i.modelos) if (m.sku) uso.set(m.sku, (uso.get(m.sku) || 0) + 1)
    for (const i of itens) for (const m of i.modelos) {
      const f = (motivo) => fora.push({ item_id: i.item_id, model_id: m.model_id, nome: m.nome, sku: m.sku, motivo }), v = b.vinculos.get(m.sku)
      if (!m.sku) { f('anúncio sem SKU na Shopee'); continue }
      if (v === `${i.item_id}:${m.model_id}`) { feitos.push(m.sku); continue }
      if (v) { f('este SKU já está ligado a outro anúncio desta loja'); continue }
      if ((uso.get(m.sku) || 0) > 1) { f('o mesmo SKU está em mais de um anúncio desta loja: escolha um no Estoque'); continue }
      if (!b.exato.has(m.sku)) { const p = produtoDe(b, m.sku); if (!p.parecido) { f('SKU não cadastrado no TMP10'); continue }
        const { error } = await sb.from('products').insert({ empresa_id: empresaId, sku: m.sku, name: `${i.titulo}${m.nome ? ' - ' + m.nome : ''}`.slice(0, 250), active: true, source: 'tmp10', estoque_atual: null, custo_produto: p.bruto.custo_produto, custo_embalagem: p.bruto.custo_embalagem, custo_saquinho: p.bruto.custo_saquinho, custo_frete: p.bruto.custo_frete, custo_outros: p.bruto.custo_outros })
        if (error) { f('não consegui cadastrar o SKU'); continue } criados.push(m.sku) }
      const { error } = await sb.from('product_shopee_links').insert({ empresa_id: empresaId, sku: m.sku, shop_id: String(conta.ml_user_id), item_id: Number(i.item_id), model_id: m.model_id === '0' ? null : Number(m.model_id), quantity: m.estoque || 0 })
      if (error) { f('não consegui gravar o vínculo'); continue } feitos.push(m.sku)
    }
    const semEstoque = feitos.filter((s) => { const e = b.exato.get(s); return !e || e.estoque === null }), enviar = feitos.filter((s) => !semEstoque.includes(s))
    let fila = null; if (enviar.length) { try { fila = await estoque.sincronizar({ empresaId, skus: [...new Set(enviar)], usuarioId: usuario.id }) } catch (e) { fila = { erro: e.message } } }
    return { ligados: feitos.length, cadastrados: criados, sem_estoque: semEstoque, fora, na_fila: fila && !fila.erro ? enviar.length : 0, erro: fila && fila.erro, envio_ligado: process.env.ESTOQUE_SHOPEE_ENVIO_HABILITADO === '1' }
  }
  async function vincular(empresaId, usuario, contaId, p) {
    const conta = await contaDe(empresaId, contaId), ids = idsValidos(p.itens, 200); if (p.confirmar !== true) throw erro('Confirme antes de enviar.')
    return comTrava(conta, async () => { const itens = []; for (const l of api.lotes(ids, 50)) itens.push(...await lerItens(conta, l)); const fechar = await registrar(empresaId, usuario, conta, 'vincular', null, `${ids.length} anúncio(s)`, {}, { itens: ids }); const r = await vincularInterno(empresaId, conta, usuario, itens); await fechar('aplicado', { ligados: r.ligados, fora: r.fora.length }); return r })
  }
  async function enviarFoto(empresaId, contaId, bytes) {
    const conta = await contaDe(empresaId, contaId); if (!Buffer.isBuffer(bytes) || !bytes.length) throw erro('Escolha uma foto.')
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8, png = bytes.slice(0, 4).toString('hex') === '89504e47'; if (!jpg && !png) throw erro('A foto precisa ser JPG ou PNG.')
    return { foto: await api.foto(conta, bytes, png ? 'image/png' : 'image/jpeg') }
  }
  async function promoItens(empresaId, contaId, id) { const conta = await contaDe(empresaId, contaId); if (!/^\d{1,20}$/.test(String(id))) throw erro('Promoção inválida.'); return { itens: await api.itensDoDesconto(conta, id) } }
  async function historico(empresaId, contaId) { const conta = await contaDe(empresaId, contaId); return { historico: await q(sb.from('shopee_alteracoes').select('id, tipo, item_id, resumo, estado, resultado, criado_em').eq('empresa_id', empresaId).eq('conta_id', conta.id).order('criado_em', { ascending: false }).limit(60), 'o histórico') } }

  return { contas, lista, atualizar, abrir, promoConferir, promoAplicar, promoTirar, promoItens, promocoesDe, autoLer, autoSalvar, autoIniciar, autoRodada, autoTodas, precoConferir, precoAplicar, editarConferir, editarAplicar, trocarSku, categorias, novoConferir, novoCriar, vincular, enviarFoto, historico, _memoria: memoria }
}
module.exports = { criarServicoShopee, hostDaShopee }
