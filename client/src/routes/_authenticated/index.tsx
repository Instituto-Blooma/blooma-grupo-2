import { createFileRoute } from '@tanstack/react-router';
import { FilaPage } from '@/pages/fila';

const FILTROS = ['espera', 'formulario', 'risco', 'nao_entendeu'] as const;
type BuscaDaFila = { filtro?: (typeof FILTROS)[number] };

export const Route = createFileRoute('/_authenticated/')({
  // "?filtro=espera", "formulario", "risco" or "nao_entendeu" opens the queue already filtered.
  validateSearch: (busca: Record<string, unknown>): BuscaDaFila => {
    const filtro = FILTROS.find((opcao) => opcao === busca.filtro);
    return filtro ? { filtro } : {};
  },
  component: FilaPage,
});
