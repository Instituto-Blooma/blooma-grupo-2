/**
 * Patient guide (cartilha) of each hospital: a PDF the team uploads on Configurações.
 *
 * - The file stays in Convex storage, linked to the hospital (organization). It has no public
 *   address: convex/canal.ts uploads it to WhatsApp (Meta) and sends it by media ID.
 * - It goes once, with the consent term, in the first conversation (convex/pacientes.ts). After
 *   that, only when the patient asks by writing CARTILHA. Replacing the PDF sends nothing again.
 * - With no PDF uploaded, CANAL_CARTILHA_URL (public link) is the backup (`cartilhaDeReserva`).
 */
import { v } from 'convex/values';
import type { Id } from './_generated/dataModel';
import {
  internalMutation,
  internalQuery,
  mutation,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server';
import { cartilhaDeReserva, type MensagemSaida } from './canal';
import { podeGerenciarHospital } from './equipe';
import { requireMembroDoHospital } from './pacientes';

/** A guide is a few pages; WhatsApp accepts documents up to 100 MB, we keep it small. */
export const MAX_TAMANHO_CARTILHA = 10 * 1024 * 1024;
const MAX_NOME_ARQUIVO = 80;

/** Caption of the guide on WhatsApp. */
export const LEGENDA_CARTILHA =
  'Cartilha da paciente: como funciona este atendimento.\n\nSe quiser receber a cartilha de novo, é só escrever CARTILHA.';

export async function cartilhaDoHospital(ctx: QueryCtx | MutationCtx, organizationId: string) {
  return await ctx.db
    .query('cartilhasHospital')
    .withIndex('by_organizationId', (q) => q.eq('organizationId', organizationId))
    .unique();
}

/** What to send as the guide: the hospital's PDF, else the backup link, else `null`. */
export async function mensagemDaCartilha(
  ctx: QueryCtx | MutationCtx,
  organizationId: string | undefined
): Promise<MensagemSaida | null> {
  const arquivo = organizationId ? await cartilhaDoHospital(ctx, organizationId) : null;
  if (arquivo && organizationId) {
    return {
      tipo: 'cartilha',
      organizationId,
      legenda: LEGENDA_CARTILHA,
      nomeArquivo: arquivo.nomeArquivo,
    };
  }
  return cartilhaDeReserva(LEGENDA_CARTILHA);
}

// ---------------------------------------------------------------------------
// Site: upload (Configurações)
// ---------------------------------------------------------------------------

/**
 * Saves the PDF uploaded with `files.generateUploadUrl` as the hospital's guide (only "Responsável
 * pela equipe"). A wrong file is deleted and the reason comes back as `erro`.
 */
export const salvarCartilha = mutation({
  args: { organizationId: v.string(), storageId: v.id('_storage'), nomeArquivo: v.string() },
  returns: v.object({ erro: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const userId = await requireMembroDoHospital(ctx, args.organizationId);
    const recusar = async (erro: string) => {
      await ctx.storage.delete(args.storageId);
      return { erro };
    };
    if (!(await podeGerenciarHospital(ctx, userId, args.organizationId))) {
      return await recusar('Só a pessoa responsável pela equipe pode trocar a cartilha.');
    }
    const arquivo = await ctx.db.system.get('_storage', args.storageId);
    if (!arquivo) {
      return { erro: 'O arquivo não chegou. Tente de novo.' };
    }
    if (arquivo.contentType !== 'application/pdf') {
      return await recusar('A cartilha precisa ser um arquivo PDF.');
    }
    if (arquivo.size > MAX_TAMANHO_CARTILHA) {
      return await recusar('O PDF passa de 10 MB. Diminua o arquivo e tente de novo.');
    }
    const nomeArquivo = nomeDoPdf(args.nomeArquivo);
    const atual = await cartilhaDoHospital(ctx, args.organizationId);
    const dados = {
      storageId: args.storageId,
      nomeArquivo,
      tamanho: arquivo.size,
      publicadaEm: Date.now(),
      publicadaPor: userId,
      // New file: it is uploaded to WhatsApp again the next time it is sent.
      mediaIdMeta: undefined,
      mediaEnviadaEm: undefined,
    };
    if (atual) {
      if (atual.storageId !== args.storageId) {
        await ctx.storage.delete(atual.storageId);
      }
      await ctx.db.patch('cartilhasHospital', atual._id, dados);
    } else {
      await ctx.db.insert('cartilhasHospital', { organizationId: args.organizationId, ...dados });
    }
    return { erro: null };
  },
});

/** "Cartilha Paciente (1).PDF" → "Cartilha Paciente (1).pdf"; always ends in .pdf. */
function nomeDoPdf(nome: string) {
  const base =
    nome
      .trim()
      .replace(/\.pdf$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/\s+/g, ' ')
      .slice(0, MAX_NOME_ARQUIVO - 4)
      .trim() || 'cartilha';
  return `${base}.pdf`;
}

// ---------------------------------------------------------------------------
// Called by convex/canal.ts when the guide is delivered
// ---------------------------------------------------------------------------

const arquivoParaEnvioValidator = v.object({
  cartilhaId: v.id('cartilhasHospital'),
  storageId: v.id('_storage'),
  nomeArquivo: v.string(),
  mediaIdMeta: v.union(v.string(), v.null()),
  mediaEnviadaEm: v.union(v.number(), v.null()),
});

export const arquivoParaEnvio = internalQuery({
  args: { organizationId: v.string() },
  returns: v.union(arquivoParaEnvioValidator, v.null()),
  handler: async (ctx, args) => {
    const arquivo = await cartilhaDoHospital(ctx, args.organizationId);
    if (!arquivo) return null;
    return {
      cartilhaId: arquivo._id,
      storageId: arquivo.storageId,
      nomeArquivo: arquivo.nomeArquivo,
      mediaIdMeta: arquivo.mediaIdMeta ?? null,
      mediaEnviadaEm: arquivo.mediaEnviadaEm ?? null,
    };
  },
});

/** Keeps the WhatsApp media ID of the file — unless the PDF was replaced meanwhile. */
export const guardarMediaId = internalMutation({
  args: {
    cartilhaId: v.id('cartilhasHospital'),
    storageId: v.id('_storage'),
    mediaIdMeta: v.string(),
    mediaEnviadaEm: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const arquivo = await ctx.db.get('cartilhasHospital', args.cartilhaId);
    if (arquivo?.storageId === args.storageId) {
      await ctx.db.patch('cartilhasHospital', arquivo._id, {
        mediaIdMeta: args.mediaIdMeta,
        mediaEnviadaEm: args.mediaEnviadaEm,
      });
    }
    return null;
  },
});

export type ArquivoCartilha = {
  cartilhaId: Id<'cartilhasHospital'>;
  storageId: Id<'_storage'>;
  nomeArquivo: string;
  mediaIdMeta: string | null;
  mediaEnviadaEm: number | null;
};
