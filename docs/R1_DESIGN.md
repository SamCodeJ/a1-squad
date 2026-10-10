# Release 1 design: data model, API, screens, assumptions

Status: proposal for confirmation. Section 5 lists what must be confirmed; every open item has a default so work is not blocked.
Background rules live in `PROJECT_CONTEXT.md` (principles P1-P8). R1 scope is the Release 1 prompt; the "Out of scope" list is not built.

## 0. Architecture summary

```
apps/
  api/       NestJS (TypeScript) REST + webhooks, PostgreSQL, Redis (BullMQ queues, leaderboards, rate limits)
  mobile/    Expo / React Native student app (Android first); web export = responsive student web app
  web/       Next.js: teacher, school, parent, platform-admin + CMS, internal KPI dashboard,
             PUBLIC challenge pages (SSR for share previews, no sign-up needed)
packages/
  core/      Pure domain rules (exists). Used by api, mobile, web.
  theme/     Design tokens (exists).
  api-types/ Generated OpenAPI client + zod schemas shared by all apps.
```

Rules that shape everything:

- Server is the only authority for scores, predictions, XP, leaderboards, entitlements (P4). Clients send selected options and device timestamps only.
- One entitlement service (`EntitlementsService`) answers "can user X use feature Y / how much is left". Controllers declare `@RequiresFeature("full_report")`; no feature reads a plan name directly.
- Everything configurable (exams, plans, prices, limits, ranks, badges, seasons, cut-offs, blocklist) is a database row edited in the CMS, with an audit entry.
- Money is integer kobo, days are Africa/Lagos days, all timestamps are stored UTC.

## 1. Data model

PostgreSQL. `id` = UUID (`gen_random_uuid()` default; the app may supply time-ordered v7 ids) unless stated. All tables have `created_at`; mutable ones `updated_at`. Personal data tables support erasure/export (P: NDPA).

### 1.1 Identity, roles, consent

| Table | Key columns / notes |
|-------|--------------------|
| `users` | phone (unique, nullable), email (unique, nullable), password_hash (argon2id, nullable for OTP-only), nickname (unique, filtered), real_name (optional, private), date_of_birth, status (`active`, `pending_consent`, `suspended`, `deleted`), locale, last_seen_at |
| `user_roles` | user_id, role (`student`, `parent`, `teacher`, `school_admin`, `content_reviewer`, `platform_admin`, `reseller`), school_id (for teacher/school_admin), verified_at, verified_by. A user can hold several roles. |
| `otp_challenges` | target (phone/email), purpose (`login`, `signup`, `parent_consent`, `parent_link`), code_hash, expires_at, attempts, consumed_at, ip. Max attempts + cooldown. |
| `refresh_tokens` | user_id, token_hash, device, expires_at, revoked_at |
| `student_profiles` | user_id PK, class_level (`SS1`,`SS2`,`SS3`,`graduate`), school_id (null = not listed), school_name_free_text, daily_minutes, notify_time, target_score, target_cutoff_id, referral_code (unique), joined_via (`direct`,`school`,`referral`,`challenge`), referred_by |
| `student_exams` | student_id, exam_edition_id, subjects (text[]), is_primary. One row per exam being written. |
| `parent_links` | parent_id, student_id, status (`pending`,`active`,`revoked`), method (`invite_code`,`consent_otp`), created_at |
| `invite_codes` | code, kind (`parent_link`,`class_join`,`friend_group`), owner_id, target_id, max_uses, uses, expires_at |
| `policy_versions` | kind (`privacy`,`terms`,`results_sharing`), version, published_at, body_url |
| `consents` | student_id, purpose (`account_processing`,`school_data_sharing`,`parent_reports`,`results_sharing`,`marketing`), granted_by_type (`self`,`parent`,`school`), granted_by_user_id / granted_by_school_id, method (`otp_sms`,`email_link`,`in_app_parent_account`,`school_bulk_agreement`), policy_version_id, evidence (jsonb: phone masked, otp challenge id), granted_at, withdrawn_at |
| `data_requests` | user_id, kind (`export`,`delete`), requested_by, status, due_by, completed_at, file_url |
| `audit_log` | at, actor_id, actor_role, permission, target_type, target_id, before jsonb, after jsonb, ip. Append-only (no UPDATE/DELETE grants). |

### 1.2 Schools and licences

| Table | Notes |
|-------|-------|
| `schools` | name, state, lga, listed (appears in search), status (`pending`,`active`) |
| `school_licence_requests` | contact name/phone/email, school name, estimated students, status |
| `school_licences` | school_id, seats_purchased (>= 50), price_per_seat_kobo, period_start, period_end, status, billing_cycle (`term`,`year`) |
| `licence_seats` | licence_id, student_id, assigned_at, released_at, consent_id. Unique active seat per student. |
| `school_invoices` | licence_id, amount_kobo, due_at, status, paid_at, payment_link_reference, marked_paid_by |
| `teacher_verifications` | user_id, school_id, status, decided_by (school_admin or platform_admin) |

### 1.3 Exams, subjects, syllabus (all data, no code)

| Table | Notes |
|-------|-------|
| `exams` | code (`UTME`,`WASSCE`,`NECO`,`POST_UTME`), name |
| `exam_editions` | exam_id, year, active, status (`draft`,`confirmed`,`live`), config jsonb (validated by `@a1/core` `validateExamConfig`): subjects, question counts, options per question, time, scoring, grade bands, diagnostic_fraction, calculator_allowed per subject, confirm[] |
| `subjects` | code, name, uses_latex |
| `syllabus_versions` | exam_id, year, status (`draft`,`published`) |
| `topics` | syllabus_version_id, subject, parent_id, code, name, sort_order, weight (share of marks, optional) |
| `topic_prerequisites` | topic_id, prerequisite_topic_id |
| `seasons` | exam_edition_id, starts_on, ends_on (the Season Pass end date), early_bird_until |

### 1.4 Content

| Table | Notes |
|-------|-------|
| `questions` | stable identity; current_version_id; status mirrors current version |
| `question_versions` | question_id, version, stem, options jsonb, correct_index, worked_solution, option_explanations jsonb, difficulty 1-5, difficulty_source (`reviewer_estimate`,`data`), source_type (`past_question`,`original`), source_year, subject, topic_id, status (`draft`,`in_review`,`approved`,`retired`), author_id, reviewer_id, reviewed_at, change_note. Immutable once approved (DB trigger); edits create a NEW version row while the approved one keeps serving, and approving the new one retires the old one (`retired_reason='superseded'`) in the same transaction. At most one approved version per question (partial unique index); approval needs a different reviewer and a worked solution (CHECK constraints). Note: `@a1/core.editQuestion` models the same rule in-memory; the DB form is the authoritative one. |
| `question_exams` | question_id, exam_id |
| `question_skills` | question_id, topic_id (prerequisite skills) |
| `media_assets` | storage key, mime, width, height, bytes, compressed_variants jsonb; linked via `question_version_media` |
| `import_batches` | uploaded_by, format (`readefined_a`,`readefined_b`,`csv`), file_key, status (`previewed`,`committed`,`discarded`), counts |
| `import_rows` | batch_id, row_no, raw, parsed jsonb, errors jsonb. Commit creates drafts. |
| `ai_drafts` | question_version_id, model, requested_by, output jsonb (solution, explanations), computed_check (`match`,`mismatch`,`not_applicable`), status (`pending_review`,`accepted`,`rejected`). Never auto-applied. No student data is ever sent. |
| `question_reports` | question_id, reporter_id, reason, status (`open`,`fixed`,`dismissed`) |
| `blocklist_terms` | term, kind (`profanity`,`contact`), added_by |

### 1.5 Assessment (the core loop)

| Table | Notes |
|-------|-------|
| `exam_sessions` | student_id, exam_edition_id, mode (`diagnostic`,`full_mock`,`drill`), supervised_session_id (nullable), subjects, seed (for shuffling), started_at, deadline_at (server-computed), submitted_at, status (`in_progress`,`submitted`,`auto_submitted`,`expired`), hints_used, pause_count (server-counted), eligible_for_prediction, ineligible_reasons |
| `session_questions` | session_id, position, question_version_id, subject, option_order int[] (server-side only; client gets shuffled options without the key) |
| `responses` | session_id, question_version_id, selected_original_index, is_correct, time_spent_ms, flagged, change_count, client_answered_at, received_at (server), seq. Immutable log of every change event goes to `response_events` (answer, change, flag). |
| `first_attempts` | (student_id, question_id) UNIQUE, response_id, is_correct. Insert with ON CONFLICT DO NOTHING: this is the only table leaderboards and accuracy stats read (P5). |
| `exam_results` | session_id, raw per-subject points, exam-scale total, grade per subject, topic_loss jsonb, time_management jsonb, weighted_percent (difficulty-weighted, used by prediction), server_validated=true |
| `predictions` | student_id, exam_edition_id, created_at, low, mid, high (or per-subject bands), based_on jsonb (session ids, weights), beta=true |
| `supervised_sessions` | teacher_id, group_id, exam_edition_id, mode config, start_code, opens_at, closes_at, status |

### 1.6 Practice and revision

| Table | Notes |
|-------|-------|
| `topic_mastery` | student_id, topic_id, first_attempts, correct, last_attempt_at (derived from `first_attempts`) |
| `daily_plans` | student_id, lagos_day, items jsonb (topic, count), completed_at |
| `revenge_items` | student_id, question_id, stage (1,3,7), due_on, done_at, was_correct |
| `mistake_bank` | student_id, question_id, response_id, topic_id, saved_at |
| `drill_free_usage` | student_id, lagos_day, served (for the free daily limit) |

### 1.7 Targets and readiness

`institutions`, `courses`, `cutoffs` (institution_id, course_id, year, min_score, source, published_by), `readiness_reports` (student_id, exam_edition_id, status `ready`/`ready_with_work`/`high_risk`, inputs jsonb, pdf_job_id).

### 1.8 Gamification

`xp_ledger` (student_id, delta, reason, ref_type/ref_id, lagos_day; unique on (student, reason, ref) so awards are idempotent), `ranks` (name, min_xp), `streaks` (current, longest, last_day, freezes_held), `streak_events`, `badges` (code, name, rule jsonb), `user_badges`, `qotd` (exam_id, lagos_day, question_id), `qotd_answers` (student, first-attempt result).

### 1.9 Groups, leaderboards, challenges, sharing, referrals

| Table | Notes |
|-------|-------|
| `groups` | type (`class`,`friend`), name (filtered), school_id, owner_id, join_code, max_size, leaderboards_enabled jsonb |
| `group_members` | group_id, user_id, role, joined_at, left_at |
| `group_challenges` | group_id, question_ids (fixed set), deadline, created_by |
| `group_goals` | group_id, metric, target, period_start/end |
| `assignments` | group_id, kind (`drill`,`challenge`), config, due_at, created_by; `assignment_progress` |
| `leaderboard_snapshots` | scope (`group`,`school`,`national`), measure, period, rows. Live ranks in Redis ZSETs, rebuilt from SQL. |
| `challenges` | creator_id, question_set (ids), token (unguessable), expires_at |
| `challenge_plays` | challenge_id, user_id or anon_token, score, completed_at; anonymous plays store no personal data |
| `share_cards` | student_id, kind, payload (only fields the student chose), created_at |
| `referrals` | referrer_id, referred_id, status (`signed_up`,`diagnostic_done`,`rewarded`,`rejected`), reward_days, rewarded_at, fraud_flags |

### 1.10 Plans, payments, vouchers

| Table | Notes |
|-------|-------|
| `plans` | code (`free`,`weekly_pass`,`season_pass`,`teacher`,`school_licence`), kind, price_kobo, early_bird_price_kobo, duration_days or season-bound, exam scope, limits jsonb (daily_questions=20, mocks_per_month=1, ...), features jsonb |
| `subscriptions` | user_id, plan_id, exam_edition_id, source (`payment`,`voucher`,`licence`,`referral`,`sponsored`), starts_at, expires_at, payment_id |
| `payments` | reference (unique), payer_id, beneficiary_id, plan_id, expected_amount_kobo, coupon_id, upgrade_credit_kobo, status (`pending`,`success`,`failed`,`flagged`,`refunded`), provider (`paystack`,`flutterwave`) |
| `payment_events` | provider_event_id UNIQUE, payload, signature_ok, processed_at (idempotency) |
| `refunds`, `receipts` | receipt number, PDF key |
| `coupons`, `coupon_redemptions` | code, type (`percent`,`fixed`,`sibling`), value, scope, max_uses, valid_from/to |
| `voucher_batches` | plan_id, qty, reseller_id, sponsor_id, commission_rate (default 20%), created_by |
| `vouchers` | code_hash, batch_id, redeemed_by, redeemed_at |
| `resellers` | user_id (reseller role), name, phone |

### 1.11 Reports, results, notifications, analytics, moderation

`report_jobs` (type, subject, status, file_key), `weekly_parent_reports`, `real_result_submissions` (student, exam_edition, per-subject results, photo key, predicted_snapshot_id, consent_id, status, verified_by, reward_grant_id), `school_result_uploads` + `school_result_rows`, `devices` (push token), `notification_prefs` (time, quiet hours fixed 22:00-06:00, channels), `notifications` (kind, channel, scheduled_for, sent_at, marketing flag), `events` (id, user_id/anon_id, name, props jsonb, at; partitioned monthly), `ugc_reports` (target_type, target_id, reporter, reason, status).

## 2. API outline (REST, `/v1`, JSON, OpenAPI generated)

Every route declares a permission (`@Authorize("...")`), is rate-limited, and writes an audit entry if the permission is in the audited set. Webhooks are the only unauthenticated write routes besides sign-up/OTP/public challenge and are signature-verified.

| Module | Endpoints (role) |
|--------|------------------|
| Auth | `POST /auth/otp/request`, `/auth/otp/verify`, `/auth/register` (phone+OTP or email+password), `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/password/reset` |
| Onboarding / profile | `GET/PATCH /me`, `PUT /me/exams`, `GET /schools?query=`, `PUT /me/target`, `GET /cutoffs?exam&query=` |
| Consent | `POST /consent/parent/request` (sends OTP to parent phone), `POST /consent/parent/confirm`, `GET /me/consents`, `POST /consent/:id/withdraw`, `POST /me/data-requests` (export/delete) |
| Parents | `POST /parent/link` (invite code), `GET /parent/children`, `GET /parent/children/:id/report`, `GET/PUT /parent/report-prefs` |
| Exams (read) | `GET /exams`, `GET /exams/:id/editions/current`, `GET /syllabus/:examId/:year/topics` |
| Sessions | `POST /sessions` (mode, subjects), `GET /sessions/:id` (resume), `PUT /sessions/:id/responses` (batched autosave, idempotent by seq), `POST /sessions/:id/flag`, `POST /sessions/:id/submit` (accepts local timestamps; server validates), `GET /sessions/:id/result` |
| Practice | `GET /practice/daily-plan`, `POST /practice/drills`, `POST /practice/drills/:id/answer` (instant feedback), `GET /practice/revenge`, `GET /practice/mistakes`, `POST /questions/:id/report` |
| Reports | `GET /reports/result/:sessionId`, `GET /reports/prediction`, `GET /reports/readiness`, `POST /reports/readiness/pdf` (job), `GET /reports/jobs/:id` |
| Gamification | `GET /me/xp`, `GET /me/streak`, `POST /me/streak/freeze`, `GET /me/badges`, `GET/POST /qotd` |
| Groups | `POST /groups`, `POST /groups/join`, `GET /groups/:id`, `POST /groups/:id/challenges`, `POST /groups/:id/goals`, `PUT /groups/:id/leaderboards`, `DELETE /groups/:id/members/:uid`, `POST /groups/:id/report` |
| Leaderboards | `GET /leaderboards?scope=group|school|national&measure=&period=&group_id=` |
| Sharing | `POST /share-cards` (student picks fields), `GET /share-cards/:id/image`, `POST /challenges`, `GET /public/challenges/:token` (no auth), `POST /public/challenges/:token/play`, `POST /public/challenges/:token/claim` (after sign-up) |
| Referrals | `GET /me/referrals`, `GET /r/:code` (landing) |
| Plans / billing | `GET /plans` (with early-bird/credit applied), `POST /checkout` (plan, beneficiary, coupon) -> provider init, `GET /payments/:ref`, `POST /webhooks/paystack` (+ `/flutterwave`), `POST /vouchers/redeem`, `GET /me/entitlements`, `GET /receipts/:id` |
| Teacher | `POST /teacher/classes`, `GET /teacher/classes/:id/overview`, `POST /teacher/classes/:id/assignments`, `POST /teacher/supervised-sessions`, `POST /supervised/join` (start code) |
| School | `GET /school/overview`, `GET /school/classes`, `GET /school/students/:id/report`, `POST /school/reports/term` (job), `POST /school/results-upload`, `POST /school/seats/assign`, `GET /school/invoices`, `POST /school-licence-requests` (public form) |
| Real results | `POST /real-results` (photo upload), `GET /me/real-results` |
| Notifications | `PUT /me/notification-prefs`, `POST /me/devices` |
| Admin CMS | `/admin/questions` (CRUD, versions, retire), `/admin/imports` (upload, preview, commit), `/admin/review-queue`, `POST /admin/questions/:id/transition`, `POST /admin/ai-drafts`, `/admin/syllabus`, `/admin/exams`, `/admin/cutoffs`, `/admin/plans`, `/admin/coupons`, `/admin/vouchers/batches`, `/admin/seasons`, `/admin/schools`, `/admin/licences`, `/admin/teachers/verification`, `/admin/users` (search, support, reset), `/admin/refunds`, `/admin/moderation`, `/admin/real-results/queue`, `/admin/reports/commission`, `/admin/audit-log`, `/admin/kpi` |
| Analytics | `POST /events` (batched, client events), server emits the rest |

Background jobs (BullMQ): report PDFs, weekly parent reports, notification scheduler, leaderboard rebuild, referral reward check, import commit, AI draft generation, streak/day-rollover (Africa/Lagos), expiry of subscriptions, data export/delete.

## 3. Screens per role

**Student (mobile app + responsive web)**
Welcome / sign-up (phone OTP, email), age check, parent-consent request and "waiting for parent" state, onboarding (exam + year, subjects, school search, class, target, daily time), Home (countdown, daily target, streak, QotD, daily plan), CBT simulator (instructions, question view with nav panel, flag, calculator, timer, subject tabs, submit confirmation, resume banner), Mock result summary, Full report (marks lost per topic, weak topics by marks recoverable, time management), Predicted score (beta) + gap to target, Readiness report (+PDF), Practice (daily plan, drill setup, drill player with feedback, worked solution), Revenge rounds, Mistake bank, Report-an-error sheet, Targets (pick institution/course), Plans and paywall, Checkout and receipt, Voucher redeem, XP / ranks, Streak and freezes, Badges, Groups (list, create, join, detail with challenge, goal, leaderboards), Leaderboards, Share card preview + share sheet, Challenge play, Referral, Real-result submission, Notification settings, Privacy and consents, Data export / delete, Settings (theme, language, font size).

**Public web (no account)**: Challenge landing + play + result vs challenger + sign-up prompt, referral landing, school-licence request form, privacy policy, terms.

**Parent (web + mobile)**: Sign in, link child (code / OTP), children list, child report (weekly, predicted trend, weak topics), consent management, pay for plan (sibling discount), receipts, report preferences.

**Teacher (web)**: Sign-up and verification status, class list/create (join code), class overview (predicted range, risk groups, five weakest topics, inactive), student detail, assign drill/challenge, supervised mock (create, start code, live roster, close).

**School admin (web)**: Dashboard (classes, seats used, at-risk), teachers to verify, class and student drill-down, term reports (PDF), results CSV upload + comparison, licence and invoices.

**Content reviewer + platform admin (web CMS)**: Question list/editor (LaTeX + live KaTeX preview, images), version history, import wizard (upload -> preview -> errors -> commit drafts), review queue, AI draft panel, topic-map editor, exam-config editor, cut-off editor, plans / prices / limits / seasons, coupons, voucher batches, schools and licences, teacher verification, user support (search, reset, grant, refund), moderation queue, real-results verification queue, commission report, audit log, KPI dashboard.

**Reseller**: no portal in R1 (voucher batches and commission report are admin-side).

## 4. Where this differs from the foundation already in `packages/core`

R1 sets values that the foundation defaulted differently. Update these first in each milestone:

| Foundation | R1 requirement |
|-----------|----------------|
| `PlanId` = free/premium/school; free drills 10/day | Plans: free (20 q/day, 1 full mock/month, configurable), weekly pass, season pass, teacher (free role), school licence. Limits come from the `plans` table, not constants. |
| Prediction = mean of raw mock percents | Difficulty-weighted percent, last 3 full mocks, recency + supervised weights, diagnostic only until a full mock exists, "Beta" label, range wider with few or unsupervised mocks. |
| Streak day = 5 first-attempt questions | R1: a day counts when the student completes at least one drill or mock; freeze earned per 7-day streak, max 2 held. |
| XP per first-attempt question, daily cap | Keep first-attempt rule; add revenge-round bonus XP; comeback double XP. |
| Single `ExamConfig` constants | Loaded from `exam_editions.config`; seed values remain for tests and staging. |

## 5. Questions and assumptions to confirm

Defaults below are what I will build unless told otherwise.

1. **Content volume vs "never repeat a question in a mock".** A full UTME mock needs 180 questions across 4 subjects (60 English, 40 each other). With only English and Maths approved at launch, a full UTME mock for a student whose other two subjects have no content cannot exist.
   *Default:* a full mock is offered per subject set only when the bank has enough unseen approved questions for every chosen subject; otherwise the app shows "Full mock for this subject combination is coming soon" and offers a single-subject timed mock (full subject length, proportional time) whose result feeds that subject's prediction. A total /400 prediction appears only when all four subjects have a basis. *Please confirm,* and tell me the target bank size per subject at launch (recommended: at least 3x the paper length for English and Maths).
2. **Difficulty-weighted estimate formula.** Default: weighted share = sum(difficulty_i x correct_i) / sum(difficulty_i) over ALL questions served (unanswered = wrong), scaled to the exam scale. Raw score (shown as "your score") stays unweighted. Range half-width default +-8 points on one mock down to +-3 with three supervised mocks; "mostly unsupervised" adds 25%.
3. **Payments provider:** Paystack first, behind a `PaymentProvider` interface so Flutterwave can be added. Confirm.
4. **SMS/OTP provider:** Termii for OTP and parent SMS/WhatsApp; email via a transactional provider (Resend or SES). Confirm accounts and sender-ID registration (Nigerian sender IDs take time; start now).
5. **LLM provider for admin AI drafting:** default is a provider-neutral `LlmClient` interface; no student data ever sent; numeric checks use a sandboxed expression evaluator (never `eval`). Confirm provider and key.
6. **Hosting and data residency:** Postgres/Redis/object storage in a West/South-Africa region (e.g. AWS af-south-1) with a CDN. Please confirm with counsel that cross-border processing for NDPA is acceptable, and the hosting account owner.
7. **Student web vs dashboards:** student web = Expo web export of the same app; dashboards/CMS/public challenge pages = Next.js. Two front-end stacks, one shared `@a1/core`/`@a1/theme`. Confirm.
8. **Anonymous challenge players** (may be minors): store only a random token, nickname-free score, no IP beyond rate limiting, auto-delete after 30 days unless claimed. Confirm this meets your legal view.
9. **Under-18 without consent:** may take the diagnostic and see the summary only; no leaderboards, groups, referrals, parent reports, share cards or challenges until consent. Referral reward is granted only after consent.
10. **Referral abuse controls:** reward only after the referred user completes a server-validated diagnostic, distinct verified phone, monthly cap per referrer (default 5 rewards = 15 days).
11. **Readiness thresholds** (Ready / Ready with work / High risk): defaults are predicted low >= target = Ready; predicted mid >= 90% of target or upward trend with >= 2 mocks = Ready with work; else High risk. Admin-configurable. Confirm wording with an educator.
12. **Season Pass end dates**, early-bird date, Weekly Pass upgrade credit rules (credit = Weekly Pass amounts paid for the same exam in the same season, capped at Season Pass price).
13. **School licence minimum:** 50 students enforced when created in admin; a pilot waiver flag will be available.
14. **Real-result photos** are sensitive: stored encrypted, visible only to verifiers, deleted 90 days after verification (default). Confirm retention.
15. **Calculator and layout:** CBT screens and calculator rules per subject are marked [CONFIRM] and kept in `exam_editions.config`; I will build to the generic layout until you send current JAMB/WAEC screenshots.
16. **CLAUDE.md** was not created because this project uses Cursor; `docs/PROJECT_CONTEXT.md` is the saved context.

## 6. Milestone plan and exit criteria

| # | Milestone | Done when |
|---|-----------|-----------|
| 1 | Foundations: auth, roles, consent, exam config, content model, CMS with imports and review, topic map | Migrations apply; OTP + password sign-up; under-18 consent flow; importers (A, B, CSV) preview/commit drafts; reviewer approval; audit log; permission tests |
| 2 | CBT simulator, 3 modes, scoring, autosave/resume | Server-side scoring, resume after drop, offline-timeout submit validated, seeded shuffle |
| 3 | Report, beta prediction, targets, readiness | Marks lost per topic, difficulty-weighted prediction, gap-to-target, PDF |
| 4 | Practice: plan, explanations, revenge, mistake bank, limits | Free limits enforced via entitlements |
| 5 | Plans, entitlements, payments, coupons, vouchers | Webhook idempotency, refunds, receipts, commission report |
| 6 | Teacher, school, parent dashboards; supervised mocks; PDFs | Role/consent visibility tests |
| 7 | Gamification, groups, leaderboards, QotD | First-attempt-only boards |
| 8 | Share cards, challenge links, referrals | Anonymous play, referral caps |
| 9 | Notifications, analytics, KPI dashboard, real results | Quiet hours, marketing cap |
| 10 | Hardening | Load test, security review, a11y, low-end devices, data usage |


## 7. Milestone 5 as built: plans, entitlements and payments

**New tables** (migration `006_billing.sql`): `plan_prices`, `plan_settings`, `coupons`, `coupon_redemptions`, `payments`, `payment_events`, `refunds`, `invoices`, `voucher_batches`, `vouchers`, `commission_payouts`; `seasons` gains an early-bird price; `subscriptions` gains `payment_id`; `school_licences.status` gains `pending` (unpaid licences give no access).

**Entitlement model.** `EntitlementService` is the only place that decides what a user may use. Plans: free, weekly (7 days, one exam), season (to the end of the season for one exam), school (a seat on a paid licence, plus consent). Limits per plan are the defaults in `core/entitlements.ts` with the CMS overrides from `plan_settings.limits` laid over them; `limitsProblems` refuses any combination that breaks a product rule (free keeps at least 5 practice questions a day and 1 full mock a month; a higher plan never gives less than a lower one; a school seat is a full Season Pass). Growth features are not part of the limits structure, so configuration cannot paywall them.

**Money rules (decided, flagged for confirmation)**

- Season price = early-bird price (a season setting) until its last Lagos day, else the plan price. Seed prices: Weekly N500, Season N6,500 (early bird N5,000 until 31 Dec). These are placeholders; real prices and dates are entered in the CMS.
- Only the single best discount applies (coupon or the 25% sibling discount). The sibling discount is for a linked parent buying the same pass for a second or later child within a year.
- Weekly Pass spending (same payer, same student, same exam, this season, net of refunds) is deducted from the Season Pass after discounts, and each weekly payment can be credited once.
- **Minimum charge N100** after discounts and credit, so a card payment is always a real payment and the Season Pass cannot be reached for free by stacking passes. [CONFIRM: default assumed.]
- Reseller commission is 20% of the batch's face value, frozen when earned. [CONFIRM: earned when the reseller marks the code sold (default) or when it is redeemed; a code redeemed without being marked sold earns commission at redemption either way. Switch in `PUT /admin/billing/settings`.]
- School licence: N3,000 per student per year (a term is a third), minimum 50 students unless an admin records a pilot waiver. The licence is `pending` until its invoice is paid. [CONFIRM price.] Seat assignment with consent comes with the school dashboard (milestone 6).

**API added** (all under the global access guard): `GET /billing/plans`, `GET /billing/me`, `POST /billing/quote`, `POST /billing/checkout`, `GET /billing/payments[/:ref]`, `POST /billing/payments/:ref/verify`, `GET /billing/payments/:ref/receipt[.pdf]`, `POST /billing/vouchers/redeem`; `POST /webhooks/:gateway`; reseller: `GET /reseller/vouchers`, `POST /reseller/vouchers/sold`, `GET /reseller/commission`; school admin: `GET /school/licences`, `GET /school/invoices`, `GET /school/invoices/:id/pdf`, `POST /school/invoices/:id/pay`; admin: `/admin/billing/overview|prices/:plan|limits|settings`, `/admin/seasons`, `/admin/coupons`, `/admin/payments[/:ref[/refund]]`, `/admin/grants`, `/admin/voucher-batches`, `/admin/vouchers/:id/void`, `/admin/commission[/:id]`, `/admin/commission/payouts`, `/admin/licences`, `/admin/invoices[/:id/mark-paid|void]`. New permission: `admin:refunds:process`.

**Not verified against the real providers.** The Paystack and Flutterwave classes are tested against a scripted fake of each provider's HTTP API (URLs, bodies, response parsing, signature checks are real). They have not been run against the providers' sandboxes; do that before launch.


## 8. Milestone 6 as built: teacher, school and parent dashboards

**New tables** (migration `007_classes.sql`): `classes`, `class_members`, `class_assignments` (a fixed list of question ids and a due date), `class_sessions` (a supervised sitting with a short start code and a time window), `real_results` (what students really scored, from school uploads now and self-reports in M9), `parent_reports`. `exam_sessions` gains `assignment_id` and a real foreign key for `class_session_id`, and its `purpose` accepts `assignment`. `consents.method` accepts `in_app` (an adult agreeing inside the app).

**The sharing rule has one implementation.** `SharingService.sharedWithSchool(schoolId, studentIds)` is the SQL form of core `canViewResults` for the school roles. A student is visible to a school only if all hold: the profile says that school; they hold an unreleased seat on an active, unexpired licence of that school; and a `school_data_sharing` consent exists that has not been withdrawn (for a child it must come from a parent or the school, never from the child). Teachers are further limited to students in their own classes. Every teacher, school and class endpoint filters through it, and counts of students who are not shared are given without names or numbers. Switching consent off hides the student immediately.

**Who can agree to share.** An adult agrees in the app (`POST /me/school-sharing`) and can stop (`DELETE`). A child's parent agrees (`POST /parent/children/:id/school-sharing`) or withdraws (existing withdraw endpoint, which now also withdraws a consent the school recorded). A school may seat a child by ticking "we hold the guardians' signed consent" (`guardianConsentOnFile`); that records a `school_bulk_agreement` consent from the school and an audit entry. The statement is never accepted for an adult. [CONFIRM with counsel that a school can consent for its pupils on this basis.]

**Classes.** A verified teacher (or school admin) creates a class for one exam; `POST /classes/:id/invite` gives an 8-character code; a student joins with `POST /classes/join` (rate limited; refused if their profile names a different school; a child not yet confirmed by a parent cannot join). The overview returns the class size, how many share, the average predicted range (UTME-style) or credit benchmarks (graded exams), students grouped as ready / ready with work / high risk / not enough data, the five weakest topics from first attempts (a topic needs 5 first attempts), and students with no attempt in 7 days.

**Assignments.** `POST /classes/:id/assignments` picks a random fixed set of 5 to 30 approved questions for a subject (optionally a topic). A student starts it with `POST /me/assignments/:id/start`; it is a drill with `purpose = assignment`, so it does not use the free daily practice allowance and still earns first-attempt XP. The teacher sees completion, best score and lateness for students who share results.

**Supervised sittings.** `POST /classes/:id/sittings` opens a diagnostic or full mock for 5 to 240 minutes and returns a start code; students enter it at `POST /me/sittings/join`. The session is marked `supervised` (clients still cannot set that flag) and does not use the student's free monthly mock. Joining twice resumes the same paper; a second finished attempt is refused. A teacher can close a sitting early.

**School admin.** `GET /school/overview` (every class, seats used, at-risk students), `GET|POST|DELETE /school/seats` (seat assignment with consent; reasons for skips; never more than the licence), `GET /school/reports/term.pdf`, and `POST /school/results` (CSV of real results: identifier = phone or email, exam, year, subject, result; only students who share with that school; the answer for "no such student" and "not sharing" is identical so accounts cannot be probed). New permission `school:results:upload`, audited.

**Parents.** `GET /parent/children/:id/overview` (this week so far, shaped by the child's plan), `GET /parent/reports[/:id]`. The weekly report goes out Sunday 18:00-21:59 Lagos (with a Monday 06:00 catch-up, never in quiet hours) when the parent is linked, the child has the `parent_reports` consent, and the child's plan includes the weekly report (a parent can buy it). It is delivered in the app, by email if the parent has one and by SMS with a link; the child can always see what was sent (`GET /me/parent-reports`). The job runs every 15 minutes inside the API and is safe with several instances (one row per parent, child and week).

**Not built here:** the teacher/school/parent web screens (they sit on this API), WhatsApp delivery (the SMS provider already takes a channel), and quiet-hours queuing for other notifications (milestone 9).


## 9. Milestone 7 as built: rewards, groups and leaderboards

**New tables** (migration `008_gamification.sql`): `rank_tiers` (the XP ladder, editable), `badges` (catalogue) and `student_badges`, `qotd` (one question per exam per Lagos day) and `qotd_answers`, `point_spends` (hints), `exam_dates` (home-screen countdown), `friend_groups`, `friend_group_members`, `friend_challenges`, `group_goals`. `classes` and `friend_groups` carry a `boards` list; `student_profiles.show_on_leaderboards` lets a student step off every board; `exam_sessions.friend_challenge_id` ties a drill to a friend challenge.

**Principle kept:** nothing here feeds the predicted score. XP, ranks, streaks and badges are effort rewards; the prediction still reads only server-validated eligible mocks.

**XP and ranks.** Existing XP rules, now with a configurable ladder (`GET /ranks`, admin `PUT /admin/ranks`, audited; first rank at 0 XP, strictly rising, unique names, at most 12). Rank uses lifetime XP, so spending points on hints never lowers it. `GET /me/xp` returns total, today, the daily cap, spendable points, rank and the next rank.

**Streaks** are derived, never stored: replayed from days on which the student finished a drill, diagnostic or mock with at least 5 answered questions (Lagos days). One streak freeze is earned per 7-day streak, at most 2 held, and a freeze covers one missed day automatically. `GET /me/streak`.

**Badges.** First diagnostic, drill and mock; 3, 7 and 30 day streaks; 100 first-try correct; 5 mistakes mastered; and Topic Master (at least 80% right over at least 20 first-attempt questions in one topic). They are evaluated when a session is submitted (the submit response carries `newBadges`; a failure there never loses the result) and can be listed at `GET /me/badges`.

**Question of the day.** `GET /me/qotd?exam=` returns the same question for everyone that Lagos day (chosen once, not repeated for 120 days). `POST /me/qotd/answer` once per student awards XP and returns the share of students who got it right and the explanation shaped by the student's plan.

**Hints.** `POST /sessions/:id/hint` in practice only (403 `not_allowed_in_mock` otherwise), costs 20 points, removes one wrong option, is idempotent per question, refused after answering (409) or with too few points (402).

**Home.** `GET /me/home` pulls together rank, streak, exam countdown (the date is entered by an admin at `PUT /admin/exam-date`; until then the app says it has not been announced), the daily target from the student's minutes per day and today's question.

**Groups.** Friend groups (`POST /groups`, `POST /groups/join`, `/groups/:id/invite|leave`, rename, remove member): at most `GROUP_MAX_SIZE` students (default 50) and at most 10 groups per student; ownership passes to the longest-standing member if the owner leaves. Class groups are the teacher's classes. `GET /me/groups` lists both. There is no chat or free-text anywhere in groups.

**Boards.** `GET /groups/:class|friends/:id/leaderboard?measure=&period=`, `GET /leaderboards/national`, `GET /leaderboards/school`. Measures: most improved (newest eligible test against the one before it, percent points), consistency (active days) and questions correct (first attempts only). The first two show by default; questions correct is available once the group's admin switches it on (`PUT /groups/:type/:id/boards`). Periods are the Lagos week (Monday to Sunday), the calendar month, and the exam's season. Boards list nicknames and numbers only and rank at most the top 20 plus the viewer's own row; ties share a rank; zero and negative values are not ranked. Students who stepped off, and accounts that are not active, never appear. School boards need a licence: a student sees it only with a seat and agreement to share with the school, and staff see only students who share. A teacher or admin looking at a class sees only students who share results with the school; classmates see each other.

**Goals and challenges.** A group admin (teacher or friend-group owner) sets a goal such as "1,000 questions this week" and everyone sees a progress bar (first-attempt questions answered in the date range; staff counts include only students who share). A friend-group owner sets a challenge: a fixed set of questions, a deadline within 30 days; members start it with `POST /me/challenges/:id/start` and a board ranks finished scores. Class challenges are teacher assignments of kind `challenge`, with a board at `GET /groups/class/:id/assignments/:aid/board`.

**Known limits.** National boards read at most the top 500 rows per measure, so a student below that has no rank shown; milestone 10 adds caching and a load test. Most improved needs two eligible results. Season dates must be entered for the exam before a season board works. Exam dates are not seeded and need admin entry. The profanity list for nicknames is unchanged and still needs a person to review it.


## 10. Milestone 8 as built: share cards, challenge links and referrals

**New tables** (migration `009_sharing.sql`): `share_cards`, `challenges`, `challenge_plays`, `referrals`.

**Share cards.** `POST /share-cards` builds a card from core `buildShareCard` and stores it; `GET /share-cards/:id/image?target=whatsapp_status|instagram_story|tiktok` returns the 1080x1920 (9:16) picture, owner only. The card holds the nickname (never full name, school or photo) and only the fields the student ticked; with nothing ticked it is name and brand only, and the caption repeats nothing that is not on the card. Kinds: practice score (needs a finished session of yours), mock improvement (two eligible full mocks, latest higher), streak (3 days or more) and badge. A child waiting for a parent gets 403 before anything is read. The colours come from `shareCardTheme`. **The picture is SVG, not PNG**: the API has no rasteriser. The mobile and web apps either show the SVG or draw the same card from the JSON and capture it as an image before opening the share sheet; nothing is ever posted for the student.

**Challenge links.** `POST /challenges` makes a fixed set of 5 to 30 questions from a finished drill (your score is then known) or from a fresh random set. The link is `PUBLIC_WEB_URL/c/<24-character unguessable token>`, valid for `CHALLENGE_TTL_DAYS` (14). Public, rate-limited by IP and needing no account: `GET /public/challenges/:token` (challenger nickname, number of questions, the challenger's score only if they chose to show it), `POST .../plays` (returns shuffled questions with no answer key and a play token), `POST .../plays/:playId/submit` (the server marks it once, returns the review with short explanations, and the comparison with the challenger). An anonymous play stores no IP, device, name or contact; only a hash of the play token. A question withdrawn for being wrong is never served, and a challenge with fewer than 5 left closes. After signing up, `POST /public/challenges/:token/claim` attaches the guest result to the new account; for an account under a week old that nobody else invited, the challenger is credited as the inviter (a `referrals` row with `via = challenge`).

**Referrals.** Sign-up with a code creates a `referrals` row (`signed_up`). The inviter earns `REFERRAL_REWARD_DAYS` (3) free premium days (a weekly-pass entitlement with `source = referral`) when the friend: has a confirmed account (a child waits for a parent), has a verified phone, and has finished a server-validated diagnostic of at least 5 answers. At most `REFERRAL_MONTHLY_CAP` (5) rewards per Lagos month; beyond that the referral is closed as `rejected` with flag `monthly_cap` (it is not carried over). Other flags: `no_verified_phone`, `referrer_inactive`, `referred_deleted`, `expired` (pending for 90 days). The reward is checked when a session is submitted and by a 30-minute sweep (which also catches a child confirmed later). `GET /me/referrals` shows code, link, caps, days earned and friends by nickname (a withheld reward shows only as "not rewarded"). `GET /r/:code` is the public landing data (inviter nickname only; an unknown code answers `valid: false`, never an error). `ReferralService.kpi()` reports referral sign-ups per existing student for the KPI dashboard in milestone 9.

**Not built:** the referred friend gets no bonus of their own; no QR code on the card; the share sheet itself is the app's job.

## 11. Milestone 9 as built: notifications, analytics, KPI dashboard and real results

**Migration `010_notifications_analytics_results.sql`.** `analytics_events`; `push_devices`, `notification_prefs`, `notifications` (unique `(user_id, dedupe_key)`); `xp_boosts`; `exam_dates.results_released_on`; `result_submissions` (one live submission per student, exam and year), `result_slips`; `real_results.submission_id`; an index on `attempts (student_id, created_at)`. Every table with a student's data cascades on account deletion.

**Notifications (R1.15).** `core/notifications.ts` holds the rules as pure functions (quiet hours, daily promo limit, countdown milestones, reminder window, the delivery gate `mayDeliver`). `NotificationService` makes messages in scans (reminder, streak at risk, comeback, due work, challenge results, countdown), de-duplicates them with a key, and delivers them through one gate. A message is claimed (`queued` to `sent`) before it is sent, so two overlapping runs cannot double-send. The in-app inbox always works; push goes to registered devices; SMS or WhatsApp is opt-in and carries service messages only. Comeback grants `xp_boosts` (double XP for 7 days); `XpService.award` reads it and the daily cap still applies. Endpoints: `GET/PUT /me/notification-settings`, `POST /me/devices`, `DELETE /me/devices/:token`, `GET /me/notifications`, `POST /me/notifications/:id/read`.

**Analytics (R1.14).** `AnalyticsService.track` is best-effort (a failure is logged, never raised), whitelists the 17 event names and drops property keys that could hold personal data. It is called after the transaction commits at: sign-up, consent (adult at sign-up, parent confirmation), diagnostic/drill/mock completed (including server auto-submit), purchase and renewal (after the webhook transaction, once per payment), share card created, challenge link opened and finished by a guest (no user attached), referral sign-up (code and challenge), group or class joined, streak milestone badges, question error reported, result submitted. The app may report only `paywall_viewed` and `trial_started`.

**KPI dashboard.** `KpiService` computes each figure for a window from the source tables (sessions, payments, invoices, licences, seats, referrals), per Lagos week or per season, optionally for one exam. The funnel counts, of the students who signed up in the period, how many ever reached each step.

**Real results (R1.12).** `ResultService`: status per exam, consent (adult self-consent, parent consent for children, withdrawal), submission with a base64 slip (magic-byte check, 3 MB cap, own JSON limit on `/me/real-results`, rate limited), admin queue, audited slip view, verify/reject, accuracy check. The predicted range stored is the last prediction made before the end of the exam day. A verified result writes `real_results`, grants the same pass days to everyone, and deletes the slip.

**Decisions to confirm**

- Reward: 7 days of weekly-pass access for the exam (`RESULT_REWARD_DAYS`). Free premium days was one of the two options in the brief; early access can be added later.
- The slip picture is deleted once the decision is made. If you need to keep it for disputes, say for how long, and tell students.
- Promotions are never sent by SMS or WhatsApp.
- No trial exists in Release 1; `trial_started` is accepted but will stay at zero.
- Scheduler timing (reminder grace of 3 hours, streak warning from 18:00, comeback after 3 days, give up after 30) are constants in `core/notifications.ts`.
- Push delivery to real phones needs the production push provider and the Android app; only the fake exists.
## 12. Hardening (milestone 10)

- **Caching**: national leaderboards, the one board every student asks for, go through a small in-process cache (`common/ttl-cache.ts`): entries live `LEADERBOARD_CACHE_SECONDS`, simultaneous requests share one computation, failures are never cached, and the cache is bounded. Class, school and friends boards are never cached (they are small and depend on membership). The cache holds the candidate list only; each viewer's "you" row is computed per request.
- **Production gate**: `ExamCatalog` serves only `live` editions when `APP_ENV=production`.
- **Health**: public `GET /health` and `GET /ready`.
- **Route sweep test**: `apps/api/test/hardening.test.ts` calls every registered route signed out and fails on any unexpected non-401, which makes "deny by default" a checked property rather than a convention.
- **Load script**: `scripts/load-test.mjs` (no dependencies), with p95 and error-rate targets that fail the run.
- **Not done here**: accessibility, low-end device and data-use measurement need physical phones (OPERATIONS.md section 12); external penetration test; hosting the staging environment. The apps, OpenAPI (`GET /docs`), one-command start, Dependabot and the CMS screens listed in R1.13 are in the repo.
