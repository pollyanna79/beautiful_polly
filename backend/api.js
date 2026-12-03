// Importa o Express para criar o servidor e o roteador da API
const express = require('express');

// Importa o CORS para permitir requisições vindas do front-end
const cors = require('cors');

// Importa o módulo path para resolver caminhos de arquivos com segurança
const path = require('path');

// Carrega variáveis do arquivo .env (tenta na raiz e na pasta atual)
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
require('dotenv').config();

// Cria a aplicação principal do Express e o roteador das rotas da API
const aplicativo = express();
const rotasApi = express.Router();

// Schema PostgreSQL onde ficam as tabelas e views do projeto
const esquemaBanco = process.env.ESQUEMA_BANCO || 'mydb';

// Remove barras finais e "/rest/v1" duplicado da URL base do Supabase
const urlBaseSupabase = String(process.env.URL_SUPABASE || '')
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');

// Chave pública (Publishable key) do Supabase configurada no ambiente
const chavePublicaSupabase = process.env.CHAVE_PUBLICA_SUPABASE;

// Habilita CORS e leitura automática de JSON no corpo das requisições
aplicativo.use(cors());
aplicativo.use(express.json());

/**
 * Erro customizado para representar falhas retornadas pela Data API do Supabase.
 */
class ErroSupabase extends Error {
    constructor(codigo, mensagem) {
        super(mensagem);
        this.name = 'ErroSupabase';
        this.code = codigo;
    }
}

/**
 * Monta os cabeçalhos HTTP necessários para acessar tabelas, views ou funções RPC no Supabase.
 * @param {string} metodoHttp - Método HTTP (GET, POST, etc.)
 * @param {boolean} temCorpo - Indica se a requisição envia corpo JSON
 * @param {Object} opcoes - Configura paginação e contagem exata quando informadas
 * @returns {Object} Cabeçalhos HTTP configurados
 */
function montarCabecalhosSupabase(metodoHttp, temCorpo, opcoes = {}) {
    const cabecalhos = {
        apikey: chavePublicaSupabase,
        Authorization: `Bearer ${chavePublicaSupabase}`,
        'Accept-Profile': esquemaBanco
    };

    // Define o schema de escrita quando o método altera ou insere dados
    if (metodoHttp !== 'GET') {
        cabecalhos['Content-Profile'] = esquemaBanco;
    }

    // Define o tipo de conteúdo JSON quando há payload
    if (temCorpo) {
        cabecalhos['Content-Type'] = 'application/json';
    }

    if (opcoes.range) {
        cabecalhos.Range = `${opcoes.range.inicio}-${opcoes.range.fim}`;
        cabecalhos.Prefer = 'count=exact';
    }

    return cabecalhos;
}

/**
 * Envia uma requisição para o endpoint REST (/rest/v1) do Supabase e trata a resposta.
 * @param {string} recurso - Caminho do recurso (ex.: "servicos?select=*" ou "rpc/criar_agendamento")
 * @param {Object} opcoes - Opções de requisição (method e body)
 * @returns {Promise<any>} Dados decodificados da resposta do Supabase
 */
async function requisitarSupabase(recurso, opcoes = {}) {
    const metodoHttp = opcoes.method || 'GET';
    const temCorpo = opcoes.body !== undefined;
    const recursoLimpo = String(recurso).replace(/^\/+/, '');
    const cabecalhos = montarCabecalhosSupabase(metodoHttp, temCorpo, opcoes);

    const resposta = await fetch(`${urlBaseSupabase}/rest/v1/${recursoLimpo}`, {
        method: metodoHttp,
        headers: cabecalhos,
        body: temCorpo ? JSON.stringify(opcoes.body) : undefined
    });

    const textoResposta = await resposta.text();
    let dados;

    try {
        dados = textoResposta ? JSON.parse(textoResposta) : null;
    } catch {
        dados = textoResposta;
    }

    if (!resposta.ok) {
        throw new ErroSupabase(
            dados && dados.code,
            dados && dados.message ? dados.message : 'A Data API do Supabase retornou um erro.'
        );
    }

    if (opcoes.incluirFaixa) {
        return {
            dados,
            faixa: resposta.headers.get('content-range')
        };
    }

    return dados;
}

/**
 * Remove acentos, converte para minúsculas e remove espaços extras de um texto.
 * @param {string} texto - Valor a ser normalizado
 * @returns {string} Texto normalizado
 */
function normalizarTexto(texto) {
    return String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

/**
 * Escapa valores literais para uso seguro em filtros de consulta do PostgREST.
 * @param {string} valor - Valor a ser entreaspado e escapado
 * @returns {string} Valor formatado entre aspas duplas
 */
function formatarValorPostgrest(valor) {
    return `"${String(valor).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// Mapa de cidades atendidas normalizadas para o nome oficial aceito
const cidadesAtendidas = new Map([
    ['maua', 'Mauá'],
    ['santo andre', 'Santo André'],
    ['sao caetano', 'São Caetano do Sul'],
    ['sao caetano do sul', 'São Caetano do Sul'],
    ['ribeirao pires', 'Ribeirão Pires'],
    ['capuava', 'Capuava']
]);

/**
 * Valida se a URL e a chave pública do Supabase estão presentes antes de atender rotas da API.
 */
function verificarConfiguracaoSupabase(requisicao, resposta, proximo) {
    if (urlBaseSupabase && chavePublicaSupabase) {
        return proximo();
    }

    return resposta.status(503).json({
        erro: 'Configure URL_SUPABASE e CHAVE_PUBLICA_SUPABASE no ambiente da API.'
    });
}

/**
 * Verifica a saúde da API e testa uma consulta simples na tabela de serviços.
 */
async function verificarSaude(requisicao, resposta) {
    try {
        await requisitarSupabase('servicos?select=id_servico&limit=1');
        resposta.json({ ok: true, banco: esquemaBanco, api: 'supabase' });
    } catch (erro) {
        console.error('Falha no teste de conexão com o Supabase:', erro);
        resposta.status(500).json({
            ok: false,
            erro: 'Não foi possível conectar à Data API do Supabase.'
        });
    }
}

/**
 * Retorna a lista de serviços cadastrados ordenada por nome.
 */
async function listarServicos(requisicao, resposta) {
    try {
        const servicos = await requisitarSupabase(
            'servicos?select=id_servico,nome_servico,preco,duracao_estimada,id_funcionario&order=nome_servico.asc'
        );
        resposta.json(servicos);
    } catch (erro) {
        console.error('Erro ao carregar serviços do Supabase:', erro);
        resposta.status(500).json({ erro: 'Não foi possível carregar o catálogo de serviços.' });
    }
}

/**
 * Consulta os agendamentos de um serviço em uma data (AAAA-MM-DD) e retorna hora e duração.
 */
async function consultarHorariosOcupados(requisicao, resposta) {
    const idServico = Number(requisicao.query.id_servico);
    const dataStr = String(requisicao.query.data || '');
    const partesData = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataStr);

    const dataValida =
        partesData &&
        new Date(Date.UTC(Number(partesData[1]), Number(partesData[2]) - 1, Number(partesData[3])))
            .toISOString()
            .slice(0, 10) === dataStr;

    if (!Number.isSafeInteger(idServico) || idServico <= 0 || !dataValida) {
        return resposta.status(400).json({ erro: 'Informe um serviço e uma data válidos.' });
    }

    const proximoDia = new Date(`${dataStr}T00:00:00Z`);
    proximoDia.setUTCDate(proximoDia.getUTCDate() + 1);
    const proximoDiaStr = proximoDia.toISOString().slice(0, 10);

    const filtros = new URLSearchParams({
        select: 'data_agenda,servicos!inner(duracao_estimada)',
        id_servico: `eq.${idServico}`,
        and: `(data_agenda.gte.${dataStr}T00:00:00,data_agenda.lt.${proximoDiaStr}T00:00:00)`
    });

    try {
        const reservas = await requisitarSupabase(`agenda_cliente?${filtros.toString()}`);
        const horarios = reservas.map((reserva) => {
            const correspondenciaHora = /[T ](\d{2}:\d{2})/.exec(reserva.data_agenda);
            const duracaoTexto = reserva.servicos && reserva.servicos.duracao_estimada;
            const [horas = 0, minutos = 0, segundos = 0] = String(duracaoTexto || '')
                .split(':')
                .map(Number);

            return {
                hora: correspondenciaHora ? correspondenciaHora[1] : '',
                duracao_segundos: horas * 3600 + minutos * 60 + segundos
            };
        });

        resposta.json(horarios);
    } catch (erro) {
        console.error('Erro ao consultar horários reservados:', erro);
        resposta.status(500).json({ erro: 'Não foi possível consultar os horários disponíveis.' });
    }
}

/**
 * Busca reservas na view detalhe_agendamento a partir do nome ou e-mail do cliente.
 */
async function buscarDetalhesAgendamento(requisicao, resposta) {
    const termoBusca = String(
        requisicao.query.busca ||
            requisicao.query.Nome ||
            requisicao.query.nome ||
            requisicao.query.email ||
            requisicao.query.Email ||
            ''
    ).trim();

    if (!termoBusca) {
        return resposta.status(400).json({ erro: 'Informe o nome ou e-mail do cliente.' });
    }

    const filtrosCliente = new URLSearchParams({
        select: 'idclientes,cliente_nome,email',
        or: `(cliente_nome.ilike.${formatarValorPostgrest(`*${termoBusca}*`)},email.ilike.${formatarValorPostgrest(`*${termoBusca}*`)})`
    });

    try {
        const clientes = await requisitarSupabase(`tbl_clientes?${filtrosCliente.toString()}`);
        if (!clientes.length) {
            return resposta.json([]);
        }

        const idsClientes = Array.from(new Set(
            clientes
                .map((cliente) => Number(cliente.idclientes))
                .filter((idCliente) => Number.isSafeInteger(idCliente) && idCliente > 0)
        ));

        if (!idsClientes.length) {
            return resposta.json([]);
        }

        const clientesPorId = new Map(
            clientes.map((cliente) => [Number(cliente.idclientes), cliente])
        );
        const filtrosReserva = new URLSearchParams({
            select: '*',
            Cod: `in.(${idsClientes.join(',')})`
        });

        const reservas = [];
        const quantidadePorPagina = 100;
        let inicio = 0;
        let totalDeReservas = null;

        while (totalDeReservas === null || inicio < totalDeReservas) {
            const pagina = await requisitarSupabase(
                `detalhe_agendamento?${filtrosReserva.toString()}&order=Data.asc`,
                {
                    range: { inicio, fim: inicio + quantidadePorPagina - 1 },
                    incluirFaixa: true
                }
            );
            if (!Array.isArray(pagina.dados)) {
                throw new Error('A consulta de reservas retornou um formato inválido.');
            }
            reservas.push(...pagina.dados.map((reserva) => {
                const cliente = clientesPorId.get(Number(reserva.Cod));
                return {
                    ...reserva,
                    Nome: reserva.Nome || (cliente && cliente.cliente_nome),
                    Email: reserva.Email || (cliente && cliente.email)
                };
            }));

            const faixa = /^(\d+)-(\d+)\/(\d+|\*)$/.exec(pagina.faixa || '');
            if (!pagina.dados.length) break;

            if (faixa && faixa[3] !== '*') {
                totalDeReservas = Number(faixa[3]);
                const proximoInicio = Number(faixa[2]) + 1;
                if (proximoInicio <= inicio) {
                    throw new Error('A paginação das reservas não avançou corretamente.');
                }
                inicio = proximoInicio;
            } else {
                if (pagina.dados.length < quantidadePorPagina) break;
                inicio += pagina.dados.length;
            }
        }

        resposta.json(reservas);
    } catch (erro) {
        console.error('Erro ao consultar reservas:', erro);
        resposta.status(500).json({ erro: 'Não foi possível consultar as reservas.' });
    }
}

/**
 * Valida os dados do cliente e do agendamento e executa a função RPC criar_agendamento no Supabase.
 */
async function registrarClienteEAgendamento(requisicao, resposta) {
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
    } = requisicao.body || {};

    const cidadeOficial = cidadesAtendidas.get(normalizarTexto(cidade));
    const idServico = Number(id_servico);
    const dataAgendamentoTexto = String(data_agenda || '').trim().replace('T', ' ');
    const dataHoraValida = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(dataAgendamentoTexto);
    const camposObrigatorios = [cliente_nome, telefone, email, endereco, cpf, cep];

    if (
        camposObrigatorios.some((valor) => !String(valor || '').trim()) ||
        !cidadeOficial ||
        !Number.isSafeInteger(idServico) ||
        idServico <= 0 ||
        !dataHoraValida
    ) {
        return resposta.status(400).json({
            status: 'erro',
            erro: 'Preencha os dados corretamente e informe uma cidade atendida.'
        });
    }

    const dataAgendamentoFormatada =
        dataAgendamentoTexto.length === 16 ? `${dataAgendamentoTexto}:00` : dataAgendamentoTexto;

    try {
        const resultado = await requisitarSupabase('rpc/criar_agendamento', {
            method: 'POST',
            body: {
                p_cliente_nome: String(cliente_nome).trim(),
                p_telefone: String(telefone).trim(),
                p_email: String(email).trim(),
                p_endereco: String(endereco).trim(),
                p_cpf: String(cpf).trim(),
                p_cidade: cidadeOficial,
                p_cep: String(cep).trim(),
                p_id_servico: idServico,
                p_data_agenda: dataAgendamentoFormatada
            }
        });

        resposta.status(201).json(resultado);
    } catch (erro) {
        console.error('Erro ao criar agendamento no Supabase:', erro);

        if (erro.code === '23P01') {
            return resposta.status(409).json({
                status: 'erro',
                erro: 'Este horário acabou de ser reservado. Escolha outro horário.'
            });
        }

        if (erro.code === 'P0002') {
            return resposta.status(400).json({
                status: 'erro',
                erro: 'O serviço selecionado não está disponível.'
            });
        }

        if (erro.code === '22023') {
            return resposta.status(400).json({
                status: 'erro',
                erro: 'Este horário está fora da disponibilidade do salão. Escolha um horário válido.'
            });
        }

        if (erro.code === 'PGRST202') {
            return resposta.status(503).json({
                status: 'erro',
                erro: 'A função de agendamento não foi encontrada. Execute supabase/setup.sql e confirme que o schema mydb está em Exposed schemas nas configurações da API do Supabase.'
            });
        }

        resposta.status(500).json({
            status: 'erro',
            erro: 'Não foi possível concluir o agendamento.'
        });
    }
}

// Registro das rotas da API
rotasApi.use(verificarConfiguracaoSupabase);
rotasApi.get('/health', verificarSaude);
rotasApi.get('/servicos', listarServicos);
rotasApi.get('/horarios', consultarHorariosOcupados);
rotasApi.get('/detalhe_agendamento', buscarDetalhesAgendamento);
rotasApi.post('/tbl_clientes', registrarClienteEAgendamento);

// Monta o roteador em /api e na raiz para compatibilidade local e Vercel
aplicativo.use('/api', rotasApi);
aplicativo.use('/', rotasApi);

// Inicia o servidor HTTP se não estiver rodando em ambiente serverless da Vercel
const porta = Number(process.env.PORT || process.env.PORTA) || 3000;
if (!process.env.VERCEL) {
    aplicativo.listen(porta, () => {
        console.log(`Servidor rodando na porta ${porta}`);
    });
}

module.exports = aplicativo;