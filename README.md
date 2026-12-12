# PokeAuto

App desktop (Electron + React + TypeScript + Tailwind) para orquestrar até **4 contas** do [pokeidle.io](https://pokeidle.io), respeitando o limite oficial do jogo. Não contorna VIP, CAPTCHA/Turnstile, limite de contas nem rate limits.

## Instalar no Windows

1. Abra [Releases](https://github.com/anttonioagst/pokeauto/releases/latest) e baixe o arquivo `PokeAuto-Setup-*-Windows-x64.exe` em **Assets**.
2. Execute o instalador no Windows de 64 bits (Intel ou AMD).
3. Abra o PokeAuto, clique em **Nova conta** e entre no PokeIdle com sua própria conta.

O PokeAuto é um projeto independente. O código do projeto usa a licença MIT. Fontes e outros recursos de terceiros continuam sujeitos às suas respectivas licenças. As marcas e o conteúdo do jogo pertencem aos seus titulares.

## Desenvolvimento

```bash
npm install
npm run dev        # Vite + Electron com hot reload do renderer
npm run build      # dist-electron/{main,preload}.cjs (esbuild) + dist/ (Vite)
npm start          # roda o build
npm run typecheck  # tsc --noEmit
npm test           # vitest
```

1. **Nova conta** na sidebar → aba **Visualizar Conta** → faça login no jogo (sessão isolada por conta: `persist:pokeauto-acc-<id>`).
2. **Ativar Modo Leve**: o app lê `localStorage` (`id-dispositivo` + chave com `{nick, token}`), fecha a janela do jogo e conecta por WebSocket headless. Renovações de token (`sessao.renovada`) são salvas e reinjetadas ao voltar ao Visual.
3. **Autopilot & Rotas**: `manual`, `meta-rush` (benchmark de XP/h 90s, lock 10 min, cooldown 10 s, quarentena anti-wipe de 30 min após 2 wipes) ou `outland-farm` (maior tier liberada + poções/revives). Opcional: gerenciar `auto.set` (automações nativas VIP — o servidor decide).
4. **Lives**: sincroniza canais de `estado.twitch.oficiais` / `estado.kick.oficiais` e abre o player oficial (mudo, oculto) por conta, contando tempo assistido. Sem viewers falsos.
5. **Alertas & Config**: Discord Webhook (shiny, drop raro, wipe, parada, sessão tomada, venda, DM) com botão de teste.

## Dados

`app.getPath('userData')/data/`: `accounts.json` (tokens cifrados via `safeStorage` quando disponível), `config.json`, `events.ndjson` (log, rotaciona em 5 MB). Escrita atômica (tmp + rename), sem dependências nativas.

## Estrutura

- `electron/pokeidle/` — protocolo, mesclador `estado`-delta, métricas XP/h, cliente WS (backoff, watchdog `vivo`, terminais 4001/4003)
- `electron/autopilot/` — `routes-meta.ts` (rotas/Outland/tipos/dia sazonal 18h BRT) e `engine.ts`
- `electron/lives/`, `electron/alerts/`, `electron/store.ts`, `electron/runtime.ts`, `electron/main.ts`, `electron/preload.ts`
- `shared/types.ts`, `src/` (UI), `tests/`

## Premissas a validar contra o jogo real

O formato exato de alguns payloads não foi observado ao vivo; o código é tolerante e as premissas estão isoladas:
- Formato dos itens de `ev[]` em `batalha` (campos `xp`/`exp`, `lado`, `wipe`) e de `hunts`/`outlandTiers` (campos de nível mínimo) — ver `protocol.ts` / `routes-meta.ts`.
- `welcome.hunts` define as hunts reais; os slugs "preferidos" da comunidade em `META_BRACKETS`/`STARTER_ROUTES` estão vazios/placeholder — edite `prefer` com os slugs reais. Sem eles, o motor usa as hunts liberadas de maior nível.
- A tabela Outland 1–40 de fallback é heurística; o catálogo `outlandTiers` do servidor tem prioridade.
