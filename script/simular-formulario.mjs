// Simulates a patient finishing the open part of the Distress Thermometer form (WhatsApp Flow)
// in simulated mode: sends the same webhook Meta sends (an `nfm_reply`) to the local Convex backend.
//
//   Part 1, the thermometer:
//   pnpm run whatsapp:formulario -- --telefone 5511999998888 --nota 8
//   Part 2, the problem list (only sent for a thermometer at or above the cut-off):
//   pnpm run whatsapp:formulario -- --telefone 5511999998888 --grupo1 1,2 --grupo5 8,17 --outros "dor nas costas"
//
// --nota       thermometer value (0 to 10)
// --grupo1…5   numbers of the items marked SIM in each problem group (1 = first item)
// --outros     what she wrote in "Outros problemas:" (optional)
//
// The form token is read from the open triage of that phone (npx convex run).
import { readEnvLocalVar } from './env-file.mjs';
import { log, runConvex } from './lib.mjs';

function opcao(nome) {
  const indice = process.argv.indexOf(`--${nome}`);
  return indice === -1 ? undefined : process.argv[indice + 1];
}

const telefone = opcao('telefone')?.replace(/\D+/g, '');
const nota = opcao('nota');
if (!telefone) {
  log('formulario', 'Use: pnpm run whatsapp:formulario -- --telefone 5511999998888 --nota 8');
  process.exit(1);
}

const siteUrl = (process.env.CONVEX_SITE_URL ?? readEnvLocalVar('VITE_CONVEX_SITE_URL'))?.replace(
  /\/+$/,
  ''
);
if (!siteUrl) {
  log('formulario', 'VITE_CONVEX_SITE_URL não encontrado em .env.local — rode pnpm run setup');
  process.exit(1);
}

const argumentos = JSON.stringify(JSON.stringify({ telefone }));
const saida = runConvex(`npx convex run triagem:formularioTdEmAberto ${argumentos}`);
const aberto = JSON.parse(
  saida.slice(saida.indexOf('{') === -1 ? 0 : saida.indexOf('{')) || 'null'
);
if (!aberto) {
  log('formulario', `Nenhum formulário do Termômetro em aberto para ${telefone}.`);
  process.exit(1);
}

const resposta = { flow_token: aberto.token };
if (aberto.parte === 'nota') {
  if (nota === undefined) {
    log('formulario', 'O formulário aberto é o do Termômetro: informe --nota (0 a 10).');
    process.exit(1);
  }
  resposta.nota = String(nota);
} else {
  aberto.itensPorCategoria.forEach((total, indice) => {
    const marcados = (opcao(`grupo${indice + 1}`) ?? '')
      .split(/[\s,]+/)
      .filter(Boolean)
      .filter((numero) => Number(numero) >= 1 && Number(numero) <= total);
    // The last group is split in two lists in the form (at most 20 items each).
    if (indice === aberto.itensPorCategoria.length - 1) {
      const metade = Math.ceil(total / 2);
      resposta[`marcados_${indice + 1}`] = marcados.filter((numero) => Number(numero) <= metade);
      resposta[`marcados_${indice + 1}b`] = marcados.filter((numero) => Number(numero) > metade);
    } else {
      resposta[`marcados_${indice + 1}`] = marcados;
    }
  });
  const outros = opcao('outros');
  if (outros) resposta.outros = outros;
}

const agora = Date.now();
const corpo = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'WABA_ID_TESTE',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: {
              display_phone_number: '15550000000',
              phone_number_id: 'PHONE_NUMBER_ID_TESTE',
            },
            contacts: [{ profile: { name: 'Paciente Teste' }, wa_id: telefone }],
            messages: [
              {
                from: telefone,
                id: `wamid.TESTE-formulario-${agora.toString(36)}`,
                timestamp: String(Math.floor(agora / 1000)),
                type: 'interactive',
                interactive: {
                  type: 'nfm_reply',
                  nfm_reply: {
                    name: 'flow',
                    body: 'Sent',
                    response_json: JSON.stringify(resposta),
                  },
                },
              },
            ],
          },
        },
      ],
    },
  ],
};

const response = await fetch(`${siteUrl}/whatsapp/webhook`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(corpo),
});
log('formulario', `formulário enviado → ${response.status} ${await response.text()}`);
log('formulario', 'Veja o resultado nos logs do Convex (terminal do dev:all ou npx convex logs).');
process.exit(response.ok ? 0 : 1);
