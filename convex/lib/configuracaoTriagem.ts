/**
 * Per-hospital triage settings (table `configuracoesHospital`), edited on the Configurações page.
 * Any field not saved yet uses the default below.
 */
import { v, type Infer } from 'convex/values';
import type { MutationCtx, QueryCtx } from '../_generated/server';

/** Proposal approved as the starting text; the psychologists will review it. */
export const EXPLICACAO_LISTA_PROBLEMAS_PADRAO = [
  'Agora vou mostrar uma lista de problemas que podem estar acontecendo com você. A lista está separada em grupos.',
  '',
  'Em cada grupo, escreva os números dos itens que acontecem com você, separados por vírgula. Por exemplo: 1, 3',
  '',
  'Os itens que você não escrever contam como "não".',
  '',
  'Se nenhum item do grupo acontecer com você, escreva "nenhum".',
].join('\n');

// Every default text makes clear (decided 03/12): the messages are automatic (except the ones
// that start with the name of someone from the team), her answers can be read by the psychology
// team to help her, and this is a triage channel, not a direct care channel.

/**
 * Fixed reply when the patient writes something that is not an answer (there is no channel for
 * her to ask for care from home). The hospital channel is still to be defined: placeholder.
 */
export const MENSAGEM_LIVRE_PADRAO = [
  'Esta é uma mensagem automática.',
  '',
  'Este número é um canal de triagem, não um canal de atendimento direto, e não é acompanhado em tempo real. A equipe de psicologia pode ler suas respostas para ajudar você a ter o atendimento de que precisa.',
  '',
  'Para falar com a equipe do hospital, use [canal de atendimento do hospital].',
  '',
  'Se você está em perigo, ligue 188 (CVV) ou 192 (SAMU).',
].join('\n');

/**
 * Sent when the bot could not understand her answers 3 times in a row: it sends her to the
 * hospital's service channel (still to be defined: placeholder). The case goes to the queue too.
 */
export const MENSAGEM_ROBO_NAO_ENTENDEU_PADRAO = [
  'Esta é uma mensagem automática: não consegui entender suas respostas.',
  '',
  'Este número é um canal de triagem, não um canal de atendimento direto. Para continuar o atendimento, fale com a equipe do hospital pelo [canal de atendimento do hospital].',
  '',
  'Se você está em perigo, ligue 188 (CVV) ou 192 (SAMU).',
  '',
  'Se quiser rever a cartilha, é só escrever CARTILHA.',
].join('\n');

/**
 * First message of the first conversation (before the guide and the consent term). The
 * psychologists asked to make clear it is a first contact that does not replace an assessment.
 * No promise of when the team will answer.
 */
export const BOAS_VINDAS_PADRAO = [
  'Olá! Este é o canal de triagem da equipe de psicologia do hospital.',
  '',
  'As mensagens deste número são automáticas, menos as que começam com o nome de alguém da equipe. Suas respostas podem ser lidas pela equipe de psicologia, para ajudar você a ter o atendimento de que precisa.',
  '',
  'Este não é um canal de atendimento direto: é um primeiro contato com a equipe de psicologia e não substitui a avaliação de um psicólogo.',
  '',
  'Antes de começar, leia com calma as próximas mensagens.',
].join('\n');

/** Closing message of the triage (CVV 188 / SAMU 192 are added after a risk answer). */
export const MENSAGEM_FINAL_PADRAO = [
  'Obrigado por responder! A equipe de psicologia do hospital pode ler suas respostas para ajudar você a ter o atendimento de que precisa.',
  '',
  'Lembrando: este é um canal de triagem com mensagens automáticas, não um canal de atendimento direto, e não substitui a avaliação de um psicólogo.',
].join('\n');

/** Cut-off scores: at or above the cut-off the scale is "above the cut". */
export const cortesValidator = v.object({
  dt: v.number(),
  gad7: v.number(),
  phq9: v.number(),
  /** GAD-7 and PHQ-9 cut-offs still have to be confirmed by the psychologists. */
  gad7Confirmado: v.boolean(),
  phq9Confirmado: v.boolean(),
});
export type Cortes = Infer<typeof cortesValidator>;

/**
 * Rule that turns the three scores into a priority (PROVISIONAL until the psychologists define it):
 * - urgente: PHQ-9 question 9 above "Nenhuma vez" (and typed risk words, handled elsewhere);
 * - alta: GAD-7 >= altaGad7AoMenos, or PHQ-9 >= altaPhq9AoMenos, or (with altaSeTresAcimaDoCorte)
 *   the three scales above their cut-offs;
 * - moderada: any scale above its cut-off;
 * - baixa: everything below the cut-offs.
 */
export const regraValidator = v.object({
  provisoria: v.boolean(),
  altaGad7AoMenos: v.number(),
  altaPhq9AoMenos: v.number(),
  altaSeTresAcimaDoCorte: v.boolean(),
});
export type Regra = Infer<typeof regraValidator>;

export type ConfiguracaoTriagem = {
  boasVindas: string;
  mensagemFinal: string;
  explicacaoListaProblemas: string;
  mensagemLivre: string;
  mensagemRoboNaoEntendeu: string;
  cortes: Cortes;
  regra: Regra;
  /** PHQ-9 and GAD-7 only when the DT is at or above its cut-off (7); the whole DT is for everyone. */
  gadPhqSomenteAcimaDoCorteDT: boolean;
  /** Weekly re-check (Mondays 9h). OFF: the MVP is the entry triage only (decided 26/11). */
  checkinSemanalAtivo: boolean;
  /**
   * Distress Thermometer as a WhatsApp Flow (form). OFF = the backup by messages (number, then
   * the problem lists with "Certo" / "Corrigir"). Without the Flow ID at Meta it is always by
   * messages.
   */
  tdPorFormulario: boolean;
};

export const CONFIGURACAO_PADRAO: ConfiguracaoTriagem = {
  boasVindas: BOAS_VINDAS_PADRAO,
  mensagemFinal: MENSAGEM_FINAL_PADRAO,
  explicacaoListaProblemas: EXPLICACAO_LISTA_PROBLEMAS_PADRAO,
  mensagemLivre: MENSAGEM_LIVRE_PADRAO,
  mensagemRoboNaoEntendeu: MENSAGEM_ROBO_NAO_ENTENDEU_PADRAO,
  // DT: cut-off 7 (A.C.Camargo). GAD-7 and PHQ-9: 10 (moderate band), to be confirmed.
  cortes: { dt: 7, gad7: 10, phq9: 10, gad7Confirmado: false, phq9Confirmado: false },
  regra: {
    provisoria: true,
    altaGad7AoMenos: 15,
    altaPhq9AoMenos: 15,
    altaSeTresAcimaDoCorte: true,
  },
  gadPhqSomenteAcimaDoCorteDT: true,
  checkinSemanalAtivo: false,
  tdPorFormulario: true,
};

export async function buscarConfiguracao(ctx: QueryCtx | MutationCtx, organizationId: string) {
  return await ctx.db
    .query('configuracoesHospital')
    .withIndex('by_organizationId', (q) => q.eq('organizationId', organizationId))
    .unique();
}

/** Saved settings of the hospital, with the defaults for whatever was never saved. */
export async function configuracaoDoHospital(
  ctx: QueryCtx | MutationCtx,
  organizationId: string
): Promise<ConfiguracaoTriagem> {
  const salva = await buscarConfiguracao(ctx, organizationId);
  return {
    boasVindas: salva?.boasVindas ?? CONFIGURACAO_PADRAO.boasVindas,
    mensagemFinal: salva?.mensagemFinal ?? CONFIGURACAO_PADRAO.mensagemFinal,
    explicacaoListaProblemas:
      salva?.explicacaoListaProblemas ?? CONFIGURACAO_PADRAO.explicacaoListaProblemas,
    mensagemLivre: salva?.mensagemLivre ?? CONFIGURACAO_PADRAO.mensagemLivre,
    mensagemRoboNaoEntendeu:
      salva?.mensagemRoboNaoEntendeu ?? CONFIGURACAO_PADRAO.mensagemRoboNaoEntendeu,
    cortes: salva?.cortes ?? CONFIGURACAO_PADRAO.cortes,
    regra: salva?.regra ?? CONFIGURACAO_PADRAO.regra,
    gadPhqSomenteAcimaDoCorteDT:
      salva?.gadPhqSomenteAcimaDoCorteDT ?? CONFIGURACAO_PADRAO.gadPhqSomenteAcimaDoCorteDT,
    checkinSemanalAtivo: salva?.checkinSemanalAtivo ?? CONFIGURACAO_PADRAO.checkinSemanalAtivo,
    tdPorFormulario: salva?.tdPorFormulario ?? CONFIGURACAO_PADRAO.tdPorFormulario,
  };
}
