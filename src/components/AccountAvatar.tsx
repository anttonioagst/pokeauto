import type { AccountView } from '../../shared/types';
import { useTrainerPortrait } from '../lib/trainerSprite';
import { PokemonSprite } from './GameIcon';

/**
 * Foto da conta: o treinador como o jogo desenha; sem retrato, o pokémon em campo; sem nada, a inicial.
 * `dot` é a classe de cor do estado (ponto no canto). O nome vem em texto ao lado, então a imagem é decorativa.
 */
export function AccountAvatar({ account, size = 28, dot, ring = 'border-sidebar' }: {
  account: AccountView; size?: number; dot?: string; ring?: string;
}) {
  const portrait = useTrainerPortrait(account.avatar);
  const active = account.trainer?.active;
  const dotSize = Math.max(8, Math.round(size * 0.34));
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }} aria-hidden>
      <span className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-strong">
        {portrait ? (
          <img src={portrait} alt="" width={size} height={size} className="h-full w-full object-cover [image-rendering:pixelated]" draggable={false} />
        ) : active ? (
          <PokemonSprite name={active.looktype ?? active.name} size={Math.round(size * 1.15)} />
        ) : (
          <span className="font-semibold text-ink-2" style={{ fontSize: Math.round(size * 0.43) }}>{account.label.trim().charAt(0).toUpperCase() || '?'}</span>
        )}
      </span>
      {dot && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 rounded-full border-2 ${ring} ${dot}`}
          style={{ width: dotSize, height: dotSize }}
        />
      )}
    </span>
  );
}
