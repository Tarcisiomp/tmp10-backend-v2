#!/usr/bin/env python3
# TMP10 — Etapa 0.9 — compara, instrução por instrução, o SQL 33 ORIGINAL com o SQL 33 EXECUTADO (transcrito).
# Usa o analisador oficial do PostgreSQL (pglast/libpg_query): comentários, maiúsculas/minúsculas, espaços e quebras
# de linha não contam. O corpo da função plpgsql também é analisado (pglast.parse_plpgsql).
# Só lê os dois arquivos. Não conecta em banco nenhum.
# Uso: python3 -I comparar-sql33-original-x-executado.py <original.sql> <executado.sql>
import json, sys, re
import pglast
from pglast import parse_sql, parse_plpgsql


IGNORAR = ('location', 'stmt_location', 'stmt_len', 'lineno', 'rexpr_list_start', 'rexpr_list_end')


def expr_plpgsql(q, modo):
    # Expressões dentro do plpgsql vêm como TEXTO; aqui viram árvore do analisador SQL, para que maiúsculas, espaços
    # e comentários não contem. modo 4 = atribuição "alvo := expressão".
    alvo = None
    if modo == 4 and ':=' in q:
        alvo, q = q.split(':=', 1)
        alvo = alvo.strip().lower()
    arvore = json.loads(pglast.parser.parse_sql_json('select ' + q))
    return {'alvo': alvo, 'expr': sem_posicoes(arvore['stmts'][0]['stmt'])}


def sem_posicoes(o):
    if isinstance(o, dict):
        if 'PLpgSQL_expr' in o and isinstance(o['PLpgSQL_expr'], dict) and 'query' in o['PLpgSQL_expr']:
            e = o['PLpgSQL_expr']
            return {'PLpgSQL_expr': {'parseMode': e.get('parseMode'), 'query': expr_plpgsql(e['query'], e.get('parseMode'))}}
        return {k: sem_posicoes(v) for k, v in o.items() if k not in IGNORAR}
    if isinstance(o, list):
        return [sem_posicoes(x) for x in o]
    return o


def instrucoes(caminho):
    texto = open(caminho, encoding='utf-8').read()
    # o arquivo transcrito começa com uma trava ("do $trava$ ... raise exception") para não ser executado por engano;
    # ela não faz parte do texto executado e é retirada aqui.
    texto = re.sub(r"do \$trava\$.*?\$trava\$;", '', texto, flags=re.S)
    arvore = json.loads(pglast.parser.parse_sql_json(texto))
    lista = []
    for st in arvore['stmts']:
        no = sem_posicoes(st['stmt'])
        nome = next(iter(no))
        # o SELECT final é só a conferência que mostra o resultado na tela; as colunas têm apelidos diferentes nos dois
        # arquivos (politicas x politicas_deve_ser_0). Ele não muda nada no banco e é comparado à parte.
        if nome == 'SelectStmt':
            continue
        if nome == 'CreateFunctionStmt':
            corpo = [o for o in no[nome]['options'] if o['DefElem']['defname'] == 'as'][0]['DefElem']['arg']['List']['items'][0]['String']['sval']
            fonte = 'create function f() returns trigger language plpgsql as $x$' + corpo + '$x$'
            no = {'CreateFunctionStmt(plpgsql)': {
                'cabecalho': {k: v for k, v in no[nome].items() if k != 'options'},
                'opcoes_sem_corpo': [o for o in no[nome]['options'] if o['DefElem']['defname'] != 'as'],
                'corpo': sem_posicoes(parse_plpgsql(fonte))}}
        lista.append(no)
    return lista


orig, exe = instrucoes(sys.argv[1]), instrucoes(sys.argv[2])
print(f'instruções que alteram o banco — original: {len(orig)} | executado: {len(exe)}')
dif = 0
for i in range(max(len(orig), len(exe))):
    a = orig[i] if i < len(orig) else None
    b = exe[i] if i < len(exe) else None
    nome = next(iter(a or b))
    igual = json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)
    if not igual:
        dif += 1
    print(f'  {i + 1:2d}. {nome:34s} {"IGUAL" if igual else "DIFERENTE"}')
print('RESULTADO:', 'as duas versões fazem exatamente as mesmas instruções no banco' if dif == 0 else f'{dif} instrução(ões) diferente(s)')
sys.exit(0 if dif == 0 else 1)
