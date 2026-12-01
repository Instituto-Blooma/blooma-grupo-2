// Deletes all test data from the Convex deployment in .env.local: patients, messages, alerts,
// deletion records and WhatsApp channel records. Refuses when the real WhatsApp is configured.
//
//   pnpm run dados:apagar-teste          # keeps hospital codes, risk words and consent terms
//   pnpm run dados:apagar-teste --tudo   # also deletes hospital codes, risk words, terms and guides
import { log, runConvexFunction } from './lib.mjs';

const incluirConfiguracao = process.argv.includes('--tudo');
const args = { confirmar: 'APAGAR DADOS DE TESTE', incluirConfiguracao };

const saida = runConvexFunction('pacientes:apagarDadosDeTeste', args);
log('dados', saida.trim());
log(
  'dados',
  incluirConfiguracao
    ? 'Dados de teste e configuração (incluindo as cartilhas) apagados (o restante, se houver muito, termina em segundos).'
    : 'Dados de teste apagados. Códigos de hospital, palavras de risco e termos foram mantidos.'
);
