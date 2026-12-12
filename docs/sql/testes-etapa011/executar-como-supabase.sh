#!/bin/bash
# Executa o ARQUIVO INTEIRO como UM único comando, como o SQL Editor do Supabase (transação implícita; só o último resultado volta).
# Uso: executar-como-supabase.sh <banco> <arquivo.sql>
psql -X -q -At -F'|' -d "$1" -c "$(cat "$2")"
