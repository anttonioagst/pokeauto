import { useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/shadcn/button';
import { Field, FieldGroup, FieldLabel } from '@/components/shadcn/field';
import { Input } from '@/components/shadcn/input';
import { NativeSelect, NativeSelectOption } from '@/components/shadcn/native-select';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import { ChevronDown } from 'lucide-react';
import { parsePurchaseGoal, type PurchaseGoalInput, type PurchaseGoalView } from '../../../shared/purchase-goal';
import type { AccountView } from '../../../shared/types';
import { DialogShell } from '../DialogShell';
import { FarmSection } from './parts';

const fmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const guide = 'https://pokeidle.blog.br/onde-upar-pokeidle/';
const outland = 'https://x.com/Forbiddenwr/status/2131643832512971004/photo/1';
const upgrades = 'https://x.com/sagedesempregad/status/2119836923774537909';

function strategy(account: AccountView) {
  const active = account.farm?.current?.context.active?.speciesId;
  if ((account.level ?? 0) >= 150 && active === 9) return { text: 'Com Blastoise, compare Rhydon e Outland 1. Meça Gold líquido e drops em separado.', url: outland };
  if ((account.level ?? 0) < 150 && active === 6) return { text: 'Com Charizard, compare Parasect e Magneton pelo XP/h até o nível 150.', url: guide };
  if ((account.level ?? 0) < 150 && active === 3) return { text: 'Com Venusaur, compare Onix e Rhydon pelo XP/h e pelo consumo.', url: guide };
  return null;
}

export function PurchaseGoalCard({ account }: { account: AccountView }) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const view = account.purchaseGoal;
  if (!view) return null;
  const save = window.pokeauto.autopilot.setPurchaseGoal;
  if (!save) return null;
  const goal = view.goal;
  const pending = goal?.state === 'pending';
  const tip = strategy(account);
  const details = goal?.state === 'active' || pending;
  return (
    <FarmSection variant="card" title="Meta de compra" side={
      <Button ref={trigger} variant="outline" size="sm" disabled={pending} onClick={() => setEditing(true)}>
        {view.suggestion ? 'Usar sugestão' : goal ? 'Editar meta' : 'Definir meta'}
      </Button>
    }>
      {goal ? (
        <div className="flex flex-col gap-1">
          {view.suggestion && <p className="text-sm text-muted-foreground">{view.suggestion}</p>}
          <p className="font-medium">{goal.quantity} × {view.itemName}</p>
          <p className="text-sm text-muted-foreground">
            {details && view.cost !== null && <>{fmt.format(view.cost)} Gold {view.quoteSource === 'manual' ? '(cotação manual)' : view.quoteSource === 'market' ? '(ofertas lidas)' : '(NPC)'} · </>}
            {view.status}
          </p>
          {details && view.missingGold !== null && view.missingGold > 0 && (
            <p className="text-sm text-muted-foreground">
              Faltam {fmt.format(view.missingGold)} Gold
              {view.route && <> · {account.hunts.find(h => h.slug === view.route)?.name ?? view.route}</>}
              {' · '}{view.minutes === null ? 'Aguardando leitura de Gold líquido' : `~${fmt.format(view.minutes)} min no ritmo atual`}
            </p>
          )}
        </div>
      ) : <p className="text-sm text-muted-foreground">Escolha um item e quanto você aceita pagar em Gold.</p>}
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm"><ChevronDown data-icon="inline-start" /> Estratégias para testar</Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-2 pt-2 text-sm text-muted-foreground">
          {tip && <p>{tip.text} <a className="underline" href={tip.url} target="_blank" rel="noreferrer">Fonte</a></p>}
          <p>Teste AoE se limpar ondas demora, bicicleta se o deslocamento pesa e XP Share grátis antes de investir em casa. <a className="underline" href={upgrades} target="_blank" rel="noreferrer">Relato no X</a></p>
        </CollapsibleContent>
      </Collapsible>
      {editing && <GoalEditor key={account.id} view={view} save={input => save(account.id, input)} close={() => { setEditing(false); requestAnimationFrame(() => trigger.current?.focus()); }} />}
    </FarmSection>
  );
}

function GoalEditor({ view, save, close }: {
  view: PurchaseGoalView;
  save: (input: PurchaseGoalInput | null) => ReturnType<NonNullable<Window['pokeauto']['autopilot']['setPurchaseGoal']>>;
  close: () => void;
}) {
  const id = useId();
  const goal = view.goal;
  const [source, setSource] = useState(goal?.source ?? 'npc');
  const [npc, setNpc] = useState(goal?.source === 'npc' ? `${goal.kind}:${goal.itemId}` : '');
  const [market, setMarket] = useState(goal?.source === 'market' ? String(goal.itemId) : '');
  const [qty, setQty] = useState(String(goal?.quantity ?? 1));
  const [limit, setLimit] = useState(view.suggestion ? String(view.cost ?? '') : goal ? String(goal.maxGold) : '');
  const [quote, setQuote] = useState(goal?.marketQuote ? String(goal.marketQuote) : '');
  const [action, setAction] = useState<PurchaseGoalInput['action']>(!view.suggestion && goal?.state === 'active' ? goal.action : 'preview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const npcItem = view.options.find(x => `${x.kind}:${x.id}` === npc);

  async function send(input: PurchaseGoalInput | null) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await save(input);
      if (result.ok) close();
      else setError(result.message);
    } catch {
      setError('Falha ao salvar a meta.');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const input = parsePurchaseGoal({
      source, kind: source === 'npc' ? npcItem?.kind : 'item',
      itemId: source === 'npc' ? npcItem?.id : Number(market),
      quantity: Number(qty), maxGold: Number(limit), action,
      ...(source === 'market' && action !== 'lot' && quote ? { marketQuote: Number(quote) } : {}),
    });
    if (!input) { setError('Confira o item, a quantidade e o limite em Gold.'); return; }
    void send(input);
  }

  return (
    <DialogShell title="Meta de compra" onClose={() => { if (!busy) close(); }}>
      <form onSubmit={submit} className="flex flex-col gap-4 px-6 py-5">
        <FieldGroup className="gap-3">
          <Field>
            <FieldLabel htmlFor={id + '-source'}>Onde comprar</FieldLabel>
            <NativeSelect id={id + '-source'} value={source} onChange={e => {
              setSource(e.target.value === 'market' ? 'market' : 'npc');
              setAction('preview');
              setError('');
            }}>
              <NativeSelectOption value="npc">Loja do NPC</NativeSelectOption>
              <NativeSelectOption value="market">Mercado da Comunidade</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor={id + '-item'}>{source === 'npc' || view.marketOptions.length ? 'Item' : 'ID do item no Mercado'}</FieldLabel>
            {source === 'npc' ? (
              <NativeSelect id={id + '-item'} required value={npc} onChange={e => setNpc(e.target.value)}>
                <NativeSelectOption value="">{view.options.length ? 'Selecione o item' : 'Catálogo disponível no Modo Leve'}</NativeSelectOption>
                {view.options.map(x => <NativeSelectOption key={`${x.kind}:${x.id}`} value={`${x.kind}:${x.id}`}>{x.name} · {fmt.format(x.price)} Gold/un.</NativeSelectOption>)}
              </NativeSelect>
            ) : view.marketOptions.length ? (
              <NativeSelect id={id + '-item'} required value={market} onChange={e => { setMarket(e.target.value); setAction('preview'); }}>
                <NativeSelectOption value="">Selecione o item</NativeSelectOption>
                {market && !view.marketOptions.some(x => String(x.id) === market) && <NativeSelectOption value={market}>Item #{market} (fora do catálogo atual)</NativeSelectOption>}
                {view.marketOptions.map(x => <NativeSelectOption key={x.id} value={x.id}>{x.name}</NativeSelectOption>)}
              </NativeSelect>
            ) : <Input id={id + '-item'} required type="number" min={1} step={1} value={market} onChange={e => { setMarket(e.target.value); setAction('preview'); }} />}
          </Field>
          <Field>
            <FieldLabel htmlFor={id + '-qty'}>Quantidade</FieldLabel>
            <Input id={id + '-qty'} required type="number" min={1} max={9999} step={1} value={qty} onChange={e => setQty(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={id + '-limit'}>Limite total em Gold</FieldLabel>
            <Input id={id + '-limit'} required type="number" min={1} step={1} value={limit} onChange={e => setLimit(e.target.value)} />
          </Field>
          {source === 'market' && action !== 'lot' && (
            <Field>
              <FieldLabel htmlFor={id + '-quote'}>Cotação manual do lote em Gold (opcional)</FieldLabel>
              <Input id={id + '-quote'} type="number" min={1} step={1} value={quote} onChange={e => setQuote(e.target.value)} />
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor={id + '-action'}>Ação</FieldLabel>
            <NativeSelect id={id + '-action'} value={action} onChange={e => {
              const next = e.target.value;
              setAction(next === 'lot' || next === 'buy' || next === 'farm' ? next : 'preview');
            }}>
              <NativeSelectOption value="preview">Simular</NativeSelectOption>
              <NativeSelectOption value="farm">Farmar Gold para eu comprar</NativeSelectOption>
              {source === 'market' && ['70011', '70013'].includes(market) && <NativeSelectOption value="lot">Farmar e comprar os fragmentos faltantes</NativeSelectOption>}
              {source === 'npc' && <NativeSelectOption value="buy">Farmar e comprar no NPC</NativeSelectOption>}
            </NativeSelect>
          </Field>
        </FieldGroup>
        {action === 'lot' && <p className="text-sm text-muted-foreground">Autoriza um lote de até {fmt.format(Number(limit) || 0)} Gold nesta conta. Exige Mercado e Sniper ativos fora da simulação. Respeita a reserva e os tetos diários do Mercado e do Sniper. A montagem fica por sua conta.</p>}
        {action === 'buy' && <p className="text-sm text-muted-foreground">Ao autorizar, a conta pode gastar até {fmt.format(Number(limit) || 0)} Gold nesta meta, dentro do teto da Economia.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {goal && !view.suggestion && <Button type="button" variant="ghost" disabled={busy} onClick={() => void send(null)}>Remover meta</Button>}
          <Button type="submit" disabled={busy}>{busy ? 'Salvando…' : action === 'buy' || action === 'lot' ? 'Autorizar compra' : 'Salvar meta'}</Button>
        </div>
      </form>
    </DialogShell>
  );
}
