# Operations, security and environments

Covers the non-functional requirements in `PROJECT_CONTEXT.md` section 6 that are about running the system rather than writing features. Items marked **[ACTION]** need a person with cloud/vendor access; they cannot be done from the repository.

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
| A06 Vulnerable components | `npm audit` and Dependabot in CI **[ACTION: enable Dependabot on the GitHub repo]** | CI |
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
- **[ACTION]** Load test (Milestone 10): simulate a school lab (e.g. 300 students starting a supervised mock in the same minute) and a registration-day sign-up spike; record p95 latency and error rate before the pilot.

## 4. Backups and recovery

- Managed PostgreSQL with point-in-time recovery; daily snapshots retained 35 days; backups encrypted with a managed key. **[ACTION: enable and test]**
- Object storage versioning on; result-slip photos in a separate private bucket with a 90-day retention rule after verification.
- Restore drill once per quarter and before exam season: restore to a scratch environment, run `npm test` data checks, record time to recover. Target RPO <= 15 minutes, RTO <= 4 hours.

## 5. Data protection operations (NDPA)

- Consent records are in `consents`; withdrawal stops processing immediately (`canProcessStudentData`).
- Export and deletion requests are rows in `data_requests` with `due_by` = request + 30 days (confirm period with counsel). Deletion anonymises the user row and removes personal content; aggregate, non-identifying statistics may remain.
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
