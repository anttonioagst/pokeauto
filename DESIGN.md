# DESIGN.md — PokeAuto

> Living design brief. Sections 1–2 are product truth and intent; 3–12 are the visual system.
> Read order: tokens in code (`src/index.css`) → this file → antiwebslop / antislop / unslop defaults.
> Plan that started this file: `~/Developer/produtos/_material/pokeauto/docs/plano-design-ui-2026-12-11.md`.

## 1. Product truth
- **Users:** a pokeidle.io player running 1 to 4 accounts on a Mac (Windows later), with the app open for hours, often in the background. Glances at it, rarely reads it.
- **Purpose:** keep every account farming (Modo Leve or Visual), run the Autopilot, farm Twitch/Kick channel points and redeem game bonuses, and warn when something breaks.
- **Constraints:** desktop Electron window from 980 to 1920 px wide. Native game views (Modo Visual) sit **above** the HTML: on the Contas screen any HTML menu/popover must be native or collapse the views first (`ui.setViewBounds({})`), as modals do. Portuguese UI. Thermal budget: no continuous animation.
- **Success means:** at a glance the user knows "is everything running, and if not, what do I click". Every problem has one visible action.
- **Real content available:** the game's public assets through `pokeauto-asset://` (`src/lib/gameIcons.ts`): Pokémon atlas, item icons, balls, coins, boost icons, type badges, trophies, menu icons. Fake snapshot for previews: `_material/pokeauto/harness-design/`.

## 2. Design Read and surface types
Reading this as: an operations app for pokeidle players, dark neutral UI that speaks the game's visual language through its own sprites, on Electron + React 19 + Tailwind v4.

| Surface | Type | V | M | D |
|---|---|---|---|---|
| Every app screen | operate | 3 | 2 | 7 |
| Onboarding modal | read | 3 | 3 | 4 |

## 3. Visual direction and project bans
- **Show, don't narrate.** A state is a chip, a dot, a bar, a sprite or a big number with a short label. Explanations live in a tooltip or a collapsed "Detalhes" disclosure, never as a paragraph above the content.
- **The game's own art is our illustration.** Sprites, item icons, balls, coins, boost and type badges come from the game assets (pixelated rendering). No AI illustration, no emoji as icon.
- **Neutral graphite UI, color = meaning.** Violet is action and selection only. Game colors (XP blue, gold, rarity) mark game values only. Status colors mark state only.
- **Lucide for app chrome** (sidebar, tabs, buttons): kept by the owner's decision. Game icons for game things.
- Bans: purple gradients, tilted/decorative card collages, grid-paper backgrounds, rainbow icon lists, colored body text in logs, a red destructive button repeated on every row, paragraphs over 2 lines in an operate screen.

## 4. Color tokens

```design-tokens
fonts: Figtree, JetBrains Mono
colors: #0a0a0a, #141414, #181818, #1d1d1d, #1e1e1e, #242424, #292929, #333333, #fcfcfc, #adadad, #919191, #8a8a8a, #9b7bf7, #8b5cf6, #ad94fa, #4ade80, #fcd34d, #fca5a5, #7dd3fc, #6fc0f0, #3d8fd0, #ffd166, #5a3038, #2a0a12, #1a1216, #b9aeb3, #6bc96b, #5fb8f0, #be66ff, #ffc02e, #9146ff, #53fc18, #5865f2
radii: 2px, 4px, 6px, 8px, 10px, 9999px
```

| Token | Value | Job |
|---|---|---|
| `bg-app` / `bg` / `sidebar` | #0a0a0a / #181818 / #1e1e1e | window, page, sidebar |
| `panel` / `raised` / `strong` / `hover` / `recess` | #1d1d1d / #242424 / #292929 / #333333 / #141414 | surfaces in steps |
| `line-subtle` … `line-active` | white at 6 / 9 / 16 / 28 % | hairlines |
| `ink` / `ink-2` / `mute` | #fcfcfc / #adadad / #919191 | text (mute ≥ 4.9:1 up to #242424) |
| `dim` | #8a8a8a | only on bg / sidebar / panel (4.2:1 on #292929 fails) |
| `brand` / `primary` / `primary-foreground` | #9b7bf7 / #8b5cf6 / #0a0a0a | action, selection, focus ring (was `accent` / `accent-strong` / `on-accent`; renamed so shadcn's `accent` keeps its own job) |
| shadcn vars | `--background` bg · `--card` panel · `--popover` raised · `--secondary`/`--accent` strong · `--muted` raised · `--muted-foreground` mute · `--border` line · `--input` white 12 % · `--ring` #9b7bf7 · `--destructive` #fca5a5 · `--sidebar*` sidebar | mapped in `:root` of `src/index.css`; dark only (`<html class="dark">`) |
| `ok` / `warn` / `danger` / `info` | #4ade80 / #fcd34d / #fca5a5 / #7dd3fc | state only; each has `-bg` at 10 % |
| `xp` | #6fc0f0 | XP bars and XP numbers (game's `--xp-luz`) |
| `xp-deep` | #3d8fd0 | start of the XP bar gradient (game's `--xp`) |
| `wood` / `wood-line` / `slot` | #5a3038 / #2a0a12 / #1a1216 | trainer card language: wine header band (`pa-wood`), sunken slots (`pa-slot`), outlined nick (`pa-nick`) |
| `gold` | #ffd166 | gold values, shiny (game's `--seta`/`--shiny`) |
| `rar-comum` … `rar-lendaria` | #b9aeb3 / #6bc96b / #5fb8f0 / #be66ff / #ffc02e | item/drop/capture rarity, as dot or border only |
| `twitch` / `kick` / `discord` | brand | icons and per-platform bars only |

Measured contrast (text on `#292929` unless noted): ok 8.35, warn 10.09, danger 7.67, info 10.11 (on #1d1d1d), mute 4.93 (on #242424). Round 2: mute on `slot` 5.83, mute on the wood band 4.63, gold on `slot` 12.75, ok on ok/12 fill 8.22.

## 5. Typography
- Text and key numbers: the font Figtree (variable 300–900). Warmer and rounder than a neutral grotesk, still clear at 14 px on dark. Weights: 700 page/section/card titles and key numbers, 600 names and emphasis, 500 labels, 400 body.
- Big numbers: `pa-stat` = Figtree 700 with tabular figures, `text-lg` to `text-3xl`.
- Code and dense numeric data: the font JetBrains Mono (`pa-mono`, `pa-num`): times, /commands, logs, table cells, small counters. Not for big numbers.
- Scale (px): 30 `pa-h1` · 22 `pa-h2` · 16 `pa-h3` · 16 `text-md` · 15 `text-sm` nav and controls · 14 `text-body` body · 13 `text-xs` support · 12 `text-micro` labels. Nothing below 12 px.

## 6. Spacing and layout
- Scale: 4 · 8 · 12 · 16 · 24 · 32 · 48.
- Page: `pa-page` (max 1680, side padding 16–48). Cards react to their own width with container queries.
- Rows: nav 36, list rows 44–52, compact table rows 32.
- Window widths 980–1920: sidebar collapses below 1100, Objetivos becomes a drawer below 1000, no horizontal scroll, primary action visible at 1280×800 without scrolling.

## 7. Components
- Radius by role: 2 chart marks and legend swatches (`rounded-xs`) · 4 tiny marks · 6 controls (`rounded-sm`) · 8 rows and inner cards (`rounded-md`) · 10 panels and dialogs (`rounded-lg`) · full for pills, dots, avatars.
- Elevation: shadow only on overlays (dialog, menu, toast, drawer), which keep a hairline too: on a near-black UI the shadow alone does not separate them (lint `hairline-wide-shadow` is accepted there). Flat surfaces use borders.
- z-index: base 0 · sticky 10 · drawer 20 · menu 30 · dialog 50 · toast 60.
- Kit: shadcn/ui (style radix-nova, Radix primitives, MIT) in `src/components/shadcn/`, added with `npx shadcn@latest add`. `src/components/ui.tsx` and `kit.tsx` keep their old APIs as adapters: Card→Card, Button→Button, Toggle/Switch→Switch, Segmented→ToggleGroup, Select→NativeSelect, Chip→Badge, Meter→Progress, Tip→Tooltip, Details→Collapsible, Banner→Alert, EmptyState→Empty, Skeleton, RowMenu→DropdownMenu, toast→sonner, DialogShell→Dialog. Confirmations of no-return actions use AlertDialog; the drawer uses Sheet.
- Less on screen: one main number or state per card; the rest behind `Tip`, `Details` ("Ver mais", closed, content kept in the DOM) or tabs. Never hidden: pause, risk, real spending, read errors, account state.
- Trainer card (`TrainerCard.tsx`), the game's `.painel.treinador` brought over: `pa-wood` band with the portrait in a `pa-slot`, `pa-nick` name, "Nv" + XP gradient bar; coins and resources as slots (gold spans two, then diamonds, gems, wallet extras, Pokédex, PvP). Used on the Home farm card and on top of the Contas light panel.
- Contas light panel: cards (`Block`: raised surface, bold title, aside) instead of hairline dividers, content from the top. Team as roomy rows with a 48 px slot, bold name and HP bar; bag as 48 px slots with the quantity in the corner.
- Captures and drops (`LootFeed.tsx`): slot + name + level + grade chip (6 tiers mapped to rarity colors; the game's own band in the tooltip; server and official formula give the same number, no marker) + IV mini bars; market value on the right with a confidence dot; "Só as que valem" filter; "Aguardando dados" while the field is missing from the snapshot.
- Lives channel row: photo with the platform badge (red ring when live), balance in `pa-stat`, one pill per bonus with the progress as its background fill (missing / pronto / volta HH:MM).
- Pokémon sprites: the game's own outfit frame (front, frame 1) cropped tight and scaled with `image-rendering: pixelated` (`creaturePortrait` in `trainerSprite.ts`), in a 48 px `pa-slot`. The map-marker atlas is only the loading fallback; the Poké Ball is the no-art fallback.
- Type icons: `TypeIcons` draws the game's `/img/tipos/*.svg`; types come from `creatures.json` (`type1`/`type2`) or from Portuguese text ("Fogo/Voador") via `parseTypes`.
- Numbers never truncate: `pa-stat` values are `whitespace-nowrap`; the layout gives room (grid wraps, the widest number takes a full row) or the value is abbreviated with `fmtCompact` ("107,8 mil").
- Captures and drops keep the last 50 per account across restarts: rows before the current login sit under "Sessões anteriores"; times from other days read "ontem 14:20". Empty = never captured/dropped with the app, explained with a link to the Autopilot.
- Buttons: primary = violet fill; default = surface + border; ghost; danger lives inside menus and confirmations, not on every row.

## 8. Motion
- 120 ms hover/press, 160 ms enter (`pa-in`), 220 ms drawer; `ease-out`; opacity and transform only.
- Global `prefers-reduced-motion` kill switch in `index.css`. No looping animation except a single pulse on "starting" dots.

## 9. Sound
- Opt-in interface sounds for intentional actions and results only (success, error, notification), never hover or scroll. Toggle in Configurações › Geral. Made with earshot.

## 10. Imagery and content
- Imagery: game sprites and icons, pixelated, at native multiples (16/20/24/32/48). Extension covers and the PokeIdle cover stay.
- Voice: Portuguese, short, verbs on actions ("Reconectar", "Entrar na Twitch"), numbers over adjectives. No eyebrow, no dash as pause, no filler.

## 11. Do / Don't
| Do | Don't |
|---|---|
| Chip "Sem crédito até 18:40" | Paragraph explaining why credit stopped |
| XP bar in `xp` blue with % in mono | Violet bar for a game value |
| One state cell: dot + "Online" or "visto há 3 min" | Status repeated in a header and a fake address bar |
| "Remover" in the row menu, with confirmation and Undo | A red button on every row |
| Empty state with one action button | "Use o + em Meus jogos" without the button |

## 12. Decision log
- 2026-12-11 — Violet accent kept (identity chosen in commit 496b591), no gradient.
- 2026-12-11 — Lucide icons in sidebar and tabs kept (owner).
- 2026-12-11 — Game colors adopted only for game values: XP blue, gold, rarity tiers (from pokeidle.io `estilo.css`).
- 2026-12-11 — No new UI package in this round: primitives built in-house (owner OK).
- 2026-12-11 — Autopilot becomes a Contas tab; alert config only in Configurações › Notificações, history in Atividade; Home loses the tilted collage and grid; "Lives ao mesmo tempo" capped at 2 (Twitch/Kick credit 2 per account) (owner OK).
- 2026-12-11 — Color in feeds and logs only where it means something: alerts (danger) and good moments (gold, mythic, ok). Other categories use a neutral icon; text stays ink-2 (Activity, Autopilot decision log).
- 2026-12-11 — Long help moves into `Tip` (hover/focus) or `Details` (collapsed). Descriptions on cards clamp to two lines with the full text in `title`.
- 2026-12-11 — The fake address bar in Contas › Foco is replaced by one connection state cell (dot + word + mode).
- 2026-12-11 — Game icons used as data marks: `mini-xp-*` for XP, `moeda-ouro` for gold, balls for captures, `mini-shiny` for shinies, `menu-pokedex` for Pokédex, Pokémon sprites for team and capture target.
- 2026-12-11 — `slop-lint` icon-soup warnings in Autopilot, Lives and Settings are accepted: icons there are state marks, one per row or metric.

- 2026-12-11 — Round 2 (owner feedback): the font Figtree replaces the font Inter for text and key numbers; body 14 px, key numbers 700. JetBrains Mono only for code, times and dense counters.
- 2026-12-11 — Round 2: account cards speak the game's trainer card (wine band, sunken slots, outlined nick, coin slots). The app is the PokeIdle central: what the game shows, the app shows.
- 2026-12-11 — Round 2: UI built against the central data contract (`src/lib/central.ts`: wallet, trainerCard, recentCaptures, recentDrops, channel avatarUrl and bonusProgress), every field optional with a waiting/fallback state.
- 2026-12-11 — Round 2: Gold/h shows "medindo, faltam N min" plus the hunt ranking average as an estimate (`~`) during the Economy's first 10 min of battle, instead of "–".

- 2026-12-11 — Round 3: big Pokémon sprites from the game's outfit frames instead of the map atlas; game type icons on team and captures; Catálogo "Suas contas no PokeIdle" rebuilt with trainer cards; grade chip follows the official grade (server or formula, no marker); narrow account columns wrap controls below the name.

- 2026-12-11 — shadcn/ui adopted on top of the previous design (owner): radix-nova, components copied into `src/components/shadcn`, no CDN, local fonts (Figtree, JetBrains Mono; the CLI's Geist and `next-themes` removed). Tokens mapped onto shadcn vars; project violet renamed `brand`/`primary`.
- 2026-12-11 — "Menos informação" pass across all screens: Autopilot split in tabs, Lives bonuses folded per channel, Activity filters reduced to Tudo/Momentos bons/Alertas + selects, market and sniper limits folded under "Limites" with today's spending meters always visible, farm market sections open summarized.

## 13. References
- Tailscale machines (state cell, capability badges, row menu), Linear inbox (alert rows), Docker Desktop logs (per-object filter), Vercel/Geist (status filter, toast rules), Twitch drops (reward states). Details in the plan file.
- pokeidle.io public CSS and assets (palette, rarity, sprites).
