# Mini App as Primary UI — Design

Date: 2026-08-20
Status: approved by Anton (Telegram, 2026-08-20); execution fully autonomous.

## Problem

Configuration currently lives in slow conversational bot wizards. The
`agent/telegram-mini-app` branch contains a working Mini App stack (React 19 +
Vite frontend for Cloudflare Pages, FastAPI `/api/v1` behind ngrok, Telegram
initData auth) but it is 57 commits behind main, keeps the bot wizards as a
fallback, and its report editor is one long form.

## Decision (option Б)

The Mini App becomes the only place to configure anything. The bot keeps
high-frequency actions: report delivery, «Запустить», «Почему так?»,
«История», plus an «Открыть настройки» button that deep-links into the app.
Chat wizards for report creation, rules, schedule, sources, and the API key
are removed. `/start` points to the Mini App.

## Part 1 — Integration

- Merge `main` into `agent/telegram-mini-app` in its worktree; resolve
  conflicts (execution service/worker, models, tests).
- Migration chain: main's `20260820_05` (min_items, score_debug) stays
  untouched (it is pushed). The branch's unmerged outbox revision is
  renumbered to `20260820_06` with `down_revision = "20260820_05"`.
- Web API and frontend forms gain `min_items` (validation mirrors the bot:
  0 ≤ min_items ≤ max_items).
- Bot rework: delete wizard flows (`report:create` name/confirm chain,
  `report:rules` FSM, schedule FSM, source wizard, credential chat flow);
  the report card keeps Запустить / Почему так? / История / Открыть
  настройки; `/start` and the reports menu link to the Mini App
  (`WebAppInfo` / `startapp` deep link with the report id as start_param).
  Delivery, resend, history, and score diagnostics stay.

## Part 2 — UI/UX rework

Current state: solid foundation (Telegram theme variables, safe areas,
focus-visible, RU pluralization) but the dashboard is a bare card list and
the report editor is a 750-line single form.

- **Navigation**: report screen becomes an overview with a summary card and
  section rows — Основное, Источники, Отбор (threshold, min/max items,
  categories, exclusions), Расписание, AI-инструкция — each opening a short
  focused subscreen. Deep link start_param opens a specific report.
- **Dashboard**: report cards show enabled toggle inline, last run outcome
  (status, items selected, relative time) and next run; create action is
  prominent; empty state onboards «ключ → отчёт → источники».
- **API support**: report summaries include last completed run status/items
  and timestamps needed by the dashboard.
- **Telegram-native feel**: WebApp MainButton for save/confirm, BackButton
  for subscreens (already partially wired), haptic feedback on
  save/delete/toggle, source-type icons, consistent list-row components.
- **Visual**: keep theme tokens; tighten type scale and spacing; status
  colors derived from theme with fixed success/danger fallbacks.

## Hosting (unchanged from the branch's design)

Frontend on Cloudflare Pages (`frontend/dist`, production branch `main`),
API via stable ngrok domain to the home-server FastAPI container. Operator
steps for Anton (Pages project, ngrok domain, `MINI_APP_URL` env) go into
DEPLOY_HOME_SERVER_RU.md.

## Testing

Backend: pytest suites (bot handlers without wizards, web routes with
min_items and run-status payloads, merge regressions). Frontend: vitest
unit/component tests updated for the new navigation, `npm run typecheck`,
`npm run build`. Full CI-order run before merge to main.
