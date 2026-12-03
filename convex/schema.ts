import { defineSchema, defineTable } from 'convex/server';
import { authTables } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { conteudoEscalaValidator, faixasValidator, prioridadeValidator } from './lib/escala';
import { conteudoProtocoloValidator, respostaValidator } from './lib/protocolo';
import { cortesValidator, regraValidator } from './lib/configuracaoTriagem';

/** One option of a menu sent to a patient (button or list row). Used by `convex/canal.ts`. */
export const opcaoMenuValidator = v.object({
  id: v.string(),
  titulo: v.string(),
  descricao: v.optional(v.string()),
});

/** A question with options (buttons or list) — the kind the patient must answer. */
export const perguntaValidator = v.union(
  v.object({ tipo: v.literal('botoes'), texto: v.string(), opcoes: v.array(opcaoMenuValidator) }),
  v.object({
    tipo: v.literal('lista'),
    texto: v.string(),
    textoBotao: v.string(),
    opcoes: v.array(opcaoMenuValidator),
  })
);

/** One option of a form list (WhatsApp Flow radio buttons or checkboxes). */
export const itemFormularioValidator = v.object({
  id: v.string(),
  title: v.string(),
  description: v.optional(v.string()),
});

/** Provider-neutral outgoing message. `convex/canal.ts` turns it into the WhatsApp payload. */
export const mensagemSaidaValidator = v.union(
  v.object({ tipo: v.literal('texto'), texto: v.string() }),
  ...perguntaValidator.members,
  v.object({
    tipo: v.literal('midia'),
    midia: v.union(v.literal('documento'), v.literal('video')),
    url: v.string(),
    legenda: v.optional(v.string()),
    nomeArquivo: v.optional(v.string()),
  }),
  // The hospital's patient guide (PDF in Convex storage), sent by WhatsApp media ID, never a link.
  // Resolved when it is delivered, so a pending message always sends the current file.
  v.object({
    tipo: v.literal('cartilha'),
    organizationId: v.string(),
    legenda: v.string(),
    nomeArquivo: v.string(),
  }),
  // A WhatsApp Flow (form) without our own server: the answers come back to the webhook when she
  // finishes it. The Flow ID comes from the environment when it is delivered (convex/canal.ts).
  v.object({
    tipo: v.literal('formulario'),
    /** Which form: today only the Distress Thermometer. */
    formulario: v.literal('termometro'),
    texto: v.string(),
    textoBotao: v.string(),
    /** Comes back with the answers, to match them to the check-in. */
    token: v.string(),
    primeiraTela: v.string(),
    /** Texts and item lists shown on the screens (from the published protocol). */
    dados: v.record(v.string(), v.union(v.string(), v.array(itemFormularioValidator))),
  })
);

const schema = defineSchema({
  ...authTables,

  users: defineTable({
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    image: v.optional(v.string()),
    emailVerificationTime: v.optional(v.float64()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.float64()),
    isAnonymous: v.optional(v.boolean()),
    onboardingStatus: v.optional(
      v.union(v.literal('pending'), v.literal('invited'), v.literal('active'))
    ),
    invitedAt: v.optional(v.number()),
    activatedAt: v.optional(v.number()),
  })
    .index('email', ['email'])
    .index('phone', ['phone']),

  impersonationSessions: defineTable({
    adminUserId: v.id('users'),
    targetUserId: v.id('users'),
    startedAt: v.number(),
    expiresAt: v.number(),
    endedAt: v.optional(v.number()),
  }).index('by_admin', ['adminUserId']),

  todos: defineTable({
    organizationId: v.string(),
    userId: v.id('users'),
    createdBy: v.id('users'),
    title: v.string(),
    description: v.optional(v.string()),
    completed: v.boolean(),
    priority: v.union(v.literal('low'), v.literal('medium'), v.literal('high')),
    dueDate: v.optional(v.float64()),
    createdAt: v.float64(),
    updatedAt: v.float64(),
  })
    .index('by_org', ['organizationId'])
    .index('by_org_and_user', ['organizationId', 'userId'])
    .index('by_user', ['userId'])
    .index('by_user_and_completed', ['userId', 'completed'])
    .index('by_user_and_priority', ['userId', 'priority']),

  collabMarkdown: defineTable({
    organizationId: v.string(),
    documentId: v.string(),
    markdown: v.string(),
    updatedAt: v.number(),
    updatedBy: v.id('users'),
  })
    .index('by_documentId', ['documentId'])
    .index('by_org_and_document', ['organizationId', 'documentId']),

  // Messaging channel (WhatsApp today) — owned by convex/canal.ts.
  // Only the provider message ID is kept here, never the patient's text.
  canalMensagensRecebidas: defineTable({
    mensagemId: v.string(),
    telefone: v.string(),
    recebidaEm: v.number(),
  })
    .index('by_mensagemId', ['mensagemId'])
    .index('by_telefone', ['telefone']),

  canalConversas: defineTable({
    telefone: v.string(),
    ultimaMensagemPacienteEm: v.number(),
    // Question waiting for an answer (cleared once answered) and wrong answers to it so far.
    perguntaAtual: v.optional(perguntaValidator),
    tentativasErradas: v.optional(v.number()),
  }).index('by_telefone', ['telefone']),

  // Messages held back because the 24h reply window was closed; sent when the patient writes.
  canalMensagensPendentes: defineTable({
    telefone: v.string(),
    mensagem: mensagemSaidaValidator,
    criadaEm: v.number(),
  }).index('by_telefone', ['telefone']),

  // Patients and their conversation — owned by convex/pacientes.ts.
  // `organizationId` (the hospital) stays empty until the patient is linked to one.
  pacientes: defineTable({
    telefone: v.string(),
    organizationId: v.optional(v.string()),
    consentimento: v.optional(v.object({ versaoTermo: v.string(), aceitoEm: v.number() })),
    exclusaoPedidaEm: v.optional(v.number()),
    criadaEm: v.number(),
    // Only *when*, never content: kept before consent so the first conversation is not repeated.
    /** Welcome message of the first conversation was sent. */
    boasVindasEnviadasEm: v.optional(v.number()),
    /** The hospital's guide (cartilha) was sent to her once; she gets it again only by asking. */
    cartilhaEnviadaEm: v.optional(v.number()),

    // Sign-up after consent, asked by the bot (owned by convex/triagem.ts). The team can fix it.
    nomeCompleto: v.optional(v.string()),
    apelido: v.optional(v.string()),
    /** Hospital record number, for a future link to the patient's medical record. */
    prontuario: v.optional(v.string()),
    /** Which sign-up answer the bot is waiting for; empty when not in sign-up. */
    etapaCadastro: v.optional(
      v.union(v.literal('nome'), v.literal('apelido'), v.literal('prontuario'))
    ),
    cadastroConcluidoEm: v.optional(v.number()),

    // Check-in and team queue (owned by convex/triagem.ts and convex/equipe.ts).
    checkinAtualId: v.optional(v.id('checkins')),
    ultimoCheckinEm: v.optional(v.number()),
    ultimaPontuacao: v.optional(v.number()),
    prioridade: v.optional(prioridadeValidator),
    /** True while the case waits for the team or is being handled (open case). */
    naFila: v.optional(v.boolean()),
    /** Queue order: 0 urgent … 3 low, 9 no priority yet. See ORDEM_PRIORIDADE. */
    ordemFila: v.optional(v.number()),
    naFilaDesde: v.optional(v.number()),
    situacaoCaso: v.optional(
      v.union(v.literal('aguardando'), v.literal('em_atendimento'), v.literal('concluido'))
    ),
    responsavelId: v.optional(v.id('users')),
    /** Priority of the last finished check-in (also when it opened no case). */
    ultimaPrioridade: v.optional(prioridadeValidator),
    /** Scores of the last finished entry triage (GAD-7/PHQ-9 missing when not applied). */
    ultimasNotas: v.optional(
      v.object({
        dt: v.optional(v.number()),
        gad7: v.optional(v.number()),
        phq9: v.optional(v.number()),
      })
    ),
    // The two alert flags are true only while the case is open (closing the case clears them),
    // so their indexes do not need `naFila`. Index names must be 64 characters or less.
    /** Open case has a real-risk alert (risk answer or risk word): queue filter "Risco". */
    alertaRisco: v.optional(v.boolean()),
    /** Open case has the "bot did not understand her" alert: queue filter. */
    alertaRobo: v.optional(v.boolean()),
    /**
     * When the Distress Thermometer form was sent, once 24 h passed without an answer (queue filter
     * "Formulário sem resposta"). Cleared when she answers or the triage stops.
     */
    formularioPendenteDesde: v.optional(v.number()),
  })
    .index('by_telefone', ['telefone'])
    .index('by_organizationId_and_naFila_and_naFilaDesde', [
      'organizationId',
      'naFila',
      'naFilaDesde',
    ])
    .index('by_organizationId_and_formularioPendenteDesde', [
      'organizationId',
      'formularioPendenteDesde',
    ])
    .index('by_organizationId', ['organizationId'])
    .index('by_organizationId_and_exclusaoPedidaEm', ['organizationId', 'exclusaoPedidaEm'])
    .index('by_organizationId_and_naFila_and_ordemFila_and_naFilaDesde', [
      'organizationId',
      'naFila',
      'ordemFila',
      'naFilaDesde',
    ])
    .index('by_organizationId_and_alertaRisco_and_ordemFila_and_naFilaDesde', [
      'organizationId',
      'alertaRisco',
      'ordemFila',
      'naFilaDesde',
    ])
    .index('by_organizationId_and_alertaRobo_and_ordemFila_and_naFilaDesde', [
      'organizationId',
      'alertaRobo',
      'ordemFila',
      'naFilaDesde',
    ])
    .searchIndex('search_nomeCompleto', {
      searchField: 'nomeCompleto',
      filterFields: ['organizationId'],
    }),

  // How each team member appears to patients: "*Ana (psicóloga):*". Filled on first access.
  perfisEquipe: defineTable({
    userId: v.id('users'),
    nome: v.string(),
    funcao: v.string(),
    atualizadoEm: v.number(),
  }).index('by_userId', ['userId']),

  // Notices for the team that need no case, e.g. "Fulana finished the check-in: low priority",
  // or "a patient asked for the guide but the hospital has not uploaded it" (no patient linked
  // when she has not accepted the term yet).
  avisosEquipe: defineTable({
    organizationId: v.string(),
    pacienteId: v.optional(v.id('pacientes')),
    checkinId: v.optional(v.id('checkins')),
    tipo: v.union(v.literal('checkin_prioridade_baixa'), v.literal('cartilha_indisponivel')),
    visto: v.boolean(),
    vistoPor: v.optional(v.id('users')),
    vistoEm: v.optional(v.number()),
    criadoEm: v.number(),
  })
    .index('by_organizationId_and_visto_and_criadoEm', ['organizationId', 'visto', 'criadoEm'])
    .index('by_pacienteId', ['pacienteId']),

  // Case history: who took over and who closed it, and when.
  eventosCaso: defineTable({
    pacienteId: v.id('pacientes'),
    organizationId: v.string(),
    usuarioId: v.id('users'),
    tipo: v.union(v.literal('assumiu'), v.literal('concluiu')),
    em: v.number(),
  }).index('by_pacienteId_and_em', ['pacienteId', 'em']),

  // Patient guide (cartilha) of each hospital: one PDF in Convex storage, no public link.
  // WhatsApp media IDs expire after 30 days, so the file is uploaded to Meta again when needed.
  cartilhasHospital: defineTable({
    organizationId: v.string(),
    storageId: v.id('_storage'),
    nomeArquivo: v.string(),
    tamanho: v.number(),
    publicadaEm: v.number(),
    /** Who uploaded it on Configurações (empty for the test PDF of `pnpm run demo:pacientes`). */
    publicadaPor: v.optional(v.id('users')),
    mediaIdMeta: v.optional(v.string()),
    mediaEnviadaEm: v.optional(v.number()),
  }).index('by_organizationId', ['organizationId']),

  // Entry triage protocol versions: DT, GAD-7 and PHQ-9 as data (convex/lib/protocolo.ts).
  // The most recent one is used for new triages.
  protocolosTriagem: defineTable({
    ...conteudoProtocoloValidator.fields,
    publicadoEm: v.number(),
  })
    .index('by_versao', ['versao'])
    .index('by_publicadoEm', ['publicadoEm']),

  // Per-hospital triage settings edited on the Configurações page. Missing fields use the
  // defaults of convex/lib/configuracaoTriagem.ts.
  configuracoesHospital: defineTable({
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
    atualizadoEm: v.number(),
    atualizadoPor: v.optional(v.id('users')),
  }).index('by_organizationId', ['organizationId']),

  // OLD example scale (replaced by protocolosTriagem). Kept so earlier test data still reads.
  escalasTriagem: defineTable({
    ...conteudoEscalaValidator.fields,
    publicadaEm: v.number(),
  })
    .index('by_versao', ['versao'])
    .index('by_publicadaEm', ['publicadaEm']),

  // One check-in = one pass through the scale. Answers keep the question and option text as
  // they were shown, so old check-ins still read correctly after the scale changes.
  checkins: defineTable({
    pacienteId: v.id('pacientes'),
    organizationId: v.string(),
    // Entry triage (current): protocol used and its results.
    protocoloId: v.optional(v.id('protocolosTriagem')),
    protocoloVersao: v.optional(v.string()),
    protocoloNome: v.optional(v.string()),
    textoOficialPendente: v.optional(v.boolean()),
    resultados: v.optional(
      v.object({
        dt: v.optional(v.number()),
        gad7: v.optional(v.number()),
        phq9: v.optional(v.number()),
        riscoPhq9: v.boolean(),
        gadPhqNaoAplicados: v.boolean(),
      })
    ),
    /** Problem list: numbers she typed, waiting for "Certo" / "Corrigir". */
    selecaoPendente: v.optional(v.array(v.number())),
    /** Typed answers in a row that could not be read (3 → the team takes over). */
    tentativasInvalidas: v.optional(v.number()),
    /**
     * Distress Thermometer sent as a WhatsApp Flow (form). `aguardando` until she finishes it;
     * `trocado_por_texto` when it went on by messages (she typed instead, or the form failed).
     */
    formularioTd: v.optional(
      v.object({
        enviadoEm: v.number(),
        situacao: v.union(
          v.literal('aguardando'),
          v.literal('respondido'),
          v.literal('trocado_por_texto')
        ),
        /** 24 h passed without an answer: she shows in the queue filter (no alert). */
        avisoEquipeEm: v.optional(v.number()),
        /** Which part is out: the thermometer (default) or the problem list. */
        parte: v.optional(v.union(v.literal('nota'), v.literal('lista'))),
      })
    ),
    // OLD example-scale check-ins.
    escalaId: v.optional(v.id('escalasTriagem')),
    escalaVersao: v.optional(v.string()),
    escalaNome: v.optional(v.string()),
    escalaExemplo: v.optional(v.boolean()),
    faixas: v.optional(faixasValidator),
    pontuacaoMaxima: v.optional(v.number()),
    motivo: v.union(v.literal('cadastro'), v.literal('semanal')),
    situacao: v.union(v.literal('em_andamento'), v.literal('concluido'), v.literal('interrompido')),
    motivoInterrupcao: v.optional(
      v.union(
        v.literal('sem_resposta'),
        v.literal('palavra_de_risco'),
        v.literal('robo_nao_entendeu')
      )
    ),
    /** Index of the next question (protocol step) to ask. */
    proximaPergunta: v.number(),
    respostas: v.array(respostaValidator),
    pontuacao: v.number(),
    teveRisco: v.boolean(),
    prioridade: v.optional(prioridadeValidator),
    iniciadoEm: v.number(),
    concluidoEm: v.optional(v.number()),
  }).index('by_pacienteId_and_iniciadoEm', ['pacienteId', 'iniciadoEm']),

  // Alerts shown on the patient's record (the hospital-wide `alertasCrise` stays as it is).
  alertasPaciente: defineTable({
    pacienteId: v.id('pacientes'),
    organizationId: v.string(),
    tipo: v.union(
      v.literal('resposta_de_risco'),
      v.literal('palavra_de_risco'),
      v.literal('robo_nao_entendeu')
    ),
    checkinId: v.optional(v.id('checkins')),
    criadoEm: v.number(),
  }).index('by_pacienteId_and_criadoEm', ['pacienteId', 'criadoEm']),

  // Hospitals the bot serves: one organization each, with a short code ("ACC") that links a
  // patient whose first message contains it (e.g. from a wa.me link or QR code).
  hospitais: defineTable({
    organizationId: v.string(),
    codigo: v.string(),
  })
    .index('by_codigo', ['codigo'])
    .index('by_organizationId', ['organizationId']),

  // Editable list of risk words/phrases (stored normalized: lowercase, no accents).
  palavrasDeRisco: defineTable({
    termo: v.string(),
    criadaEm: v.number(),
  }).index('by_termo', ['termo']),

  // Crisis alerts: phone and time only, never the text. No hospital yet = shown once linked.
  alertasCrise: defineTable({
    telefone: v.string(),
    organizationId: v.optional(v.string()),
    criadoEm: v.number(),
  })
    .index('by_telefone', ['telefone'])
    .index('by_organizationId_and_criadoEm', ['organizationId', 'criadoEm']),

  // Minimal record that a patient's data was deleted — nothing about the patient herself.
  exclusoesRealizadas: defineTable({
    organizationId: v.string(),
    apagadoPor: v.id('users'),
    apagadoEm: v.number(),
  }).index('by_organizationId', ['organizationId']),

  // Stored only after the patient accepted the current consent term.
  mensagensConversa: defineTable({
    pacienteId: v.id('pacientes'),
    direcao: v.union(v.literal('entrada'), v.literal('saida')),
    texto: v.string(),
    remetente: v.union(v.literal('paciente'), v.literal('robo'), v.literal('profissional')),
    profissionalId: v.optional(v.id('users')),
    enviadaEm: v.number(),
  }).index('by_pacienteId_and_enviadaEm', ['pacienteId', 'enviadaEm']),

  // Consent term versions of each hospital (the hospital is the data controller); the most
  // recent one is the term its patients must accept. A term without `organizationId` is the old
  // global term: it stays valid for a hospital until that hospital publishes its own.
  termosConsentimento: defineTable({
    organizationId: v.optional(v.string()),
    versao: v.string(),
    texto: v.string(),
    /** Link or reference to the full term ("site do hospital", "recepção do ambulatório"...). */
    referenciaTermoCompleto: v.optional(v.string()),
    publicadoEm: v.number(),
    publicadoPor: v.optional(v.id('users')),
  })
    .index('by_versao', ['versao'])
    .index('by_publicadoEm', ['publicadoEm'])
    .index('by_organizationId_and_publicadoEm', ['organizationId', 'publicadoEm']),
});

export default schema;
