// TMP10 — CAIXA DAS LOJAS (01/01/2027, SQL 62): as contas do Mercado Livre e da Shopee num caixa só.
//
// ENTRA sozinho: o dinheiro que a loja LIBEROU, já sem as taxas — no Mercado Livre, o valor líquido de cada pagamento liberado
//   (Mercado Pago); na Shopee, cada movimento da carteira (inclusive os descontos pequenos que ela faz depois).
// SAI só quando alguém marca Paguei ou Retirei, sempre com o motivo. Passar dinheiro da loja para o banco NÃO é gasto e não conta.
// O TMP10 não paga nada e não move dinheiro: só lê as contas e registra. Imposto não é descontado: entra como saída quando for pago.
// Erro se corrige com estorno: nenhum movimento é apagado ou alterado.
//
// Quem usa: administradores e quem tem o cargo "Financeiro". Empresa sempre da SESSÃO. Token nunca vai para resposta nem log.
'use strict'
const express = require('express')
const { criarAutenticar } = require('../auth/sessao')
const { caminhoDaEmpresa } = require('./rotas')
const { lerCodigoBoleto, normalizarCnpj, cnpjValido, formatarCnpj, codigosNoTexto, cnpjsNoTexto, lerValor, lerData } = require('./boleto')

const MP = 'https://api.mercadopago.com', BUCKET = 'fin-documentos', DIA = 864e5
const EMPRESA_SEM_ACESSO = ['bloqueado', 'inativo', 'cancelado']
const MOTIVOS = ['Fornecedor', 'Imposto', 'Funcionário', 'Aluguel', 'Combustível', 'Retirada minha', 'Outro']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v))
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100
const erro = (msg, status = 400) => Object.assign(new Error(msg), { status, publico: true })
const ehShopee = (c) => String(c.platform || '').toLowerCase() === 'shopee'
const podeUsar = (u) => !!u && !u.is_vendedor_externo && (u.role === 'admin' || /^financeiro$/i.test(String(u.cargo || '').trim()))
const diaBR = (ms) => new Date(ms - 3 * 36e5).toISOString().slice(0, 10)
const brt = (ms) => new Date(ms - 3 * 36e5).toISOString().slice(0, 23) + '-03:00'

// pagamento do Mercado Pago → o que ele vale no caixa (0 = não conta). Transferência e depósito do próprio dono não são venda.
function valorDoPagamento(p, donoId) {
  const dono = p.collector_id !== undefined && p.collector_id !== null ? p.collector_id : (p.collector || {}).id
  if (dono !== undefined && dono !== null && String(dono) !== String(donoId)) return null
  if (['money_transfer', 'account_fund', 'investment', 'partition_transfer'].includes(p.operation_type)) return null
  if (['refunded', 'charged_back', 'cancelled', 'rejected'].includes(p.status)) return 0
  if (p.status !== 'approved') return null
  const liquido = num((p.transaction_details || {}).net_received_amount)
  return liquido === null ? null : r2(Math.max(0, liquido - (num(p.transaction_amount_refunded) || 0)))
}
const SAQUE = /WITHDRAW/i // saque para o banco: só mudou de lugar

function criarCaixa({ sb, http, getToken, shopee, agora = () => Date.now(), log = console.log }) {
  const falhaBanco = (e, oque) => {
    const m = String((e && e.message) || '')
    if (/CAIXA: /.test(m)) return erro(m.split('CAIXA: ')[1].split('\n')[0].replace(/^./, (x) => x.toUpperCase()) + '.', 409)
    if (/caixa_lojas/.test(m) && /exist|find|schema/i.test(m)) return erro('Falta rodar o SQL 62 no Supabase para usar o caixa.', 503)
    log(`[CAIXA] banco: ${oque}: ${m.slice(0, 200)}`); return erro(`Não foi possível ${oque} agora.`, 500)
  }
  const certo = async (q, oque) => { const { data, error } = await q; if (error) throw falhaBanco(error, oque); return data }
  const situacao = (empresaId) => certo(sb.from('caixa_lojas').select('desde').eq('empresa_id', empresaId).maybeSingle(), 'ler o caixa')
  async function contasDaEmpresa(empresaId) {
    const l = await certo(sb.from('ml_accounts').select('*').eq('empresa_id', empresaId), 'ler as contas')
    return (l || []).filter((c) => c.active !== false)
  }

  // ── leitura das lojas ──
  async function pagamentosML(conta, campo, de, ate) {
    const token = await getToken(conta)
    if (!token) throw erro('Conta sem autorização válida no Mercado Livre. Reconecte a conta no TMP10.', 409)
    const l = []
    for (let offset = 0; offset < 9000; offset += 50) {
      const q = new URLSearchParams({ sort: campo, criteria: 'asc', range: campo, begin_date: brt(de), end_date: brt(ate), 'collector.id': String(conta.ml_user_id), limit: '50', offset: String(offset) })
      const d = (await http.get(`${MP}/v1/payments/search?${q}`, { headers: { Authorization: `Bearer ${token}` }, timeout: 25000 })).data || {}
      const r = d.results || []; l.push(...r); if (r.length < 50) break
    }
    return l
  }
  async function pedirShopee(conta, params) {
    const d = (await shopee.chamar(conta, 'get', '/api/v2/payment/get_wallet_transaction_list', { params }, 'Shopee carteira')) || {}
    if (d.error) throw new Error(`${d.error}: ${d.message || ''}`)
    return d.response || {}
  }
  async function carteira(conta, de, ate) {
    const l = []
    for (let ini = Math.floor(de / 1000), fim = Math.floor(ate / 1000); ini < fim; ini += 14 * 86400) // a Shopee aceita até 15 dias por vez
      for (let page_no = 0; page_no < 200; page_no++) {
        const r = await pedirShopee(conta, { page_no, page_size: 100, create_time_from: ini, create_time_to: Math.min(fim, ini + 14 * 86400) })
        l.push(...(r.transaction_list || [])); if (!r.more) break
      }
    return l
  }
  // saldo de agora na Shopee = o do movimento mais novo (o Mercado Livre não deixa o aplicativo ler o saldo)
  async function saldoShopee(conta) {
    const t = Math.floor(agora() / 1000), l = ((await pedirShopee(conta, { page_no: 0, page_size: 40, create_time_from: t - 14 * 86400, create_time_to: t })).transaction_list || []).sort((a, b) => Number(b.create_time) - Number(a.create_time))
    return l.length ? num(l[0].current_balance) : null
  }

  async function jaLancados(empresaId, chaves) {
    const m = new Map()
    for (let i = 0; i < chaves.length; i += 100) for (const x of (await certo(sb.from('caixa_lojas_movimentos').select('chave, valor').eq('empresa_id', empresaId).in('chave', chaves.slice(i, i + 100)), 'ler os lançamentos')) || []) m.set(x.chave, Number(x.valor))
    return m
  }
  async function lancar(empresaId, linhas) {
    for (let i = 0; i < linhas.length; i += 200) await certo(sb.from('caixa_lojas_movimentos').upsert(linhas.slice(i, i + 200).map((x) => ({ empresa_id: empresaId, origem: 'loja', ...x })), { onConflict: 'empresa_id,chave', ignoreDuplicates: true }), 'gravar as entradas')
    return linhas.length
  }

  async function lerML(empresaId, conta, desde, ultima) {
    const t = agora(), novos = []
    // 1) o que foi liberado (relê 3 dias para trás: a liberação pode ser antecipada)
    const lib = await pagamentosML(conta, 'money_release_date', Math.max(desde, (ultima || desde) - 3 * DIA), t)
    const liberado = (p) => p.money_release_status === 'released' || (!p.money_release_status && Date.parse(p.money_release_date) <= t)
    for (const p of lib) { const q = Date.parse(p.money_release_date), v = valorDoPagamento(p, conta.ml_user_id); if (v > 0 && q > desde && q <= t && liberado(p)) novos.push({ chave: `ml:${p.id}`, valor: v, em: new Date(q).toISOString(), conta_id: conta.id, descricao: 'Mercado Livre liberou', pedido: p.order && p.order.id ? String(p.order.id) : null }) }
    const lancados = await jaLancados(empresaId, novos.map((x) => x.chave))
    let n = await lancar(empresaId, novos.filter((x) => !lancados.has(x.chave)))
    // 2) devolução depois de já ter entrado: lança só a diferença
    const mudou = (await pagamentosML(conta, 'date_last_updated', Math.max(desde, (ultima || desde) - 3 * DIA), t)).map((p) => ({ p, v: valorDoPagamento(p, conta.ml_user_id) })).filter((x) => x.v !== null)
    const antes = await jaLancados(empresaId, mudou.flatMap((x) => [`ml:${x.p.id}`, `ml:${x.p.id}:dev`])), ajustes = []
    for (const { p, v } of mudou) { const a = antes.get(`ml:${p.id}`); if (a === undefined || antes.has(`ml:${p.id}:dev`)) continue; const dif = r2(v - a); if (dif < 0 && (num(p.transaction_amount_refunded) > 0 || v === 0)) ajustes.push({ chave: `ml:${p.id}:dev`, valor: dif, em: new Date(Date.parse(p.date_last_updated) || t).toISOString(), conta_id: conta.id, descricao: 'Devolução no Mercado Livre', pedido: p.order && p.order.id ? String(p.order.id) : null }) }
    n += await lancar(empresaId, ajustes)
    // 3) a liberar
    const fut = await pagamentosML(conta, 'money_release_date', t, t + 60 * DIA)
    return { novos: n, a_liberar: r2(fut.reduce((s, p) => s + (liberado(p) ? 0 : valorDoPagamento(p, conta.ml_user_id) || 0), 0)) }
  }
  async function lerShopee(empresaId, conta, desde, ultima) {
    const t = agora(), linhas = new Map()
    for (const x of await carteira(conta, Math.max(desde, (ultima || desde) - 2 * DIA), t)) {
      const q = Number(x.create_time) * 1000, v = r2(x.amount)
      if (!(q > desde) || !v || SAQUE.test(x.transaction_type || '') || (x.status && x.status !== 'COMPLETED')) continue
      const chave = `sh:${conta.id}:${x.transaction_id || [x.create_time, x.order_sn || '', x.transaction_type, v, x.current_balance].join('|')}`
      linhas.set(chave, { chave, valor: v, em: new Date(q).toISOString(), conta_id: conta.id, descricao: v > 0 ? 'Shopee liberou' : /ADS|AD_/i.test(x.transaction_type || '') ? 'Anúncio pago na Shopee' : 'Desconto da Shopee', pedido: x.order_sn || null })
    }
    const ja = await jaLancados(empresaId, [...linhas.keys()])
    return { novos: await lancar(empresaId, [...linhas.values()].filter((x) => !ja.has(x.chave))), a_liberar: null }
  }

  const lendo = new Map() // empresa → promessa (nunca duas leituras juntas)
  function atualizar(empresaId) {
    if (!lendo.has(empresaId)) lendo.set(empresaId, ler(empresaId).finally(() => lendo.delete(empresaId)))
    return lendo.get(empresaId)
  }
  async function ler(empresaId) {
    const cx = await situacao(empresaId); if (!cx) throw erro('O caixa ainda não foi ligado.', 409)
    const desde = Date.parse(cx.desde), contas = await contasDaEmpresa(empresaId), lidas = await certo(sb.from('caixa_lojas_contas').select('*').eq('empresa_id', empresaId), 'ler as contas do caixa'), saida = []
    for (const l of lidas || []) {
      const conta = contas.find((c) => c.id === l.conta_id); let r = null, falha = null
      const inicio = agora()
      if (!conta) falha = 'Conta desligada no TMP10.'
      else try { r = await (ehShopee(conta) ? lerShopee : lerML)(empresaId, conta, desde, l.lido_em ? Date.parse(l.lido_em) : null) } catch (e) {
        const st = e && e.response && e.response.status; falha = e.publico ? e.message : `Não consegui ler agora${st ? ` (resposta ${st})` : ''}.`
        log(`[CAIXA] ${l.nome}: leitura falhou (${st || String(e.message).replace(/APP_USR-[\w-]+/g, '[oculto]').slice(0, 120)})`)
      }
      // com falha, a data da última leitura NÃO anda: a próxima lê de novo desde lá e nada se perde
      await certo(sb.from('caixa_lojas_contas').update(r ? { lido_em: new Date(inicio).toISOString(), a_liberar: r.a_liberar, erro: null } : { erro: falha }).eq('empresa_id', empresaId).eq('conta_id', l.conta_id), 'gravar a leitura')
      saida.push({ conta: l.nome, novos: r ? r.novos : 0, erro: falha })
    }
    return saida
  }
  async function atualizarTodas({ signal } = {}) {
    const { data, error } = await sb.from('caixa_lojas').select('empresa_id'); if (error) return
    for (const x of data || []) { if (signal && signal.aborted) return; try { await atualizar(x.empresa_id) } catch (e) { log(`[CAIXA] empresa ${x.empresa_id}: ${e.message}`) } }
  }

  // ── ligar ──
  async function paraLigar(empresaId) {
    const contas = []
    for (const c of await contasDaEmpresa(empresaId)) {
      let saldo = null, motivo = null
      if (ehShopee(c)) try { saldo = await saldoShopee(c); if (saldo === null) motivo = 'sem movimento nos últimos 14 dias' } catch (e) { motivo = 'não consegui ler' } else motivo = 'veja no aplicativo do Mercado Pago'
      contas.push({ conta_id: c.id, nome: c.nickname, plataforma: ehShopee(c) ? 'shopee' : 'mercadolivre', saldo, motivo })
    }
    return contas
  }
  async function ligar(empresaId, u, p) {
    if (u.role !== 'admin') throw erro('Só um administrador pode ligar o caixa.', 403)
    if (await situacao(empresaId)) throw erro('O caixa já está ligado.', 409)
    const pedido = Array.isArray(p.saldos) ? p.saldos : [], contas = await contasDaEmpresa(empresaId), l = []
    for (const s of pedido) {
      const c = contas.find((x) => x.id === s.conta_id), v = s.valor === '' || s.valor === null ? null : num(s.valor)
      if (!c) throw erro('Conta não encontrada.', 404); if (v === null || Math.abs(v) > 1e7) throw erro(`Confira o saldo da conta ${c.nickname}.`)
      if (l.some((x) => x.conta_id === c.id)) throw erro('Conta repetida.')
      l.push({ conta_id: c.id, nome: c.nickname, plataforma: ehShopee(c) ? 'shopee' : 'mercadolivre', valor: r2(v) })
    }
    if (!l.length) throw erro('Escolha pelo menos uma conta.')
    // a Shopee é relida no instante de ligar: saldo e início ficam no mesmo momento
    for (const x of l) if (x.plataforma === 'shopee') { const s = await saldoShopee(contas.find((c) => c.id === x.conta_id)).catch(() => null); if (s !== null) x.valor = r2(s) }
    await certo(sb.rpc('caixa_lojas_ligar', { p_empresa: empresaId, p_desde: new Date(agora()).toISOString(), p_saldos: l, p_usuario: u.id, p_nome: u.name || null }), 'ligar o caixa')
    log(`[CAIXA][auditoria] empresa ${empresaId}: ligado com ${l.length} conta(s), por ${u.id}`)
    return { ligado: true }
  }

  // ── tela ──
  function mesDe(s) {
    const m = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || '')) ? s : diaBR(agora()).slice(0, 7), [a, b] = m.split('-').map(Number)
    return { mes: m, ini: new Date(Date.UTC(a, b - 1, 1, 3)).toISOString(), fim: new Date(Date.UTC(a, b, 1, 3)).toISOString() }
  }
  async function resumo(empresaId, mes) {
    const cx = await situacao(empresaId); if (!cx) return { ligado: false, contas: await paraLigar(empresaId) }
    const k = mesDe(mes), hoje = diaBR(agora())
    const [r, contas, mov, boletos, docs] = await Promise.all([
      certo(sb.rpc('caixa_lojas_resumo', { p_empresa: empresaId, p_ini: k.ini, p_fim: k.fim }), 'somar o caixa'),
      certo(sb.from('caixa_lojas_contas').select('*').eq('empresa_id', empresaId), 'ler as contas do caixa'),
      certo(sb.from('caixa_lojas_movimentos').select('id, origem, valor, em, conta_id, motivo, descricao, pedido, comprovante_path, estorno_de, usuario_nome, conta_pagar_id').eq('empresa_id', empresaId).gte('em', k.ini).lt('em', k.fim).in('origem', ['saida', 'estorno', 'inicial']).order('em', { ascending: false }).limit(300), 'ler o extrato'),
      certo(sb.from('fin_contas_pagar').select('id, fornecedor, valor, vencimento, status, categoria, documento_path, cnpj').eq('empresa_id', empresaId).in('status', ['pendente', 'vencido']).order('vencimento', { ascending: true }).limit(300), 'ler os boletos'),
      certo(sb.from('fin_documentos').select('id, tipo, arquivo_path, mime, created_at, compra_id').eq('empresa_id', empresaId).eq('tipo', 'nota_fiscal').order('created_at', { ascending: false }).limit(200), 'ler as notas')])
    const entradas = await certo(sb.from('caixa_lojas_movimentos').select('valor, em, conta_id, descricao').eq('empresa_id', empresaId).eq('origem', 'loja').gte('em', k.ini).lt('em', k.fim).order('em', { ascending: false }).limit(1000), 'ler as entradas')
    const ids = [...new Set((docs || []).map((d) => d.compra_id).filter(Boolean))], compras = new Map((ids.length ? await certo(sb.from('fin_compras').select('id, fornecedor_nome, numero_nota, valor_nota, data_emissao').in('id', ids).eq('empresa_id', empresaId), 'ler as notas') : []).map((c) => [c.id, c]))
    const nomes = new Map((contas || []).map((c) => [c.conta_id, c.nome])), est = new Set((mov || []).map((m) => m.estorno_de).filter(Boolean)), dias = new Map()
    for (const e of entradas || []) { const d = diaBR(Date.parse(e.em)), ch = d + e.conta_id, x = dias.get(ch) || { tipo: 'loja', dia: d, em: e.em, conta: nomes.get(e.conta_id) || '', valor: 0, quantos: 0 }; x.valor = r2(x.valor + Number(e.valor)); x.quantos++; dias.set(ch, x) }
    const lib = (contas || []).map((c) => num(c.a_liberar)).filter((v) => v !== null)
    return { ligado: true, desde: cx.desde, mes: k.mes, hoje, motivos_lista: MOTIVOS, saldo: r2(r.saldo), tinha: r2(r.tinha), entrou: r2(r.entrou), saiu: r2(r.saiu), a_liberar: lib.length ? r2(lib.reduce((a, b) => a + b, 0)) : null,
      contas: (contas || []).map((c) => ({ nome: c.nome, plataforma: c.plataforma, entrou: r2((r.contas || {})[c.conta_id]), lido_em: c.lido_em, erro: c.erro })).sort((a, b) => a.plataforma.localeCompare(b.plataforma) || a.nome.localeCompare(b.nome)),
      motivos: (r.motivos || []).map((m) => ({ motivo: m.motivo, valor: r2(m.valor) })),
      extrato: [...(mov || []).map((m) => ({ tipo: m.origem, id: m.id, em: m.em, dia: diaBR(Date.parse(m.em)), valor: r2(m.valor), motivo: m.motivo, descricao: m.descricao, quem: m.usuario_nome, conta: nomes.get(m.conta_id) || null, comprovante: m.comprovante_path, boleto: !!m.conta_pagar_id, estornado: est.has(m.id) })), ...dias.values()].sort((a, b) => (a.em < b.em ? 1 : -1)).slice(0, 300),
      boletos: (boletos || []).map((b) => ({ id: b.id, fornecedor: b.fornecedor, valor: r2(b.valor), vencimento: b.vencimento, atrasado: b.vencimento < hoje, hoje: b.vencimento === hoje, documento: b.documento_path })),
      notas: (docs || []).map((d) => { const c = compras.get(d.compra_id) || {}; return { id: d.id, arquivo: d.arquivo_path, pdf: d.mime === 'application/pdf', fornecedor: c.fornecedor_nome || '', numero: c.numero_nota || null, valor: num(c.valor_nota), dia: c.data_emissao || diaBR(Date.parse(d.created_at)) } }) }
  }

  function diaValido(s) {
    const d = lerData(s) || (s ? null : diaBR(agora())); if (!d) throw erro('Data inválida.')
    if (d > diaBR(agora())) throw erro('O dia do pagamento não pode ser depois de hoje.')
    return d
  }
  const arquivoOk = (empresaId, a) => { if (!a) return null; if (!caminhoDaEmpresa(a, empresaId)) throw erro('Arquivo fora da pasta da sua empresa.', 403); return a }
  async function saida(empresaId, u, p) {
    const valor = num(p.valor), motivo = String(p.motivo || '').trim(), descricao = String(p.descricao || '').trim().slice(0, 200)
    if (valor === null || valor <= 0 || valor >= 1e7) throw erro('Coloque o valor.'); if (!MOTIVOS.includes(motivo)) throw erro('Marque para onde foi o dinheiro.')
    if (!descricao) throw erro('Escreva o que foi pago.'); if (!UUID.test(String(p.id_operacao || ''))) throw erro('Operação sem identificação. Abra a tela de novo.')
    if (p.conta_pagar_id && !UUID.test(String(p.conta_pagar_id))) throw erro('Conta inválida.')
    const dia = diaValido(p.dia), cx = await situacao(empresaId)
    if (cx && dia < diaBR(Date.parse(cx.desde))) throw erro('Esse dia é antes de o caixa começar.')
    const id = await certo(sb.rpc('caixa_lojas_saida', { p_empresa: empresaId, p: { valor: r2(valor), motivo, descricao, dia, conta_pagar_id: p.conta_pagar_id || null, comprovante: arquivoOk(empresaId, p.comprovante), id_operacao: p.id_operacao, usuario_id: u.id, usuario_nome: u.name || null } }), 'registrar a saída')
    log(`[CAIXA][auditoria] empresa ${empresaId}: saída ${id} de ${r2(valor)} (${motivo}), por ${u.id}`)
    return { id }
  }
  async function estornar(empresaId, u, p) {
    if (!UUID.test(String(p.id || ''))) throw erro('Movimento inválido.')
    const id = await certo(sb.rpc('caixa_lojas_estornar', { p_empresa: empresaId, p_id: p.id, p_usuario: u.id, p_nome: u.name || null }), 'estornar')
    log(`[CAIXA][auditoria] empresa ${empresaId}: estorno ${id} de ${p.id}, por ${u.id}`); return { id }
  }

  // ── boleto e nota (sem IA) ──
  // mesma empresa manda boletos parecidos: compara o "campo livre" (agência, conta, código do cliente) com os já cadastrados
  async function quemMandou(empresaId, barras) {
    const l = (await certo(sb.from('fin_contas_pagar').select('fornecedor, cnpj, codigo_barras, created_at').eq('empresa_id', empresaId).like('codigo_barras', barras[0] === '8' ? '8%' : barras.slice(0, 3) + '%').order('created_at', { ascending: false }).limit(300), 'procurar a empresa')) || []
    const trecho = (b) => (b[0] === '8' ? b[1] + b.slice(15, 23) : b.slice(19, 44)), a = trecho(barras); let melhor = null, pontos = 0
    for (const x of l) { const b = trecho(x.codigo_barras); let n = 0; for (let i = 0; i < a.length; i++) if (a[i] === b[i]) n++; if (n > pontos) { pontos = n; melhor = x } }
    return melhor && pontos >= (barras[0] === '8' ? 9 : 14) ? { nome: melhor.fornecedor, cnpj: melhor.cnpj || null } : null
  }
  async function empresaDoCnpj(cnpj) {
    const c = normalizarCnpj(cnpj); if (!cnpjValido(c)) return null
    try { const d = (await http.get(`https://brasilapi.com.br/api/cnpj/v1/${c}`, { timeout: 8000, headers: { 'User-Agent': 'TMP10' } })).data || {}; const nome = String(d.nome_fantasia || d.razao_social || '').trim(); return nome ? { nome: nome.slice(0, 200), cnpj: c } : null } catch (e) { return null }
  }
  async function lerBoleto(empresaId, p) {
    const texto = String(p.texto || '').slice(0, 60000), cands = [...(Array.isArray(p.codigos) ? p.codigos : []).slice(0, 10).map(String), ...codigosNoTexto(texto)]
    let lido = null, motivo = null
    for (const c of cands) { const r = lerCodigoBoleto(c, new Date(agora())); if (r.valido) { lido = r; break } motivo = motivo || r.motivo }
    const out = { lido: !!lido, motivo: lido ? null : motivo || 'não achei o código de barras', codigo_barras: lido ? lido.codigo_barras : null, linha_digitavel: lido ? lido.linha_digitavel : null, valor: lido ? lido.valor : null, vencimento: lido ? lido.vencimento : null, empresa: null, empresa_certa: false, repetido: null }
    if (lido) {
      const ja = await certo(sb.from('fin_contas_pagar').select('fornecedor, vencimento, valor, status').eq('empresa_id', empresaId).eq('codigo_barras', lido.codigo_barras).limit(1), 'conferir se é repetido')
      if (ja && ja[0]) out.repetido = { fornecedor: ja[0].fornecedor, vencimento: ja[0].vencimento, valor: r2(ja[0].valor), pago: ja[0].status === 'pago' }
      out.empresa = await quemMandou(empresaId, lido.codigo_barras)
    }
    if (!out.empresa) { // CNPJ lido na foto: o primeiro que não é o da própria empresa
      const { data: eu } = await sb.from('empresas').select('*').eq('id', empresaId).maybeSingle(), meu = normalizarCnpj(eu && (eu.cnpj || eu.cpf_cnpj || eu.documento))
      for (const c of cnpjsNoTexto(texto).filter((x) => x !== meu).slice(0, 3)) {
        const f = await certo(sb.from('fin_fornecedores').select('nome, cnpj').eq('empresa_id', empresaId).eq('cnpj', c).limit(1), 'procurar o fornecedor')
        out.empresa = (f && f[0]) || (await empresaDoCnpj(c)) || { nome: '', cnpj: c }; break
      }
    }
    if (out.empresa && out.empresa.cnpj) out.empresa.cnpj = formatarCnpj(out.empresa.cnpj)
    return out
  }
  async function fornecedor(empresaId, nome, cnpj) {
    const n = String(nome || '').trim().slice(0, 200), c = cnpj ? normalizarCnpj(cnpj) : null
    if (!n) throw erro('Coloque o nome da empresa.'); if (c && !cnpjValido(c)) throw erro('O CNPJ não confere. Corrija ou deixe em branco.')
    const q = sb.from('fin_fornecedores').select('id, nome, cnpj').eq('empresa_id', empresaId), l = await certo((c ? q.eq('cnpj', c) : q.ilike('nome', n.replace(/[%_\\]/g, ''))).limit(1), 'procurar o fornecedor')
    if (l && l[0]) return { id: l[0].id, nome: n, cnpj: c || l[0].cnpj }
    const r = await certo(sb.from('fin_fornecedores').insert({ empresa_id: empresaId, nome: n, cnpj: c }).select('id'), 'gravar o fornecedor'); return { id: r[0].id, nome: n, cnpj: c }
  }
  const mimeDe = (a) => (/\.pdf$/i.test(a) ? 'application/pdf' : /\.png$/i.test(a) ? 'image/png' : 'image/jpeg')
  async function guardarNota(empresaId, u, f, n) {
    const arq = arquivoOk(empresaId, n.arquivo), valor = n.valor === '' || n.valor === undefined ? null : lerValor(n.valor)
    const c = await certo(sb.from('fin_compras').insert({ empresa_id: empresaId, fornecedor_id: f.id, fornecedor_nome: f.nome, cnpj: f.cnpj, numero_nota: String(n.numero || '').trim().slice(0, 40) || null, valor_nota: valor, data_emissao: lerData(n.dia), criado_por: null }).select('id'), 'gravar a nota')
    if (arq) await certo(sb.from('fin_documentos').insert({ empresa_id: empresaId, compra_id: c[0].id, tipo: 'nota_fiscal', arquivo_path: arq, mime: mimeDe(arq), criado_por: null }), 'guardar a foto da nota')
    return c[0].id
  }
  async function salvarBoleto(empresaId, u, p) {
    const valor = lerValor(p.valor), venc = lerData(p.vencimento), cod = p.codigo ? lerCodigoBoleto(p.codigo, new Date(agora())) : null, arq = arquivoOk(empresaId, p.arquivo)
    if (!valor) throw erro('Coloque o valor do boleto.'); if (!venc) throw erro('Coloque o dia do vencimento.'); if (cod && !cod.valido) throw erro('O código do boleto não confere: ' + cod.motivo + '.')
    if (cod) { const ja = await certo(sb.from('fin_contas_pagar').select('fornecedor').eq('empresa_id', empresaId).eq('codigo_barras', cod.codigo_barras).limit(1), 'conferir se é repetido'); if (ja && ja[0]) throw erro(`Este boleto já está cadastrado (${ja[0].fornecedor}).`, 409) }
    const f = await fornecedor(empresaId, p.empresa, p.cnpj), compra = p.nota && p.nota.arquivo ? await guardarNota(empresaId, u, f, p.nota) : null
    const { data, error } = await sb.from('fin_contas_pagar').insert({ empresa_id: empresaId, fornecedor: f.nome, documento: 'Boleto', descricao: String(p.descricao || '').trim().slice(0, 200) || null, valor, vencimento: venc, categoria: 'Fornecedor', status: venc < diaBR(agora()) ? 'vencido' : 'pendente',
      fornecedor_id: f.id, cnpj: f.cnpj, compra_id: compra, codigo_barras: cod ? cod.codigo_barras : null, linha_digitavel: cod ? cod.linha_digitavel : null, documento_path: arq }).select('id')
    if (error) throw error.code === '23505' ? erro('Este boleto já está cadastrado.', 409) : falhaBanco(error, 'salvar o boleto')
    if (arq) { const r = await sb.from('fin_documentos').insert({ empresa_id: empresaId, compra_id: compra, tipo: 'boleto', arquivo_path: arq, mime: mimeDe(arq), criado_por: null }); if (r.error) log('[CAIXA] a foto do boleto ficou ligada só à conta') }
    return { id: data[0].id }
  }
  async function salvarNota(empresaId, u, p) {
    if (!p.arquivo) throw erro('Tire a foto da nota.')
    return { id: await guardarNota(empresaId, u, await fornecedor(empresaId, p.empresa, p.cnpj), p) }
  }
  async function abrirArquivo(empresaId, a) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(arquivoOk(empresaId, a) || '', 300)
    if (error || !data) throw erro('Não encontrei o arquivo.', 404); return { url: data.signedUrl }
  }
  return { resumo, paraLigar, ligar, atualizar, atualizarTodas, saida, estornar, lerBoleto, salvarBoleto, salvarNota, abrirArquivo, empresaDoCnpj }
}

function criarRotasCaixa({ sb, http, getToken, shopee, env = process.env, log = console.log, agora }) {
  const router = express.Router(), cx = criarCaixa({ sb, http, getToken, shopee, log, ...(agora ? { agora } : {}) }), P = '/api/financeiro/caixa'
  const desligado = (req, res, next) => (String(env.CAIXA_LOJAS_HABILITADO || '1') === '0' ? res.status(503).json({ ok: false, error: 'O caixa das lojas está desligado neste servidor.' }) : next())
  async function acesso(req, res, next) {
    if (!podeUsar(req.usuario)) return res.status(403).json({ ok: false, error: 'Só os administradores e o Financeiro usam o caixa.' })
    const { data, error } = await sb.from('empresas').select('id, status').eq('id', req.empresaId).maybeSingle()
    if (error) return res.status(500).json({ ok: false, error: 'Não foi possível verificar seu acesso agora.' })
    if (!data || EMPRESA_SEM_ACESSO.includes(data.status)) return res.status(403).json({ ok: false, error: 'O acesso da sua empresa ao TMP10 está suspenso.' })
    next()
  }
  const base = [desligado, express.json({ limit: '300kb' }), criarAutenticar({ sb, log }), acesso]
  const r = (fn) => async (req, res) => { try { res.json({ ok: true, ...(await fn(req.empresaId, req.usuario, req.body || {}, req.query)) }) } catch (e) { if (!e.publico) log(`[CAIXA] ${req.path}: ${String(e.message).slice(0, 200)}`); res.status(e.publico ? e.status : 500).json({ ok: false, error: e.publico ? e.message : 'Não foi possível concluir agora.' }) } }
  router.get(P, ...base, r((e, u, b, q) => cx.resumo(e, q.mes)))
  router.post(`${P}/ligar`, ...base, r((e, u, b) => cx.ligar(e, u, b)))
  router.post(`${P}/atualizar`, ...base, r(async (e) => ({ contas: await cx.atualizar(e) })))
  router.post(`${P}/saida`, ...base, r((e, u, b) => cx.saida(e, u, b)))
  router.post(`${P}/estornar`, ...base, r((e, u, b) => cx.estornar(e, u, b)))
  router.post(`${P}/boleto/ler`, ...base, r((e, u, b) => cx.lerBoleto(e, b)))
  router.post(`${P}/boleto`, ...base, r((e, u, b) => cx.salvarBoleto(e, u, b)))
  router.post(`${P}/nota`, ...base, r((e, u, b) => cx.salvarNota(e, u, b)))
  router.post(`${P}/arquivo`, ...base, r((e, u, b) => cx.abrirArquivo(e, b.arquivo)))
  router.post(`${P}/cnpj`, ...base, r(async (e, u, b) => ({ empresa: await cx.empresaDoCnpj(b.cnpj) })))
  return { router, atualizarTodas: cx.atualizarTodas }
}
module.exports = { criarRotasCaixa, criarCaixa, valorDoPagamento, podeUsar, MOTIVOS }
