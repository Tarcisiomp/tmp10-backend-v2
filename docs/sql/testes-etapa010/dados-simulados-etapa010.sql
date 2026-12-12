-- Dados SIMULADOS para testar os SQL 37–39 num PostgreSQL LOCAL (NUNCA rodar no Supabase real).
-- Imita a situação confirmada em 12/12/2026: empresa TMP10 com 3 contas ML + 1 Shopee com credencial e 3 Shopee
-- sem credencial; empresa Tarcisio com 1 conta ML separada (TARCISIOMORAISPEREIRA). Tokens FALSOS.
update public.ml_accounts set access_token = 'SIM-AT-ADAO-0001', refresh_token = 'SIM-RT-ADAO-0001', expires_at = now() + interval '5 hours'
 where id = 'aaaaaaaa-0000-0000-0000-000000000001';
update public.ml_accounts set nickname = 'TARCISIOMORAISPEREIRA', access_token = 'SIM-AT-TARC-0002', refresh_token = 'SIM-RT-TARC-0002', expires_at = now() + interval '5 hours'
 where id = 'aaaaaaaa-0000-0000-0000-000000000002';
insert into public.ml_accounts (id, nickname, platform, ml_user_id, active, empresa_id, access_token, refresh_token, expires_at) values
 ('aaaaaaaa-0000-0000-0000-000000000003', 'RIBEIRAO SHOP', 'mercadolivre', '3', true, '11111111-1111-1111-1111-111111111111', 'SIM-AT-RIBE-0003', 'SIM-RT-RIBE-0003', now() + interval '5 hours'),
 ('aaaaaaaa-0000-0000-0000-000000000004', 'TMPVENDAS', 'mercadolivre', '4', true, '11111111-1111-1111-1111-111111111111', 'SIM-AT-TMPV-0004', 'SIM-RT-TMPV-0004', now() + interval '5 hours'),
 ('aaaaaaaa-0000-0000-0000-000000000005', 'LOJA SHOPEE TMP10', 'shopee', '9005', true, '11111111-1111-1111-1111-111111111111', 'SIM-AT-SHOP-0005', 'SIM-RT-SHOP-0005', now() + interval '3 hours'),
 ('aaaaaaaa-0000-0000-0000-000000000006', 'SHOPEE TESTE 1', 'shopee', '9006', true, '11111111-1111-1111-1111-111111111111', null, null, null),
 ('aaaaaaaa-0000-0000-0000-000000000007', 'SHOPEE TESTE 2', 'shopee', '9007', true, '11111111-1111-1111-1111-111111111111', null, null, null),
 ('aaaaaaaa-0000-0000-0000-000000000008', 'SHOPEE TESTE 3', 'shopee', '9008', false, '11111111-1111-1111-1111-111111111111', null, null, null);
