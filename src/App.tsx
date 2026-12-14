import { useEffect, useRef, useState } from 'react';
import type { AccountsLayout, NavSection, SettingsSection } from '../shared/types';
import { AccountsView, openGameTab } from './components/AccountsView';
import { InventoryView } from './components/InventoryView';
import { ActivityView } from './components/ActivityView';
import { AddAccountModal } from './components/AddAccountModal';
import { AppLoading } from './components/AppStates';
import { CatalogView } from './components/CatalogView';
import { ExtensionsView } from './components/ExtensionsView';
import { FloatingReport } from './components/FloatingReport';
import { HomeView } from './components/HomeView';
import { LivesTab } from './components/LivesTab';
import { OnboardingModal } from './components/OnboardingModal';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { StatusBar } from './components/StatusBar';
import { VoteView } from './components/VoteView';
import { useUnreadActivity } from './components/shellData';
import { Toaster, onToast, toast } from './components/kit';
import { playSound } from './lib/sound';
import { useSnapshot } from './lib/store';

// Resultado de ação vira som (se ligado em Configurações › Geral): erro, aviso ou sucesso.
onToast((t) => playSound(t.tone === 'danger' ? 'error' : t.tone === 'warn' ? 'notify' : 'success'));

const isFloating = new URLSearchParams(window.location.search).get('mode') === 'floating';

export function App() {
  return isFloating ? <FloatingReport /> : <Main />;
}

function Main() {
  const snap = useSnapshot();
  const [section, setSection] = useState<NavSection>('home');
  const [layout, setLayout] = useState<AccountsLayout>('grid');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('account');
  const [adding, setAdding] = useState(false);
  const [tutorial, setTutorial] = useState(false);
  const unread = useUnreadActivity(snap, section);
  const bootAt = useRef(Date.now());
  const noticed = useRef(new Map<string, number>());
  useEffect(() => {
    if (!snap) return;
    const now = Date.now();
    for (const [key, at] of noticed.current) {
      if (now - at > 5 * 60_000) noticed.current.delete(key);
    }
    const recent = (ts: number) => ts >= bootAt.current && now - ts < 120_000;
    const announce = (key: string, title: string, detail: string) => {
      if (noticed.current.has(key)) return;
      noticed.current.set(key, now);
      toast({ tone: 'warn', title, detail, durationMs: 8000,
        action: { label: 'Ver drops e mochila', onClick: () => setSection('inventory') } });
    };
    for (const alert of snap.alerts) {
      if (!recent(alert.ts)) continue;
      if (alert.kind === 'shiny_seen') announce(`${alert.accountId}:seen:${alert.ts}`, 'Shiny avistado', `${alert.label} · ${alert.message}`);
      if (alert.kind === 'shiny') announce(`${alert.accountId}:caught:${alert.message}`, 'Shiny capturado', `${alert.label} · ${alert.message}`);
    }
    for (const account of snap.accounts) {
      for (const drop of account.recentDrops ?? []) {
        if (!recent(drop.ts)) continue;
        const market = drop.market;
        const evidence = market?.detail;
        const quoted = evidence && evidence.sales.n >= 3 && (evidence.net.unit ?? 0) * drop.qty >= 50_000;
        if (!quoted && drop.rarity !== 'raro') continue;
        const detail = `${account.label} · ${drop.name} ×${drop.qty}` + (quoted ? ` · ${Math.round(evidence.net.unit! * drop.qty).toLocaleString('pt-BR')} ouro líquido estimado` : '');
        announce(`${account.id}:drop:${drop.itemId}`, quoted ? 'Drop com valor de mercado' : 'Drop raro', detail);
      }
    }
  }, [snap]);

  const onboarding = !!snap && !snap.config.onboardingCompleted;
  const modalOpen = adding || tutorial || onboarding;

  // Views nativas ficam por cima do HTML: some com todas fora das contas ou com modal aberto.
  useEffect(() => { if (section !== 'accounts' || modalOpen) window.pokeauto.ui.setViewBounds({}); }, [section, modalOpen]);

  if (!snap) return <AppLoading />;

  const closeTutorial = () => { setTutorial(false); void window.pokeauto.settings.set({ onboardingCompleted: true }); };
  const scroll = section !== 'accounts';

  return (
    <div className="flex h-full bg-bg">
      <Sidebar snap={snap} section={section} onNavigate={setSection} onAdd={() => setAdding(true)} unread={unread} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* faixa de arrasto fixa: não rola junto com a tela */}
        <div className="drag h-8 shrink-0" aria-hidden />
        <main key={section} className={`min-h-0 min-w-0 flex-1 ${scroll ? 'overflow-y-auto overflow-x-hidden' : 'overflow-hidden'}`}>
          {section === 'home' && <HomeView snap={snap} unread={unread} onOpen={setSection} onAdd={() => setAdding(true)} />}
          {section === 'inventory' && <InventoryView snap={snap} />}
          {section === 'activity' && <ActivityView snap={snap} />}
          {section === 'catalog' && <CatalogView snap={snap} onOpen={setSection} onAddAccount={() => setAdding(true)} />}
          {section === 'vote' && <VoteView snap={snap} />}
          {section === 'accounts' && <AccountsView snap={snap} layout={layout} onLayout={setLayout} suspended={modalOpen} onNavigate={setSection} />}
          {(section === 'farming-twitch' || section === 'farming-kick') && (
            <LivesTab key={section} platform={section === 'farming-twitch' ? 'twitch' : 'kick'} />
          )}
          {section === 'extensions' && <ExtensionsView snap={snap} onOpenAutopilot={(id) => { openGameTab('autopilot'); void window.pokeauto.accounts.select(id); setSection('accounts'); }} />}
          {section === 'settings' && <SettingsView snap={snap} section={settingsSection} onSection={setSettingsSection} onTutorial={() => setTutorial(true)} onOpenActivity={() => setSection('activity')} />}
        </main>
        <StatusBar snap={snap} />
      </div>
      {adding && <AddAccountModal snap={snap} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); setSection('accounts'); }} />}
      {(tutorial || onboarding) && <OnboardingModal onClose={closeTutorial} />}
      <Toaster />
    </div>
  );
}
