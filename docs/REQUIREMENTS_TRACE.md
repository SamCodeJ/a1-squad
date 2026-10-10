# Requirements trace: Shared Project Context

Every requirement in `PROJECT_CONTEXT.md` (the first prompt), with where it is satisfied and how it is checked. Run `npm test` to verify everything marked **Test**.

Legend: **Done** = implemented and tested. **Built later** = belongs to an app or API milestone in the Release 1 prompt (the rule is already encoded here so the app cannot violate it). **Needs a person** = cannot be done from the repository.

## 1-2. Product and roles

| Requirement | Status | Where / Test |
|-------------|--------|--------------|
| Core loop (diagnostic, report, drills, repeat mock, school/teacher/parent views) | Done (API + student app + dashboards) | Student: `apps/student`. Dashboards: `apps/dashboard`. API: M1–M10 |
| 7 roles (student, parent, teacher, school admin, content reviewer, platform admin, reseller) | Done | `core/rbac.ts`, `user_roles` table. Test: `rbac-payments-content.test.ts`, `migrations.test.ts` |

## 3. Product principles

| # | Status | Where / Test |
|---|--------|--------------|
| 1 Effort rewards never feed the prediction | Done | `prediction.ts` imports only exams/grading/scoring. Test: `prediction.test.ts` |
| 2 Prediction only from timed, full-length, no-hint, no-pause mocks; supervised weighs more | Done | `scoring.ts`, `prediction.ts`. Test: `exams-scoring.test.ts`, `prediction.test.ts` |
| 3 No loot boxes / purchased advantage; hints earned by points; no hints in mocks | Done | `rewards.ts`. Test: `entitlements-rewards.test.ts` |
| 4 Server-validated results only; never trust device scores | Done | `scoreMock` takes selected options only; `clientPayload.ts` hides the key. Test: `exams-scoring`, `privacy-brand` |
| 5 First attempt only; randomised question and option order | Done | `attempts.ts`, `shuffle.ts`. Test: `attempts-shuffle.test.ts` |
| 6 Predicted score as a range with the required sentence | Done | `PREDICTION_NOTE`. Test: `prediction.test.ts`, `privacy-brand.test.ts` |
| 7 Free users learn every day | Done | `PLAN_LIMITS.free` floor. Test: `entitlements-rewards.test.ts` |
| 8 Growth features free on every plan | Done | `can()` returns true for growth features first. Test: `entitlements-rewards.test.ts` |

## 4. Child safety and data protection

| Requirement | Status | Where / Test |
|-------------|--------|--------------|
| NDPA: consent for under-18s before processing; record when/how; withdrawal | Done | `core/consent.ts`; `consents` table with grantor constraint. Test: `safety-consent.test.ts`, `migrations.test.ts` |
| Minimum data, no precise location | Done | Schema has no location columns, real name optional. Test: `schema-privacy.test.ts` |
| No DMs between strangers; only same school group or invite-only group | Done | `canDirectMessage`; no chat tables exist in R1. Test: `safety-consent.test.ts`, `schema-privacy.test.ts` |
| Public boards/share cards: nickname or first name only; more only with opt-in AND school-only scope | Done | `publicIdentity`, `buildShareCard`. Test: `safety-consent.test.ts`, `privacy-brand.test.ts` |
| Nothing auto-posted; every share explicit | Done | `buildShareCard` refuses without explicit action. Test: `privacy-brand.test.ts` |
| Results private to student, linked parents, consented school | Done | `canViewResults` (platform staff need a time-boxed support grant). Test: `safety-consent.test.ts` |
| Account deletion and data export on request | Rules done; workflow built later | `data_requests` table, `canRequestDataAction`, `dataRequestDueBy` |
| UGC profanity and contact-detail filter, reportable | Filter done; report UI built later | `checkUserText`, `validateNickname`, `blocklist_terms`, `question_reports`. Test: `safety-consent.test.ts` |

## 5. Exams and content model

| Requirement | Status | Where / Test |
|-------------|--------|--------------|
| Exam structure as configuration, not code; UTME and WASSCE/NECO rules | Done | `core/exams.ts`, `exam_editions.config`. Test: `exams-scoring.test.ts`, `seed.test.ts` |
| [CONFIRM] JAMB and WAEC paper structure | Needs a person | `assertLaunchReady` and the `edition_live_requires_confirmed` DB constraint block going live until confirmed |
| Question fields (exams, subject, topic, prerequisites, difficulty 1-5, source type + year, stem, 4 or 5 options, correct, solution, per-wrong-option explanation, status, reviewer, version history) | Done | `core/content.ts`, `question_versions`. Test: `rbac-payments-content.test.ts`, `migrations.test.ts` |
| Status workflow draft / in review / approved / retired; reviewer different from author | Done | Core workflow plus DB constraints and immutability trigger |
| LaTeX for maths/physics/chemistry rendered with KaTeX | Done | `mathtext.ts` splits `$...$`; student `MathText` + dashboard `MathPreview` render with KaTeX. Test: `mathtext.test.ts` |
| Images supported and compressed | Schema done; pipeline built later | `media_assets`, `question_version_media` |
| Topic map versioned per exam year, managed in CMS | Schema + seed done; editor built later | `syllabus_versions`, `topics`, `topic_prerequisites` |

## 6. Non-functional requirements

| Requirement | Status | Where / Test |
|-------------|--------|--------------|
| Mobile-first, low-end Android, app under 30 MB | App built; size is a launch gate | `apps/student`, `docs/STUDENT_APP.md`. Measure every store build. |
| 20-question drill under 1 MB | Done for payload | Test: `privacy-brand.test.ts` (about tens of KB gzipped) |
| Mock survives connection drops (autosave, resume, server sync) | Done | `packages/client` `AnswerQueue`; player in `apps/student/src/test/Player.tsx`. Test: `packages/client/test/client.test.ts` |
| Seasonal peaks, horizontal scaling | Design done; load test is milestone 10 | `OPERATIONS.md` section 3 |
| OWASP Top 10, rate limiting, secure password and OTP, RBAC on every endpoint, audit log, encrypted backups, secrets never in code | Controls done; backups need a person | `core/security.ts`, `rbac.ts`, `audit_log` (append-only), `.env.example`. Test: `security.test.ts`, `repo-hygiene.test.ts`, `migrations.test.ts`. **Needs a person:** enable encrypted backups ([OPERATIONS.md](OPERATIONS.md) section 4) |
| Accessibility: readable fonts, contrast, Android font scaling | Done at token level | `theme/typography.ts`. Test: `semantic-typography.test.ts` |
| Prices in naira (kobo integers), Africa/Lagos time | Done | `core/locale.ts`, `payments.ts`. Test: `exams-scoring.test.ts`, `rbac-payments-content.test.ts` |
| Automated tests for scoring, prediction, entitlements, payments, permissions | Done | See test list above (all in `npm test`) |
| Seed data | Done | `apps/api/src/db/seed.ts`. Test: `seed.test.ts` |
| Staging environment | Config done; hosting needs a person | `docker-compose.yml` (optional `--profile apps`), Dockerfiles, `.env.example`, `.github/workflows/ci.yml` + Dependabot; deploy per `OPERATIONS.md` section 1 |

## 7. Technology stack

| Requirement | Status |
|-------------|--------|
| NestJS + PostgreSQL + Redis + queues | Done | NestJS API, Postgres (PGlite locally), Redis in compose (rate limits are in-process today; Redis is ready for staging) |
| React Native or Flutter (justified); web app | Decision recorded: React Native (Expo) with web export. See `FOUNDATION.md` |
| Next.js dashboards | Done | `apps/dashboard` (parent, teacher, school, admin/CMS, public challenge, privacy/terms) |
| Paystack/Flutterwave webhooks as source of truth | Done (fakes + optional live test keys) | `gateway.ts`, webhooks, `npm run payment:sandbox` |
| FCM, email, Termii | Interfaces + fakes done; production providers need keys |
| KaTeX, server-side PDFs | Done | Student MathText, dashboard MathPreview, report/invoice PDFs |
| Analytics events in own DB | Done | `analytics_events`, KPI dashboard |
| Hosting near West Africa + CDN | Needs a person (see `OPERATIONS.md`) |

## 8. Brand

| Requirement | Status | Where / Test |
|-------------|--------|--------------|
| Encouraging, energetic, Nigerian, never mocking; celebrate improvement | Done for shared copy | `core/messages.ts`. Test: `privacy-brand.test.ts` (banned-phrase check across every result, streak and readiness message) |
| Clean, high-contrast design for bright sunlight | Tokens done; outdoor test needs a person | `OUTDOOR_PALETTE_TEST.md` |

## 9. Colour palette (Royal Gold)

| Requirement | Status | Where / Test |
|-------------|--------|--------------|
| Tokens in one shared theme file used by every client; no hard-coded colours | Done | `theme/tokens.ts` + generated CSS. Test: `no-hardcoded-colours.test.ts` |
| Dark mode with derived shades, contrast-checked | Done | `darkTheme`. Test: `contrast.test.ts` |
| All documented contrast ratios | Done | Test: `contrast.test.ts` |
| Never white on gold; gold sparingly for achievement | Done | `onAccentGold`; gold-on-white rule (1.8:1) pinned in tests |
| success/error only for correct/wrong, ready/at-risk | Done | `theme/semantic.ts`. Test: `semantic-typography.test.ts` |
| Never colour alone: icon + text label for correct/wrong | Done | `answerDisplay`, `readinessDisplay`. Test: `semantic-typography.test.ts` |
| New colours/pairings meet WCAG AA; automated contrast check | Done | `contrast.test.ts` runs on every token pairing in both modes |
| Share cards: primary background, gold highlights, white text | Done | `shareCardTheme`. Test: `contrast.test.ts` |
| Outdoor test on 2-3 low-cost Android phones | Needs a person | Protocol and results log in `OUTDOOR_PALETTE_TEST.md` |

## Items that only a person can finish (checklist)

- [ ] Confirm UTME questions per subject and time limit from the latest JAMB brochure.
- [ ] Confirm WASSCE/NECO 2027 CBT paper structure and grade-band cut-offs.
- [ ] Decide whether any subject needs 5 options.
- [ ] Run the outdoor palette test on 2-3 low-cost Android phones and log results.
- [ ] Choose a cloud region and create staging; enable encrypted backups and test a restore.
- [ ] Confirm prices with Readefined; confirm the 30-day data-request deadline with counsel.
- [ ] Have Nigerian reviewers extend the profanity blocklist with local-language and Pidgin terms.
- [ ] Appoint a data protection contact; legal review of privacy and terms text.
