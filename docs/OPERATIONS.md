# Operations, security and environments

Covers the non-functional requirements in `PROJECT_CONTEXT.md` section 6 that are about running the system rather than writing features. Items marked **[ACTION]** need a person with cloud/vendor access; they cannot be done from the repository.

## 0. Day-to-day operations (Release 1 deliverable)

Work these from the admin CMS (`http://localhost:3001/admin` locally, or the staging host). Every change is audited (`/admin/audit`).

### Import questions
1. Open **Import**. Choose format A (Readefined blocks), format B (one block per question) or CSV.
2. Paste or upload. **Preview** shows row errors; nothing is saved yet.
3. **Commit** creates drafts only. Students never see a draft.

### Review workflow
1. **Questions** → filter **in review**.
2. Open a question. Check the stem, options, worked solution and KaTeX preview.
3. Optional: **Ask AI for a draft solution**. Accept or reject; a draft is never applied on its own.
4. **Approve** (a different person from the author) or **Send back** with a note. **Retire** a live question if it is wrong; the old approved version keeps serving until the new one is approved.

### Create a school licence
1. A school can send the public form (`/schools/request`). Those rows appear under **Schools → Licence requests**.
2. **Create a school**, then **Create a school admin** (they sign in with OTP).
3. **Create a licence** (50 seats or more, or a pilot waiver when seats are under 50). That raises an invoice.
4. The school pays the card link, or finance marks the invoice paid after a bank transfer. The licence stays `pending` and grants nothing until it is paid.
5. The school admin assigns seats. A child needs guardian or school-held consent before the school can see results.

### Generate vouchers
1. **Plans → Voucher batch**. Name the batch, choose how many, generate.
2. The plain codes appear **once**. Export them immediately to the print vendor or reseller. Afterwards only the last four characters can be seen.
3. Commission (default 20%) is on **Plans → Reseller commission**. Record a payout after you have paid the reseller.

### Read the KPI dashboard
Open **KPI**. Pick UTME or WASSCE. The season card is the exam season that contains today; the table is one Lagos week per row (Monday–Sunday).

How to read it: **registered / new students**; **weekly active** (answered at least one question); **diagnostics**; **free-to-paid**; **revenue** (kobo, passes + school invoices, refunds subtracted); **paying schools** and **seats used**; **new users per existing user** (referrals); **score improvement** (first vs latest eligible full mock); **funnel** of students who signed up in the period (diagnostic → paywall → purchase). The numbers come from the records of what happened, not from the event log.

## 1. Environments

| Env | Purpose | Data |
|-----|---------|------|
| local | `docker compose up -d`, then `npm test` / API dev server | Seed data only (`apps/api/src/db/seed.ts`) |
| staging | Pilot schools and QA; same infrastructure shape as production | Seed + imported content; NO real student data until consent flows are verified |
| production | Live | Real data, encrypted, backed up |

Rules: separate databases, secrets and payment keys per environment (Paystack test keys in staging). Staging sends OTPs/SMS only to an allow-list of test numbers.

**[ACTION]** Create the staging environment in the chosen cloud (decision pending, see `R1_DESIGN.md` section 5, question 6): managed PostgreSQL, Redis, object storage + CDN, container hosting for `apps/api` and `apps/web`, in a region near West Africa (e.g. AWS `af-south-1`).

## 2. Security checklist (OWASP Top 10 mapping)

| Risk | Control | Where |
|------|---------|-------|
| A01 Broken access control | Deny-by-default RBAC on every endpoint; consent-aware result visibility; audit log | `core/rbac.ts`, `core/consent.ts`, `audit_log` table |
| A02 Cryptographic failures | scrypt password hashes, HMAC-hashed OTPs, TLS everywhere, encrypted backups and object storage | `core/security.ts`, section 4 below |
| A03 Injection | Parameterised SQL only; KaTeX/Markdown rendered with sanitising; no `eval` (AI numeric checks use a sandboxed evaluator) | API layer |
| A04 Insecure design | Server-side scoring, first-attempt rule, shuffled options, answer key never sent to clients | `core/scoring.ts`, `core/clientPayload.ts` |
| A05 Misconfiguration | Secrets only from environment; `.env` ignored; repo secret scan in tests | `repo-hygiene.test.ts` |
| A06 Vulnerable components | `npm audit --omit=dev` in CI; Dependabot weekly (`.github/dependabot.yml`) | CI |
| A07 Authentication failures | OTP attempts/expiry/cooldown, password policy, rate limits on login/OTP | `core/security.ts` |
| A08 Integrity failures | Payment webhooks verified by HMAC signature and idempotent; migrations checksummed | `core/payments.ts`, `db/migrate.ts` |
| A09 Logging failures | Append-only audit log for admin actions; no OTPs, passwords or tokens in logs | `audit_log` |
| A10 SSRF | Image/URL fetching restricted to allow-listed hosts (when import-by-URL is added) | API layer |

Rate limits (`RATE_LIMITS` in `core/security.ts`) are enforced in Redis with a sliding window per IP and per account/phone.

## 3. Scaling for exam-season peaks (January-February registration, March-July exams)

- API is stateless; run N replicas behind a load balancer; scale on CPU and request latency. Pre-scale before the UTME registration window and before each exam month.
- PostgreSQL: one primary, read replica(s) for reports/leaderboards; connection pooling (PgBouncer); partition `events` and `responses` by month.
- Redis: leaderboards (sorted sets), rate limits, queues (BullMQ), caches of approved questions by topic.
- Static assets, question images and share cards via CDN; images compressed to WebP with size variants.
- Mocks: answers autosave in batches and are idempotent by sequence number, so retries after a dropped connection are safe.
- **[ACTION]** Load test (script and targets in section 12): simulate a school lab (e.g. 300 students starting a supervised mock in the same minute) and a registration-day sign-up spike; record p95 latency and error rate before the pilot.

## 4. Backups and recovery

- Managed PostgreSQL with point-in-time recovery; daily snapshots retained 35 days; backups encrypted with a managed key. **[ACTION: enable and test]**
- Object storage versioning on; result-slip photos in a separate private bucket with a 90-day retention rule after verification.
- Restore drill once per quarter and before exam season: restore to a scratch environment, run `npm test` data checks, record time to recover. Target RPO <= 15 minutes, RTO <= 4 hours.

## 5. Data protection operations (NDPA)

- Consent records are in `consents`; withdrawal stops processing immediately (`canProcessStudentData`).
- Export and deletion are self-service (`GET /me/data-export`, `POST /me/data-requests/delete`; a linked parent uses `/parent/children/:id/...`). Every request is a row in `data_requests` with `due_by` = request + 30 days (confirm period with counsel). An export is answered at once (3 a day per person). A deletion waits `ACCOUNT_DELETION_GRACE_DAYS` (default 7; the requester can cancel), then a sweep running every 10 minutes carries it out: personal content is deleted and the user row is anonymised (no phone, email, name, birth date or password; nickname `gone-...`). Test results, answers, passes and payments stay pointing at the anonymous account, and consent records stay, closed. `PERSONAL_DATA_HOLDINGS` in `privacy.service.ts` lists every table that holds a person's data; a test fails if a new column that points at a user is in neither that list nor the "not personal" list. `GET /admin/data-requests` shows open and overdue requests.
- No precise location is collected. Share cards and public boards show nickname or first name only.
- **[ACTION]** Appoint a data protection officer / contact, register as a data controller if required, and have counsel review the privacy and terms placeholders (a Release 1 deliverable).

## 6. Observability

Structured JSON logs without personal data, request IDs, error tracking (Sentry or similar), uptime checks on `/health`, alerts on: payment webhook failures, queue backlog, OTP provider failures, error rate, p95 latency. **[ACTION: choose and configure provider]**


## 7. Payments: setup and operation (built in milestone 5)

**Environment variables** (set per environment; never commit values):

| Variable | Purpose |
| --- | --- |
| `PAYMENT_GATEWAY` | `paystack` (default) or `flutterwave`: the gateway used for new checkouts. The other still settles its existing payments. |
| `PAYSTACK_SECRET_KEY` | Paystack secret key (test key in staging). Also verifies Paystack webhook signatures (HMAC-SHA512 of the raw body). |
| `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_SECRET_HASH` | Flutterwave API key, and the "secret hash" you type into the Flutterwave dashboard (it comes back in the `verif-hash` header). |
| `VOUCHER_PEPPER` | Secret used to hash voucher codes (16+ characters). If unset it is derived from `OTP_PEPPER`. **Do not change it after codes have been issued** or every unredeemed code stops working. |
| `PAYMENT_EMAIL_DOMAIN` | Domain for the placeholder address sent to the gateway for students who signed up with a phone number only. |

**Webhook URLs to register** in the provider dashboards: `https://<api-host>/webhooks/paystack` and `https://<api-host>/webhooks/flutterwave`. They need no login; the signature is the proof. A bad signature gets 401; a handled or already-handled event gets 200; an internal failure returns 5xx so the provider retries.

**Rules that must hold** (all covered by `apps/api/test/billing.test.ts`):

- Access is granted only by a verified webhook, or by the server asking the gateway itself ("I paid but nothing happened" calls `POST /billing/payments/:reference/verify`). Nothing the client says can mark a payment paid.
- The amount is decided by the server. The paid amount and currency must match the payment record, otherwise the payment is **flagged** and nothing is granted. Look at flagged payments in the CMS (`GET /admin/payments?status=flagged`) and either refund or grant by hand.
- Every webhook delivery is stored once (`payment_events`, unique per gateway and event id). Re-deliveries and races grant once.
- A Season Pass whose season ended before the payment was confirmed is flagged, not granted: refund it.

**Refunds** (`POST /admin/payments/:reference/refund`, `admin:refunds:process`): goes through the gateway; a full refund of a pass ends the access it bought. If the gateway cannot do it (for example Flutterwave without a stored transaction id), refund from the provider's dashboard and call the same endpoint with `recordOnly: true`.

**Money tasks and who does them**

- Prices, seasons, early-bird, limits, discount and commission settings: CMS (`/admin/billing/*`, `/admin/seasons`, `/admin/coupons`), all audited.
- Vouchers: `POST /admin/voucher-batches` returns the plain codes **once**; export them straight to the print vendor or reseller. Afterwards only the last four characters can be seen.
- Reseller payouts: `GET /admin/commission`, then `POST /admin/commission/payouts` after paying them. The commission on each code is fixed when it is earned.
- School invoices: `POST /admin/licences`, then either the school pays the card link, or finance marks it paid after a bank transfer (`POST /admin/invoices/:id/mark-paid`).


## 8. Schools, classes and parent reports (built in milestone 6)

- **Onboarding a school.** Platform admin creates the school and its admin (`POST /admin/schools`, `/admin/schools/:id/admins`), creates and activates a licence (`/admin/licences`; a licence stays `pending` until its invoice is paid or an admin marks it paid). Teachers register themselves and the school admin verifies them (`/schools/:id/teachers/pending`, `.../decision`). Teachers then create classes and give students the class code.
- **Seats and consent.** A seat gives a student the school plan only while the licence is active, and the school sees their results only with a valid sharing consent. Adults agree themselves; for children a parent agrees, or the school ticks that it holds signed guardian consent (recorded and audited). A parent can always withdraw. Keep the signed forms: the school's statement is the only evidence we hold.
- **Support questions to expect.** "My teacher cannot see my child's results": check the seat, the consent (`GET /me/school-sharing` as the student), that the licence is active and unexpired, and that the child is in that teacher's class. "No weekly report": the child's plan must include it, the parent must be linked, and the child must have the parent-reports consent.
- **Weekly parent report job.** Runs inside the API every 15 minutes and only acts on Sunday 18:00-21:59 Lagos and Monday from 06:00 (catch-up). To resend a week, delete that week's `parent_reports` rows and run the job again. SMS goes through the SMS provider; check its delivery logs if a parent says nothing arrived.
- **Real results uploads.** Schools upload CSV (`identifier,exam,year,subject,result`) at `POST /school/results`. Rows are stored in `real_results` for checking the predictor (milestone 9). Each upload is in the audit log with counts only.

## 9. Rewards, groups and leaderboards (built in milestone 7)

- **Before launch, enter the exam dates and the seasons.** The home-screen countdown reads `exam_dates` (`PUT /admin/exam-date` as a platform admin, audited) and the season board reads the `seasons` rows for the active edition. With neither entered the app says the date has not been announced and the season board answers `no_season`.
- **Rank ladder.** Change names or thresholds with `PUT /admin/ranks` (the whole list at once; it is validated and audited). Students keep their XP; only the labels move.
- **A student asks to be removed from boards.** They can do it themselves at `PUT /me/leaderboard-visibility`; support can set `student_profiles.show_on_leaderboards = false` for them. Their nickname leaves every board at once.
- **Reports about nicknames or groups.** Groups have no chat, so the only user-visible text is the nickname and the group name. Rename or archive a group by setting `friend_groups.archived_at`; suspend the user for a nickname that breaks the rules.
- **Group size.** `GROUP_MAX_SIZE` (default 50, at most 500) caps new friend groups. Existing groups keep their own limit.
- **Badge or streak complaints.** Streaks are recomputed from submitted sessions, so a "lost" streak can be checked from `exam_sessions` (a day counts with at least 5 answered questions in a finished session). Badges are in `student_badges`; they are only ever added.

## 10. Sharing and referrals (built in milestone 8)

- **Links.** Challenge links and referral links are built from `PUBLIC_WEB_URL`, so set it to the real public web address before launch (`/c/:token` and `/r/:code` are web pages that call the public API).
- **Settings.** `REFERRAL_REWARD_DAYS` (default 3), `REFERRAL_MONTHLY_CAP` (default 5) and `CHALLENGE_TTL_DAYS` (default 14). Changing them affects new rewards and links only.
- **A referrer says "I was not rewarded".** Look at `referrals.status` and `fraud_flags` for the friend: `signed_up` means no finished diagnostic or no parent confirmation yet; `monthly_cap`, `no_verified_phone`, `expired` explain a rejection. To grant a reward by hand, use the admin pass grant (`source = admin`), not an edit to `referrals`.
- **Abuse.** Public challenge routes are limited to 30 requests a minute per address and 2,000 plays per link; a student can make 20 challenges a day. A link can be killed by setting `challenges.expires_at` to the past. Anonymous plays hold no personal data, so there is nothing to export or delete for a guest.
- **Share card complaints.** Cards carry a nickname only. If a nickname must be changed for a rule breach, old stored cards keep the old name; delete the student's `share_cards` rows if needed.

## 11. Notifications, the KPI dashboard and real results (built in milestone 9)

**Notifications**

- The API runs a scheduler every 5 minutes (`NotificationService.runDue`, started in `main.ts`). It makes the day's messages and sends them. Messages are de-duplicated by a key (`notifications.dedupe_key`), so running it often, or from two instances, never sends twice.
- What is sent: the daily reminder at the time the student chose (only if they have not practised yet today); a streak-at-risk warning from 18:00 when a streak ends tonight; a comeback message after 3 quiet days (once per absence, not after 30 days) with **double XP for 7 days** (`xp_boosts`; the daily XP cap still applies); work due in the next 24 hours; challenge results when a class or friend challenge closes (each person is told only their own place); exam countdown at 100, 60, 30, 14, 7 and 1 days (needs the exam date entered).
- Rules, enforced in one place (`mayDeliver` in `packages/core/src/notifications.ts`): nothing between 22:00 and 06:00 Lagos (held until morning, dropped if it is more than 12 hours old); at most **one** marketing-style message a student a day (comeback and countdown count; reminders, streak, due work and results do not); a student can switch off reminders, promotions, or push.
- Channels: the in-app inbox always; push to the student's registered devices; SMS or WhatsApp only if the student opted in and has a phone, and **only for their own reminders and results, never promotions**. Push uses the injected `PushProvider`. The production provider (for example Expo push) is not wired yet; until it is, push messages are accepted by the in-memory fake and only the inbox works.
- Children whose account is waiting for a parent get no notifications.
- Support: "I get no reminder" - check `GET /me/notification-settings` (is the time set? reminders on?), then `notifications` for that user (`status`, `skip_reason`: `reminders_off`, `promo_off`, `daily_promo_limit`, `stale`, `account_inactive`). A reminder is skipped on a day the student has already practised.

**KPI dashboard (internal, permission `admin:kpi:read`)**

- `GET /admin/kpi?weeks=12&exam=UTME` returns one column per Lagos week (Monday to Sunday), oldest first. `GET /admin/kpi/season?exam=UTME` returns the same figures for a whole season (the one containing today, or `seasonId`).
- How to read it: **registeredStudents** (all students so far) and **newStudents** (in the week); **weeklyActiveStudents** (answered at least one question); **diagnosticsCompleted**; **freeToPaidPercent** (students who have ever paid, as a share of everyone registered); **revenueKobo** and **revenueByPlan** (weekly pass, season pass, school licences; refunds are subtracted; amounts are kobo, divide by 100 for naira); **averageRevenuePerPayingStudentKobo** (pass revenue in the week over students who paid in it); **payingSchools** (active, paid licences, not free pilots); **studentsUnderLicence** and **licenceSeatsUsedPercent**; **newUsersPerExistingUser** (referral sign-ups in the week divided by students already registered when it began); **averageScoreImprovement** (percentage points between each student's first and latest eligible full mock, for students with at least two); **funnel** (of the students who signed up in the period, how many ever did a diagnostic, saw the paywall, and bought).
- The figures are worked out from the records of what happened (sessions, payments, licences, referrals), not from the event log, so they cannot drift. The event log (`analytics_events`, the `events` block) feeds the funnel's paywall step and gives counts of every tracked event. Events hold no names, phone numbers or emails, and are deleted with the account.
- Events the app may report itself: `paywall_viewed`, `trial_started` (`POST /me/events`). Everything else is recorded by the server. There is no free trial in Release 1, so `trial_started` stays at zero until one exists.
- Accounts are dated by the database clock; the dashboard weeks are Lagos weeks.

**Real results (R1.12)**

- After an exam, an admin sets the exam date and the day results are published: `PUT /admin/exam-date` with `{ "exam": "UTME", "date": "2026-04-25", "resultsReleasedOn": "2026-05-09" }`. Until that day students see "not out yet" and cannot send anything.
- A student sends the score, or each subject's score or grade, with a photo or PDF of the slip (3 MB at most; the file's real type is checked). An adult ticks the consent box when they send it (or agrees earlier at `PUT /me/results-consent`); a child's parent agrees first at `POST /parent/children/:id/results-consent`. The consent is stored (purpose `results_sharing`).
- The queue is `GET /admin/real-results` (permission `admin:moderation:act`). Open the picture at `GET /admin/real-results/:id/slip` (each view is audited), compare it with what the student typed, then decide: `POST /admin/real-results/:id/decision` with `{ "decision": "verify" }` (you may correct the numbers to match the slip) or `{ "decision": "reject", "note": "Why" }` (the student sees the note and can try again).
- Verifying writes the result into `real_results` (source `self_reported`), gives **the same reward to everyone** (`RESULT_REWARD_DAYS`, default 7 days of weekly-pass access, whatever the score), and **deletes the slip picture** (it holds a name and exam number). Rejections also delete it.
- The predicted range the student last saw before the exam is stored with the submission. `GET /admin/real-results-accuracy` shows how often real scores fell inside the predicted range. Do not remove the "beta" label until there are at least a few hundred verified pairs.
## 12. Hardening: load, security, accessibility, devices and data (milestone 10)

### Load testing
- Run against **staging only**: `node scripts/load-test.mjs --base https://<staging> --users 300 --seconds 120 --token <t1>,<t2>,...`.
  It mixes the exam list, the national leaderboard (the heaviest read), the profile and the health check, and reports p50/p95/max, error rate, 429s and kB per request per route. It exits 1 when p95 is over 800 ms or errors are over 1 percent.
- Use several tokens (one per few users): the rate limits are per account and per address and will, correctly, answer 429 to one token hammering the API.
- Scenarios still to run **[ACTION]** once staging exists: a school lab (300 students starting a supervised mock in one minute) and a sign-up spike on registration day. Record the numbers in the pilot sign-off.
- National leaderboards are computed once per `LEADERBOARD_CACHE_SECONDS` (default 60; 0 turns caching off) per exam, measure and period, then shared by everyone. A student who switches "show me on leaderboards" off can stay on the national board for up to that long. Each API instance keeps its own cache.

### Health checks and release gate
- `GET /health` (process is up) and `GET /ready` (database reachable; 503 otherwise) are public and reveal nothing else. Point the load balancer at `/ready` and the uptime monitor at `/health`.
- In `APP_ENV=production` students are only served exam editions whose status is **live**. A draft or confirmed edition is invisible. The database refuses `live` while any CONFIRM item is open, so an exam cannot reach students before its facts are confirmed.

### Security review (what was checked)
- Deny by default: a test enumerates every route and calls it signed out. Anything that does not answer 401 must be on the reviewed public list (login, registration, OTP, token refresh and logout, consent links, schools and exams lists, licence requests, payment webhooks, public challenge links, referral short links, health). A new public route fails the test until it is added there on purpose.
- Result slips, the KPI dashboard and the moderation queue refuse students and content reviewers (tested). Slips are viewed only through an audited call and are deleted after the decision.
- Dependencies: `npm audit --omit=dev --workspace=@a1/api` (what the API ships) reports 0 vulnerabilities. A full-repo `npm audit` reports issues in Expo/Metro/KaTeX (student app toolchain) and in the test toolchain (vitest). Dependabot opens weekly PRs. Do not force-upgrade Expo or KaTeX on this branch without a device pass.
- Still needs a person **[ACTION]**: an external penetration test before the pilot, secret rotation procedure, and enabling Dependabot on the repository.

### Accessibility, low-end devices and data use (to run on the apps, not the API)
These cannot be proven until the apps exist. The checks to run before each release:
- **Accessibility**: screen-reader pass (TalkBack) on sign-up, a practice question, a mock, the report; every tap target at least 44 px; text scales to 200 percent; contrast checked from the theme tokens; nothing relies on colour alone (the readiness verdict has words as well as colours).
- **Low-end devices**: test on a 2 GB RAM Android phone on Android 9 or later, throttled to slow 3G. Cold start under 4 s, question screen interactive under 2 s, no dropped frames while scrolling a question list.
- **Data use**: the load script prints kB per request. Targets: a practice question under 5 kB, a full mock download under 300 kB, the home screen under 15 kB, all with gzip or brotli on. The API does not compress responses itself; the reverse proxy or CDN in front of it must (**[ACTION]** confirm at staging with `curl -H "accept-encoding: gzip" -I`).
