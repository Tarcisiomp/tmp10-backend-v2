// O estoque precisa ler shopee_app: sem ele, a loja do 2º aplicativo é chamada com as credenciais do principal (HTTP 403).
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path')
test('estoque: toda leitura de conta com token traz o aplicativo da loja Shopee', () => {
  const dir = path.join(__dirname, '..', 'src', 'estoque'); let n = 0
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js')))
    for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/from\('ml_accounts'\)\s*\.select\('([^']*access_token[^']*)'/g)) { n++; assert.match(m[1], /\bshopee_app\b/, f) }
  assert.ok(n >= 9)
})
