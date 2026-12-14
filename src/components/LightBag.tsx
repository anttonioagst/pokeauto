import { Flame, Zap } from 'lucide-react';
import type { BagView } from '../../shared/types';
import { assetUrl } from '../lib/gameIcons';
import { fmt, fmtCompact } from '../lib/store';
import { useNow } from './AccountFarmCard';
import { PlatformIcon } from './BrandIcons';
import { BallImage, GameImg, ItemImage, PokemonSprite, TypeIcons } from './GameIcon';

/** Tempo que falta, curto como o jogo (tempoCurto): "2 h 05", "14 min", "40 s". */
function left(ms: number): string {
  if (ms <= 0) return 'acabando';
  const min = Math.floor(ms / 60_000);
  if (min >= 60 * 24) return `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`;
  if (min >= 60) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
  if (min >= 1) return `${min} min`;
  return `${Math.max(1, Math.round(ms / 1000))} s`;
}

const pct = (m: number) => `${m >= 1 ? '+' : ''}${Math.round((m - 1) * 100)}%`;

/** Bloco do painel: cartão com título em negrito, no lugar dos divisores. */
export function Block({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-line-subtle bg-raised p-3">
      <h4 className="flex min-w-0 items-baseline justify-between gap-2 text-xs"><span className="shrink-0 whitespace-nowrap font-bold text-ink">{title}</span>{aside && <span className="min-w-0 truncate text-right text-mute">{aside}</span>}</h4>
      {children}
    </section>
  );
}

/** Item da mochila num vão do jogo: ícone grande, quantidade no canto. `inUse` = o auto do jogo usa este item. */
function BagSlot({ icon, qty, name, inUse, why }: { icon: React.ReactNode; qty: number; name: string; inUse: boolean; why: string }) {
  return (
    <li
      title={`${name}: ${fmt(qty)}${inUse ? ` · ${why}` : ''}`}
      className={`pa-slot relative grid size-12 place-items-center rounded-md ${inUse ? 'ring-1 ring-brand/70' : ''}`}
    >
      {icon}
      <span className={`pa-stat absolute bottom-0.5 right-1 text-xs [text-shadow:0_1px_0_var(--color-wood-line),0_0_2px_var(--color-wood-line)] ${qty === 0 ? 'text-warn' : 'text-ink'}`}>{fmtCompact(qty)}</span>
      <span className="sr-only">{name}</span>
    </li>
  );
}

function HpBar({ hp, maxHp }: { hp: number | null; maxHp: number | null }) {
  if (hp === null || !maxHp) return null;
  const f = Math.max(0, Math.min(1, hp / maxHp));
  // Mesmo corte do jogo (barra "baixo" abaixo de 35%).
  const tone = hp <= 0 ? 'bg-danger' : f < 0.35 ? 'bg-warn' : 'bg-ok';
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="HP" aria-valuenow={Math.round(f * 100)} aria-valuemin={0} aria-valuemax={100}>
      <span className={`block h-full rounded-full ${tone}`} style={{ width: `${f * 100}%` }} />
    </span>
  );
}

function BoostIcon({ b }: { b: BagView['boosts'][number] }) {
  if (b.kind === 'twitch' || b.kind === 'kick') return <PlatformIcon platform={b.kind} size={14} />;
  if (b.kind === 'event') return <Zap size={14} className="text-warn" aria-hidden />;
  if (b.kind === 'sacrifice') return <Flame size={14} className="text-danger" aria-hidden />;
  return <GameImg src={assetUrl(b.icon)} size={16} />;
}

/** Mochila, time e bônus no Modo Leve: o essencial do HUD do jogo sem abrir a janela. */
export function LightBag({ bag }: { bag: BagView }) {
  const now = useNow(15_000);
  const boosts = bag.boosts.filter((b) => b.pausedMs !== null || b.until === null || b.until > now);
  const xp = bag.xpMult;
  const xpOn = !!xp && (Math.abs(xp.trainer - 1) > 1e-3 || Math.abs(xp.pokemon - 1) > 1e-3);
  return (
    <>
      {bag.team.length > 0 && (
        <Block title="Time" aside={`${bag.team.length}/6`}>
          <ul className="grid grid-cols-1 gap-2 @min-[20rem]:grid-cols-2 @min-[34rem]:grid-cols-3">
            {bag.team.map((p) => (
              <li key={p.id || p.name} className={`flex min-w-0 items-center gap-2.5 rounded-md p-1.5 ${p.active ? 'bg-hover ring-1 ring-line-active' : ''}`} title={`${p.shiny ? 'Shiny ' : ''}${p.name} Nv ${fmt(p.level)}${p.hp !== null && p.maxHp ? ` · HP ${fmt(Math.max(0, p.hp))}/${fmt(p.maxHp)}` : ''}${p.active ? ' · em campo' : ''}`}>
                <span className="pa-slot relative grid size-12 shrink-0 place-items-center rounded-md">
                  <PokemonSprite name={p.looktype ?? p.name} size={40} />
                  {p.shiny && <span className="absolute -right-1 -top-1 text-xs text-gold" aria-label="shiny">★</span>}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className={`truncate text-body font-semibold ${p.active ? 'text-ink' : 'text-ink-2'}`}>{p.name}</span>
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-ink-2">
                    <TypeIcons name={p.name} size={14} />
                    <span>Nv <b className="pa-stat text-ink-2">{fmt(p.level)}</b></span>
                    {p.active && <span className="text-ok">em campo</span>}
                  </span>
                  {p.starter && bag.starterProgress && (
                    <span className="text-xs text-ink-2" title="Abates do inicial registrados pelo jogo. A estimativa usa o ritmo medido na hunt atual.">
                      {bag.starterProgress.remaining === 0 ? 'Ao2 · meta atingida' : `Ao2 · ${fmt(bag.starterProgress.kills)}/${fmt(bag.starterProgress.target)}`}
                      {bag.starterProgress.remaining > 0 && bag.starterProgress.etaMs !== null && ` · ~${left(bag.starterProgress.etaMs)}`}
                    </span>
                  )}
                  {p.fieldKills != null && <span className="text-xs text-ink-2">{fmt(p.fieldKills)} {p.fieldKills === 1 ? 'abate observado' : 'abates observados'}</span>}
                  <HpBar hp={p.hp} maxHp={p.maxHp} />
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}

      <Block title="Mochila" aside={bag.autoBall ? 'contorno = usado pelo auto do jogo' : undefined}>
        {bag.balls.length + bag.heals.length === 0 ? (
          <p className="text-body text-mute">Sem bolas, poções nem revives.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5" aria-label="Bolas, poções e revives">
            {bag.balls.map((b) => <BagSlot key={`b${b.id}`} icon={<BallImage id={b.id} size={26} />} qty={b.qty} name={b.name} inUse={b.inUse} why="na lista do auto-ball" />)}
            {bag.heals.map((h) => <BagSlot key={`i${h.id}`} icon={<ItemImage id={h.id} name={h.name} size={26} />} qty={h.qty} name={h.name} inUse={h.inUse} why={h.revive ? 'o auto do jogo revive com ele' : 'o auto do jogo cura com ela'} />)}
          </ul>
        )}
      </Block>

      <Block title="Bônus ativos" aside={xpOn ? <span className="pa-num text-ink-2" title={`XP do treinador ×${xp!.trainer.toFixed(2)}, XP dos pokémons ×${xp!.pokemon.toFixed(2)}`}>XP {pct(xp!.trainer)}{Math.abs(xp!.trainer - xp!.pokemon) > 1e-3 ? ` · pokémon ${pct(xp!.pokemon)}` : ''}</span> : undefined}>
        {boosts.length === 0 ? (
          <p className="text-body text-mute">Nenhum bônus ativo.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {boosts.map((b) => (
              <li key={b.key} className="flex items-center gap-1.5 rounded-md bg-hover px-2 py-1.5 text-xs" title={b.pausedMs ? 'Pausado (Safári): volta a contar quando sair' : undefined}>
                <BoostIcon b={b} />
                <span className="font-semibold text-ink">{b.label}</span>
                <span className="pa-num text-ink-2">{b.pausedMs ? `pausado · ${left(b.pausedMs)}` : b.until ? left(b.until - now) : 'ativo'}</span>
              </li>
            ))}
          </ul>
        )}
      </Block>
    </>
  );
}
