import { useState } from 'react';
import type { Snapshot } from '../../shared/types';
import { DialogShell } from './DialogShell';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/shadcn/field';
import { Input } from '@/components/shadcn/input';
import { Banner } from './kit';
import { Button } from './ui';

export function AddAccountModal({ snap, onClose, onAdded }: { snap: Snapshot; onClose: () => void; onAdded: () => void }) {
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const count = snap.accounts.length;
  const full = count >= snap.maxAccounts;

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await window.pokeauto.accounts.add(label.trim());
      if (!r.ok) { setError(r.error ?? 'Não foi possível adicionar a conta.'); return; }
      onAdded();
    } catch {
      setError('Não foi possível adicionar a conta.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogShell title="Adicionar conta" onClose={onClose}>
      <form className="px-6 pb-6 pt-3" onSubmit={(e) => { e.preventDefault(); if (!full && !busy) void submit(); }}>
        <p className="mb-4 text-sm text-ink-2">PokeIdle, numa sessão isolada só deste computador. Depois de criar, entre no jogo dentro dela.</p>
        <FieldGroup>
          <Field data-disabled={full || undefined}>
            <FieldLabel htmlFor="add-account-name">Nome da conta</FieldLabel>
            <Input
              id="add-account-name"
              data-autofocus={full ? undefined : ''}
              placeholder={`Conta ${count + 1}`}
              maxLength={40}
              value={label}
              disabled={full}
              aria-invalid={!!error || undefined}
              onChange={(e) => { setLabel(e.target.value); setError(''); }}
            />
            <FieldDescription className="text-xs">O nick do jogo é lido do login.</FieldDescription>
          </Field>
        </FieldGroup>
        <div className="mt-4 flex items-center justify-between text-xs">
          <span className="tabular-nums text-mute">{count} de {snap.maxAccounts} contas</span>
          {full && <span className="text-warn">Limite do jogo atingido</span>}
        </div>
        {error && <Banner className="mt-3" tone="danger" title={error} />}
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" type="submit" disabled={full || busy}>{busy ? 'Adicionando…' : 'Adicionar conta'}</Button>
        </div>
      </form>
    </DialogShell>
  );
}
