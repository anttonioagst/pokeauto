import type { AlertKind } from '../../shared/types';
import type { PaIconName } from '../components/PaIcons';

/** critical = precisa de você (cor de perigo); good = momento bom (dourado); o resto fica neutro. */
export type AlertWeight = 'critical' | 'good' | 'neutral';

export const ALERT_KIND_UI: Record<AlertKind, { label: string; icon: PaIconName; weight: AlertWeight }> = {
  session_taken: { label: 'Sessão tomada ou bloqueio', icon: 'lock', weight: 'critical' },
  disconnected: { label: 'Conta desconectada', icon: 'system', weight: 'critical' },
  wipe: { label: 'Time caiu (wipe)', icon: 'wipe', weight: 'critical' },
  stalled: { label: 'Conta parada', icon: 'stalled', weight: 'neutral' },
  no_items: { label: 'Hunt sem itens', icon: 'buy', weight: 'neutral' },
  outbid: { label: 'Lance superado no leilão', icon: 'market', weight: 'neutral' },
  shiny: { label: 'Shiny capturado', icon: 'shiny', weight: 'good' },
  high_grade: { label: 'Captura de nota alta', icon: 'level', weight: 'good' },
  shiny_seen: { label: 'Shiny avistado', icon: 'shiny', weight: 'good' },
  drop_raro: { label: 'Drop raro', icon: 'drop', weight: 'good' },
  sale: { label: 'Venda no mercado', icon: 'sale', weight: 'neutral' },
  pm: { label: 'Mensagem privada', icon: 'message', weight: 'neutral' },
};

export const ALERT_KIND_ORDER: AlertKind[] = ['session_taken', 'disconnected', 'wipe', 'stalled', 'no_items', 'outbid', 'shiny', 'high_grade', 'drop_raro', 'sale', 'pm'];
