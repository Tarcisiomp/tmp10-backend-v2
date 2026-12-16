// ETAPA 1 — CATÁLOGO de ações da Central de Comandos (o ÚNICO lugar que diz o que a IA pode pedir).
//
// Cada ação declara: risco, se exige aprovação humana (PIN), parâmetros aceitos (qualquer outro é recusado),
// e uma função `previa` que SÓ LÊ dados do TMP10 (nunca chama Mercado Livre/Shopee, nunca lê token).
//
// ETAPA 1.0 (regra do Tarcisio):
//   • consultas (risco leitura): a prévia É a resposta — leitura do banco do TMP10 pelos serviços que já existem;
//   • alterações: só PRÉVIA + SIMULAÇÃO. `execucaoReal: false` em todas, EXCETO 'promocoes.ativar' (Central de Promoções),
//     que executa de verdade SÓ quando o servidor liga PROMOCOES_EXECUCAO_REAL=1 E a empresa põe a ação em modo "ativo";
//   • financeiro/pagamento: SEMPRE recusado.
// A permissão de cada ação tem o MESMO nome da ação (ex.: estoque.ajustar). Aprovar: '<domínio>.aprovar'.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PROIBIDO = /token|senha|password|secret|segredo|pin|authorization|cookie|api[-_]?key/i

function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }) }
// regra única de aprovação da Central de Promoções (margem mínima, custo, prejuízo) — usada na prévia de 'promocoes.ativar'
const { avaliarBloqueio, prejuizoTotal, avaliarLimiteLote } = require('../promocoes/calculo')

// Validação declarativa: só os campos declarados; tipos e limites conferidos; nada de campo "esperto".
function validarParametros(acao, campos, entrada) {
  const p = entrada === undefined || entrada === null ? {} : entrada
  if (typeof p !== 'object' || Array.isArray(p)) throw erro('Parâmetros inválidos.')
  for (const k of Object.keys(p)) {
    if (PROIBIDO.test(k)) throw erro(`Campo não permitido: ${k}.`)
    if (!campos[k]) throw erro(`Campo não aceito pela ação ${acao}: ${k}.`)
  }
  const saida = {}
  for (const [k, c] of Object.entries(campos)) {
    let v = p[k]
    if (v === undefined || v === null || v === '') {
      if (c.obrigatorio) throw erro(`Informe ${c.rotulo || k}.`)
      if (c.padrao !== undefined) saida[k] = c.padrao
      continue
    }
    if (c.tipo === 'texto') {
      if (typeof v !== 'string') throw erro(`${c.rotulo || k}: texto esperado.`)
      v = v.trim()
      if (v.length > (c.max || 120)) throw erro(`${c.rotulo || k}: no máximo ${c.max || 120} caracteres.`)
      if (c.formato && !c.formato.test(v)) throw erro(`${c.rotulo || k}: formato inválido.`)
      if (PROIBIDO.test(v) && c.semSegredo !== false) throw erro(`${c.rotulo || k}: conteúdo não permitido.`)
    } else if (c.tipo === 'inteiro') {
      if (typeof v !== 'number' || !Number.isInteger(v)) throw erro(`${c.rotulo || k}: número inteiro esperado.`)
      if (v < c.min || v > c.max) throw erro(`${c.rotulo || k}: entre ${c.min} e ${c.max}.`)
    } else if (c.tipo === 'dinheiro') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw erro(`${c.rotulo || k}: valor numérico esperado.`)
      if (v < c.min || v > c.max) throw erro(`${c.rotulo || k}: entre ${c.min} e ${c.max}.`)
      if (Math.abs(Math.round(v * 100) - v * 100) > 1e-6) throw erro(`${c.rotulo || k}: no máximo 2 casas decimais.`)
      v = Math.round(v * 100) / 100
    } else if (c.tipo === 'opcao') {
      if (!c.opcoes.includes(v)) throw erro(`${c.rotulo || k}: use ${c.opcoes.join(', ')}.`)
    } else if (c.tipo === 'uuid') {
      if (typeof v !== 'string' || !UUID.test(v)) throw erro(`${c.rotulo || k}: identificador inválido.`)
      v = v.toLowerCase()
    }
    saida[k] = v
  }
  return saida
}

// Conta de marketplace da PRÓPRIA empresa (nunca lê colunas de token).
async function contaDaEmpresa(sb, empresaId, contaId) {
  const { data, error } = await sb.from('ml_accounts').select('id, nickname, platform, active, empresa_id').eq('id', contaId).eq('empresa_id', empresaId).maybeSingle()
  if (error) throw erro('Não foi possível conferir a conta agora.', 500)
  if (!data) throw erro('Conta não encontrada nesta empresa.', 404)
  if (data.active === false) throw erro('Esta conta está desativada.', 409)
  return data
}

async function produtoDaEmpresa(sb, empresaId, sku) {
  const { data, error } = await sb.from('products').select('id, sku, name, estoque_atual, preco_venda, active, empresa_id').eq('empresa_id', empresaId).eq('sku', sku).maybeSingle()
  if (error) throw erro('Não foi possível ler o produto agora.', 500)
  return data || null
}

const SKU = { tipo: 'texto', max: 60, formato: /^[A-Za-z0-9._\-/ ]+$/, rotulo: 'SKU', obrigatorio: true }

const ACOES = {
  // ── CONSULTAS (sem aprovação; a prévia é a resposta) ───────────────────────────────────────────
  'vendas.resumo': {
    rotulo: 'Resumo de vendas', risco: 'leitura', exigeAprovacao: false, consulta: true, execucaoReal: false,
    campos: { periodo: { tipo: 'opcao', opcoes: ['hoje', 'ontem', 'semana', 'mes', 'ano'], padrao: 'hoje', rotulo: 'período' } },
    async previa({ empresaId, parametros, servicos }) {
      if (!servicos || !servicos.inteligencia) throw erro('Consulta de vendas indisponível agora.', 503)
      const r = await servicos.inteligencia.calcularDRE(empresaId, { periodo: parametros.periodo, agrupar: 'marketplace' })
      const res = r && r.resumo ? r.resumo : {}
      const pegar = (k) => (typeof res[k] === 'number' ? res[k] : null)
      return { previa: { tipo: 'consulta', resposta: { periodo: parametros.periodo, pedidos: pegar('pedidos'), faturamento: pegar('faturamento'), ticket_medio: pegar('ticket_medio'), lucro: pegar('lucro') } }, itens: [] }
    }
  },
  'estoque.consultar': {
    rotulo: 'Consultar estoque de um SKU', risco: 'leitura', exigeAprovacao: false, consulta: true, execucaoReal: false,
    campos: { sku: SKU },
    async previa({ sb, empresaId, parametros }) {
      const p = await produtoDaEmpresa(sb, empresaId, parametros.sku)
      return { previa: { tipo: 'consulta', resposta: p ? { sku: p.sku, nome: p.name, estoque_atual: p.estoque_atual, ativo: p.active !== false } : { sku: parametros.sku, encontrado: false } }, itens: [] }
    }
  },
  'contas.listar': {
    rotulo: 'Listar contas de marketplace da empresa', risco: 'leitura', exigeAprovacao: false, consulta: true, execucaoReal: false,
    campos: {},
    async previa({ sb, empresaId }) {
      // SÓ colunas sem segredo — nunca access_token/refresh_token
      const { data, error } = await sb.from('ml_accounts').select('id, nickname, platform, active').eq('empresa_id', empresaId)
      if (error) throw erro('Não foi possível listar as contas agora.', 500)
      return { previa: { tipo: 'consulta', resposta: { contas: (data || []).map((c) => ({ id: c.id, apelido: c.nickname, plataforma: c.platform, ativa: c.active !== false })) } }, itens: [] }
    }
  },

  // ── ALTERAÇÕES (Etapa 1.0: prévia + aprovação por PIN + SIMULAÇÃO; nada é enviado) ───────────────────
  'estoque.ajustar': {
    rotulo: 'Ajustar estoque de um SKU', risco: 'estoque', exigeAprovacao: true, consulta: false, execucaoReal: false,
    campos: { sku: SKU, novo_estoque: { tipo: 'inteiro', min: 0, max: 100000, obrigatorio: true, rotulo: 'novo estoque' }, motivo: { tipo: 'texto', max: 200, obrigatorio: true, rotulo: 'motivo' } },
    async previa({ sb, empresaId, parametros }) {
      const p = await produtoDaEmpresa(sb, empresaId, parametros.sku)
      if (!p) throw erro(`SKU ${parametros.sku} não encontrado nesta empresa.`, 404)
      const antes = Number(p.estoque_atual) || 0
      if (antes === parametros.novo_estoque) throw erro('O estoque já está com esse valor.', 409)
      return {
        previa: { tipo: 'alteracao', resumo: `Estoque do SKU ${p.sku} (${p.name || 'sem nome'}): ${antes} → ${parametros.novo_estoque}`, motivo: parametros.motivo, antes: { estoque: antes }, depois: { estoque: parametros.novo_estoque } },
        itens: [{ alvo_tipo: 'sku', alvo_id: p.sku, conta_id: null, antes: { estoque: antes }, depois_previsto: { estoque: parametros.novo_estoque } }]
      }
    }
  },
  'anuncio.alterar_preco': {
    rotulo: 'Alterar preço de anúncio', risco: 'marketplace', exigeAprovacao: true, consulta: false, execucaoReal: false,
    campos: {
      conta_id: { tipo: 'uuid', obrigatorio: true, rotulo: 'conta' },
      anuncio_id: { tipo: 'texto', max: 40, formato: /^(MLB\d{6,15}|\d{5,20})$/, obrigatorio: true, rotulo: 'anúncio' },
      novo_preco: { tipo: 'dinheiro', min: 0.5, max: 1000000, obrigatorio: true, rotulo: 'novo preço' }
    },
    async previa({ sb, empresaId, parametros }) {
      const conta = await contaDaEmpresa(sb, empresaId, parametros.conta_id)
      return {
        previa: { tipo: 'alteracao', resumo: `Preço do anúncio ${parametros.anuncio_id} (${conta.nickname}) → R$ ${parametros.novo_preco.toFixed(2)}`,
          conta: { id: conta.id, apelido: conta.nickname, plataforma: conta.platform },
          antes: { preco: null, observacao: 'preço atual não consultado: nesta etapa a Central não chama o marketplace' }, depois: { preco: parametros.novo_preco } },
        itens: [{ alvo_tipo: 'anuncio', alvo_id: parametros.anuncio_id, conta_id: conta.id, antes: null, depois_previsto: { preco: parametros.novo_preco } }]
      }
    }
  },
  'fiscal.emitir_nota': {
    rotulo: 'Emitir nota fiscal de um pedido', risco: 'interno', exigeAprovacao: true, consulta: false, execucaoReal: false,
    campos: { pedido_id: { tipo: 'texto', max: 40, formato: /^[A-Za-z0-9_-]{4,40}$/, obrigatorio: true, rotulo: 'pedido' } },
    async previa({ sb, empresaId, parametros }) {
      const { data, error } = await sb.from('ml_orders').select('id, ml_order_id, account_nickname, empresa_id').eq('empresa_id', empresaId).eq('ml_order_id', parametros.pedido_id).maybeSingle()
      if (error) throw erro('Não foi possível ler o pedido agora.', 500)
      if (!data) throw erro('Pedido não encontrado nesta empresa.', 404)
      return {
        previa: { tipo: 'alteracao', resumo: `Emitir nota fiscal do pedido ${data.ml_order_id} (${data.account_nickname || 'conta'})`, antes: { nota: null }, depois: { nota: 'seria emitida' } },
        itens: [{ alvo_tipo: 'pedido', alvo_id: String(data.ml_order_id), conta_id: null, antes: null, depois_previsto: { nota: 'emitir' } }]
      }
    }
  },

  // Central de Promoções: ativar o LOTE preparado em /promocoes (src/promocoes). SEM PIN e SEM segunda pessoa: o pedido
  // só nasce depois que o usuário CONFIRMA na tela (o servidor confere a impressão digital do lote que ele viu, o limite
  // máximo de prejuízo e, havendo prejuízo, a confirmação explícita dele). A prévia confere tudo de novo e recusa o que
  // passar de qualquer trava. Execução REAL (desconto próprio PRICE_DISCOUNT) só com PROMOCOES_EXECUCAO_REAL=1 e a ação
  // em modo "ativo"; senão, SIMULAÇÃO. Quem confirmou fica no pedido (auditoria).
  'promocoes.ativar': {
    rotulo: 'Ativar promoções (lote da Central de Promoções)', risco: 'marketplace', exigeAprovacao: false, consulta: false, execucaoReal: true,
    // o servidor permite execução real? (variável PROMOCOES_EXECUCAO_REAL=1 — o executor é registrado pela Central de Promoções)
    podeExecutarReal: ({ servicos }) => !!(servicos && servicos.promocoes && servicos.promocoes.execucaoRealLigada()),
    // envia o lote aprovado ao Mercado Livre (executor com retomada sem duplicar) e devolve o resumo do resultado
    async executar({ empresaId, comando, servicos }) { return servicos.promocoes.executarLoteDoComando(empresaId, comando) },
    campos: { lote_id: { tipo: 'uuid', obrigatorio: true, rotulo: 'lote' },
      itens_hash: { tipo: 'texto', obrigatorio: true, rotulo: 'impressão digital do lote confirmado', max: 64, formato: /^[0-9a-f]{64}$/ },
      aceito_prejuizo: { tipo: 'opcao', opcoes: ['sim', 'nao'], padrao: 'nao', rotulo: 'confirmação do prejuízo' } },
    async previa({ sb, empresaId, parametros }) {
      const { data: l, error } = await sb.from('promocoes_lotes').select('id, conta_id, estado, modalidade, desconto_geral, inicio, fim, totais, itens_hash, margem_minima').eq('id', parametros.lote_id).eq('empresa_id', empresaId).maybeSingle()
      if (error) throw erro('Não foi possível ler o lote agora.', 500)
      if (!l) throw erro('Lote não encontrado nesta empresa.', 404)
      if (l.estado !== 'pronto') throw erro(`Este lote não está pronto para envio (situação: ${l.estado}).`, 409)
      if (parametros.itens_hash !== l.itens_hash) throw erro('O lote confirmado não confere com o lote atual: nada será enviado.', 409)
      const conta = await contaDaEmpresa(sb, empresaId, l.conta_id)
      // defesa extra: nenhum item incluído pode estar bloqueado pela regra única (margem mínima, custo, limite de prejuízo)
      const calculosIncluidos = []
      for (let pagina = 0; ; pagina++) {
        const { data: inc, error: e0 } = await sb.from('promocoes_lote_itens').select('item_id, calculo, prejuizo_autorizado').eq('lote_id', l.id).eq('empresa_id', empresaId).eq('estado', 'incluido').order('item_id', { ascending: true }).range(pagina * 1000, pagina * 1000 + 999)
        if (e0) throw erro('Não foi possível conferir os itens do lote agora.', 500)
        const ruim = (inc || []).find((i) => !avaliarBloqueio(i.calculo, { margemMinimaPct: l.margem_minima, prejuizoAutorizado: !!i.prejuizo_autorizado }).aprovado)
        if (ruim) throw erro(`Lote recusado: o anúncio ${ruim.item_id} não passa na validação final (${avaliarBloqueio(ruim.calculo, { margemMinimaPct: l.margem_minima, prejuizoAutorizado: !!ruim.prejuizo_autorizado }).motivo}).`, 409)
        calculosIncluidos.push(...(inc || []).map((i) => i.calculo))
        if (!inc || inc.length < 1000) break
      }
      // limite máximo de prejuízo somado do lote (nenhuma confirmação libera) e confirmação explícita do prejuízo
      const perda = prejuizoTotal(calculosIncluidos)
      const lim = avaliarLimiteLote(perda)
      if (!lim.aprovado) throw erro(`Lote recusado: ${lim.motivo}`, 409)
      if (perda > 0 && parametros.aceito_prejuizo !== 'sim') throw erro('Lote recusado: há anúncio com prejuízo e o prejuízo não foi confirmado.', 409)
      const t = l.totais || {}
      const { data: amostra, error: e2 } = await sb.from('promocoes_lote_itens').select('item_id, titulo, preco_original, desconto_pct, preco_promocional, prejuizo_autorizado, calculo')
        .eq('lote_id', l.id).eq('empresa_id', empresaId).eq('estado', 'incluido').order('item_id', { ascending: true }).limit(20)
      if (e2) throw erro('Não foi possível ler os itens do lote agora.', 500)
      const linha = (i) => ({ anuncio: i.item_id, titulo: i.titulo, preco: i.preco_original, desconto_pct: i.desconto_pct, preco_promocional: i.preco_promocional,
        lucro: i.calculo ? i.calculo.lucro : null, margem_pct: i.calculo ? i.calculo.margem_pct : null, prejuizo_autorizado: !!i.prejuizo_autorizado })
      return {
        previa: { tipo: 'alteracao',
          resumo: `Desconto próprio em ${t.incluidos || 0} anúncio(s) da conta ${conta.nickname}, de ${l.inicio} a ${l.fim}` +
            `${t.prejuizo_autorizado ? ` — ${t.prejuizo_autorizado} com PREJUÍZO confirmado (R$ ${String(perda.toFixed(2)).replace('.', ',')})` : ''}; fora do lote: ${(t.fora_prejuizo || 0) + (t.fora_limite || 0) + (t.fora_dados || 0) + (t.inelegiveis || 0) + (t.fora_margem || 0) + (t.fora_custo || 0)}` +
            `${t.fora_margem ? ` (${t.fora_margem} abaixo da margem mínima)` : ''}${t.fora_custo ? ` (${t.fora_custo} sem custo cadastrado)` : ''}`,
          conta: { id: conta.id, apelido: conta.nickname, plataforma: conta.platform }, lote: { id: l.id, itens_hash: l.itens_hash, totais: t, modalidade: l.modalidade },
          confirmacao: { itens_hash: parametros.itens_hash, prejuizo_confirmado: parametros.aceito_prejuizo === 'sim', prejuizo_total: perda },
          antes: { promocao: 'sem desconto próprio' }, depois: { amostra: (amostra || []).map(linha), lucro_previsto_total: t.lucro_previsto } },
        itens: []
      }
    }
  },

  // ── PAGAMENTO: sempre recusado (nunca executado nem simulado) ─────────────────────────────────────
  'financeiro.pagar': {
    rotulo: 'Pagar conta', risco: 'financeiro', exigeAprovacao: true, consulta: false, execucaoReal: false, bloqueada: true,
    motivoBloqueio: 'Pagamentos nunca são executados pela Central de Comandos.',
    campos: { conta_pagar_id: { tipo: 'texto', max: 60, obrigatorio: true, rotulo: 'conta a pagar' } },
    async previa() { throw erro('Pagamentos nunca são executados pela Central de Comandos.', 403) }
  }
}

function dominio(acao) { return String(acao).split('.')[0] }
function obter(acao) { return Object.prototype.hasOwnProperty.call(ACOES, acao) ? ACOES[acao] : null }
function listar() {
  return Object.entries(ACOES).map(([acao, a]) => ({ acao, rotulo: a.rotulo, risco: a.risco, exige_aprovacao: a.exigeAprovacao, consulta: a.consulta, bloqueada: !!a.bloqueada, execucao_real: a.execucaoReal === true,
    campos: Object.fromEntries(Object.entries(a.campos).map(([k, c]) => [k, { tipo: c.tipo, obrigatorio: !!c.obrigatorio, ...(c.opcoes ? { opcoes: c.opcoes } : {}), ...(c.min !== undefined ? { min: c.min, max: c.max } : {}) }])) }))
}
// Permissões que existem: cada ação + '<domínio>.aprovar' para os domínios que exigem aprovação
function permissoesConhecidas() {
  const s = new Set()
  for (const [acao, a] of Object.entries(ACOES)) {
    if (a.bloqueada) continue
    s.add(acao)
    if (a.exigeAprovacao) s.add(`${dominio(acao)}.aprovar`)
  }
  return [...s].sort()
}
const CONSULTAS = Object.entries(ACOES).filter(([, a]) => a.consulta && !a.bloqueada).map(([k]) => k)

module.exports = { ACOES, obter, listar, dominio, validarParametros, permissoesConhecidas, CONSULTAS, PROIBIDO }
