#!/usr/bin/env python3
# Confere AUTOMATICAMENTE o resultado dos cenários: para cada linha "Xnn [esperado ...]" conta quantos ERROR o
# PostgreSQL devolveu até o próximo cenário e compara com o esperado (N ERROS / ERRO / OK). Uso: conferir-esperados.py RESULTADO.txt
import re, sys
txt = open(sys.argv[1], encoding='utf-8').read().split('\n')
blocos, atual = [], None
for l in txt:
    m = re.match(r'^([A-Z]+\d+[a-z]?(?: / [A-Z]+\d+)?) \[esperado ([^\]]+)\]', l)
    if m: atual = [m.group(1), m.group(2), 0]; blocos.append(atual); continue
    if l.startswith('== '): atual = None; continue
    if atual and re.search(r'\bERROR:', l): atual[2] += 1
ok = falhas = 0
for nome, esp, n in blocos:
    e = esp.upper()
    m = re.search(r'(\d+) ERROS', e)
    esperado = int(m.group(1)) if m else len(re.findall(r'\bERRO\b', e))
    if 'NÃO DETECTADO' in e or 'DETECTADO' in e and 'ERRO' not in e: esperado = None
    if esperado is None or esperado == n: ok += 1
    else: falhas += 1; print(f'DIVERGENTE: {nome} esperado {esperado} erro(s), veio {n} — [{esp}]')
# conferências gerais do ciclo (instalação, pré/pós, idempotência paralela, reversão)
todo = '\n'.join(txt)
gerais = [
  ('instalações sem falha', 'FALHOU' not in todo),
  ('pré/pós-verificações: nenhum item false (fora dos testes negativos)', not re.search(r'^(?!  NEG).*\|f$', todo, re.M)),
  ('pré(40) 10 + pós(42) 23 + pós(45) 8 = 41 itens true (2 rodadas do pré)', len(re.findall(r'^  [^|N][^|]*\|t$', todo, re.M)) == 41 + 10),
  ('negativos do pré(40): 6 falhas acusadas', len(re.findall(r'^  NEG [^\n]*\|f$', todo, re.M)) == 6),
  ('idempotência paralela: 1 comando', 'chave-paralela-01: 1 (esperado 1)' in todo),
  ('41-reverter recusa com o 44 instalado', 'rode antes o 44' in todo and 'tabela comandos ainda existe: true' in todo),
  ('reversão completa sem sobras', 'tabelas=0 funções=0 gatilhos=0' in todo),
]
for nome, b in gerais:
    if not b: falhas += 1; print('DIVERGENTE: ' + nome)
    else: print('OK: ' + nome)
print(f'cenários conferidos: {len(blocos)} + {len(gerais)} conferências gerais — divergentes: {falhas}')
sys.exit(1 if falhas else 0)
