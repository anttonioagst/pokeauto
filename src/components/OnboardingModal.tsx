import { useState } from 'react';
import { KickIcon, TwitchIcon } from './BrandIcons';
import { DialogShell } from './DialogShell';
import { cn } from '@/lib/utils';
import { Button } from './ui';

const STEPS: { title: string; body: React.ReactNode }[] = [
  {
    title: 'Bem-vindo ao PokeAuto',
    body: (
      <p className="text-sm text-ink-2">O PokeAuto roda até 4 contas do PokeIdle ao mesmo tempo, em sessões isoladas, e mostra o que cada uma está fazendo. Tudo fica neste computador. O app usa só ações que o próprio jogo oferece.</p>
    ),
  },
  {
    title: 'Contas lado a lado',
    body: (
      <div className="flex flex-col gap-2 text-sm text-ink-2">
        <p>Em <b className="font-medium text-ink">Meus jogos</b>, adicione uma conta com o botão + e entre no jogo dentro dela.</p>
        <p>Na tela de contas, escolha entre <b className="font-medium text-ink">Foco</b> (uma grande), <b className="font-medium text-ink">Grade</b> (2×2) e <b className="font-medium text-ink">Colunas</b>. Depois do login, o <b className="font-medium text-ink">Modo Leve</b> fecha a janela do jogo e mantém a conta por WebSocket, gastando bem menos RAM.</p>
      </div>
    ),
  },
  {
    title: 'Extensões em 3 passos',
    body: (
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-ink-2">
        <li>Abra <b className="font-medium text-ink">Extensões</b> na barra lateral.</li>
        <li>Escolha a conta que vai usar a extensão.</li>
        <li>Ligue <b className="font-medium text-ink">Barra /hunt</b>: a troca rápida de hunt aparece no topo da conta, no Modo Leve.</li>
      </ol>
    ),
  },
  {
    title: 'Farming oficial',
    body: (
      <div className="flex flex-col gap-3 text-sm text-ink-2">
        <p>Em <b className="font-medium text-ink">Farming</b>, o PokeAuto abre o player oficial da Twitch ou da Kick, mudo e fora da tela. É reprodução real, sem viewers falsos. Fica desligado até você ativar.</p>
        <ul className="flex flex-col gap-2">
          <li className="flex items-center gap-2.5 rounded-sm border border-line-subtle bg-recess px-3 py-2"><TwitchIcon size={16} /><span>Conecte a conta da Twitch para os pontos de canal irem para o seu perfil.</span></li>
          <li className="flex items-center gap-2.5 rounded-sm border border-line-subtle bg-recess px-3 py-2"><span className="flex w-4 justify-center"><KickIcon size={13} /></span><span>Na Kick é igual: botão Conectar conta, na aba Kick.</span></li>
        </ul>
        <p className="text-xs">O login acontece na página oficial de cada site. O PokeAuto nunca vê nem guarda sua senha.</p>
      </div>
    ),
  },
];

export function OnboardingModal({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const last = i === STEPS.length - 1;
  const step = STEPS[i];
  return (
    <DialogShell title="Tutorial" onClose={onClose} width="max-w-xl">
      <div className="px-6 pb-6 pt-3">
        <div className="mb-1 text-xs tabular-nums text-mute">Passo {i + 1} de {STEPS.length}</div>
        <h3 tabIndex={-1} data-autofocus className="mb-3 text-balance text-lg font-semibold text-ink outline-none">{step.title}</h3>
        <div className="min-h-36">{step.body}</div>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-1.5" aria-hidden>{STEPS.map((_, n) => <span key={n} className={cn('h-1.5 w-5 rounded-full', n === i ? 'bg-brand' : 'bg-strong')} />)}</div>
          <div className="flex gap-2">
            {!last && <Button variant="ghost" onClick={onClose}>Pular</Button>}
            {i > 0 && <Button onClick={() => setI(i - 1)}>Voltar</Button>}
            <Button variant="primary" onClick={() => (last ? onClose() : setI(i + 1))}>{last ? 'Concluir' : 'Próximo'}</Button>
          </div>
        </div>
      </div>
    </DialogShell>
  );
}
