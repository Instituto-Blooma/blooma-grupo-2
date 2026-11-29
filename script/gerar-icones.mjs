/**
 * Renders the tab icons and the e-mail image from client/public/logo.svg.
 * Usage: node script/gerar-icones.mjs (needs Microsoft Edge or Google Chrome; EDGE_PATH overrides).
 *
 * logo-email.png is the bare symbol on a transparent background. The favicons keep a lavender
 * rounded square behind it: the navy arm is hard to see on a dark browser tab.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PUBLIC_DIR = join(import.meta.dirname, '..', 'client', 'public');
const TAMANHO = 256;

const navegador = [
  process.env.EDGE_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((caminho) => caminho && existsSync(caminho));

if (!navegador) {
  console.error('Não achei o Edge nem o Chrome. Defina EDGE_PATH com o caminho do navegador.');
  process.exit(1);
}

const logo = `data:image/svg+xml;base64,${readFileSync(join(PUBLIC_DIR, 'logo.svg')).toString('base64')}`;

const soSimbolo = `<image href="${logo}" width="64" height="64"/>`;
const comFundo = `<rect x="1" y="1" width="62" height="62" rx="15" fill="#E5E5FF"/>
<image href="${logo}" x="4" y="4" width="56" height="56"/>`;

const ARQUIVOS = [
  ['favicon.png', comFundo],
  ['favicon-staging.png', comFundo],
  ['favicon-pr.png', comFundo],
  ['logo-email.png', soSimbolo],
];

const pasta = mkdtempSync(join(tmpdir(), 'icones-'));
try {
  for (const [arquivo, conteudo] of ARQUIVOS) {
    const pagina = join(pasta, `${arquivo}.html`);
    writeFileSync(
      pagina,
      `<!doctype html><body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${TAMANHO}" height="${TAMANHO}" style="display:block">${conteudo}</svg>`
    );
    execFileSync(
      navegador,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--default-background-color=00000000',
        `--user-data-dir=${join(pasta, 'perfil')}`,
        '--virtual-time-budget=3000',
        `--window-size=${TAMANHO},${TAMANHO}`,
        `--screenshot=${join(PUBLIC_DIR, arquivo)}`,
        pathToFileURL(pagina).href,
      ],
      { stdio: 'ignore' }
    );
    console.log(`gerado: client/public/${arquivo}`);
  }
} finally {
  rmSync(pasta, { recursive: true, force: true, maxRetries: 5 });
}
