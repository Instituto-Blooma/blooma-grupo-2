/**
 * Distress Thermometer (DT) as a WhatsApp Flow (form), without a server of ours.
 *
 * The Flow JSON is docs/whatsapp/flow-termometro.json (created at Meta by the team, its ID goes in
 * WHATSAPP_FLOW_TD_ID). Its screens and field names must match the constants below:
 *
 * - NOTA: the thermometer (one choice from 0 to 10) → field `nota`
 * - PROBLEMAS_1 … PROBLEMAS_5: one problem category each, checkboxes → `marcados_1` … `marcados_5`
 * - OUTROS: "Outros problemas", free text, optional → `outros`; "Enviar" finishes the form.
 *
 * All the texts come from the published protocol (official texts, or the draft placeholders) and
 * go in the message (`dados` below); the Flow passes them on from screen to screen. The answers
 * arrive at the webhook when she finishes it, with the token `td:<check-in id>`.
 *
 * A protocol that does not fit these screens (another number of categories, a list too long)
 * makes the thermometer go by messages, as before.
 */
import { lerNumero, lerTextoAberto, type ConteudoProtocolo, type Resposta } from './protocolo';

export const PRIMEIRA_TELA = 'NOTA';
export const CATEGORIAS_NO_FORMULARIO = 5;
const PREFIXO_TOKEN = 'td:';

/** WhatsApp Flows limits: options per list, title and description of an option, heading. */
const MAX_OPCOES = 20;
const MAX_TITULO = 30;
const MAX_DESCRICAO = 300;
const MAX_TITULO_TELA = 80;
const MAX_TEXTO_TELA = 4096;

/** Instruction on each problem screen (how to answer, not a text of the scale). */
export const INSTRUCAO_LISTA_FORMULARIO =
  'Marque os itens que acontecem com você. Se nenhum acontecer, toque em Continuar sem marcar.';

type Item = { id: string; title: string; description?: string };
type DadosFormulario = Record<string, string | Item[]>;

export function tokenDoFormulario(checkinId: string) {
  return `${PREFIXO_TOKEN}${checkinId}`;
}

/** The DT steps in the order of the screens, or `null` if the protocol does not fit them. */
function etapasDoFormulario(protocolo: Pick<ConteudoProtocolo, 'etapas'>) {
  const [nota, ...resto] = protocolo.etapas;
  const problemas = resto.slice(0, CATEGORIAS_NO_FORMULARIO);
  const outros = resto[CATEGORIAS_NO_FORMULARIO];
  if (nota?.tipo !== 'numero' || outros?.tipo !== 'aberta') return null;
  if (nota.maximo - nota.minimo + 1 > MAX_OPCOES || nota.minimo > nota.maximo) return null;
  const categorias = problemas.flatMap((etapa) => (etapa.tipo === 'problemas' ? [etapa] : []));
  if (categorias.length !== CATEGORIAS_NO_FORMULARIO) return null;
  if (categorias.some((etapa) => etapa.itens.length === 0 || etapa.itens.length > MAX_OPCOES)) {
    return null;
  }
  return { nota, categorias, outros, indiceOutros: CATEGORIAS_NO_FORMULARIO + 1 };
}

export function protocoloCabeNoFormulario(protocolo: Pick<ConteudoProtocolo, 'etapas'>) {
  return etapasDoFormulario(protocolo) !== null;
}

function limitar(texto: string, maximo: number) {
  return texto.length <= maximo ? texto : `${texto.slice(0, maximo - 1)}…`;
}

/** An option of a list: long texts get a short title and the whole text as description. */
function item(id: string, texto: string): Item {
  if (texto.length <= MAX_TITULO) return { id, title: texto };
  return { id, title: limitar(texto, MAX_TITULO), description: limitar(texto, MAX_DESCRICAO) };
}

/** Texts and lists of every screen, sent with the message (see the Flow JSON). */
export function dadosDoFormulario(
  protocolo: Pick<ConteudoProtocolo, 'etapas' | 'introducoes'>
): DadosFormulario | null {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  const { nota, categorias, outros } = etapas;
  const dados: DadosFormulario = {
    introducao: limitar(protocolo.introducoes.dt, MAX_TEXTO_TELA),
    pergunta_nota: limitar(nota.texto, MAX_TEXTO_TELA),
    opcoes_nota: Array.from({ length: nota.maximo - nota.minimo + 1 }, (_, posicao) =>
      item(String(nota.minimo + posicao), String(nota.minimo + posicao))
    ),
    instrucao_lista: INSTRUCAO_LISTA_FORMULARIO,
    pergunta_outros: limitar(outros.texto, MAX_TITULO_TELA),
  };
  categorias.forEach((etapa, indice) => {
    dados[`categoria_${indice + 1}`] = limitar(etapa.categoria, MAX_TITULO_TELA);
    // Option IDs are the item positions (1, 2, …), as in the typed answers.
    dados[`itens_${indice + 1}`] = etapa.itens.map((itemDaLista, posicao) =>
      item(String(posicao + 1), itemDaLista.texto)
    );
  });
  return dados;
}

/** WhatsApp message that opens the form (`saudacao` is "Obrigado, Maria!" or "Olá!"). */
export function textoDaMensagemDoFormulario(saudacao: string) {
  return [
    `${saudacao} Agora vou fazer algumas perguntas para a equipe de psicologia entender como você está.`,
    '',
    'A primeira parte é o Termômetro de Distresse. Toque em *Responder* para abrir.',
    '',
    'Se não conseguir abrir, escreva TEXTO para responder por mensagens.',
  ].join('\n');
}

export const TEXTO_BOTAO_FORMULARIO = 'Responder';

/** Reply while the form is open and she wrote something else. */
export const LEMBRETE_FORMULARIO =
  'Para responder, toque em *Responder* na mensagem do Termômetro de Distresse.\n\nSe não conseguir abrir, escreva TEXTO para responder por mensagens.';

/**
 * The DT answers of a finished form, in the order of the protocol steps (the same shape as the
 * typed answers), or `null` if the thermometer value is missing or the protocol does not fit.
 */
export function respostasDoFormulario(
  protocolo: Pick<ConteudoProtocolo, 'etapas'>,
  campos: Record<string, string | string[]>,
  respondidaEm: number
): Resposta[] | null {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  const { nota, categorias, outros } = etapas;
  const campoNota = campos.nota;
  const valor =
    typeof campoNota === 'string' ? lerNumero(campoNota, nota.minimo, nota.maximo) : null;
  if (valor === null) return null;
  const respostas: Resposta[] = [
    {
      perguntaId: nota.id,
      perguntaTexto: nota.texto,
      respondidaEm,
      tipo: 'numero',
      escala: 'dt',
      valor,
    },
  ];
  categorias.forEach((etapa, indice) => {
    const marcadosNoCampo = campos[`marcados_${indice + 1}`];
    const marcados = new Set(
      (Array.isArray(marcadosNoCampo) ? marcadosNoCampo : []).map(Number).filter(Number.isInteger)
    );
    respostas.push({
      perguntaId: etapa.id,
      perguntaTexto: etapa.categoria,
      respondidaEm,
      tipo: 'problemas',
      escala: 'dt',
      itens: etapa.itens.map((itemDaLista, posicao) => ({
        id: itemDaLista.id,
        texto: itemDaLista.texto,
        sim: marcados.has(posicao + 1),
      })),
    });
  });
  const textoOutros = typeof campos.outros === 'string' ? campos.outros.trim() : '';
  respostas.push({
    perguntaId: outros.id,
    perguntaTexto: outros.texto,
    respondidaEm,
    tipo: 'aberta',
    escala: 'dt',
    texto: textoOutros ? lerTextoAberto(textoOutros) : null,
  });
  return respostas;
}

/** What goes in the conversation history (and is checked for risk words) for a finished form. */
export function textoDoFormulario(campos: Record<string, string | string[]>) {
  const outros = typeof campos.outros === 'string' ? campos.outros.trim() : '';
  return outros
    ? `[Formulário do Termômetro de Distresse respondido]\nOutros problemas: ${outros}`
    : '[Formulário do Termômetro de Distresse respondido]';
}

/** For the simulator: how many items each category has, and the thermometer range. */
export function resumoParaSimulador(protocolo: Pick<ConteudoProtocolo, 'etapas'>) {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  return {
    nota: { minimo: etapas.nota.minimo, maximo: etapas.nota.maximo },
    itensPorCategoria: etapas.categorias.map((etapa) => etapa.itens.length),
  };
}
