/**
 * Distress Thermometer (DT) as WhatsApp Flows (forms), without a server of ours.
 *
 * The Flow JSON is docs/whatsapp/flow-termometro.json (created at Meta by the team, its ID goes in
 * WHATSAPP_FLOW_TD_ID). It is sent in two parts, each a message that opens a different screen:
 *
 * 1. NOTA: the thermometer (one choice from 0 to 10) → field `nota`. Ends the form.
 * 2. Only for a thermometer at or above the cut-off: PROBLEMAS_1 … PROBLEMAS_5 (one problem
 *    category each, checkboxes: marked = SIM, not marked = NÃO) → `marcados_1` … `marcados_5`
 *    (the last category is split in two lists, `marcados_5` and `marcados_5b`, because a list
 *    holds at most 20 items), then OUTROS ("Outros problemas:", optional) → `outros`.
 *
 * All the texts come from the published protocol and go in the message (`dados`); the Flow
 * passes them on from screen to screen. The answers arrive at the webhook when she finishes each
 * part, with the token `td:<check-in id>` (thermometer) or `tdl:<check-in id>` (problem list).
 *
 * A protocol that does not fit these screens makes the thermometer go by messages, as before.
 */
import { lerNumero, lerTextoAberto, type ConteudoProtocolo, type Resposta } from './protocolo';

export const TELA_NOTA = 'NOTA';
export const TELA_LISTA = 'PROBLEMAS_1';
export const CATEGORIAS_NO_FORMULARIO = 5;
const PREFIXO_TOKEN_NOTA = 'td:';
const PREFIXO_TOKEN_LISTA = 'tdl:';

/** WhatsApp Flows limits: options per list, title and description of an option, heading. */
const MAX_OPCOES = 20;
const MAX_TITULO = 30;
const MAX_DESCRICAO = 300;
const MAX_TITULO_TELA = 80;
const MAX_TEXTO_TELA = 4096;

/** How to answer on the problem screens (not a text of the scale). */
export const INSTRUCAO_LISTA_FORMULARIO =
  'Marque os itens que são um problema para você (SIM). Os que ficarem sem marca contam como NÃO.';

export type ParteDoFormulario = 'nota' | 'lista';
type Item = { id: string; title: string; description?: string };
type DadosFormulario = Record<string, string | Item[]>;

export function tokenDoFormulario(checkinId: string, parte: ParteDoFormulario) {
  return `${parte === 'nota' ? PREFIXO_TOKEN_NOTA : PREFIXO_TOKEN_LISTA}${checkinId}`;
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
  const ultima = categorias[CATEGORIAS_NO_FORMULARIO - 1];
  const cabem = categorias
    .slice(0, -1)
    .every((etapa) => etapa.itens.length > 0 && etapa.itens.length <= MAX_OPCOES);
  // The last category goes in two lists on the same screen: it needs 2 to 40 items.
  if (!cabem || ultima.itens.length < 2 || ultima.itens.length > 2 * MAX_OPCOES) return null;
  return { nota, categorias, outros };
}

export function protocoloCabeNoFormulario(protocolo: Pick<ConteudoProtocolo, 'etapas'>) {
  return etapasDoFormulario(protocolo) !== null;
}

function limitar(texto: string, maximo: number) {
  return texto.length <= maximo ? texto : `${texto.slice(0, maximo - 1)}…`;
}

/** An option of a list: long texts get a short title and the whole text as description. */
function item(id: string, texto: string, descricao?: string): Item {
  if (texto.length <= MAX_TITULO) {
    return descricao
      ? { id, title: texto, description: limitar(descricao, MAX_DESCRICAO) }
      : { id, title: texto };
  }
  return { id, title: limitar(texto, MAX_TITULO), description: limitar(texto, MAX_DESCRICAO) };
}

/** Part 1 (screen NOTA): the official instruction and the 0 to 10 options with their labels. */
export function dadosDaNota(
  protocolo: Pick<ConteudoProtocolo, 'etapas' | 'introducoes' | 'fontes'>
): DadosFormulario | null {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  const { nota } = etapas;
  return {
    titulo: limitar(protocolo.introducoes.dt, MAX_TITULO_TELA),
    pergunta_nota: limitar(nota.texto, MAX_TEXTO_TELA),
    opcoes_nota: Array.from({ length: nota.maximo - nota.minimo + 1 }, (_, posicao) => {
      const valor = nota.minimo + posicao;
      const rotulo = nota.rotulos?.find((r) => r.valor === valor)?.texto;
      return item(String(valor), String(valor), rotulo);
    }),
    rodape: protocolo.fontes?.dt ?? ' ',
  };
}

/** Part 2 (screens PROBLEMAS_1 … OUTROS): the official instruction, categories and items. */
export function dadosDaLista(
  protocolo: Pick<ConteudoProtocolo, 'etapas' | 'introducaoListaProblemas'>
): DadosFormulario | null {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  const { categorias, outros } = etapas;
  const dados: DadosFormulario = {
    instrucao_oficial: limitar(protocolo.introducaoListaProblemas ?? ' ', MAX_TEXTO_TELA),
    instrucao_lista: INSTRUCAO_LISTA_FORMULARIO,
    pergunta_outros: limitar(outros.texto, MAX_TITULO_TELA),
  };
  categorias.forEach((etapa, indice) => {
    dados[`categoria_${indice + 1}`] = limitar(etapa.categoria, MAX_TITULO_TELA);
    // Option IDs are the item positions (1, 2, …), as in the typed answers.
    const itens = etapa.itens.map((itemDaLista, posicao) =>
      item(String(posicao + 1), itemDaLista.texto)
    );
    if (indice === CATEGORIAS_NO_FORMULARIO - 1) {
      const metade = Math.ceil(itens.length / 2);
      dados[`itens_${indice + 1}`] = itens.slice(0, metade);
      dados[`itens_${indice + 1}b`] = itens.slice(metade);
    } else {
      dados[`itens_${indice + 1}`] = itens;
    }
  });
  return dados;
}

/** WhatsApp message that opens part 1 (`saudacao` is "Obrigado, Maria!" or "Olá!"). */
export function textoDaMensagemDaNota(saudacao: string) {
  return [
    `${saudacao} Agora vou fazer algumas perguntas para a equipe de psicologia entender como você está.`,
    '',
    'A primeira parte é o Termômetro de Distress. Toque em *Responder* para abrir.',
    '',
    'Se não conseguir abrir, escreva TEXTO para responder por mensagens.',
  ].join('\n');
}

/** WhatsApp message that opens part 2. */
export const TEXTO_MENSAGEM_DA_LISTA = [
  'Obrigado! Agora, a Lista de Problemas. Toque em *Responder* para abrir.',
  '',
  'Se não conseguir abrir, escreva TEXTO para responder por mensagens.',
].join('\n');

export const TEXTO_BOTAO_FORMULARIO = 'Responder';

/** Reply while a form is open and she wrote something else. */
export const LEMBRETE_FORMULARIO =
  'Para responder, toque em *Responder* na última mensagem do formulário.\n\nSe não conseguir abrir, escreva TEXTO para responder por mensagens.';

/** Part 1 answer: the thermometer value, as a typed answer would be stored, or `null`. */
export function respostaDaNota(
  protocolo: Pick<ConteudoProtocolo, 'etapas'>,
  campos: Record<string, string | string[]>,
  respondidaEm: number
): Resposta | null {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  const { nota } = etapas;
  const valor =
    typeof campos.nota === 'string' ? lerNumero(campos.nota, nota.minimo, nota.maximo) : null;
  if (valor === null) return null;
  return {
    perguntaId: nota.id,
    perguntaTexto: nota.texto,
    respondidaEm,
    tipo: 'numero',
    escala: 'dt',
    valor,
  };
}

/** Part 2 answers: every category (each item SIM or NÃO) and "Outros problemas", in order. */
export function respostasDaLista(
  protocolo: Pick<ConteudoProtocolo, 'etapas'>,
  campos: Record<string, string | string[]>,
  respondidaEm: number
): Resposta[] | null {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  const { categorias, outros } = etapas;
  const lista = (nome: string) => {
    const campo = campos[nome];
    return Array.isArray(campo) ? campo : [];
  };
  const respostas: Resposta[] = categorias.map((etapa, indice) => {
    const nomes = [`marcados_${indice + 1}`, `marcados_${indice + 1}b`];
    const marcados = new Set(nomes.flatMap(lista).map(Number).filter(Number.isInteger));
    return {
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
    };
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
  if (typeof campos.nota === 'string') {
    return `[Formulário do Termômetro de Distress respondido: nota ${campos.nota}]`;
  }
  return outros
    ? `[Formulário da Lista de Problemas respondido]\nOutros problemas: ${outros}`
    : '[Formulário da Lista de Problemas respondido]';
}

/** For the simulator: the thermometer range and how many items each category has. */
export function resumoParaSimulador(protocolo: Pick<ConteudoProtocolo, 'etapas'>) {
  const etapas = etapasDoFormulario(protocolo);
  if (!etapas) return null;
  return {
    nota: { minimo: etapas.nota.minimo, maximo: etapas.nota.maximo },
    itensPorCategoria: etapas.categorias.map((etapa) => etapa.itens.length),
  };
}
