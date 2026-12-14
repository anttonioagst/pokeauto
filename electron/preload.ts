import { contextBridge, ipcRenderer } from 'electron';
import type { PokeautoApi, Snapshot } from '../shared/types';

import { applyDelta, STATE_DELTA, STATE_UPDATE, type StateDelta } from './state-push';

// Listen before did-finish-load, even if React mounts later. Keep the public
// onState contract and let the store cross contextBridge with only the delta.
let latest: Snapshot | undefined;
const listeners = new Set<(state: Snapshot) => void>();
type Subscribe = (full: (state: Snapshot) => void, patch: (delta: StateDelta) => void) => () => void;
const streams = new Set<{ full: (state: Snapshot) => void; patch: (delta: StateDelta) => void }>();
const baseline = (state: Snapshot) => {
  latest = state;
  for (const stream of streams) stream.full(state);
  for (const cb of listeners) cb(state);
};
ipcRenderer.on(STATE_UPDATE, (_, state: Snapshot) => baseline(state));
ipcRenderer.on(STATE_DELTA, (_, delta: StateDelta) => {
  if (!latest) return; // Reload in flight. did-finish-load forces a fresh baseline.
  try {
    latest = applyDelta(latest, delta);
  } catch {
    // Out of step with main: drop deltas until a full snapshot replaces the baseline.
    latest = undefined;
    void ipcRenderer.invoke('state:get').then((state: Snapshot) => { if (!latest) baseline(state); }).catch(() => undefined);
    return;
  }
  for (const stream of streams) stream.patch(delta);
  for (const cb of listeners) cb(latest);
});

const api: PokeautoApi & { subscribeState: Subscribe } = {
  getState: () => ipcRenderer.invoke('state:get'),
  subscribeState: (full, patch) => {
    const stream = { full, patch };
    streams.add(stream);
    if (latest) full(latest);
    return () => { streams.delete(stream); };
  },
  onState: (cb) => {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
  },
  onTick: (cb) => {
    const h = () => cb();
    ipcRenderer.on('state:tick', h);
    return () => ipcRenderer.removeListener('state:tick', h);
  },
  accounts: {
    add: (label) => ipcRenderer.invoke('accounts:add', label),
    remove: (id, opts) => ipcRenderer.invoke('accounts:remove', id, opts),
    restore: (id) => ipcRenderer.invoke('accounts:restore', id),
    setActive: (id, active) => ipcRenderer.invoke('accounts:setActive', id, active),
    setMuted: (id, muted) => ipcRenderer.invoke('accounts:setMuted', id, muted),
    select: (id) => ipcRenderer.invoke('accounts:select', id),
    rename: (id, label) => ipcRenderer.invoke('accounts:rename', id, label),
    setMode: (id, mode) => ipcRenderer.invoke('accounts:setMode', id, mode),
    reload: (id) => ipcRenderer.invoke('accounts:reload', id),
    reconnect: (id) => ipcRenderer.invoke('accounts:reconnect', id),
    selectHunt: (id, slug) => ipcRenderer.invoke('accounts:selectHunt', id, slug),
    cancelHunt: (id) => ipcRenderer.invoke('accounts:cancelHunt', id),
  },
  automation: {
    setRoutines: (id, patch) => ipcRenderer.invoke('automation:setRoutines', id, patch),
    setSniper: (id, patch) => ipcRenderer.invoke('automation:setSniper', id, patch),
    pause: (id, paused) => ipcRenderer.invoke('automation:pause', id, paused),
    resume: (id) => ipcRenderer.invoke('automation:resume', id),
  },
  settings: { set: (patch) => ipcRenderer.invoke('settings:set', patch) },
  extensions: { set: (id, patch) => ipcRenderer.invoke('extensions:set', id, patch) },
  market: {
    set: (id, patch) => ipcRenderer.invoke('market:set', id, patch),
    setBadges: (enabled) => ipcRenderer.invoke('market:setBadges', enabled),
  },
  economy: { set: (id, patch) => ipcRenderer.invoke('economy:set', id, patch) },
  autopilot: {
    set: (id, patch) => ipcRenderer.invoke('autopilot:set', id, patch),
    setProgression: (id, patch) => ipcRenderer.invoke('autopilot:setProgression', id, patch),
    setPurchaseGoal: (id, goal) => ipcRenderer.invoke('autopilot:setPurchaseGoal', id, goal),
    resetMeasurement: (id, expectedVisitId) => ipcRenderer.invoke('autopilot:resetMeasurement', id, expectedVisitId),
  },
  lives: {
    set: (patch) => ipcRenderer.invoke('lives:set', patch),
    sync: (platform) => ipcRenderer.invoke('lives:sync', platform),
    setPlatform: (platform, patch) => ipcRenderer.invoke('lives:setPlatform', platform, patch),
    googleSessions: () => ipcRenderer.invoke('lives:googleSessions'),
    addChannel: (input, defaultPlatform) => ipcRenderer.invoke('lives:addChannel', input, defaultPlatform),
    removeChannel: (platform, slug) => ipcRenderer.invoke('lives:removeChannel', platform, slug),
    connect: (platform, opts) => ipcRenderer.invoke('lives:connect', platform, opts),
    disconnect: (platform) => ipcRenderer.invoke('lives:disconnect', platform),
    checkAuth: (platform) => ipcRenderer.invoke('lives:checkAuth', platform),
    redeemNow: (platform, slug, rewardId) => ipcRenderer.invoke('lives:redeemNow', platform, slug, rewardId),
    resumeRedeem: (platform) => ipcRenderer.invoke('lives:resumeRedeem', platform),
    skipChannel: (platform, slug) => ipcRenderer.invoke('lives:skipChannel', platform, slug),
  },
  insights: { get: () => ipcRenderer.invoke('insights:get') },
  activity: { events: () => ipcRenderer.invoke('activity:events') },
  vote: {
    open: () => ipcRenderer.invoke('vote:open'),
    onVoted: (cb) => {
      const h = (_: unknown, info: { ts: number; via: string }) => cb(info);
      ipcRenderer.on('vote:voted', h);
      return () => ipcRenderer.removeListener('vote:voted', h);
    },
  },
  alerts: {
    setConfig: (patch) => ipcRenderer.invoke('alerts:setConfig', patch),
    test: () => ipcRenderer.invoke('alerts:test'),
  },
  ui: {
    setTab: (tab) => ipcRenderer.send('ui:setTab', tab),
    setBounds: (b) => ipcRenderer.send('ui:setBounds', b),
    setViewBounds: (b) => ipcRenderer.send('ui:setViewBounds', b),
    setVisibleAccounts: (ids) => ipcRenderer.send('ui:setVisibleAccounts', ids),
    setFloatingReport: (open) => ipcRenderer.send('ui:setFloatingReport', open),
    openExternal: (url) => ipcRenderer.send('ui:openExternal', url),
  },
};

contextBridge.exposeInMainWorld('pokeauto', api);
