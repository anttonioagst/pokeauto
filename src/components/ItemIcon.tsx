import { Package } from 'lucide-react';
import { useState } from 'react';
import { GAME_ASSET_BASE, itemIconUrl } from '../../shared/insights';

/** Ícone do item como o jogo mostra; sem imagem (ou se ela falhar) entra um ícone neutro, nunca um quadrado quebrado. */
export function ItemIcon({ icon, size = 24, base = GAME_ASSET_BASE }: { icon: string | null | undefined; size?: number; base?: string }) {
  const src = itemIconUrl(icon, base);
  const [failed, setFailed] = useState(false);
  const box = { width: size, height: size };
  if (!src || failed) {
    return <span style={box} className="grid shrink-0 place-items-center rounded-sm bg-strong text-mute" aria-hidden><Package size={Math.round(size * 0.58)} strokeWidth={1.75} /></span>;
  }
  return <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setFailed(true)} style={box} className="shrink-0 object-contain [image-rendering:pixelated]" />;
}

/** "×12" com separador pt-BR. */
export const qtyLabel = (n: number) => `×${n.toLocaleString('pt-BR')}`;
