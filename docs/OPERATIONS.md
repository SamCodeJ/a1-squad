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
