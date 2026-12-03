/**
 * Distress Thermometer (DT) as WhatsApp Flows (forms), without a server of ours.
 *
 * The Flow JSON is docs/whatsapp/flow-termometro.json (created at Meta by the team, its ID goes in
 * WHATSAPP_FLOW_TD_ID). Every patient answers the whole DT in one form:
 *
 * - NOTA: the thermometer (one choice from 0 to 10) → field `nota`
 * - PROBLEMAS_1 … PROBLEMAS_5: one problem category each, checkboxes (marked = SIM, not marked =
 *   NÃO) → `marcados_1` … `marcados_5` (the last category is split in two lists, `marcados_5` and
 *   `marcados_5b`, because a list holds at most 20 items)
 * - OUTROS: "Outros problemas:" (optional) → `outros`; "Enviar" finishes the form.
 *
 * All the texts come from the published protocol and go in the message (`dados`); the Flow
 * passes them on from screen to screen. The answers arrive at the webhook when she finishes it,
 * with the token `td:<check-in id>`. The cut-off (PHQ-9 and GAD-7) is applied after the DT.
 *
 * A protocol that does not fit these screens makes the thermometer go by messages, as before.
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

/** How to answer on the problem screens (not a text of the scale). */
export const INSTRUCAO_LISTA_FORMULARIO =
  'Marque os itens que são um problema para você (SIM). Os que ficarem sem marca contam como NÃO.';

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

/** Screen NOTA: the official instruction and the 0 to 10 options with their labels. */
function dadosDaNota(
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

/** Screens PROBLEMAS_1 … OUTROS: the official instruction, categories and items. */
function dadosDaLista(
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

/** Texts and lists of every screen, sent with the message (see the Flow JSON). */
export function dadosDoFormulario(
  protocolo: Pick<
    ConteudoProtocolo,
    'etapas' | 'introducoes' | 'fontes' | 'introducaoListaProblemas'
  >
): DadosFormulario | null {
  const nota = dadosDaNota(protocolo);
  const lista = dadosDaLista(protocolo);
  return nota && lista ? { ...nota, ...lista } : null;
}

/** WhatsApp message that opens the form (`saudacao` is "Obrigado, Maria!" or "Olá!"). */
export function textoDaMensagemDoFormulario(saudacao: string) {
  return [
    `${saudacao} Agora vou fazer algumas perguntas para a equipe de psicologia entender como você está.`,
    '',
    'A primeira parte é o Termômetro de Distress e a Lista de Problemas. Toque em *Responder* para abrir.',
    '',
    'Se não conseguir abrir, escreva TEXTO para responder por mensagens.',
  ].join('\n');
}

export const TEXTO_BOTAO_FORMULARIO = 'Responder';

/** Reply while a form is open and she wrote something else. */
export const LEMBRETE_FORMULARIO =
  'Para responder, toque em *Responder* na mensagem do Termômetro de Distress.\n\nSe não conseguir abrir, escreva TEXTO para responder por mensagens.';

/** The thermometer value, as a typed answer would be stored, or `null`. */
function respostaDaNota(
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

/** Every category (each item SIM or NÃO) and "Outros problemas", in order. */
function respostasDaLista(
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

/**
 * The DT answers of the finished form, in the order of the protocol steps (the same shape as the
 * typed answers), or `null` if the thermometer value is missing or the protocol does not fit.
 */
export function respostasDoFormulario(
  protocolo: Pick<ConteudoProtocolo, 'etapas'>,
  campos: Record<string, string | string[]>,
  respondidaEm: number
): Resposta[] | null {
  const nota = respostaDaNota(protocolo, campos, respondidaEm);
  const lista = respostasDaLista(protocolo, campos, respondidaEm);
  return nota && lista ? [nota, ...lista] : null;
}

/** What goes in the conversation history (and is checked for risk words) for a finished form. */
export function textoDoFormulario(campos: Record<string, string | string[]>) {
  const outros = typeof campos.outros === 'string' ? campos.outros.trim() : '';
  const nota = typeof campos.nota === 'string' ? `: nota ${campos.nota}` : '';
  const titulo = `[Formulário do Termômetro de Distress respondido${nota}]`;
  return outros ? `${titulo}\nOutros problemas: ${outros}` : titulo;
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
