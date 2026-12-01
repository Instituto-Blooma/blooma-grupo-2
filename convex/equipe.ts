/**
 * Site of the hospital psychology team. Every function checks, on the server, that the user is a
 * member of the patient's hospital (organization). Any member of the hospital sees all of its
 * patients; no other hospital sees them.
 *
 * - Queue: open cases, most urgent first, then who has waited longest.
 * - All patients: every patient of the hospital, newest first, with search by full name.
 * - Record: sign-up data, case, check-ins with answers and points, alerts, case history.
 * - Conversation: history (`pacientes.listarMensagens`) and sending a message signed with the
 *   professional's name and role, as set in her profile.
 */
import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { requireUserId } from './lib/auth';
import {
  buscarConfiguracao,
  CONFIGURACAO_PADRAO,
  configuracaoDoHospital,
  cortesValidator,
  regraValidator,
} from './lib/configuracaoTriagem';
import { tenantsClient } from './lib/tenantsClient';
import { ORDEM_PRIORIDADE, ORDEM_SEM_PRIORIDADE } from './lib/escala';
import {
  MAX_TEXTO_TERMO,
  mensagemDoLink,
  requireAcessoAPaciente,
  requireMembroDoHospital,
  temConsentimentoAtual,
  termoAtual,
  textoDoTermo,
  versoesDoTermo,
} from './pacientes';
import { ultimoProtocolo } from './triagem';
import { cartilhaDoHospital } from './cartilha';
import { cartilhaDeReserva, formularioTdDisponivel } from './canal';
import { protocoloCabeNoFormulario } from './lib/formularioTermometro';
import { acimaDoCorte, faixaDaNota } from './lib/protocolo';

const MAX_TEXTO_MENSAGEM = 3000;
const MAX_ALERTAS_NA_FICHA = 50;
const MAX_EVENTOS_NA_FICHA = 50;
const MAX_ALERTAS_NA_LINHA = 5;
const MAX_NOME_PERFIL = 60;
const MAX_FUNCAO_PERFIL = 40;
const MAX_CONTAGEM = 100;
const MAX_AVISOS_POR_VEZ = 200;
const MAX_PALAVRAS_MOSTRADAS = 100;
/** Settings texts go into WhatsApp messages (4096 letters with the rest of the message). */
const MAX_TEXTO_CONFIGURACAO = 1500;

// ---------------------------------------------------------------------------
// Professional profile (name and role shown to patients)
// ---------------------------------------------------------------------------

export const meuPerfil = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const perfil = await buscarPerfil(ctx, userId);
    return perfil ? { nome: perfil.nome, funcao: perfil.funcao } : null;
  },
});

export const salvarMeuPerfil = mutation({
  args: { nome: v.string(), funcao: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const nome = args.nome.trim().replace(/\s+/g, ' ');
    const funcao = args.funcao.trim().replace(/\s+/g, ' ');
    if (!nome || nome.length > MAX_NOME_PERFIL) {
      throw new ConvexError(`Escreva seu nome (até ${MAX_NOME_PERFIL} letras).`);
    }
    if (!funcao || funcao.length > MAX_FUNCAO_PERFIL) {
      throw new ConvexError(`Escreva sua função (até ${MAX_FUNCAO_PERFIL} letras).`);
    }
    const existente = await buscarPerfil(ctx, userId);
    if (existente) {
      await ctx.db.patch('perfisEquipe', existente._id, { nome, funcao, atualizadoEm: Date.now() });
    } else {
      await ctx.db.insert('perfisEquipe', { userId, nome, funcao, atualizadoEm: Date.now() });
    }
    return null;
  },
});

async function buscarPerfil(ctx: QueryCtx | MutationCtx, userId: Id<'users'>) {
  return await ctx.db
    .query('perfisEquipe')
    .withIndex('by_userId', (q) => q.eq('userId', userId))
    .unique();
}

async function nomeDoProfissional(ctx: QueryCtx | MutationCtx, userId: Id<'users'>) {
  const perfil = await buscarPerfil(ctx, userId);
  if (perfil) return `${perfil.nome} (${perfil.funcao})`;
  const usuario = await ctx.db.get('users', userId);
  return usuario?.name ?? usuario?.email ?? 'Alguém da equipe';
}

// ---------------------------------------------------------------------------
// Queue and list
// ---------------------------------------------------------------------------

const filtroFilaValidator = v.union(
  v.literal('todos'),
  v.literal('espera'),
  v.literal('formulario'),
  v.literal('risco'),
  v.literal('nao_entendeu')
);

/**
 * Open cases of the hospital: urgent first, then high, moderate, low; within each, oldest first.
 * "espera": the same open cases by waiting time only (who waits longest first).
 * "formulario": patients who did not finish the Distress Thermometer form in 24 h (oldest first;
 * no case is opened for them). "risco": real-risk alert. "nao_entendeu": the bot did not understand.
 */
export const fila = query({
  args: {
    organizationId: v.string(),
    filtro: v.optional(filtroFilaValidator),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    await requireMembroDoHospital(ctx, args.organizationId);
    const consulta = ctx.db.query('pacientes');
    const filtro = args.filtro ?? 'todos';
    const pagina = await (
      filtro === 'risco'
        ? consulta.withIndex(
            'by_organizationId_and_alertaRisco_and_ordemFila_and_naFilaDesde',
            (q) =>
              q
                .eq('organizationId', args.organizationId)

                .eq('alertaRisco', true)
          )
        : filtro === 'nao_entendeu'
          ? consulta.withIndex(
              'by_organizationId_and_alertaRobo_and_ordemFila_and_naFilaDesde',
              (q) =>
                q
                  .eq('organizationId', args.organizationId)

                  .eq('alertaRobo', true)
            )
          : filtro === 'espera'
            ? consulta.withIndex('by_organizationId_and_naFila_and_naFilaDesde', (q) =>
                q.eq('organizationId', args.organizationId).eq('naFila', true)
              )
            : filtro === 'formulario'
              ? consulta.withIndex('by_organizationId_and_formularioPendenteDesde', (q) =>
                  q.eq('organizationId', args.organizationId).gte('formularioPendenteDesde', 0)
                )
              : consulta.withIndex(
                  'by_organizationId_and_naFila_and_ordemFila_and_naFilaDesde',
                  (q) => q.eq('organizationId', args.organizationId).eq('naFila', true)
                )
    ).paginate(args.paginationOpts);
    return {
      ...pagina,
      page: await Promise.all(pagina.page.map((paciente) => linhaDaPaciente(ctx, paciente))),
    };
  },
});

/** How many open cases have each kind of alert, and how many notices are unread (max. 100). */
export const resumoDaFila = query({
  args: { organizationId: v.string() },
  handler: async (ctx, args) => {
    await requireMembroDoHospital(ctx, args.organizationId);
    const [comRisco, naoEntendidos, avisos, semFormulario] = await Promise.all([
      ctx.db
        .query('pacientes')
        .withIndex('by_organizationId_and_alertaRisco_and_ordemFila_and_naFilaDesde', (q) =>
          q.eq('organizationId', args.organizationId).eq('alertaRisco', true)
        )
        .take(MAX_CONTAGEM + 1),
      ctx.db
        .query('pacientes')
        .withIndex('by_organizationId_and_alertaRobo_and_ordemFila_and_naFilaDesde', (q) =>
          q
            .eq('organizationId', args.organizationId)

            .eq('alertaRobo', true)
        )
        .take(MAX_CONTAGEM + 1),
      ctx.db
        .query('avisosEquipe')
        .withIndex('by_organizationId_and_visto_and_criadoEm', (q) =>
          q.eq('organizationId', args.organizationId).eq('visto', false)
        )
        .take(MAX_CONTAGEM + 1),
      ctx.db
        .query('pacientes')
        .withIndex('by_organizationId_and_formularioPendenteDesde', (q) =>
          q.eq('organizationId', args.organizationId).gte('formularioPendenteDesde', 0)
        )
        .take(MAX_CONTAGEM + 1),
    ]);
    const contar = (lista: unknown[]) => ({
      total: Math.min(lista.length, MAX_CONTAGEM),
      mais: lista.length > MAX_CONTAGEM,
    });
    return {
      risco: contar(comRisco),
      naoEntendeu: contar(naoEntendidos),
      avisosNaoVistos: contar(avisos),
      formularioSemResposta: contar(semFormulario),
    };
  },
});

// ---------------------------------------------------------------------------
// Notices (low-priority check-ins: no case is opened)
// ---------------------------------------------------------------------------

/** Unread notices (newest first); with `vistos: true`, the ones already read. */
export const avisos = query({
  args: {
    organizationId: v.string(),
    vistos: v.boolean(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    await requireMembroDoHospital(ctx, args.organizationId);
    const pagina = await ctx.db
      .query('avisosEquipe')
      .withIndex('by_organizationId_and_visto_and_criadoEm', (q) =>
        q.eq('organizationId', args.organizationId).eq('visto', args.vistos)
      )
      .order('desc')
      .paginate(args.paginationOpts);
    return {
      ...pagina,
      page: await Promise.all(
        pagina.page.map(async (aviso) => {
          const [paciente, checkin] = await Promise.all([
            aviso.pacienteId ? ctx.db.get('pacientes', aviso.pacienteId) : null,
            aviso.checkinId ? ctx.db.get('checkins', aviso.checkinId) : null,
          ]);
          return {
            _id: aviso._id,
            tipo: aviso.tipo,
            criadoEm: aviso.criadoEm,
            pacienteId: paciente ? paciente._id : null,
            nomeCompleto: paciente?.nomeCompleto ?? null,
            apelido: paciente?.apelido ?? null,
            telefone: paciente?.telefone ?? '',
            concluidoEm: checkin?.concluidoEm ?? aviso.criadoEm,
            pontuacao: checkin?.pontuacao ?? null,
            pontuacaoMaxima: checkin?.pontuacaoMaxima ?? null,
            notas: checkin?.resultados ?? null,
            vistoPor: aviso.vistoPor ? await nomeDoProfissional(ctx, aviso.vistoPor) : null,
            vistoEm: aviso.vistoEm ?? null,
          };
        })
      ),
    };
  },
});

export const marcarAvisoComoVisto = mutation({
  args: { avisoId: v.id('avisosEquipe') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const aviso = await ctx.db.get('avisosEquipe', args.avisoId);
    if (!aviso) throw new ConvexError('Aviso não encontrado.');
    const userId = await requireMembroDoHospital(ctx, aviso.organizationId);
    if (!aviso.visto) {
      await ctx.db.patch('avisosEquipe', aviso._id, {
        visto: true,
        vistoPor: userId,
        vistoEm: Date.now(),
      });
    }
    return null;
  },
});

export const marcarTodosOsAvisosComoVistos = mutation({
  args: { organizationId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireMembroDoHospital(ctx, args.organizationId);
    const naoVistos = await ctx.db
      .query('avisosEquipe')
      .withIndex('by_organizationId_and_visto_and_criadoEm', (q) =>
        q.eq('organizationId', args.organizationId).eq('visto', false)
      )
      .take(MAX_AVISOS_POR_VEZ);
    const agora = Date.now();
    for (const aviso of naoVistos) {
      await ctx.db.patch('avisosEquipe', aviso._id, {
        visto: true,
        vistoPor: userId,
        vistoEm: agora,
      });
    }
    return null;
  },
});

/** Every patient of the hospital, newest first, or those whose full name matches `busca`. */
export const todasAsPacientes = query({
  args: {
    organizationId: v.string(),
    busca: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    await requireMembroDoHospital(ctx, args.organizationId);
    const busca = args.busca?.trim();
    const pagina = busca
      ? await ctx.db
          .query('pacientes')
          .withSearchIndex('search_nomeCompleto', (q) =>
            q.search('nomeCompleto', busca).eq('organizationId', args.organizationId)
          )
          .paginate(args.paginationOpts)
      : await ctx.db
          .query('pacientes')
          .withIndex('by_organizationId', (q) => q.eq('organizationId', args.organizationId))
          .order('desc')
          .paginate(args.paginationOpts);
    return {
      ...pagina,
      page: await Promise.all(pagina.page.map((paciente) => linhaDaPaciente(ctx, paciente))),
    };
  },
});

async function linhaDaPaciente(ctx: QueryCtx, paciente: Doc<'pacientes'>) {
  const alertasDoCaso =
    paciente.naFila && paciente.naFilaDesde !== undefined
      ? await ctx.db
          .query('alertasPaciente')
          .withIndex('by_pacienteId_and_criadoEm', (q) =>
            q.eq('pacienteId', paciente._id).gte('criadoEm', paciente.naFilaDesde ?? 0)
          )
          .order('desc')
          .take(MAX_ALERTAS_NA_LINHA)
      : [];
  return {
    _id: paciente._id,
    nomeCompleto: paciente.nomeCompleto ?? null,
    apelido: paciente.apelido ?? null,
    telefone: paciente.telefone,
    criadaEm: paciente.criadaEm,
    aceitouTermo: await temConsentimentoAtual(ctx, paciente),
    cadastroCompleto: paciente.cadastroConcluidoEm !== undefined,
    prioridade: paciente.prioridade ?? null,
    ultimaPrioridade: paciente.ultimaPrioridade ?? null,
    alertaRisco: paciente.naFila === true && paciente.alertaRisco === true,
    alertaRobo: paciente.naFila === true && paciente.alertaRobo === true,
    ultimaPontuacao: paciente.ultimaPontuacao ?? null,
    ultimasNotas: paciente.ultimasNotas ?? null,
    ultimoCheckinEm: paciente.ultimoCheckinEm ?? null,
    checkinEmAndamento: paciente.checkinAtualId !== undefined,
    naFila: paciente.naFila === true,
    naFilaDesde: paciente.naFilaDesde ?? null,
    formularioPendenteDesde: paciente.formularioPendenteDesde ?? null,
    situacaoCaso: paciente.situacaoCaso ?? null,
    responsavel: paciente.responsavelId
      ? await nomeDoProfissional(ctx, paciente.responsavelId)
      : null,
    alertas: [...new Set(alertasDoCaso.map((alerta) => alerta.tipo))],
    exclusaoPedida: paciente.exclusaoPedidaEm !== undefined,
  };
}

// ---------------------------------------------------------------------------
// Patient record
// ---------------------------------------------------------------------------

export const ficha = query({
  args: { pacienteId: v.id('pacientes') },
  handler: async (ctx, args) => {
    const { paciente, userId } = await requireAcessoAPaciente(ctx, args.pacienteId);
    const [alertas, alertasDeCrise, eventos, protocolo] = await Promise.all([
      ctx.db
        .query('alertasPaciente')
        .withIndex('by_pacienteId_and_criadoEm', (q) => q.eq('pacienteId', paciente._id))
        .order('desc')
        .take(MAX_ALERTAS_NA_FICHA),
      ctx.db
        .query('alertasCrise')
        .withIndex('by_telefone', (q) => q.eq('telefone', paciente.telefone))
        .take(MAX_ALERTAS_NA_FICHA),
      ctx.db
        .query('eventosCaso')
        .withIndex('by_pacienteId_and_em', (q) => q.eq('pacienteId', paciente._id))
        .order('desc')
        .take(MAX_EVENTOS_NA_FICHA),
      ultimoProtocolo(ctx),
    ]);
    const perfil = await buscarPerfil(ctx, userId);
    return {
      linha: await linhaDaPaciente(ctx, paciente),
      prontuario: paciente.prontuario ?? null,
      etapaCadastro: paciente.etapaCadastro ?? null,
      consentimentoEm: paciente.consentimento?.aceitoEm ?? null,
      souResponsavel: paciente.responsavelId === userId,
      tenhoPerfil: perfil !== null,
      escalaAtual: protocolo
        ? { nome: protocolo.nome, exemplo: protocolo.textoOficialPendente }
        : null,
      alertas: alertas.map((alerta) => ({
        _id: alerta._id,
        tipo: alerta.tipo,
        criadoEm: alerta.criadoEm,
      })),
      // Hospital-wide crisis alerts (risk words), also those from before consent.
      alertasDeCrise: alertasDeCrise.map((alerta) => alerta.criadoEm).toSorted((a, b) => b - a),
      eventos: await Promise.all(
        eventos.map(async (evento) => ({
          _id: evento._id,
          tipo: evento.tipo,
          em: evento.em,
          quem: await nomeDoProfissional(ctx, evento.usuarioId),
        }))
      ),
    };
  },
});

/** Check-ins of one patient, newest first, with every answer and its points. */
export const listarCheckins = query({
  args: { pacienteId: v.id('pacientes'), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const { paciente } = await requireAcessoAPaciente(ctx, args.pacienteId);
    const pagina = await ctx.db
      .query('checkins')
      .withIndex('by_pacienteId_and_iniciadoEm', (q) => q.eq('pacienteId', args.pacienteId))
      .order('desc')
      .paginate(args.paginationOpts);
    // Cut-offs of today (the record says "acima do corte" with the current settings).
    const cortes = paciente.organizationId
      ? (await configuracaoDoHospital(ctx, paciente.organizationId)).cortes
      : null;
    return {
      ...pagina,
      page: pagina.page.map((checkin) => ({
        _id: checkin._id,
        // Entry triage (protocol) or an OLD example-scale check-in.
        escalaNome: checkin.protocoloNome ?? checkin.escalaNome ?? 'Triagem',
        escalaExemplo: checkin.escalaExemplo ?? false,
        textoOficialPendente: checkin.textoOficialPendente ?? false,
        resultados: checkin.resultados ?? null,
        acimaDoCorte:
          checkin.resultados && cortes ? acimaDoCorte(checkin.resultados, cortes) : null,
        faixas: {
          gad7:
            checkin.resultados?.gad7 !== undefined
              ? faixaDaNota('gad7', checkin.resultados.gad7)
              : null,
          phq9:
            checkin.resultados?.phq9 !== undefined
              ? faixaDaNota('phq9', checkin.resultados.phq9)
              : null,
        },
        motivo: checkin.motivo,
        situacao: checkin.situacao,
        motivoInterrupcao: checkin.motivoInterrupcao ?? null,
        respostas: checkin.respostas,
        pontuacao: checkin.pontuacao,
        pontuacaoMaxima: checkin.pontuacaoMaxima ?? null,
        teveRisco: checkin.teveRisco,
        prioridade: checkin.prioridade ?? null,
        iniciadoEm: checkin.iniciadoEm,
        concluidoEm: checkin.concluidoEm ?? null,
      })),
    };
  },
});

/** The team fixes the sign-up data. Empty fields are cleared. */
export const editarCadastro = mutation({
  args: {
    pacienteId: v.id('pacientes'),
    nomeCompleto: v.string(),
    apelido: v.string(),
    prontuario: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { paciente } = await requireAcessoAPaciente(ctx, args.pacienteId);
    const limpar = (texto: string, maximo: number) =>
      texto.trim().replace(/\s+/g, ' ').slice(0, maximo) || undefined;
    await ctx.db.patch('pacientes', paciente._id, {
      nomeCompleto: limpar(args.nomeCompleto, 120),
      apelido: limpar(args.apelido, 40),
      prontuario: limpar(args.prontuario, 30),
    });
    return null;
  },
});

// ---------------------------------------------------------------------------
// Case: take over and close
// ---------------------------------------------------------------------------

/** "Assumir caso": I am now responsible. Also works on a closed case (it opens again). */
export const assumirCaso = mutation({
  args: { pacienteId: v.id('pacientes') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { paciente, userId } = await requireAcessoAPaciente(ctx, args.pacienteId);
    if (paciente.naFila && paciente.responsavelId === userId) return null;
    const aberto = paciente.naFila === true;
    // A new case (e.g. from a low-priority notice) starts with the last check-in's priority.
    const prioridade = aberto ? paciente.prioridade : paciente.ultimaPrioridade;
    await ctx.db.patch('pacientes', paciente._id, {
      naFila: true,
      situacaoCaso: 'em_atendimento',
      responsavelId: userId,
      prioridade,
      naFilaDesde: aberto ? (paciente.naFilaDesde ?? Date.now()) : Date.now(),
      ordemFila: aberto
        ? (paciente.ordemFila ?? ORDEM_SEM_PRIORIDADE)
        : prioridade
          ? ORDEM_PRIORIDADE[prioridade]
          : ORDEM_SEM_PRIORIDADE,
      alertaRisco: aberto ? paciente.alertaRisco === true : false,
      alertaRobo: aberto ? paciente.alertaRobo === true : false,
    });
    await registrarEvento(ctx, paciente, userId, 'assumiu');
    return null;
  },
});

/** "Concluir caso": leaves the queue. A new check-in or alert opens a new case. */
export const concluirCaso = mutation({
  args: { pacienteId: v.id('pacientes') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { paciente, userId } = await requireAcessoAPaciente(ctx, args.pacienteId);
    if (!paciente.naFila) {
      throw new ConvexError('Este caso já está concluído.');
    }
    await ctx.db.patch('pacientes', paciente._id, {
      naFila: false,
      situacaoCaso: 'concluido',
      alertaRisco: false,
      alertaRobo: false,
    });
    await registrarEvento(ctx, paciente, userId, 'concluiu');
    return null;
  },
});

async function registrarEvento(
  ctx: MutationCtx,
  paciente: Doc<'pacientes'> & { organizationId: string },
  usuarioId: Id<'users'>,
  tipo: Doc<'eventosCaso'>['tipo']
) {
  await ctx.db.insert('eventosCaso', {
    pacienteId: paciente._id,
    organizationId: paciente.organizationId,
    usuarioId,
    tipo,
    em: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------

/** Sends a message to the patient's WhatsApp, starting with "*Ana (psicóloga):*". */
export const enviarMensagem = mutation({
  args: { pacienteId: v.id('pacientes'), texto: v.string() },
  returns: v.object({
    situacao: v.union(v.literal('enviada'), v.literal('aguardando_paciente')),
  }),
  handler: async (ctx, args) => {
    const { paciente, userId } = await requireAcessoAPaciente(ctx, args.pacienteId);
    const texto = args.texto.trim();
    if (!texto) {
      throw new ConvexError('Escreva a mensagem.');
    }
    if (texto.length > MAX_TEXTO_MENSAGEM) {
      throw new ConvexError(`A mensagem pode ter até ${MAX_TEXTO_MENSAGEM} letras.`);
    }
    if (!(await temConsentimentoAtual(ctx, paciente))) {
      throw new ConvexError('Ela ainda não aceitou o termo: não é possível mandar mensagens.');
    }
    if (paciente.exclusaoPedidaEm) {
      throw new ConvexError('Ela pediu para apagar os dados: não é possível mandar mensagens.');
    }
    const perfil = await buscarPerfil(ctx, userId);
    if (!perfil) {
      throw new ConvexError('Preencha seu nome e sua função em "Meu perfil" antes de escrever.');
    }
    const resultado: { situacao: 'enviada' | 'aguardando_paciente' } = await ctx.runMutation(
      internal.canal.enviarTexto,
      {
        telefone: paciente.telefone,
        texto,
        remetente: {
          tipo: 'profissional',
          nome: perfil.nome,
          funcao: perfil.funcao,
          usuarioId: userId,
        },
      }
    );
    return resultado;
  },
});

// ---------------------------------------------------------------------------
// Settings page (read-only data the team should know about)
// ---------------------------------------------------------------------------

/**
 * Settings page: WhatsApp code, entry triage protocol, hospital triage settings (editable by
 * the team managers), consent term and number of risk words.
 */
export const configuracoes = query({
  args: { organizationId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireMembroDoHospital(ctx, args.organizationId);
    const [hospital, protocolo, termo, palavras, configuracao, podeEditar, cartilha] =
      await Promise.all([
        ctx.db
          .query('hospitais')
          .withIndex('by_organizationId', (q) => q.eq('organizationId', args.organizationId))
          .unique(),
        ultimoProtocolo(ctx),
        termoAtual(ctx, args.organizationId),
        ctx.db.query('palavrasDeRisco').take(MAX_PALAVRAS_MOSTRADAS + 1),
        configuracaoDoHospital(ctx, args.organizationId),
        podeGerenciarHospital(ctx, userId, args.organizationId),
        cartilhaDoHospital(ctx, args.organizationId),
      ]);
    const contar = (escala: 'dt' | 'gad7' | 'phq9') =>
      protocolo?.etapas.filter((etapa) => etapa.escala === escala).length ?? 0;
    return {
      codigoWhatsApp: hospital?.codigo ?? null,
      mensagemDoLink: hospital ? mensagemDoLink(hospital.codigo) : null,
      protocolo: protocolo
        ? {
            nome: protocolo.nome,
            versao: protocolo.versao,
            textoOficialPendente: protocolo.textoOficialPendente,
            publicadoEm: protocolo.publicadoEm,
            etapasDt: contar('dt'),
            perguntasGad7: contar('gad7'),
            perguntasPhq9: contar('phq9'),
            cabeNoFormularioTd: protocoloCabeNoFormulario(protocolo),
          }
        : null,
      /** The thermometer form exists at Meta (WHATSAPP_FLOW_TD_ID), or the channel is simulated. */
      formularioTdDisponivel: formularioTdDisponivel(),
      configuracao,
      padroes: CONFIGURACAO_PADRAO,
      podeEditar,
      termo: termo
        ? {
            versao: termo.versao,
            publicadoEm: termo.publicadoEm,
            texto: termo.texto,
            referenciaTermoCompleto: termo.referenciaTermoCompleto ?? '',
            /** false = still the old global term, until the hospital publishes its own. */
            doHospital: termo.organizationId === args.organizationId,
          }
        : null,
      cartilha: cartilha
        ? {
            nomeArquivo: cartilha.nomeArquivo,
            tamanho: cartilha.tamanho,
            publicadaEm: cartilha.publicadaEm,
          }
        : null,
      /** CANAL_CARTILHA_URL is set: used while no PDF was uploaded. */
      temCartilhaDeReserva: cartilhaDeReserva('Cartilha') !== null,
      palavrasDeRisco: {
        total: Math.min(palavras.length, MAX_PALAVRAS_MOSTRADAS),
        mais: palavras.length > MAX_PALAVRAS_MOSTRADAS,
      },
    };
  },
});

export async function podeGerenciarHospital(
  ctx: QueryCtx | MutationCtx,
  userId: Id<'users'>,
  organizationId: string
) {
  return await tenantsClient.can(ctx, userId, 'settings:manage', organizationId);
}

/**
 * Publishes a new version of the hospital's consent term (only "Responsável pela equipe").
 * Every patient of the hospital is asked to accept it again before anything else is stored.
 */
export const publicarTermoDoHospital = mutation({
  args: {
    organizationId: v.string(),
    versao: v.string(),
    texto: v.string(),
    referenciaTermoCompleto: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireMembroDoHospital(ctx, args.organizationId);
    if (!(await podeGerenciarHospital(ctx, userId, args.organizationId))) {
      throw new ConvexError('Só a pessoa responsável pela equipe pode publicar o termo.');
    }
    const versao = args.versao.trim();
    const texto = args.texto.trim();
    const referencia = args.referenciaTermoCompleto.trim();
    if (!versao || versao.length > 30) {
      throw new ConvexError('Dê um nome curto para a versão, por exemplo 2 ou 2026-12.');
    }
    if (!texto) {
      throw new ConvexError('Escreva o texto do termo.');
    }
    const termo = { texto, referenciaTermoCompleto: referencia || undefined };
    if (textoDoTermo(termo).length > MAX_TEXTO_TERMO) {
      throw new ConvexError(
        `O texto do termo com a referência passa de ${MAX_TEXTO_TERMO} letras (limite do WhatsApp). Resuma e deixe o restante no termo completo.`
      );
    }
    if ((await versoesDoTermo(ctx, args.organizationId)).has(versao)) {
      throw new ConvexError(`A versão "${versao}" já existe. Use outro nome de versão.`);
    }
    await ctx.db.insert('termosConsentimento', {
      organizationId: args.organizationId,
      versao,
      ...termo,
      publicadoEm: Date.now(),
      publicadoPor: userId,
    });
    return null;
  },
});

/** Saves the hospital triage settings (only "Responsável pela equipe"). */
export const salvarConfiguracoes = mutation({
  args: {
    organizationId: v.string(),
    boasVindas: v.optional(v.string()),
    mensagemFinal: v.optional(v.string()),
    explicacaoListaProblemas: v.optional(v.string()),
    mensagemLivre: v.optional(v.string()),
    mensagemRoboNaoEntendeu: v.optional(v.string()),
    cortes: v.optional(cortesValidator),
    regra: v.optional(regraValidator),
    gadPhqSomenteAcimaDoCorteDT: v.optional(v.boolean()),
    checkinSemanalAtivo: v.optional(v.boolean()),
    tdPorFormulario: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireMembroDoHospital(ctx, args.organizationId);
    if (!(await podeGerenciarHospital(ctx, userId, args.organizationId))) {
      throw new ConvexError('Só a pessoa responsável pela equipe pode mudar as configurações.');
    }
    const mudancas: Partial<Doc<'configuracoesHospital'>> = {};
    const textos = [
      ['boasVindas', 'A mensagem de boas-vindas'],
      ['mensagemFinal', 'A mensagem final da triagem'],
      ['mensagemRoboNaoEntendeu', 'A mensagem para quando o robô não entende'],
    ] as const;
    for (const [campo, nome] of textos) {
      const valor = args[campo];
      if (valor === undefined) continue;
      const texto = valor.trim();
      if (!texto || texto.length > MAX_TEXTO_CONFIGURACAO) {
        throw new ConvexError(`${nome} precisa ter de 1 a ${MAX_TEXTO_CONFIGURACAO} letras.`);
      }
      mudancas[campo] = texto;
    }
    if (args.explicacaoListaProblemas !== undefined) {
      const texto = args.explicacaoListaProblemas.trim();
      if (!texto || texto.length > MAX_TEXTO_CONFIGURACAO) {
        throw new ConvexError(
          `O texto de explicação precisa ter de 1 a ${MAX_TEXTO_CONFIGURACAO} letras.`
        );
      }
      mudancas.explicacaoListaProblemas = texto;
    }
    if (args.mensagemLivre !== undefined) {
      const texto = args.mensagemLivre.trim();
      if (!texto || texto.length > MAX_TEXTO_CONFIGURACAO) {
        throw new ConvexError(
          `A mensagem livre precisa ter de 1 a ${MAX_TEXTO_CONFIGURACAO} letras.`
        );
      }
      mudancas.mensagemLivre = texto;
    }
    if (args.cortes) {
      const { dt, gad7, phq9 } = args.cortes;
      const dentro = (nota: number, maximo: number) =>
        Number.isInteger(nota) && nota >= 0 && nota <= maximo;
      if (!dentro(dt, 10) || !dentro(gad7, 21) || !dentro(phq9, 27)) {
        throw new ConvexError(
          'Notas de corte inválidas: DT de 0 a 10, GAD-7 de 0 a 21 e PHQ-9 de 0 a 27.'
        );
      }
      mudancas.cortes = args.cortes;
    }
    if (args.regra) {
      const { altaGad7AoMenos, altaPhq9AoMenos } = args.regra;
      if (
        !Number.isInteger(altaGad7AoMenos) ||
        altaGad7AoMenos < 0 ||
        altaGad7AoMenos > 21 ||
        !Number.isInteger(altaPhq9AoMenos) ||
        altaPhq9AoMenos < 0 ||
        altaPhq9AoMenos > 27
      ) {
        throw new ConvexError('Regra inválida: GAD-7 de 0 a 21 e PHQ-9 de 0 a 27.');
      }
      mudancas.regra = args.regra;
    }
    if (args.checkinSemanalAtivo !== undefined) {
      mudancas.checkinSemanalAtivo = args.checkinSemanalAtivo;
    }
    if (args.gadPhqSomenteAcimaDoCorteDT !== undefined) {
      mudancas.gadPhqSomenteAcimaDoCorteDT = args.gadPhqSomenteAcimaDoCorteDT;
    }
    if (args.tdPorFormulario !== undefined) {
      mudancas.tdPorFormulario = args.tdPorFormulario;
    }
    const salva = await buscarConfiguracao(ctx, args.organizationId);
    if (salva) {
      await ctx.db.patch('configuracoesHospital', salva._id, {
        ...mudancas,
        atualizadoEm: Date.now(),
        atualizadoPor: userId,
      });
    } else {
      await ctx.db.insert('configuracoesHospital', {
        organizationId: args.organizationId,
        ...mudancas,
        atualizadoEm: Date.now(),
        atualizadoPor: userId,
      });
    }
    return null;
  },
});
