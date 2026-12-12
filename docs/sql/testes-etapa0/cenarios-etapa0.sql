-- Cenários E0-1..E0-9 (SQL 33: versão da credencial e guarda contra gravação pelo navegador) — rodar SÓ no banco de teste local.
\set ON_ERROR_STOP off
update ml_accounts set access_token='AT-REAL', refresh_token='RT-REAL' where ml_user_id='1';
\echo 'E0-1 versão sobe quando o token muda (esperado 1):'
select tokens_versao from ml_accounts where ml_user_id='1';
\echo 'E0-2 mudar só o apelido NÃO sobe a versão (esperado 1):'
update ml_accounts set nickname='ADAO 2' where ml_user_id='1'; select tokens_versao from ml_accounts where ml_user_id='1';
\echo 'E0-3 ninguém escolhe a versão (tentar gravar 99; esperado 1):'
update ml_accounts set tokens_versao=99 where ml_user_id='1'; select tokens_versao from ml_accounts where ml_user_id='1';
\echo 'E0-4 troca atômica: atualização com versão ANTIGA não pega nenhuma linha (esperado UPDATE 0):'
update ml_accounts set access_token='[protegido-no-cofre]', refresh_token='[protegido-no-cofre]' where ml_user_id='1' and tokens_versao=0;
\echo 'E0-5 troca atômica com a versão certa (esperado UPDATE 1, versão 2):'
update ml_accounts set access_token='[protegido-no-cofre]', refresh_token='[protegido-no-cofre]' where ml_user_id='1' and tokens_versao=1;
select tokens_versao from ml_accounts where ml_user_id='1';
set app.empresa='11111111-1111-1111-1111-111111111111';
set role authenticated;
\echo 'E0-6 navegador logado tenta gravar credencial real (esperado ERRO):'
update ml_accounts set access_token='TOKEN-DO-NAVEGADOR' where ml_user_id='1';
\echo 'E0-7 navegador grava só refresh real (esperado ERRO):'
update ml_accounts set refresh_token='RT-DO-NAVEGADOR' where ml_user_id='1';
\echo 'E0-8 navegador muda ativo/apelido como o ERP faz (esperado OK):'
update ml_accounts set active=true where ml_user_id='1';
\echo 'E0-9 navegador cria conta como o ERP faz, sem token (esperado OK) e com token (esperado ERRO):'
insert into ml_accounts (empresa_id, platform, nickname, active, ml_user_id) values ('11111111-1111-1111-1111-111111111111','shopee','NOVA',true,'900');
insert into ml_accounts (empresa_id, platform, nickname, active, ml_user_id, access_token) values ('11111111-1111-1111-1111-111111111111','shopee','NOVA2',true,'901','X');
