import { useSyncExternalStore } from 'react';
import errorUrl from '../assets/sounds/error.webm';
import notifyUrl from '../assets/sounds/notify.webm';
import successUrl from '../assets/sounds/success.webm';

/*
 * Sons de interface (feitos com earshot): só para ação intencional e resultado (sucesso, erro, aviso),
 * nunca em hover, rolagem ou coisa que acontece sozinha. Desligável em Configurações › Geral.
 */

export type SoundName = 'success' | 'error' | 'notify';
const URLS: Record<SoundName, string> = { success: successUrl, error: errorUrl, notify: notifyUrl };
const KEY = 'pokeauto.uiSounds';
const VOLUME = 0.35;

const listeners = new Set<() => void>();
const read = (): boolean => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };

export function soundsEnabled(): boolean { return read(); }

export function setSoundsEnabled(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* armazenamento indisponível: fica o padrão */ }
  for (const l of listeners) l();
}

export function useSoundsEnabled(): boolean {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, read);
}

const cache = new Map<SoundName, HTMLAudioElement>();

export function playSound(name: SoundName): void {
  if (!read()) return;
  let a = cache.get(name);
  if (!a) { a = new Audio(URLS[name]); a.volume = VOLUME; cache.set(name, a); }
  a.currentTime = 0;
  void a.play().catch(() => { /* sem foco ou sem saída de áudio: silêncio é aceitável */ });
}
