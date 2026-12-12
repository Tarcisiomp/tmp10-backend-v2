-- Cenários da Etapa 1 — rodar SÓ no banco de teste local (esquema simulado), nunca no Supabase real.
-- Cada linha "T.."/"N.."/"F.." diz o esperado; as linhas seguintes mostram o que o PostgreSQL respondeu.
\set ON_ERROR_STOP off
\set A '\'11111111-1111-1111-1111-111111111111\''
\set B '\'22222222-2222-2222-2222-222222222222\''
\set C1 '\'cccccccc-0000-0000-0000-000000000001\''
\set ADM '\'a0000000-0000-0000-0000-00000000000a\''
\set ADM2 '\'a0000000-0000-0000-0000-0000000000a2\''
\set FUN '\'a0000000-0000-0000-0000-0000000000f1\''
set role service_role;
\echo '-- preparação: permissões (nega por padrão), PIN (hash scrypt), modo da ação'
insert into permissoes_usuario (empresa_id, usuario_id, permissao, permitido) values
 (:A, :ADM, 'estoque.ajustar', true), (:A, :ADM, 'estoque.aprovar', true), (:A, :ADM, 'contas.pagar', true), (:A, :ADM, 'vendas.resumo', true),
 (:A, :FUN, 'estoque.ajustar', true), (:A, :FUN, 'estoque.zerar', false);
insert into aprovacao_pins (usuario_id, empresa_id, pin_hash) values (:ADM, :A, 'scrypt$c2Fs$aGFzaA'), (:ADM2, :A, 'scrypt$c2Fs$aGFzaA');
-- 2º administrador: é quem aprova os pedidos do 1º (autoaprovação é proibida)
insert into permissoes_usuario (empresa_id, usuario_id, permissao, permitido) values (:A, :ADM2, 'estoque.aprovar', true);
insert into comandos_config (empresa_id, acao, modo) values (:A, 'estoque.ajustar', 'ativo');
\echo '== NASCIMENTO DO COMANDO =='
\echo 'N0 [esperado OK] comando novo "recebido" (o hash enviado "qualquer" é trocado pelo do banco)'
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros, parametros_hash, chave_idempotencia, risco, exige_aprovacao)
 values (:C1, :A, :ADM, 'navegador', 'estoque.ajustar', '{"sku":"X","qtd":5}', 'qualquer', 'chave-0001-abc', 'estoque', true);
select parametros_hash <> 'qualquer' and parametros_hash = encode(sha256(convert_to(parametros::text, 'UTF8')), 'hex') as hash_calculado_pelo_banco from comandos where id = :C1;
\echo 'N1 [esperado 3 ERROS] nascer já em aguardando_aprovacao / aprovado / executando'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco, estado) values (:A, :ADM, 'navegador', 'estoque.ajustar', 'h', 'chave-n1-a', 'estoque', 'aguardando_aprovacao');
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco, estado) values (:A, :ADM, 'navegador', 'estoque.ajustar', 'h', 'chave-n1-b', 'estoque', 'aprovado');
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco, estado) values (:A, :ADM, 'navegador', 'vendas.resumo', 'h', 'chave-n1-c', 'leitura', 'executando');
\echo 'N2 [esperado ERRO] nascer com aprovador/método preenchidos'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco, aprovado_por, aprovado_em, metodo_aprovacao) values (:A, :ADM, 'navegador', 'estoque.ajustar', 'h', 'chave-n2-a', 'estoque', :ADM, now(), 'pin');
\echo 'N3 [esperado ERRO] pedir em nome de usuário de OUTRA empresa'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:A, 'b0000000-0000-0000-0000-00000000000b', 'api', 'vendas.resumo', 'h', 'chave-n3-a', 'leitura');
\echo 'N4 [esperado 2 ERROS] usuário INATIVO / usuário inexistente'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:A, 'a0000000-0000-0000-0000-0000000000d0', 'navegador', 'vendas.resumo', 'h', 'chave-n4-a', 'leitura');
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:A, gen_random_uuid(), 'navegador', 'vendas.resumo', 'h', 'chave-n4-b', 'leitura');
\echo 'T01 [esperado ERRO] mesma chave de idempotência na mesma empresa'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:A, :ADM, 'navegador', 'vendas.resumo', 'h2', 'chave-0001-abc', 'leitura');
\echo 'T02 [esperado OK] mesma chave em OUTRA empresa'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:B, 'b0000000-0000-0000-0000-00000000000b', 'navegador', 'vendas.resumo', 'h2', 'chave-0001-abc', 'leitura');
\echo 'T03 [esperado ERRO] origem falsificada ("central") não existe'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:A, :ADM, 'central', 'vendas.resumo', 'h', 'chave-origem-01', 'leitura');
\echo '== FLUXO ATÉ A APROVAÇÃO =='
\echo 'F01 [esperado 2 ERROS] pular etapas: recebido → executando / → aprovado'
update comandos set estado = 'executando' where id = :C1;
update comandos set estado = 'aprovado' where id = :C1;
\echo 'F02 [esperado ERRO] funcionário SEM permissão para a ação não passa de recebido'
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros, parametros_hash, chave_idempotencia, risco) values ('cccccccc-0000-0000-0000-0000000000f2', :A, :FUN, 'navegador', 'estoque.zerar', '{"sku":"X"}', 'h', 'chave-f02-a', 'estoque');
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000f2';
\echo 'F03 [esperado OK, OK] validar e montar a prévia (válida por 10 min)'
update comandos set estado = 'validado' where id = :C1;
update comandos set estado = 'previa_pronta', previa = '{"sku":"X","de":10,"para":5}', previa_expira_em = now() + interval '10 minutes', previa_hash = 'escolhido-pelo-backend' where id = :C1;
select previa_hash = encode(sha256(convert_to(previa::text, 'UTF8')), 'hex') as previa_hash_do_banco from comandos where id = :C1;
\echo 'T15 [esperado ERRO] item com conta de OUTRA empresa'
insert into comandos_itens (comando_id, empresa_id, conta_id, alvo_tipo, alvo_id, referencia) values (:C1, :A, 'aaaaaaaa-0000-0000-0000-000000000002', 'sku', 'X', 'cmd:c1:1');
\echo 'T16 [esperado ERRO] item com empresa diferente do comando'
insert into comandos_itens (comando_id, empresa_id, alvo_tipo, alvo_id, referencia) values (:C1, :B, 'sku', 'X', 'cmd:c1:2');
\echo 'T17 [esperado OK, OK, depois ERRO] itens corretos (X e Y); repetir a mesma referência'
insert into comandos_itens (comando_id, empresa_id, conta_id, alvo_tipo, alvo_id, referencia, depois_previsto) values (:C1, :A, 'aaaaaaaa-0000-0000-0000-000000000001', 'sku', 'X', 'cmd:c1:3', '{"qtd":5}');
insert into comandos_itens (comando_id, empresa_id, conta_id, alvo_tipo, alvo_id, referencia, depois_previsto) values (:C1, :A, 'aaaaaaaa-0000-0000-0000-000000000001', 'sku', 'Y', 'cmd:c1:4', '{"qtd":5}');
insert into comandos_itens (comando_id, empresa_id, alvo_tipo, alvo_id, referencia) values (:C1, :A, 'sku', 'X', 'cmd:c1:3');
\echo 'F04 [esperado ERRO] item já nascendo concluído / com resultado'
insert into comandos_itens (comando_id, empresa_id, alvo_tipo, alvo_id, referencia, estado) values (:C1, :A, 'sku', 'Z', 'cmd:c1:5', 'concluido');
\echo 'T18 [esperado 3 ERROS] transferir item para outro alvo / outra conta / outra referência'
update comandos_itens set alvo_id = 'Y2' where referencia = 'cmd:c1:3';
update comandos_itens set conta_id = null where referencia = 'cmd:c1:3';
update comandos_itens set referencia = 'cmd:c1:9' where referencia = 'cmd:c1:3';
\echo 'F05 [esperado ERRO] marcar item como concluído antes de executar'
update comandos_itens set estado = 'concluido', depois_confirmado = '{"qtd":5}' where referencia = 'cmd:c1:3';
\echo 'F06 [esperado OK] pedir aprovação'
update comandos set estado = 'aguardando_aprovacao' where id = :C1;
\echo 'F07 [esperado 3 ERROS] depois de pedir aprovação: trocar a prévia / incluir item / mudar a previsão do item'
update comandos set previa = '{"sku":"X","de":10,"para":500}' where id = :C1;
insert into comandos_itens (comando_id, empresa_id, alvo_tipo, alvo_id, referencia) values (:C1, :A, 'sku', 'W', 'cmd:c1:6');
update comandos_itens set depois_previsto = '{"qtd":500}' where referencia = 'cmd:c1:3';
\echo 'T04 [esperado ERRO] trocar a origem de um comando já criado'
update comandos set origem = 'sistema' where id = :C1;
\echo 'T05 [esperado ERRO] alterar o JSON dos parâmetros'
update comandos set parametros = '{"sku":"X","qtd":500}' where id = :C1;
\echo 'T06 [esperado 2 ERROS] tirar a exigência de aprovação / mudar o risco'
update comandos set exige_aprovacao = false where id = :C1;
update comandos set risco = 'leitura' where id = :C1;
\echo 'T07 [esperado ERRO] executar sem aprovação'
update comandos set estado = 'executando' where id = :C1;
\echo 'T08 [esperado ERRO] aprovar só preenchendo os campos (aprovador aleatório + "pin"), sem prova do backend'
update comandos set estado = 'aprovado', aprovado_por = gen_random_uuid(), metodo_aprovacao = 'pin' where id = :C1;
\echo 'T09 [esperado ERRO] prova com aprovador que NÃO é usuário'
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, gen_random_uuid(), 'pin', previa_hash from comandos where id = :C1;
\echo 'T10 [esperado ERRO] prova com aprovador de OUTRA empresa'
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, 'b0000000-0000-0000-0000-00000000000b', 'pin', previa_hash from comandos where id = :C1;
\echo 'T11 [esperado ERRO] prova com aprovador INATIVO'
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, 'a0000000-0000-0000-0000-0000000000d0', 'pin', previa_hash from comandos where id = :C1;
\echo 'T12 [esperado ERRO] prova para OUTRA prévia (previa_hash diferente)'
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) values (:C1, :A, :ADM2, 'pin', 'OUTRA');
\echo 'F08 [esperado ERRO] funcionário ativo da empresa mas SEM permissão estoque.aprovar'
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, :FUN, 'senha', previa_hash from comandos where id = :C1;
\echo 'F09 [esperado ERRO] PIN BLOQUEADO (tentativas demais) não aprova'
update aprovacao_pins set bloqueado_ate = now() + interval '15 minutes' where usuario_id = :ADM2;
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, :ADM2, 'pin', previa_hash from comandos where id = :C1;
update aprovacao_pins set bloqueado_ate = null where usuario_id = :ADM2;
\echo 'F10 [esperado ERRO] aprovação durante a PAUSA GERAL'
insert into comandos_empresa (empresa_id, pausa_geral) values (:A, true);
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, :ADM2, 'pin', previa_hash from comandos where id = :C1;
update comandos_empresa set pausa_geral = false where empresa_id = :A;
\echo 'A01 [esperado ERRO] AUTOAPROVAÇÃO: o administrador que PEDIU (e tem estoque.aprovar) grava a prova do próprio pedido'
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, :ADM, 'pin', previa_hash from comandos where id = :C1;
\echo 'A02 [esperado ERRO] AUTOAPROVAÇÃO: marcar aprovado com aprovado_por = quem pediu (direto no banco)'
update comandos set estado = 'aprovado', aprovado_por = :ADM, metodo_aprovacao = 'pin' where id = :C1;
\echo 'T13 / A03 [esperado OK, OK] OUTRO administrador autorizado: prova válida e então aprovado (data do banco)'
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select :C1, :A, :ADM2, 'pin', previa_hash from comandos where id = :C1;
update comandos set estado = 'aprovado', aprovado_por = :ADM2, aprovado_em = '2000-01-01', metodo_aprovacao = 'pin' where id = :C1;
select estado, aprovado_em > now() - interval '1 minute' as data_do_banco from comandos where id = :C1;
\echo 'T14 [esperado 2 ERROS] trocar a prévia depois de aprovada / alterar a prova'
update comandos set previa = '{"outra":1}' where id = :C1;
update comandos_aprovacoes set previa_hash = 'P2' where comando_id = :C1;
\echo 'F11 [esperado ERRO] trocar o aprovador depois de aprovado'
update comandos set aprovado_por = :FUN where id = :C1;
\echo '== EXECUÇÃO: PAUSA E MODO =='
\echo 'F12 [esperado 3 ERROS] PAUSA GERAL: executar / comando novo / validar outro'
update comandos_empresa set pausa_geral = true where empresa_id = :A;
update comandos set estado = 'executando' where id = :C1;
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:A, :ADM, 'navegador', 'vendas.resumo', 'h', 'chave-f12-a', 'leitura');
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000f2';
\echo 'F13 [esperado OK] durante a pausa, comando novo pode ser REGISTRADO como recusado (auditoria)'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco, estado, erro) values (:A, :ADM, 'navegador', 'vendas.resumo', 'h', 'chave-f13-a', 'leitura', 'recusado', 'pausa geral');
update comandos_empresa set pausa_geral = false where empresa_id = :A;
\echo 'F14 [esperado 3 ERROS] ação em SIMULAÇÃO / DESLIGADA (sem config) / PILOTO com alvo fora da lista'
update comandos_config set modo = 'simulacao' where empresa_id = :A and acao = 'estoque.ajustar';
update comandos set estado = 'executando' where id = :C1;
delete from comandos_config where empresa_id = :A and acao = 'estoque.ajustar';
update comandos set estado = 'executando' where id = :C1;
insert into comandos_config (empresa_id, acao, modo, alvos_piloto) values (:A, 'estoque.ajustar', 'piloto', '["X"]');
update comandos set estado = 'executando' where id = :C1;
\echo 'F15 [esperado ERRO] o usuário que pediu PERDEU a permissão antes da execução'
update comandos_config set alvos_piloto = '["X","Y"]' where empresa_id = :A and acao = 'estoque.ajustar';
update permissoes_usuario set permitido = false where usuario_id = :ADM and permissao = 'estoque.ajustar';
update comandos set estado = 'executando' where id = :C1;
update permissoes_usuario set permitido = true where usuario_id = :ADM and permissao = 'estoque.ajustar';
\echo 'F16 [esperado OK] PILOTO com todos os alvos na lista → executando (data de início do banco)'
update comandos set estado = 'executando', iniciado_em = '2000-01-01' where id = :C1;
select estado, iniciado_em > now() - interval '1 minute' as data_do_banco from comandos where id = :C1;
\echo 'F17 [esperado ERRO] forjar data de início com o comando no mesmo estado'
update comandos set iniciado_em = '2000-01-01' where id = :C1;
\echo 'T19 [esperado OK, OK] item X: executando → concluído com o resultado confirmado'
update comandos_itens set estado = 'executando' where referencia = 'cmd:c1:3';
update comandos_itens set estado = 'concluido', depois_confirmado = '{"qtd":5}' where referencia = 'cmd:c1:3';
\echo 'F18 [esperado ERRO, depois OK] PAUSA durante a execução: item Y não começa; sem pausa, começa'
update comandos_empresa set pausa_geral = true where empresa_id = :A;
update comandos_itens set estado = 'executando' where referencia = 'cmd:c1:4';
update comandos_empresa set pausa_geral = false where empresa_id = :A;
update comandos_itens set estado = 'executando' where referencia = 'cmd:c1:4';
\echo 'F19 [esperado OK] registrar o fim do que já estava executando é permitido mesmo em pausa'
update comandos_empresa set pausa_geral = true where empresa_id = :A;
update comandos_itens set estado = 'falhou', erro = 'API recusou' where referencia = 'cmd:c1:4';
update comandos set estado = 'parcial' where id = :C1;
update comandos_empresa set pausa_geral = false where empresa_id = :A;
\echo 'F20 [esperado 3 ERROS] estado final não muda: comando parcial → executando / item concluído → falhou / mudar o resultado'
update comandos set estado = 'executando' where id = :C1;
update comandos_itens set estado = 'falhou' where referencia = 'cmd:c1:3';
update comandos_itens set depois_confirmado = '{"qtd":999}' where referencia = 'cmd:c1:3';
\echo 'T20 / F21 [esperado 2 ERROS] PAGAMENTO: nascer executando; e fluxo completo até executar (recusado pelo banco)'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco, estado) values (:A, :ADM, 'navegador', 'contas.pagar', 'h3', 'chave-pagar-01', 'financeiro', 'executando');
insert into comandos_config (empresa_id, acao, modo) values (:A, 'contas.pagar', 'ativo');
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros, parametros_hash, chave_idempotencia, risco) values ('cccccccc-0000-0000-0000-0000000000a1', :A, :ADM, 'navegador', 'contas.pagar', '{"conta":1}', 'h', 'chave-pagar-02', 'financeiro');
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000a1';
update comandos set estado = 'previa_pronta', previa = '{"pagar":1}', previa_expira_em = now() + interval '10 minutes' where id = 'cccccccc-0000-0000-0000-0000000000a1';
update comandos set estado = 'executando' where id = 'cccccccc-0000-0000-0000-0000000000a1';
select estado as pagamento_ficou_em from comandos where id = 'cccccccc-0000-0000-0000-0000000000a1';
\echo 'F22 [esperado ERRO, depois OK] SIMULAÇÃO de leitura: não executa; termina como expirado'
insert into comandos_config (empresa_id, acao, modo) values (:A, 'vendas.resumo', 'simulacao');
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values ('cccccccc-0000-0000-0000-0000000000b1', :A, :ADM, 'api', 'vendas.resumo', 'h', 'chave-sim-01', 'leitura');
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000b1';
update comandos set estado = 'previa_pronta', previa = '{"total":1}', previa_expira_em = now() + interval '10 minutes' where id = 'cccccccc-0000-0000-0000-0000000000b1';
update comandos set estado = 'executando' where id = 'cccccccc-0000-0000-0000-0000000000b1';
update comandos set estado = 'expirado' where id = 'cccccccc-0000-0000-0000-0000000000b1';
\echo 'F25 [esperado OK] CONSULTA (leitura) em simulação: a prévia é a resposta → conclui sem executar'
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values ('cccccccc-0000-0000-0000-0000000000b2', :A, :ADM, 'api', 'vendas.resumo', 'h', 'chave-sim-02', 'leitura');
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000b2';
update comandos set estado = 'previa_pronta', previa = '{"total":7}', previa_expira_em = now() + interval '10 minutes' where id = 'cccccccc-0000-0000-0000-0000000000b2';
update comandos set estado = 'concluido' where id = 'cccccccc-0000-0000-0000-0000000000b2';
\echo 'F26 [esperado 3 ERROS] concluir direto da prévia: comando que NÃO é leitura / leitura DESLIGADA / leitura durante a PAUSA'
update comandos set estado = 'concluido' where id = 'cccccccc-0000-0000-0000-0000000000a1';
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values ('cccccccc-0000-0000-0000-0000000000b3', :A, :ADM, 'api', 'vendas.resumo', 'h', 'chave-sim-03', 'leitura');
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000b3';
update comandos set estado = 'previa_pronta', previa = '{"total":8}', previa_expira_em = now() + interval '10 minutes' where id = 'cccccccc-0000-0000-0000-0000000000b3';
update comandos_config set modo = 'desligado' where empresa_id = :A and acao = 'vendas.resumo';
update comandos set estado = 'concluido' where id = 'cccccccc-0000-0000-0000-0000000000b3';
update comandos_config set modo = 'simulacao' where empresa_id = :A and acao = 'vendas.resumo';
update comandos_empresa set pausa_geral = true where empresa_id = :A;
update comandos set estado = 'concluido' where id = 'cccccccc-0000-0000-0000-0000000000b3';
update comandos_empresa set pausa_geral = false where empresa_id = :A;
\echo 'F23 [esperado ERRO] PRÉVIA VENCIDA não pode ir para aprovação'
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros, parametros_hash, chave_idempotencia, risco, exige_aprovacao) values ('cccccccc-0000-0000-0000-0000000000c1', :A, :ADM, 'navegador', 'estoque.ajustar', '{"sku":"Q"}', 'h', 'chave-venc-01', 'estoque', true);
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000c1';
update comandos set estado = 'previa_pronta', previa = '{"sku":"Q"}', previa_expira_em = now() + interval '1 second' where id = 'cccccccc-0000-0000-0000-0000000000c1';
select pg_sleep(1.3);
update comandos set estado = 'aguardando_aprovacao' where id = 'cccccccc-0000-0000-0000-0000000000c1';
\echo 'T21 [esperado ERRO] PIN em texto puro'
insert into aprovacao_pins (usuario_id, empresa_id, pin_hash) values (:FUN, :A, '123456');
\echo '== SIMULAÇÃO DE ALTERAÇÃO (estado final "simulado": nada é enviado ao marketplace) =='
update comandos_config set modo = 'simulacao', alvos_piloto = '[]' where empresa_id = :A and acao = 'estoque.ajustar';
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros, parametros_hash, chave_idempotencia, risco, exige_aprovacao) values ('cccccccc-0000-0000-0000-0000000000d1', :A, :ADM, 'navegador', 'estoque.ajustar', '{"sku":"S"}', 'h', 'chave-sim-alt-01', 'estoque', true);
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000d1';
update comandos set estado = 'previa_pronta', previa = '{"sku":"S","de":1,"para":2}', previa_expira_em = now() + interval '10 minutes' where id = 'cccccccc-0000-0000-0000-0000000000d1';
\echo 'S01 [esperado ERRO] previa_pronta → simulado SEM aprovação (a ação exige aprovação)'
update comandos set estado = 'simulado' where id = 'cccccccc-0000-0000-0000-0000000000d1';
update comandos set estado = 'aguardando_aprovacao' where id = 'cccccccc-0000-0000-0000-0000000000d1';
\echo 'S02 [esperado ERRO] aguardando_aprovacao → simulado (pulando a aprovação)'
update comandos set estado = 'simulado' where id = 'cccccccc-0000-0000-0000-0000000000d1';
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select 'cccccccc-0000-0000-0000-0000000000d1', :A, :ADM2, 'pin', previa_hash from comandos where id = 'cccccccc-0000-0000-0000-0000000000d1';
update comandos set estado = 'aprovado', aprovado_por = :ADM2, metodo_aprovacao = 'pin' where id = 'cccccccc-0000-0000-0000-0000000000d1';
\echo 'S03 [esperado 2 ERROS] aprovado → simulado com a ação em PILOTO / com PAUSA GERAL'
update comandos_config set modo = 'piloto' where empresa_id = :A and acao = 'estoque.ajustar';
update comandos set estado = 'simulado' where id = 'cccccccc-0000-0000-0000-0000000000d1';
update comandos_config set modo = 'simulacao' where empresa_id = :A and acao = 'estoque.ajustar';
update comandos_empresa set pausa_geral = true where empresa_id = :A;
update comandos set estado = 'simulado' where id = 'cccccccc-0000-0000-0000-0000000000d1';
update comandos_empresa set pausa_geral = false where empresa_id = :A;
\echo 'S04 [esperado OK] aprovado → simulado (modo simulação, com prova, sem pausa): data de fim do banco'
update comandos set estado = 'simulado', resumo_resultado = '{"simulacao":true,"enviado_ao_marketplace":false}' where id = 'cccccccc-0000-0000-0000-0000000000d1';
select estado, concluido_em > now() - interval '1 minute' as data_do_banco from comandos where id = 'cccccccc-0000-0000-0000-0000000000d1';
\echo 'S05 [esperado 2 ERROS] estado final "simulado" não muda: → executando / → concluido'
update comandos set estado = 'executando' where id = 'cccccccc-0000-0000-0000-0000000000d1';
update comandos set estado = 'concluido' where id = 'cccccccc-0000-0000-0000-0000000000d1';
\echo 'S06 [esperado ERRO] PAGAMENTO nunca é simulado (risco financeiro)'
update comandos set estado = 'simulado' where id = 'cccccccc-0000-0000-0000-0000000000a1';
\echo 'S07 [esperado OK] ação SEM exigência de aprovação, em simulação: previa_pronta → simulado direto'
update comandos set estado = 'simulado' where id = 'cccccccc-0000-0000-0000-0000000000b3';
\echo '== PIN: contagem e bloqueio ATÔMICOS no banco (relógio do banco) =='
update aprovacao_pins set tentativas_falhas = 0, bloqueado_ate = null where usuario_id = :ADM;
\echo 'P01 [esperado OK] 4 erros SEQUENCIAIS: 1, 2, 3, 4 — ainda não bloqueia'
select 'CONFERE' as c, string_agg(t::text, ',' order by n) = '1,2,3,4' and bool_and(not b) as ok from (select n, (tmp10_cmd_pin_falha(:ADM, :A)).* from generate_series(1,4) n) x(n, t, b, ate);
\echo 'P02 [esperado OK] 5º erro → BLOQUEIA por 15 minutos (900 s pelo relógio do banco)'
select 'CONFERE' as c, f.tentativas = 5 and f.bloqueado and round(extract(epoch from f.bloqueado_ate - now())) = 900 as ok from tmp10_cmd_pin_falha(:ADM, :A) f;
\echo 'P03 [esperado OK] durante o bloqueio: erro não soma, PIN certo é RECUSADO (sucesso = false), leitura diz bloqueado'
select 'CONFERE' as c, f.tentativas = 5 and f.bloqueado and not tmp10_cmd_pin_sucesso(:ADM, :A) and (select l.bloqueado from tmp10_cmd_pin_ler(:ADM, :A) l) as ok from tmp10_cmd_pin_falha(:ADM, :A) f;
\echo 'P04 [esperado ERRO] prova de aprovação com o PIN bloqueado (o gatilho usa o mesmo relógio do banco)'
insert into permissoes_usuario (empresa_id, usuario_id, permissao, permitido) values (:A, :ADM2, 'estoque.ajustar', true) on conflict (empresa_id, usuario_id, permissao) do update set permitido = true;
insert into comandos (id, empresa_id, usuario_id, origem, acao, parametros, parametros_hash, chave_idempotencia, risco, exige_aprovacao) values ('cccccccc-0000-0000-0000-0000000000e2', :A, :ADM2, 'navegador', 'estoque.ajustar', '{"sku":"P"}', 'h', 'chave-pin-bloq-01', 'estoque', true);
update comandos set estado = 'validado' where id = 'cccccccc-0000-0000-0000-0000000000e2';
update comandos set estado = 'previa_pronta', previa = '{"sku":"P"}', previa_expira_em = now() + interval '10 minutes' where id = 'cccccccc-0000-0000-0000-0000000000e2';
update comandos set estado = 'aguardando_aprovacao' where id = 'cccccccc-0000-0000-0000-0000000000e2';
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select id, empresa_id, :ADM, 'pin', previa_hash from comandos where id = 'cccccccc-0000-0000-0000-0000000000e2';
\echo 'P05 [esperado OK] passados os 15 minutos (bloqueio movido para o passado): PIN certo LIBERA e zera; a prova é aceita'
update aprovacao_pins set bloqueado_ate = now() - interval '1 second' where usuario_id = :ADM;
select 'CONFERE' as c, tmp10_cmd_pin_sucesso(:ADM, :A) as ok;
select 'CONFERE' as c, l.tentativas_falhas = 0 and not l.bloqueado as ok from tmp10_cmd_pin_ler(:ADM, :A) l;
insert into comandos_aprovacoes (comando_id, empresa_id, aprovador_id, metodo, previa_hash) select id, empresa_id, :ADM, 'pin', previa_hash from comandos where id = 'cccccccc-0000-0000-0000-0000000000e2';
\echo 'P06 [esperado OK] depois de um bloqueio vencido, a contagem RECOMEÇA em 1'
update aprovacao_pins set tentativas_falhas = 5, bloqueado_ate = now() - interval '1 second' where usuario_id = :ADM;
select 'CONFERE' as c, f.tentativas = 1 and not f.bloqueado as ok from tmp10_cmd_pin_falha(:ADM, :A) f;
\echo 'P07 [esperado ERRO] erro de PIN para quem não tem PIN (não é ignorado: o banco recusa)'
select * from tmp10_cmd_pin_falha('a0000000-0000-0000-0000-0000000000f1', :A);
\echo 'P08 [esperado 3 ERROS] navegador (authenticated/anon) não executa as funções do PIN'
reset role; set role authenticated;
select * from tmp10_cmd_pin_falha(:ADM, :A);
select tmp10_cmd_pin_sucesso(:ADM, :A);
reset role; set role anon;
select * from tmp10_cmd_pin_ler(:ADM, :A);
reset role; set role service_role;
\echo 'F24 [esperado ERRO] evento atribuído a usuário de OUTRA empresa'
insert into comandos_eventos (comando_id, empresa_id, usuario_id, tipo, dados) values ('cccccccc-0000-0000-0000-000000000001', :A, 'b0000000-0000-0000-0000-00000000000b', 'criado', '{"n":0}');
\echo 'T22 [esperado 3 OK] eventos de auditoria (encadeados)'
insert into comandos_eventos (comando_id, empresa_id, usuario_id, tipo, dados) values ('cccccccc-0000-0000-0000-000000000001', :A, 'a0000000-0000-0000-0000-00000000000a', 'criado', '{"n":1}');
insert into comandos_eventos (comando_id, empresa_id, usuario_id, tipo, dados) values ('cccccccc-0000-0000-0000-000000000001', :A, 'a0000000-0000-0000-0000-00000000000a', 'aprovado', '{"n":2}');
insert into comandos_eventos (comando_id, empresa_id, usuario_id, tipo, dados) values ('cccccccc-0000-0000-0000-000000000001', :A, 'a0000000-0000-0000-0000-00000000000a', 'concluido', '{"n":3}');
\echo 'T23 [esperado 3 ERROS] alterar / apagar / truncate na auditoria (service_role)'
update comandos_eventos set tipo='falhou';
delete from comandos_eventos;
truncate comandos_eventos;
reset role;
\echo 'T24 [esperado 3 ERROS de permissão] navegador logado lendo comandos / eventos / PIN'
set role authenticated;
select count(*) from comandos;
select count(*) from comandos_eventos;
select count(*) from aprovacao_pins;
reset role; set role anon;
\echo 'T25 [esperado ERRO] anon gravando comando'
insert into comandos (empresa_id, usuario_id, origem, acao, parametros_hash, chave_idempotencia, risco) values (:A, gen_random_uuid(),'api','vendas.resumo','h','chave-anon-001','leitura');
reset role;
\echo 'T26 [esperado "íntegra" nas 2 empresas] verificação da cadeia'
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
\echo 'T27 [esperado: DETECTA] o DONO desliga o gatilho e ALTERA um evento  (dentro de BEGIN/ROLLBACK)'
begin;
alter table comandos_eventos disable trigger tmp10_cmd_eventos_sem_alterar;
update comandos_eventos set dados='{"n":"adulterado"}' where dados->>'n' = '2';
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
rollback;
\echo 'T28 [esperado: DETECTA] o DONO apaga um evento do MEIO  (dentro de BEGIN/ROLLBACK)'
begin;
alter table comandos_eventos disable trigger tmp10_cmd_eventos_sem_alterar;
delete from comandos_eventos where dados->>'n' = '2';
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
rollback;
\echo '   cadeia de volta ao estado íntegro (esperado "íntegra"):'
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
set role service_role;
\echo 'T29 [esperado ERRO] backend tenta APAGAR a prova de aprovação depois de aprovado'
delete from comandos_aprovacoes where comando_id = 'cccccccc-0000-0000-0000-000000000001';
reset role;
\echo 'T30 [esperado 2 ERROS] o DONO tenta apagar / truncate na prova de aprovação (gatilhos)'
delete from comandos_aprovacoes where comando_id = 'cccccccc-0000-0000-0000-000000000001';
truncate comandos_aprovacoes;
select count(*) as provas_que_continuam from comandos_aprovacoes;
set role service_role;
\echo 'T31a [esperado ERRO] com o SQL 44 aplicado, o backend NÃO emite recibo "solto" (sem fila de envio)'
select numero from tmp10_cmd_emitir_recibo('11111111-1111-1111-1111-111111111111');
\echo 'T31 [esperado OK] backend emite o RECIBO nº 1 da empresa A pela FILA (fotografia do fim da cadeia: 3 eventos)'
select numero, novo from tmp10_cmd_testemunha_emitir('11111111-1111-1111-1111-111111111111', array['email']);
select numero, ultimo_evento_id, eventos, left(hash_recibo, 16) as recibo from comandos_recibos where empresa_id = '11111111-1111-1111-1111-111111111111' and numero = 1;
\echo 'T32 [esperado 2 ERROS] backend tenta alterar / apagar o recibo'
update comandos_recibos set eventos = 99;
delete from comandos_recibos;
\echo '   novo evento DEPOIS do recibo (fica na janela até o próximo recibo)'
insert into comandos_eventos (comando_id, empresa_id, usuario_id, tipo, dados) values ('cccccccc-0000-0000-0000-000000000001', :A, 'a0000000-0000-0000-0000-00000000000a', 'cancelado', '{"n":4}');
reset role;
\echo '   estado de partida dos cenários T33–T37 (esperado "íntegra"):'
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
\echo 'EXPORTA cadeia + recibos (estado íntegro) para a conferência com os recibos ENVIADOS (teste JS)'
\pset format unaligned
\pset tuples_only on
\o testes/fixture-auditoria.json
select json_build_object('eventos', (select json_agg(json_build_object('id', id, 'comando_id', comando_id, 'empresa_id', empresa_id, 'usuario_id', usuario_id, 'tipo', tipo,
  'dados_txt', dados::text, 'criado_txt', tmp10_cmd_ts(criado_em), 'hash_anterior', hash_anterior, 'hash', hash) order by id) from comandos_eventos),
  'recibos', (select json_agg(json_build_object('empresa_id', empresa_id, 'numero', numero, 'ultimo_evento_id', ultimo_evento_id, 'ultimo_hash', ultimo_hash,
  'eventos', eventos, 'hash_recibo_anterior', hash_recibo_anterior, 'hash_recibo', hash_recibo, 'criado_txt', tmp10_cmd_ts(criado_em)) order by numero) from comandos_recibos));
\o
\pset format aligned
\pset tuples_only off
\echo 'T33 [esperado: NÃO DETECTA no banco — LIMITE] o DONO apaga o evento do FIM criado DEPOIS do último recibo'
begin;
alter table comandos_eventos disable trigger tmp10_cmd_eventos_sem_alterar;
delete from comandos_eventos where dados->>'n' = '4';
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
rollback;
\echo 'T34 [esperado: DETECTA pelo recibo] o DONO apaga o FIM da cadeia incluindo evento coberto pelo recibo (eventos 3 e 4)'
begin;
alter table comandos_eventos disable trigger tmp10_cmd_eventos_sem_alterar;
delete from comandos_eventos where dados->>'n' in ('3','4');
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
rollback;
\echo 'T35 [esperado: DETECTA pelo recibo] o DONO apaga a cadeia INTEIRA'
begin;
alter table comandos_eventos disable trigger tmp10_cmd_eventos_sem_alterar;
delete from comandos_eventos;
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
rollback;
\echo 'T36 [esperado: NÃO DETECTA no banco — LIMITE; só a cópia ENVIADA detecta (teste JS T-EXT-4)] o DONO apaga cadeia E recibos'
begin;
alter table comandos_eventos disable trigger tmp10_cmd_eventos_sem_alterar;
alter table comandos_recibos disable trigger tmp10_cmd_recibos_sem_alterar;
alter table comandos_recibos_envios disable trigger tmp10_cmd_envio_regras;
delete from comandos_recibos_envios; delete from comandos_eventos; delete from comandos_recibos;
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
rollback;
\echo 'T37 [esperado: NÃO DETECTA no banco — LIMITE; só a cópia ENVIADA detecta (teste JS T-EXT-3)] o DONO recalcula o recibo depois de apagar o fim'
begin;
alter table comandos_eventos disable trigger tmp10_cmd_eventos_sem_alterar;
alter table comandos_recibos disable trigger tmp10_cmd_recibos_sem_alterar;
alter table comandos_recibos_envios disable trigger tmp10_cmd_envio_regras;
delete from comandos_eventos where dados->>'n' in ('3','4');
delete from comandos_recibos_envios; delete from comandos_recibos;
select numero, eventos from tmp10_cmd_emitir_recibo('11111111-1111-1111-1111-111111111111');
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
rollback;
\echo 'T38 [esperado "íntegra"] verificação feita numa sessão com OUTRO fuso horário (America/Sao_Paulo) — sem alarme falso'
set timezone = 'America/Sao_Paulo';
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
reset timezone;
\echo '   depois de todos os cenários, o banco de teste continua íntegro:'
\i 43-etapa1-VERIFICAR-AUDITORIA-somente-leitura.sql
