# A1 Squad - foundation decisions

## 1. Student app: React Native (Expo), not Flutter

- The team already works in React/TypeScript; the web app, dashboards and mobile app can share `@a1/core` and `@a1/theme` directly (Flutter would need a Dart port of every rule and token, and two copies drift).
- KaTeX has first-class web support; on mobile it renders in a lightweight WebView/`react-native-katex` surface, reused from the same TypeScript code.
- Expo gives OTA updates for fixing content bugs during exam season without a Play Store release.
- Risk to manage: the 30 MB APK and 2 GB RAM targets. Use Hermes, Android App Bundles with per-ABI splits, no heavy UI kits, `FlatList` only, and measure on a low-end device in CI before every release.
- If measurements show the budget cannot be met, revisit; the domain logic in `@a1/core` is framework-neutral and survives that decision.

## 2. Where each product principle is enforced

| # | Principle | Enforced in | Tests |
|---|-----------|-------------|-------|
| 1 | Effort rewards never feed the prediction | `prediction.ts` imports only exams/grading/scoring; `predict()` has no reward argument | `prediction.test.ts` ("principle 1") |
| 2 | Prediction only from timed, full, no-hint, no-pause mocks; supervised weighs more | `scoreMock` sets `eligibleForPrediction`; `predict` filters and weights | `exams-scoring`, `prediction` |
| 3 | No loot boxes/paid advantage; hints earned with points; none in mocks | `rewards.ts` (`spendPointsOnHint`), no money path | `entitlements-rewards` |
| 4 | Server-validated results only | `scoreMock` takes only selected options + server clock; `serverValidated` gates leaderboards | `exams-scoring`, `attempts-shuffle` |
| 5 | First attempt only; randomised order | `attempts.ts`, `shuffle.ts` (seeded per session, server maps taps back) | `attempts-shuffle` |
| 6 | Range + plain-language note | `PREDICTION_NOTE`, range type | `prediction` |
| 7 | Free users learn daily | `PLAN_LIMITS.free` floor + test | `entitlements-rewards` |
| 8 | Growth features free everywhere | `can()` returns true for `GROWTH_FEATURES` before looking at the plan | `entitlements-rewards` |

Child safety: `consent.ts` (NDPA consent, withdrawal, results visibility, export/deletion), `safety.ts` (text filter, public identity, DM rules), `rbac.ts` (deny by default, audited actions).
Payments: `payments.ts` (HMAC-SHA512 signature, idempotent webhook, amount check; only a webhook can grant access).
Content: `content.ts` (4/5 options per exam config, LaTeX sanity check, author cannot approve own question, edits return to draft).

## 3. Colour findings

- All documented contrast ratios are asserted in `packages/theme/test/contrast.test.ts` and match the brief.
- **Gold on white is only 1.8:1.** In light mode never draw a bare gold icon/number on white or surface; use a gold *filled badge* with dark text (9.9:1) or place gold on indigo (7.0:1). In dark mode gold directly on the screen is fine (9.9:1). This is now a tested rule.
- Dark mode derives these colours (all contrast-tested): interactive primary `#B4BEFF` with dark text, surface `#1A2358`, secondary text `#B6BEE0`, success text `#4ADE80`, error text `#FF8A80`, control border `#8D97CC`.
- Light mode adds `border #6B7280` (control borders need 3:1) and decorative `divider #E5E7EB`.
- Outdoor test on 2-3 low-cost Android phones is still required before launch.

## 4. Open CONFIRM items (block launch)

`assertLaunchReady(exam)` throws while any of these are open, so an exam cannot be activated in production by accident.

- UTME: questions per subject (seed: English 60, others 40) and time limit (seed: 120 min) - check the latest JAMB brochure; whether any subject needs 5 options.
- WASSCE / NECO: 2027 CBT paper structure per subject (seed: 50 questions, 60 min per subject is a placeholder) and grade-band cut-offs for CBT scoring.
- Post-UTME: format is per university; needs per-institution configs.
- Plan prices (`SEED_PRICES`) are staging placeholders; Readefined to set real prices.
- Data-subject request deadline (`DATA_REQUEST_RESPONSE_DAYS = 30`): confirm with counsel against NDPA/GAID.
- Profanity blocklist is a floor; Nigerian reviewers must add local-language/Pidgin terms.
- Prediction tuning (supervised weight 2x, 45-day half-life, +/-8 pt initial margin) is a reasoned default: calibrate against real student outcomes after the first exam season.
- Mock late-submit grace (120 s) for unstable networks.

## 5. Suggested build order

1. `apps/api`: NestJS modules wrapping `@a1/core` (auth/OTP, consent, exams config, content CMS, mock sessions with autosave + resume, drills, payments webhook, audit log), PostgreSQL migrations, seed data, staging.
2. Student app (Expo): onboarding with parental consent, diagnostic mock with local autosave, topic report, drills.
3. Dashboards (Next.js): parent, teacher, school admin, platform admin + content CMS.
4. Notifications (FCM, email, Termii) and PDF reports via background jobs.
