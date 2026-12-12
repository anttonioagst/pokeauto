import { Gamepad2 } from 'lucide-react';
// Marcas oficiais (paths de thesvg.org). `mono` pinta com currentColor para contextos neutros.
import { BrandMark } from './ui';
type BrandProps = { size?: number; className?: string; mono?: boolean };

export function TwitchIcon({ size = 16, className, mono }: BrandProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 2400 2800" className={className} aria-hidden="true" focusable="false">
      {!mono && <path fill="#fff" d="m2200 1300-400 400h-400l-350 350v-350H600V200h1600z" />}
      <g fill={mono ? 'currentColor' : '#9146ff'}>
        <path d="M500 0 0 500v1800h600v500l500-500h400l900-900V0H500zm1700 1300-400 400h-400l-350 350v-350H600V200h1600v1100z" />
        <path d="M1700 550h200v600h-200zm-550 0h200v600h-200z" />
      </g>
    </svg>
  );
}

/** Só o "K" do logotipo oficial da Kick (primeiro glifo do path). */
export function KickIcon({ size = 16, className, mono }: BrandProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 266.667 300" className={className} aria-hidden="true" focusable="false">
      <path
        fill={mono ? 'currentColor' : '#53fc18'}
        fillRule="evenodd"
        clipRule="evenodd"
        d="M0 0H100V66.6667H133.333V33.3333H166.667V0H266.667V100H233.333V133.333H200V166.667H233.333V200H266.667V300H166.667V266.667H133.333V233.333H100V300H0V0Z"
      />
    </svg>
  );
}

export function DiscordIcon({ size = 16, className, mono }: BrandProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 199" className={className} aria-hidden="true" focusable="false">
      <path
        fill={mono ? 'currentColor' : '#5865f2'}
        d="M216.856 16.597A208.502 208.502 0 0 0 164.042 0c-2.275 4.113-4.933 9.645-6.766 14.046-19.692-2.961-39.203-2.961-58.533 0-1.832-4.4-4.55-9.933-6.846-14.046a207.809 207.809 0 0 0-52.855 16.638C5.618 67.147-3.443 116.4 1.087 164.956c22.169 16.555 43.653 26.612 64.775 33.193A161.094 161.094 0 0 0 79.735 175.3a136.413 136.413 0 0 1-21.846-10.632 108.636 108.636 0 0 0 5.356-4.237c42.122 19.702 87.89 19.702 129.51 0a131.66 131.66 0 0 0 5.355 4.237 136.07 136.07 0 0 1-21.886 10.653c4.006 8.02 8.638 15.67 13.873 22.848 21.142-6.58 42.646-16.637 64.815-33.213 5.316-56.288-9.08-105.09-38.056-148.36ZM85.474 135.095c-12.645 0-23.015-11.805-23.015-26.18s10.149-26.2 23.015-26.2c12.867 0 23.236 11.804 23.015 26.2.02 14.375-10.148 26.18-23.015 26.18Zm85.051 0c-12.645 0-23.014-11.805-23.014-26.18s10.148-26.2 23.014-26.2c12.867 0 23.236 11.804 23.015 26.2 0 14.375-10.148 26.18-23.015 26.18Z"
      />
    </svg>
  );
}

export const PlatformIcon = ({ platform, ...p }: BrandProps & { platform: 'twitch' | 'kick' }) =>
  platform === 'twitch' ? <TwitchIcon {...p} /> : <KickIcon {...p} />;

/** "G" oficial do Google (4 cores). */
export function GoogleIcon({ size = 16, className }: Omit<BrandProps, 'mono'>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
      <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
      <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z" />
    </svg>
  );
}

/** Logo do PokeAuto: marca + wordmark. `compact` mostra só a marca (sidebar recolhida). */
export function PokeAutoLogo({ compact, size = 22 }: { compact?: boolean; size?: number }) {
  return (
    <span className="inline-flex items-center gap-2" aria-label="PokeAuto" role="img">
      <BrandMark size={size} />
      {!compact && (
        <span aria-hidden className="text-xl font-bold leading-none tracking-[-0.02em] text-ink">
          Poke<span className="text-brand">Auto</span>
        </span>
      )}
    </span>
  );
}

export function PokeIdleIcon({ size = 24, className = '' }: { size?: number; className?: string }) {
  return <Gamepad2 size={size} aria-hidden className={`shrink-0 ${className}`} />;
}
