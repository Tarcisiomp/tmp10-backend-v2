// MESMO PRODUTO, SKU DIFERENTE (24/12/2026) — usado para não repetir produto ao criar anúncio de uma conta em outra.
//
// Nas 3 contas o mesmo produto tem nomes de SKU diferentes (kit2tela10cmpreto, 2UNTelaPreto10CM, kit2TelaPreta10cm).
// chaveProduto() devolve a mesma chave para eles:
//   • telas de ralo: quantidade + tamanho + cor/modelo, lidos do SKU;
//   • demais produtos: a lista abaixo, conferida anúncio por anúncio na comparação ADAO x RIBEIRÃO x TMPVENDAS;
//   • sem SKU: devolve null ("não sei"). Quem chama avisa, nunca conclui que é outro produto.
// Para juntar mais um par, acrescente a linha em GRUPOS. Maiúscula, acento e pontuação não contam.
const limpo = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

const GRUPOS = [
  ['2sifcromextens', '2SifaoCromadoUniPrime'],
  ['2Tor3/4EsfVedar', '2TorEsfVedar34'],
  ['2tubo-lig-Astra/Blukit', '2tubolig'],
  ['5tubo-lig-Astra/Blukit', '5tubolig'],
  ['2Tubo-Ligacao-Anel-Astra/Blukit', '2TuboLigComAnel'],
  ['3Tubo-Ligacao-Anel-Astra/Blukit', '3tuboligComAnel'],
  ['Kit2Engate40cmInox', '2Engate40cmInox'],
  ['1Engate40cm', '1Engate40cmInox'],
  ['TOR-MAQ-ESF-REF4446', 'REF4446'],
  ['TORNMAQESFREF4446BUCHARED', 'TOR-MAQ-ESF-REDC-REF4446', 'TOR-MAQ-C/Bucha-REF4446'],
  ['TOR-MAQ-ESF-VEDAR-RED3/4X1/2', 'TOR-ESF-MAQ-VEDA-4446'],
  ['adapjuncaoycromado', 'adapjuncaoy'],
  ['ARP-10', '1AnelPortaGrelha10cm'],
  ['tubo-lig-astra', '1TuboLigacaoBlukit-SemAnel', 'tubo-lig-cromado'],
  ['BombaGrande5721', 'bombaar'],
  ['CORDA615MT', '15METROS6MM'],
  ['CORDA620MT', '20METROS6MM'],
  ['REF4007', 'discocorte'],
  ['1DuchaHigienica', '802DuchaHig'],
  ['KIT1DuchaHieC/VedaRosEBucha3/4x1/2', '802DuchaHig-red'],
  ['1EsguiMangMetal', 'esgui-p-mang-metal'],
  ['1GatilhoMetalParaDucha', '1534017116'],
  ['Kit4kggesso', 'gesso4kg'],
  ['3kggesso', 'gesso3kg'],
  ['Gesso20kglento', 'gesso20kg'],
  ['1grelhainox10redonda', 'grelhainox10'],
  ['1grelhainox15redonda', 'grelhainox15'],
  ['1grelhainox10quad', 'grelhainox10quad'],
  ['1grelhainox15quad', 'grelhainox15quad'],
  ['REG-MAQ-ESF-RED-VEDAROSCA', 'REG-MAQ-ESF-red-veda', 'Torn3420-VedaR-Red'],
  ['RegistMaquBuchaRed', 'REG-MAQ-ESF-B-REDCAO'],
  ['REGMAQESFFOSCO', 'REG-MAQ-ESF'],
  ['1MaquCorCabelo', 'MaquinaAcabamentoabeloC'],
  ['SifCopoValMetalLavEngate50', 'MLKIT_MLB3801075133_184011493127', 'SifCopoValLavatMeteEng50c'],
  ['SifCopoValLavatMeteEng60c', 'sifcopovalmeteng60cm'],
  ['sif-crom-extens-Astra', 'Sifao Cromado UniPrime', 'sif-crom-extens', '1SifaoCromadoUniPrime'],
  ['1SifaoBrancoAstra', '1SifaoBrancoInteligente', '1SifaoBrancoUniPrime'],
  ['SifaoCopoEngate60Metal', 'sifaocopoengare60'],
  ['SifCopoValvLavatorioMetal', 'VALVLAVSIFCOPO'],
  ['tor1/2-esf-jard-vedaros', 'Torn1/2+VedaRosca+Redu3/4x1/2'],
  ['torn-1194', 'torn1194'],
  ['ValvLavSifaoSanfBranco', 'MLB3293057487_177483767342'],
  ['1534010043', '3181418768'],
  ['1ValvAmericaMetal', '1534000056', '1ValvAmericanaMetal'],
  ['ValAmerSifaoCrom', 'Val-amer+sifaocrom'],
  ['1ValAmerica1SifaoBranco', 'ValAmerSifaoBranco'],
  ['telaegrelhainoxquad10', 'TelaRalo10cmPretEGrelhaQuadr10'],
  ['TelaBrancaeGrelhaInoxred100', 'telaegrelhainoxred100']
]
const DO_GRUPO = new Map(GRUPOS.flatMap((g) => g.map((s) => [limpo(s), `grupo:${limpo(g[0])}`])))
const COR = { preto: 'preta', preta: 'preta', branco: 'branca', branca: 'branca', cinza: 'cinza', paramax: 'paramax', max: 'paramax' }

function chaveProduto(sku) {
  const s = limpo(sku)
  if (!s) return null
  if (DO_GRUPO.has(s)) return DO_GRUPO.get(s)
  // kit que mistura os dois tamanhos: 2Tela10cmE2Tela15cmPreto, 02De10cmE01De15cmPreto
  let m = s.match(/^(?:kit)?0*(\d+)(?:tela|de)10cme?0*(\d+)(?:tela|de)15cm(preto|preta|branco|branca|cinza)?$/)
  if (m) return `tela:misto:${m[1]}x10+${m[2]}x15:${COR[m[3] || 'preto']}`
  // só um tamanho: kit2tela10cmpreto, 2UNTelaPreto10CM, kit2TelaPreta10cm, 10telaralo10cmpreto, 2telaCorBranca10cm, Kit10Paramax10CM
  m = s.match(/^(?:kit)?0*(\d+)(?:un)?(?:tela|raloprot)?(?:ralo)?(?:cor)?(preto|preta|branco|branca|cinza|paramax)?(10|15)cm(preto|preta|branco|branca|cinza|paramax|max)?$/)
  if (m && (m[2] || m[4])) return `tela:${m[1]}x${m[3]}:${COR[m[4] || m[2]]}`
  return `sku:${s}`
}
// quantidade no começo do título ("Kit 4 Tela…", "4 Tela…"); sem número = 1
const quantidadeDoTitulo = (t) => { const m = limpo(String(t || '').split(/\s+/).slice(0, 2).join(' ')).match(/^(?:kit)?0*(\d+)/); return m ? Number(m[1]) : 1 }
const ehTela = (chave) => /^tela:/.test(String(chave || ''))
const tituloDeTela = (t) => /\btel(a|as|inha|inhas)\b|protetor/i.test(String(t || '')) && /ralo|insetos/i.test(String(t || '')) && !/grelha inox|tampa/i.test(String(t || ''))

module.exports = { chaveProduto, quantidadeDoTitulo, ehTela, tituloDeTela, limpo }
