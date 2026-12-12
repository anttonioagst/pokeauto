import { Package } from 'lucide-react';
import { useState } from 'react';
import { TYPE_PT, ballIcon, itemIcon, parseTypes, pokemonSprite, speciesTypes, typeIcon, useGameData } from '../lib/gameIcons';
import { useCreaturePortrait } from '../lib/trainerSprite';

const box = (size: number) => ({ width: size, height: size });

/** Caixa neutra quando não há imagem ou ela falhou: nunca um quadrado quebrado. */
function Neutral({ size }: { size: number }) {
  return <span style={box(size)} className="grid shrink-0 place-items-center rounded-sm bg-strong text-mute" aria-hidden><Package size={Math.round(size * 0.58)} strokeWidth={1.75} /></span>;
}

/** Imagem do jogo com fallback neutro. */
export function GameImg({ src, size = 24, label }: { src: string | null; size?: number; label?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <Neutral size={size} />;
  return (
    <img
      src={src} alt={label ?? ''} aria-hidden={label ? undefined : true} width={size} height={size} loading="lazy" decoding="async"
      onError={() => setFailed(src)} style={box(size)} className="shrink-0 object-contain [image-rendering:pixelated]"
    />
  );
}

/** Ícone do item: pelo caminho do catálogo, id ou nome (o que vier). */
export function ItemImage({ icon, id, name, size = 24 }: { icon?: string | null; id?: string | number | null; name?: string | null; size?: number }) {
  const data = useGameData();
  return <GameImg src={itemIcon(data, { icon, id, name })} size={size} />;
}

/**
 * Pokémon pelo nome (ou looktype). Usa o quadro de frente do outfit do jogo, recortado justo e ampliado em pixel art
 * (o "sprite grande"); enquanto carrega, o ícone do atlas do mapa; sem arte, a Poké Ball como o jogo faz.
 */
export function PokemonSprite({ name, size = 32, label }: { name: string | number; size?: number; label?: string }) {
  const data = useGameData();
  const lt = typeof name === 'number' ? name : data.looktypeByName.get(name.trim().toLowerCase().replace(/^shiny\s+/, ''));
  const big = useCreaturePortrait(lt, typeof name === 'string' ? name : null);
  const a11y = { role: label ? 'img' : undefined, 'aria-label': label, 'aria-hidden': label ? undefined : true } as const;
  if (big) return <img src={big} alt={label ?? ''} aria-hidden={label ? undefined : true} width={size} height={size} style={box(size)} className="shrink-0 object-contain [image-rendering:pixelated]" />;
  const cell = pokemonSprite(data, name);
  if (!cell) return <GameImg src={ballIcon(1)} size={Math.round(size * 0.7)} label={label} />;
  return (
    <span
      {...a11y}
      className="inline-block shrink-0 [image-rendering:pixelated]"
      style={{
        ...box(size),
        backgroundImage: `url("${cell.url}")`,
        backgroundSize: `${cell.cols * size}px ${cell.rows * size}px`,
        backgroundPosition: `${-cell.x * size}px ${-cell.y * size}px`,
        backgroundRepeat: 'no-repeat',
      }}
    />
  );
}

export function BallImage({ id, size = 20 }: { id: number; size?: number }) {
  return <GameImg src={ballIcon(id)} size={size} />;
}

/**
 * Ícones de tipo do jogo (/img/tipos/*.svg). Passe `types` (chaves do jogo ou texto "Fogo/Voador")
 * ou a espécie (`id`/`name`) para buscar no catálogo.
 */
export function TypeIcons({ types, id, name, size = 16 }: { types?: string[] | string | null; id?: number | null; name?: string | null; size?: number }) {
  const data = useGameData();
  const list = Array.isArray(types) ? types : types ? parseTypes(types) : speciesTypes(data, { id, name });
  if (!list.length) return null;
  const label = list.map((t) => TYPE_PT[t] ?? t).join('/');
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" role="img" aria-label={`Tipo ${label}`} title={label}>
      {list.map((t) => <GameImg key={t} src={typeIcon(t)} size={size} />)}
    </span>
  );
}
