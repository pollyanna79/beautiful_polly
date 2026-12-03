const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const app = express();
const api = express.Router();
const schema = 'mydb';
const urlSupabase = String(process.env.URL_SUPABASE || '')
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
const chavePublicaSupabase = process.env.CHAVE_PUBLICA_SUPABASE;
const chavePublicaNova = String(chavePublicaSupabase || '').startsWith('sb_publishable_');

app.use(cors());
app.use(express.json());

class SupabaseError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

async function supabaseRequest(resource, options = {}) {
    const method = options.method || 'GET';
    const headers = {
        apikey: chavePublicaSupabase,
        'Accept-Profile': schema
    };
    if (!chavePublicaNova) headers.Authorization = `Bearer ${chavePublicaSupabase}`;
    if (method !== 'GET') headers['Content-Profile'] = schema;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(`${urlSupabase}/rest/v1/${resource}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
    const responseText = await response.text();
    let result;
    try {
        result = responseText ? JSON.parse(responseText) : null;
    } catch {
        result = responseText;
    }

    if (!response.ok) {
        throw new SupabaseError(
            result && result.code,
            result && result.message ? result.message : 'A Data API do Supabase retornou um erro.'
        );
    }
    return result;
}

const normalize = (value) => String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const allowedCities = new Map([
    ['maua', 'Mauá'],
    ['santo andre', 'Santo André'],
    ['sao caetano', 'São Caetano do Sul'],
    ['sao caetano do sul', 'São Caetano do Sul'],
    ['ribeirao pires', 'Ribeirão Pires'],
    ['capuava', 'Capuava']
]);

api.use((req, res, next) => {
    if (urlSupabase && chavePublicaSupabase) return next();
    res.status(503).json({
        erro: 'Configure URL_SUPABASE e CHAVE_PUBLICA_SUPABASE no ambiente da API.'
    });
});

api.get('/health', async (req, res) => {
    try {
        await supabaseRequest('servicos?select=id_servico&limit=1');
        res.json({ ok: true, banco: schema, api: 'supabase' });
    } catch (error) {
        console.error('Falha no teste de conexão com o Supabase:', error);
        res.status(500).json({ ok: false, erro: 'Não foi possível conectar à Data API do Supabase.' });
    }
});

api.get('/servicos', async (req, res) => {
    try {
        const services = await supabaseRequest(
            'servicos?select=id_servico,nome_servico,preco,duracao_estimada,id_funcionario&order=nome_servico.asc'
        );
        res.json(services);
    } catch (error) {
        console.error('Erro ao carregar serviços do Supabase:', error);
        res.status(500).json({ erro: 'Não foi possível carregar o catálogo de serviços.' });
    }
});

api.get('/horarios', async (req, res) => {
    const serviceId = Number(req.query.id_servico);
    const date = String(req.query.data || '');
    const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    const validDate = dateParts && new Date(Date.UTC(
        Number(dateParts[1]),
        Number(dateParts[2]) - 1,
        Number(dateParts[3])
    )).toISOString().slice(0, 10) === date;

    if (!Number.isSafeInteger(serviceId) || serviceId <= 0 || !validDate) {
        return res.status(400).json({ erro: 'Informe um serviço e uma data válidos.' });
    }

    const nextDate = new Date(`${date}T00:00:00Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    const filters = new URLSearchParams({
        select: 'data_agenda,servicos!inner(duracao_estimada)',
        id_servico: `eq.${serviceId}`,
        and: `(data_agenda.gte.${date}T00:00:00,data_agenda.lt.${nextDate.toISOString().slice(0, 10)}T00:00:00)`
    });

    try {
        const reservations = await supabaseRequest(`agenda_cliente?${filters.toString()}`);
        const result = reservations.map((reservation) => {
            const time = /[T ](\d{2}:\d{2})/.exec(reservation.data_agenda);
            const duration = reservation.servicos && reservation.servicos.duracao_estimada;
            const [hours = 0, minutes = 0, seconds = 0] = String(duration || '').split(':').map(Number);
            return {
                hora: time ? time[1] : '',
                duracao_segundos: hours * 3600 + minutes * 60 + seconds
            };
        });
        res.json(result);
    } catch (error) {
        console.error('Erro ao consultar horários reservados:', error);
        res.status(500).json({ erro: 'Não foi possível consultar os horários disponíveis.' });
    }
});

function quotePostgrestValue(value) {
    return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

api.get('/detalhe_agendamento', async (req, res) => {
    const searchTerm = String(
        req.query.busca || req.query.Nome || req.query.nome || req.query.email || req.query.Email || ''
    ).trim();
    if (!searchTerm) return res.status(400).json({ erro: 'Informe o nome ou e-mail do cliente.' });

    const clientFilters = new URLSearchParams({
        select: 'idclientes',
        or: `(cliente_nome.ilike.${quotePostgrestValue(`*${searchTerm}*`)},email.eq.${quotePostgrestValue(searchTerm)})`
    });

    try {
        const clients = await supabaseRequest(`tbl_clientes?${clientFilters.toString()}`);
        if (!clients.length) return res.json([]);

        const ids = clients.map((client) => client.idclientes).filter(Number.isSafeInteger);
        if (!ids.length) return res.json([]);
        const reservationFilters = new URLSearchParams({
            select: '*',
            Cod: `in.(${ids.join(',')})`
        });
        const reservations = await supabaseRequest(`detalhe_agendamento?${reservationFilters.toString()}`);
        res.json(reservations);
    } catch (error) {
        console.error('Erro ao consultar reservas:', error);
        res.status(500).json({ erro: 'Não foi possível consultar as reservas.' });
    }
});

api.post('/tbl_clientes', async (req, res) => {
    const {
        cliente_nome,
        telefone,
        email,
        endereco,
        cpf,
        cidade,
        cep,
        id_servico,
        data_agenda
    } = req.body || {};
    const canonicalCity = allowedCities.get(normalize(cidade));
    const serviceId = Number(id_servico);
    const appointmentDate = String(data_agenda || '').trim().replace('T', ' ');
    const validDateTime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(appointmentDate);
    const requiredFields = [cliente_nome, telefone, email, endereco, cpf, cep];

    if (
        requiredFields.some((value) => !String(value || '').trim()) ||
        !canonicalCity || !Number.isSafeInteger(serviceId) || serviceId <= 0 ||
        !validDateTime
    ) {
        return res.status(400).json({
            status: 'erro',
            erro: 'Preencha os dados corretamente e informe uma cidade atendida.'
        });
    }

    const normalizedDate = appointmentDate.length === 16 ? `${appointmentDate}:00` : appointmentDate;
    try {
        const result = await supabaseRequest('rpc/criar_agendamento', {
            method: 'POST',
            body: {
                p_cliente_nome: String(cliente_nome).trim(),
                p_telefone: String(telefone).trim(),
                p_email: String(email).trim(),
                p_endereco: String(endereco).trim(),
                p_cpf: String(cpf).trim(),
                p_cidade: canonicalCity,
                p_cep: String(cep).trim(),
                p_id_servico: serviceId,
                p_data_agenda: normalizedDate
            }
        });
        res.status(201).json(result);
    } catch (error) {
        console.error('Erro ao criar agendamento no Supabase:', error);
        if (error.code === '23P01') {
            return res.status(409).json({
                status: 'erro',
                erro: 'Este horário acabou de ser reservado. Escolha outro horário.'
            });
        }
        if (error.code === 'P0002') {
            return res.status(400).json({ status: 'erro', erro: 'O serviço selecionado não está disponível.' });
        }
        if (error.code === 'PGRST202') {
            return res.status(503).json({
                status: 'erro',
                erro: 'A função de agendamento não foi encontrada no Supabase. Execute supabase/setup.sql no SQL Editor.'
            });
        }
        res.status(500).json({ status: 'erro', erro: 'Não foi possível concluir o agendamento.' });
    }
});

app.use('/api', api);
app.use('/', api);

const port = Number(process.env.PORT) || 3000;
if (process.env.NODE_ENV !== 'production') {
    app.listen(port, () => {
        console.log(`Servidor rodando na porta ${port}`);
    });
}

module.exports = app;
