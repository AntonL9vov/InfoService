# Mini App as Primary UI Plan

Spec: `docs/superpowers/specs/2026-08-20-mini-app-primary-ui-design.md`
Work happens on `agent/telegram-mini-app` in `.worktrees/telegram-mini-app`.

## Part 1 — Integration

- [x] 1. Merge `main` into the branch; resolve conflicts; renumber the
      outbox migration to `20260820_06` (down `20260820_05`); backend
      suite green against the test database.
- [x] 2. Web API: `min_items` in report schemas/routes with bot-equivalent
      validation; frontend ReportEditor gains the field; API tests.
- [x] 3. Bot rework: remove create/rules/schedule/source/credential chat
      wizards and their states; report card keeps Запустить / Почему так? /
      История and gains «Открыть настройки» (deep link); `/start` and the
      reports menu open the Mini App. Update bot tests.
- [x] 4. Full backend suite green (CI order).

## Part 2 — UI/UX rework

- [x] 5. API: extend report summaries with last-run status/items/time for
      the dashboard.
- [x] 6. Frontend navigation rework: report overview screen with section
      subscreens; start_param deep link to a report.
- [x] 7. Dashboard rework: inline toggle, last/next run lines, onboarding
      empty state.
- [x] 8. Telegram-native polish: MainButton saves, haptics, icons, list
      rows; visual pass over styles.
- [x] 9. Frontend `npm test`, `typecheck`, `build` green; backend suite
      still green.

## Finish

- [x] 10. Update DEPLOY_HOME_SERVER_RU.md with Pages/ngrok/MINI_APP_URL
      operator steps.
- [x] 11. Merge branch to main, full suite on main, push, clean up,
      report to Anton in Telegram.
