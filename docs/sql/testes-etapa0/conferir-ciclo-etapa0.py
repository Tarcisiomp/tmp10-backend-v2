#!/usr/bin/env python3
# Confere AUTOMATICAMENTE o RESULTADO-ciclo-completo-etapa0.txt (uso: conferir-ciclo-etapa0.py RESULTADO.txt).
import re, sys
t = open(sys.argv[1], encoding='utf-8').read()
def bloco(ini, fim=None):
    i = t.index(ini); j = t.index(fim, i + 1) if fim else len(t); return t[i:j]
chec = [
  ('instalação 1ª vez sem falha', 'FALHOU' not in bloco('== instalação 31', '== instalação 32')),
  ('instalação 2ª vez sem falha (idempotente)', 'FALHOU' not in bloco('== instalação 32', '== cenários')),
  ('E0-1/2/3 versão = 1', bloco('E0-1 ', 'E0-4 ').count(' 1\n') >= 3),
  ('E0-4 UPDATE 0', 'UPDATE 0' in bloco('E0-4 ', 'E0-5 ')),
  ('E0-5 UPDATE 1 e versão 2', 'UPDATE 1' in bloco('E0-5 ', 'E0-6 ') and ' 2\n' in bloco('E0-5 ', 'E0-6 ')),
  ('E0-6 ERRO', 'ERROR' in bloco('E0-6 ', 'E0-7 ')),
  ('E0-7 ERRO', 'ERROR' in bloco('E0-7 ', 'E0-8 ')),
  ('E0-8 OK', 'UPDATE 1' in bloco('E0-8 ', 'E0-9 ') and 'ERROR' not in bloco('E0-8 ', 'E0-9 ')),
  ('E0-9 OK sem token e ERRO com token', 'INSERT 0 1' in bloco('E0-9 ', '== pós') and bloco('E0-9 ', '== pós').count('ERROR') == 1),
  ('pré (30): refresh real sozinho é detectado', re.search(r'^  ADAO MATERIAIS\|[^\n]*\|f\|t\|t\|t\|f\|', t, re.M) is not None),
  ('pós (a) acusa conta sem cofre (access e refresh)', re.search(r'ACCESS tem access cifrado no cofre\|f$', bloco('(a)', '(a2)'), re.M) is not None and re.search(r'REFRESH tem refresh cifrado no cofre\|f$', bloco('(a)', '(a2)'), re.M) is not None),
  ('pós (a2) refresh sem cifrado: access t, refresh f', re.search(r'ACCESS tem access cifrado no cofre\|t$', bloco('(a2)', '(b)'), re.M) is not None and re.search(r'REFRESH tem refresh cifrado no cofre\|f$', bloco('(a2)', '(b)'), re.M) is not None),
  ('pós (b) 12 de 12 true', len(re.findall(r'^  [^|]+\|t$', bloco('(b)', '== R1'), re.M)) == 12 and not re.search(r'\|f$', bloco('(b)', '== R1'), re.M)),
  ('R1 recusa (token só no cofre) e nada removido', 'só têm o token no cofre' in bloco('== R1', '== R2') and 'cofre existe=true gatilho=1' in bloco('== R1', '== R2')),
  ('R2 recusa (pendente)', 'renovação pendente' in bloco('== R2', '== R3')),
  ('R3 reverter liberado ok', bloco('== R3', '== R4').strip().endswith('ok')),
  ('R4 reverter 2ª vez ok', bloco('== R4', '== R5').strip().endswith('ok')),
  ('R5 reverter 34 ok', bloco('== R5', '== R6').strip().endswith('ok')),
  ('R6 recusa sem confirmação e RLS continua', 'REVERSÃO RECUSADA' in bloco('== R6', '== R7') and 'RLS clientes_saas=true' in bloco('== R6', '== R7')),
  ('R7 ok', bloco('== R7', '== objetos').strip().endswith('ok')),
  ('sobras = 0', 'ml_account_tokens=0 gatilho=0 função=0 coluna tokens_versao=0 RLS clientes_saas=0' in t),
]
for nome, ok in chec: print(('OK        ' if ok else 'DIVERGENTE') + ' ' + nome)
falhas = sum(1 for _, ok in chec if not ok)
print(f'itens conferidos: {len(chec)} — de acordo: {len(chec) - falhas} — divergentes: {falhas}')
sys.exit(1 if falhas else 0)
