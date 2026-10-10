# Requirements trace: Release 1 (the second prompt)

Every item in the Release 1 prompt (R1.1–R1.18). **Done** = in the repo and tested or built. **Needs a person** cannot be finished from the repository. Nothing from R1.16 (out of scope) was built.

| Id | Status | Where |
|----|--------|-------|
| R1.1 UTME + WASSCE; other exams addable as data | Done | `exam_editions.config`, CMS exam editor |
| R1.2 Accounts, onboarding, under-18 consent, parent / teacher / school admin | Done | Auth + student onboarding + dashboards |
| R1.3 CBT simulator, three modes, autosave, timer, calculator | Done | API sessions + `apps/student` player |
| R1.4 Report, beta prediction, gap to target, plan-gated depth | Done | `report` / `prediction` services + student screens |
| R1.5 Daily plan, explanations, revenge, mistake bank, report-an-error, free limits | Done | Practice API + student Practice tab |
| R1.6 Targets, cut-offs, readiness + PDF | Done | Target service + student + admin cut-off editor |
| R1.7 XP, ranks, streaks, badges, QotD, countdown | Done | Gamification API + student Rewards / Home |
| R1.8 Class and friend groups, goals, challenges, boards | Done | Groups API + student Groups + teacher class |
| R1.9 Share cards, public challenge, referrals | Done | Sharing API + `/c/:token` + `/r/:code` |
| R1.10 Plans, entitlements, Paystack/Flutterwave, coupons, vouchers, school invoices | Done (providers tested with fakes) | Billing. Real sandbox: `npm run payment:sandbox` **Needs a person** (test keys) |
| R1.11 Teacher / school / parent dashboards, supervised mocks, term PDF, weekly parent report | Done | `apps/dashboard` + class/school/parent API |
| R1.12 Real-result slips, consent, admin queue, same reward for everyone | Done | Result service + student + admin Real results |
| R1.13 Admin CMS (questions, KaTeX, import A/B/CSV, review, AI drafts, topics, exams, cut-offs, plans, schools, support, audit, moderation) | Done | `/admin/*` |
| R1.14 Analytics events + KPI by week and season | Done | `KpiService` + admin KPI page |
| R1.15 Notifications, quiet hours, one promo/day | Done | Notification service + student settings. Production push **Needs a person** (Firebase file) |
| R1.16 Out of scope | Not built | As listed in the prompt |
| R1.17 Milestones 1–10 | Done in repo | API M1–M10 + apps. Load/a11y/device measurement on staging / phones **Needs a person** |
| R1.18 Source, README, one-command start, schema/migrations/seed, API docs, apps, tests, privacy/terms placeholders, operations guide | Done in repo | Staging host **Needs a person** |

## Person-only leftovers (not blockable from this repo)

- Confirm JAMB / WAEC paper facts, prices, season dates, counsel items in `R1_DESIGN.md` section 5.
- Create the cloud staging environment (`OPERATIONS.md` section 1) and register Paystack/Flutterwave webhook URLs.
- Put test payment keys in staging `.env` and run `npm run payment:sandbox`.
- Firebase `google-services.json`, store icons, outdoor palette test, 30 MB APK measurement, TalkBack / low-end device pass, external pen test.
