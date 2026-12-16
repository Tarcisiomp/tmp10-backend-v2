// CENTRAL DE PROMOÇÕES — executor de lote (envio REAL ao Mercado Livre).
//
// Chamado SÓ depois da confirmação explícita do usuário, pelo pedido 'promocoes.ativar' da Central de Comandos, com o
// servidor em PROMOCOES_EXECUCAO_REAL=1 e a ação em modo "ativo". Respeita a PAUSA (do lote ou geral da Central):
// pausado, para antes do próximo anúncio e deixa o resto 'pendente'.
//
// Regras que ele já cumpre (testadas com o ML simulado):
//   • processa em blocos, com concorrência limitada e pausa (limites da API);
//   • cada anúncio passa por pendente → enviando → ativado | rejeitado | erro (troca atômica: só quem tirou o item de
//     'pendente' envia — duas execuções juntas não enviam o mesmo anúncio duas vezes);
//   • ANTES de enviar, consulta as promoções atuais do anúncio: se o desconto já está lá (execução anterior
//     interrompida), marca como ativado SEM reenviar → retomar não duplica;
//   • 429 do ML: nova tentativa com espera; erro incerto (5xx/rede) volta para 'pendente' com tentativa contada e é
//     reconferido no ML antes de qualquer reenvio; depois de 3 tentativas fica 'erro';
//   • falha de um anúncio não para os outros; o preço-base do anúncio NUNCA é alterado (só o desconto PRICE_DISCOUNT,
//     que o próprio ML encerra na data de término e volta ao preço original);
//   • a resposta da API (preço e preço original devolvidos) é gravada em cada item.

const { emLotes } = require('./mercadoLivre')
const { classificarPromocoes } = require('./classificar')
const { avaliarBloqueio } = require('./calculo')

const MAX_TENTATIVAS = 3

// Erros do Mercado Livre em português claro (o texto original do ML fica junto, para auditoria).
function traduzirErroML(e) {
  const original = String((e && e.message) || '').slice(0, 220)
  const tudo = `${(e && e.codigoML) || ''} ${original} ${JSON.stringify((e && e.respostaML) || {})}`.toLowerCase()
  if (/credibility/.test(tudo)) return `O Mercado Livre pede um desconto MAIOR neste anúncio (regra de credibilidade de preço: o preço com desconto precisa ficar abaixo do que já foi praticado). Aumente o desconto deste anúncio, se não der prejuízo. [ML: ${original}]`
  if (/minimum_discount|more than 5 percent|min.*discount/.test(tudo)) return `O Mercado Livre exige desconto de no mínimo 5% neste anúncio. [ML: ${original}]`
  if (/maximum_discount|max_discount|80 percent|80%/.test(tudo)) return `O Mercado Livre não aceita desconto de 80% ou mais. [ML: ${original}]`
  if (e && e.status === 409) return `O Mercado Livre recusou este anúncio agora (conflito 409 — costuma ser anúncio em outra promoção ou em alteração). Tente de novo mais tarde. [ML: ${original}]`
  return original
}

function criarExecutor({ sb, ml, log = console.log, concorrencia = 3, pausaMs = 300 }) {
  const agoraIso = () => new Date().toISOString()

  async function pegar(lote, item) {
    const { data } = await sb.from('promocoes_lote_itens').update({ estado: 'enviando', atualizado_em: agoraIso() })
      .eq('lote_id', lote.id).eq('empresa_id', lote.empresa_id).eq('item_id', item.item_id).eq('estado', 'pendente').select('item_id, tentativas')
    return Array.isArray(data) ? data[0] || null : data
  }
  async function marcar(lote, item, campos) {
    await sb.from('promocoes_lote_itens').update({ ...campos, atualizado_em: agoraIso() }).eq('lote_id', lote.id).eq('empresa_id', lote.empresa_id).eq('item_id', item.item_id).eq('estado', 'enviando')
  }

  function jaAplicado(cls, item) {
    return cls.ativas.some((a) => a.tipo_ml === 'PRICE_DISCOUNT' && a.preco !== null && Math.abs(a.preco - Number(item.preco_promocional)) < 0.005)
  }

  async function processarItem(lote, conta, item, deveParar = null) {
    if (deveParar && await deveParar()) return 'pausado' // nada é tirado de 'pendente'
    const linha = await pegar(lote, item)
    if (!linha) return 'ja_processado'
    const tentativa = (linha.tentativas || 0) + 1
    // última barreira: item que não passa na regra única (margem mínima, custo, prejuízo) NUNCA é enviado
    const av = avaliarBloqueio(item.calculo, { margemMinimaPct: lote.margem_minima, prejuizoAutorizado: !!item.prejuizo_autorizado })
    if (!av.aprovado) { await marcar(lote, item, { estado: 'rejeitado', tentativas: tentativa, erro: `não enviado — ${av.motivo}` }); return 'rejeitado' }
    try {
      const cls = classificarPromocoes(await ml.promocoesDoItem(conta, item.item_id))
      if (jaAplicado(cls, item)) { await marcar(lote, item, { estado: 'ativado', tentativas: tentativa, resposta: { conferido: 'desconto já estava ativo no Mercado Livre', ativas: cls.ativas } }); return 'ativado' }
      if (cls.ativas.some((a) => a.tipo !== 'desconto_proprio')) { await marcar(lote, item, { estado: 'rejeitado', tentativas: tentativa, erro: 'conflito: anúncio entrou em campanha do marketplace' }); return 'rejeitado' }
      const r = await ml.enviarDescontoProprio(conta, item.item_id, { preco: Number(item.preco_promocional), inicio: `${lote.inicio}T00:00:00`, fim: `${lote.fim}T23:59:59` })
      await marcar(lote, item, { estado: 'ativado', tentativas: tentativa, resposta: { price: r && r.price, original_price: r && r.original_price } })
      return 'ativado'
    } catch (e) {
      const incerto = e.status === null || e.status === undefined || e.status >= 500 || e.status === 429
      if (incerto && tentativa < MAX_TENTATIVAS) {
        await marcar(lote, item, { estado: 'pendente', tentativas: tentativa, erro: String(e.message || '').slice(0, 300) })
        return 'repetir'
      }
      const estado = e.status >= 400 && e.status < 500 && e.status !== 429 ? 'rejeitado' : 'erro'
      await marcar(lote, item, { estado, tentativas: tentativa, erro: traduzirErroML(e).slice(0, 500), resposta: e.respostaML ? { codigo: e.codigoML, mensagem: String(e.message || '').slice(0, 300) } : null })
      return estado
    }
  }

  // Executa (ou retoma) o lote. Só itens 'pendente' são enviados; o resto fica como está.
  async function executar(lote, conta, { deveParar = null } = {}) {
    if (String(conta.empresa_id) !== String(lote.empresa_id) || String(conta.id) !== String(lote.conta_id)) throw new Error('Conta não pertence ao lote.')
    for (let rodada = 0; rodada < MAX_TENTATIVAS; rodada++) {
      if (deveParar && await deveParar()) break
      const { data: pend, error } = await sb.from('promocoes_lote_itens').select('item_id, preco_promocional, tentativas, calculo, prejuizo_autorizado').eq('lote_id', lote.id).eq('empresa_id', lote.empresa_id).eq('estado', 'pendente').order('item_id', { ascending: true }).limit(5000)
      if (error) throw new Error('não foi possível ler os pendentes')
      if (!pend || !pend.length) break
      await emLotes(pend, (it) => processarItem(lote, conta, it, deveParar), { concorrencia, pausaMs, esperar: ml.esperar })
    }
  }

  return { executar, processarItem }
}

module.exports = { criarExecutor, MAX_TENTATIVAS, traduzirErroML }
