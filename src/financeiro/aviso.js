// TMP10 — texto do aviso diário de vencimento (o MESMO aviso de sempre, enviado por alertarContasVencendoHoje no server.js).
// Antes: "Fornecedor — R$ valor". Agora acrescenta o vencimento e a identificação do boleto/documento, quando existem.
// O toque na notificação continua abrindo o Financeiro, onde cada conta tem o botão do documento anexado.
'use strict'
function textoAvisoVencimento(contas, hojeStr, totalHoje) {
  const data = (d) => String(d || '').split('-').reverse().join('/')
  const quando = (c) => (c.vencimento === hojeStr ? `vence hoje (${data(c.vencimento)})` : `venceu em ${data(c.vencimento)}`)
  const ident = (c) => (c.numero_boleto ? ` — boleto nº ${c.numero_boleto}` : c.documento ? ` — ${c.documento}` : '')
  if (contas.length === 1) {
    const c = contas[0]
    return `${c.fornecedor} — R$ ${Number(c.valor).toFixed(2)} — ${quando(c)}${ident(c)}`
  }
  return `Total de R$ ${Number(totalHoje).toFixed(2)} — ` + contas.map((c) => `${c.fornecedor} R$ ${Number(c.valor).toFixed(2)} (${data(c.vencimento)}${c.numero_boleto ? ', nº ' + c.numero_boleto : ''})`).join('; ')
}
module.exports = { textoAvisoVencimento }
