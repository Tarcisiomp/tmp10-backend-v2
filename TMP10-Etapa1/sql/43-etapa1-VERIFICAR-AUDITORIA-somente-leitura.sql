-- TMP10 — ETAPA 1 — VERIFICAÇÃO DA AUDITORIA. SOMENTE LEITURA.
--
-- O que confere, por empresa:
--   (1) cadeia: recalcula o hash de cada evento e o encadeamento → detecta evento ALTERADO ou removido do MEIO;
--   (2) recibos (testemunha): cada recibo aponta o último evento e a quantidade de eventos daquele momento → detecta
--       eventos apagados do FIM ou a cadeia INTEIRA apagada, se isso aconteceu depois de um recibo;
--   (3) os próprios recibos: hash e encadeamento (recibo alterado ou removido do meio).
--   As datas entram no hash em texto fixo UTC (tmp10_cmd_ts) → o resultado não depende do fuso horário da sessão.
--
-- LIMITES (sem referência externa este SQL NÃO detecta):
--   • apagar eventos do FIM que vieram DEPOIS do último recibo (janela entre recibos — por isso o recibo é diário);
--   • apagar a cadeia inteira E todos os recibos, ou recalcular tudo (cadeia + recibos) com acesso de dono do banco.
--   Esses casos só são detectados comparando com os recibos que FORAM ENVIADOS para fora do banco (e-mail/push),
--   pela conferência do backend (src/comandos/testemunha.js → conferirComRecibosExternos). Por isso os recibos são enviados.
with ev as (
  select e.*, lag(e.hash) over (partition by e.empresa_id order by e.id) as hash_do_anterior,
         row_number() over (partition by e.empresa_id order by e.id) as n,
         encode(sha256(convert_to(concat_ws('|', e.hash_anterior, e.id::text, e.comando_id::text, e.empresa_id::text, coalesce(e.usuario_id::text, ''),
                e.tipo, e.dados::text, public.tmp10_cmd_ts(e.criado_em)), 'UTF8')), 'hex') as hash_recalculado
  from public.comandos_eventos e
), rec as (
  select r.*, lag(r.hash_recibo) over (partition by r.empresa_id order by r.numero) as recibo_do_anterior,
         lag(r.numero) over (partition by r.empresa_id order by r.numero) as numero_anterior,
         encode(sha256(convert_to(concat_ws('|', r.hash_recibo_anterior, r.empresa_id::text, r.numero::text, coalesce(r.ultimo_evento_id::text, ''),
                r.ultimo_hash, r.eventos::text, public.tmp10_cmd_ts(r.criado_em)), 'UTF8')), 'hex') as recibo_recalculado
  from public.comandos_recibos r
), problemas as (
  select empresa_id, 'evento ' || id || ': ' || case when hash is distinct from hash_recalculado then 'conteúdo alterado'
                                     when n = 1 and hash_anterior <> 'inicio' then 'início da cadeia removido'
                                     when n > 1 and hash_anterior is distinct from hash_do_anterior then 'evento removido ou fora de ordem' end as problema
  from ev
  union all
  select r.empresa_id, 'recibo ' || r.numero || ': ' || case
           when r.hash_recibo is distinct from r.recibo_recalculado then 'recibo alterado'
           when r.numero > 1 and (r.numero_anterior is distinct from r.numero - 1 or r.hash_recibo_anterior is distinct from r.recibo_do_anterior) then 'recibo anterior removido'
           when r.ultimo_evento_id is not null and not exists (select 1 from public.comandos_eventos x where x.id = r.ultimo_evento_id and x.empresa_id = r.empresa_id)
             then 'evento ' || r.ultimo_evento_id || ' do recibo não existe mais (fim da cadeia ou cadeia inteira apagados)'
           when r.ultimo_evento_id is not null and (select x.hash from public.comandos_eventos x where x.id = r.ultimo_evento_id) is distinct from r.ultimo_hash
             then 'hash do evento ' || r.ultimo_evento_id || ' diferente do recibo (cadeia recalculada)'
           when (select count(*) from public.comandos_eventos x where x.empresa_id = r.empresa_id and (r.ultimo_evento_id is null or x.id <= r.ultimo_evento_id)) is distinct from r.eventos
             then 'quantidade de eventos até o recibo mudou' end
  from rec r
)
select emp.id as empresa_id, emp.nome_empresa,
       coalesce((select count(*) from public.comandos_eventos x where x.empresa_id = emp.id), 0) as eventos,
       (select x.hash from public.comandos_eventos x where x.empresa_id = emp.id order by x.id desc limit 1) as ultimo_hash,
       (select max(r.numero) from public.comandos_recibos r where r.empresa_id = emp.id) as ultimo_recibo,
       coalesce((select string_agg(p.problema, '; ') from problemas p where p.empresa_id = emp.id and p.problema is not null), 'íntegra (até o último recibo)') as resultado
from public.empresas emp order by emp.nome_empresa;
