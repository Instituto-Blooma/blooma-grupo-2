// Fills the team site with fictional patients (queue, alerts, notices, check-ins, conversations)
// on the Convex deployment in .env.local. Refuses when the real WhatsApp is configured.
// First it gives the hospital a test guide PDF (only if it has none) and a test consent term.
//
//   pnpm run demo:pacientes                       # hospital "ac-camargo" (A.C. Camargo) or the only one registered
//   pnpm run demo:pacientes -- --hospital <slug>  # another hospital (its address/slug)
//
// Running it again recreates the same patients. To remove everything: pnpm run dados:apagar-teste
import { log, runConvexFunction } from './lib.mjs';

const posicao = process.argv.indexOf('--hospital');
const hospital = posicao > -1 ? process.argv[posicao + 1] : undefined;
const args = hospital ? { hospital } : {};

const cartilha = JSON.parse(runConvexFunction('demonstracao:criarCartilhaDeTeste', args) || '{}');
log(
  'demo',
  cartilha.criada
    ? 'Cartilha de teste (PDF) criada para o hospital.'
    : 'O hospital já tem cartilha: ela foi mantida.'
);
const saida = runConvexFunction('demonstracao:criarPacientesFicticias', args);
const resultado = JSON.parse(saida.trim() || '{}');
log(
  'demo',
  `${resultado.pacientes ?? '?'} pacientes fictícias prontas em "${resultado.hospital ?? '?'}". Abra a Fila no site.`
);
