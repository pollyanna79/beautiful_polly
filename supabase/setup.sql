-- Antes de executar: adicione o schema mydb em Supabase > Project Settings > API > Exposed schemas.
-- Execute este script no SQL Editor do Supabase para habilitar o agendamento transacional.

GRANT USAGE ON SCHEMA mydb TO anon, authenticated;

CREATE OR REPLACE FUNCTION mydb.criar_agendamento(
    p_cliente_nome text,
    p_telefone text,
    p_email text,
    p_endereco text,
    p_cpf text,
    p_cidade text,
    p_cep text,
    p_id_servico integer,
    p_data_agenda timestamp without time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, mydb, pg_temp
AS $$
DECLARE
    v_duracao interval;
    v_id_cliente integer;
    v_hora_abertura integer;
    v_hora_fechamento integer;
BEGIN
    IF p_data_agenda IS NULL THEN
        RAISE EXCEPTION 'Data e horário são obrigatórios' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(p_id_servico);

    SELECT duracao_estimada::text::interval
    INTO v_duracao
    FROM mydb.servicos
    WHERE id_servico = p_id_servico;

    IF NOT FOUND OR v_duracao IS NULL THEN
        RAISE EXCEPTION 'Serviço não encontrado' USING ERRCODE = 'P0002';
    END IF;

    IF EXTRACT(DOW FROM p_data_agenda) IN (0, 6) THEN
        v_hora_abertura := 10;
        v_hora_fechamento := 15;
    ELSE
        v_hora_abertura := 9;
        v_hora_fechamento := 18;
    END IF;

    IF EXTRACT(ISODOW FROM p_data_agenda) = 1
        OR EXTRACT(MINUTE FROM p_data_agenda) <> 0
        OR EXTRACT(SECOND FROM p_data_agenda) <> 0
        OR EXTRACT(HOUR FROM p_data_agenda) = 13
        OR EXTRACT(HOUR FROM p_data_agenda) < v_hora_abertura
        OR p_data_agenda + v_duracao >
            date_trunc('day', p_data_agenda) + make_interval(hours => v_hora_fechamento)
    THEN
        RAISE EXCEPTION 'Horário fora da disponibilidade do salão' USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM mydb.agenda_cliente AS a
        INNER JOIN mydb.servicos AS s ON s.id_servico = a.id_servico
        WHERE a.id_servico = p_id_servico
          AND a.data_agenda < p_data_agenda + v_duracao
          AND a.data_agenda + s.duracao_estimada::text::interval > p_data_agenda
    ) THEN
        RAISE EXCEPTION 'Horário já reservado' USING ERRCODE = '23P01';
    END IF;

    INSERT INTO mydb.tbl_clientes (cliente_nome, telefone, email, endereco, cpf, cidade, cep)
    VALUES (p_cliente_nome, p_telefone, p_email, p_endereco, p_cpf, p_cidade, p_cep)
    RETURNING idclientes INTO v_id_cliente;

    INSERT INTO mydb.agenda_cliente (data_agenda, id_servico, id_cliente)
    VALUES (p_data_agenda, p_id_servico, v_id_cliente);

    RETURN jsonb_build_object(
        'status', 'sucesso',
        'mensagem', 'Cliente cadastrado e horário agendado com sucesso!'
    );
END;
$$;

REVOKE ALL ON FUNCTION mydb.criar_agendamento(
    text, text, text, text, text, text, text, integer, timestamp without time zone
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION mydb.criar_agendamento(
    text, text, text, text, text, text, text, integer, timestamp without time zone
) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
