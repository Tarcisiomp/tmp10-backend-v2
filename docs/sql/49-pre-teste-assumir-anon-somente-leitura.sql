/* ============================================================================================================
   TMP10 - TESTE PREVIO DO SQL 49: quem executa consegue SET LOCAL ROLE anon?  (NAO altera nada)
   - 1o comando: a transacao fica SOMENTE LEITURA (o banco recusaria qualquer escrita).
   - Regra do PostgreSQL: SET ROLE e conferido contra o SESSION_USER (o usuario da conexao): ele precisa ser
     superusuario ou ter a opcao SET (16+) / ser membro (ate 15) do papel. Por isso o teste mostra o session_user.
   - O bloco assume anon com SET LOCAL ROLE (o mesmo comando que o 49 usa), registra current_user, faz uma leitura
     inofensiva como anon (contagem de linhas visiveis de landing_config, sem mostrar valores) e volta ao papel
     original exatamente como o 49 faz (SET LOCAL ROLE <original>).
   - Termina SEMPRE com um erro proposital "RESULTADO TESTE ANON (nada foi gravado): ...". O erro desfaz a transacao
     inteira (equivale a ROLLBACK) e e a forma de o SQL Editor mostrar o resultado. NAO e falha.
   - Nao cria, altera nem apaga tabela, permissao, politica ou dado. So comentarios de bloco (funciona sem quebras).
   ============================================================================================================ */
set transaction read only;
do $$
declare
  v_orig text := current_user;
  v_sess text := session_user;
  v_super boolean := (select rolsuper from pg_roles where rolname = session_user);
  v_ver int := current_setting('server_version_num')::int;
  v_member boolean := pg_has_role(session_user, 'anon', 'MEMBER');
  v_set text := case when current_setting('server_version_num')::int >= 160000 then pg_has_role(session_user, 'anon', 'SET')::text else '(versao < 16)' end;
  v_ro text := current_setting('transaction_read_only');
  v_depois text := '-'; v_volta text := '-'; v_assumiu text := 'NAO'; v_erro text := '-'; v_visiveis text := '-';
begin
  begin
    execute 'set local role anon';
    v_depois := current_user;
    v_assumiu := case when current_user = 'anon' then 'SIM' else 'NAO' end;
    begin
      execute 'select count(*)::text from public.landing_config' into v_visiveis;
    exception when others then v_visiveis := 'erro: ' || sqlstate || ' ' || sqlerrm;
    end;
    execute format('set local role %I', v_orig);
    v_volta := current_user;
  exception when others then
    v_erro := sqlstate || ' ' || sqlerrm;
  end;
  raise exception 'RESULTADO TESTE ANON (nada foi gravado): ASSUMIU_ANON=% | current_user_antes=% | current_user_como_anon=% | current_user_depois=% | voltou_ao_original=% | session_user=% | session_user_superusuario=% | session_user_membro_de_anon=% | session_user_com_opcao_SET_em_anon=% | transacao_somente_leitura=% | linhas_de_landing_config_visiveis_para_anon_HOJE=% | versao=% | erro=%',
    v_assumiu, v_orig, v_depois, v_volta, (v_volta = v_orig)::text, v_sess, v_super, v_member, v_set, v_ro, v_visiveis, v_ver, v_erro;
end $$;
