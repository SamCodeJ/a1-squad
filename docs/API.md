# A1 Squad API

Live, machine-readable spec: `GET /openapi.json`. Human index of the same routes: `GET /docs`.

Base URL locally is `http://localhost:3000`. Authenticated routes take `Authorization: Bearer <access token>`. Refresh with `POST /auth/refresh`. Scores, entitlements, predictions and payments are decided on the server.

A predicted score is a range, labelled Beta. It is not a guarantee of any exam result.

## Public (no token)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/health` | Process is up |
| GET | `/ready` | Database reachable (503 otherwise) |
| GET | `/openapi.json` | This API as OpenAPI 3 |
| GET | `/docs` | HTML list of routes |
| POST | `/auth/otp/request`, `/auth/otp/verify` | Phone OTP |
| POST | `/auth/register/student`, `/parent`, `/teacher` | Sign up |
| POST | `/auth/login`, `/auth/login/otp` | Sign in |
| POST | `/auth/refresh`, `/auth/logout` | Session |
| POST | `/auth/password/forgot`, `/auth/password/reset` | Email reset |
| GET | `/auth/nickname` | Nickname available? |
| GET | `/exams` | Public exam list (production: live editions only) |
| GET | `/schools` | Search listed schools |
| POST | `/schools/licence-requests` | Public school-licence form |
| GET | `/consent/:id` | Parent consent page |
| POST | `/consent/:id/resend`, `/confirm` | Parent OTP |
| GET | `/public/challenges/:token` | Challenge landing |
| POST | `/public/challenges/:token/plays`, `.../submit`, `.../claim` | Guest play |
| GET | `/r/:code` | Referral landing |
| POST | `/webhooks/paystack`, `/webhooks/flutterwave` | Payment providers (signature is the auth) |

Everything else answers **401** unless a valid access token is sent. That is checked in `apps/api/test/hardening.test.ts`.

## Student

Onboarding and profile: `GET/PUT /me`, `PUT /me/profile`, `GET/PUT /me/exams`, `PUT /me/target`, `GET /cutoffs`.

Consent: `POST /consent/parent/request`, `GET /me/consents`, withdraw and school-sharing on `/me/school-sharing`.

Sessions: `POST /sessions`, `GET /sessions/:id`, `PUT /sessions/:id/answers` (idempotent by `clientSeq`), `POST .../submit`, `GET .../result`.

Practice: `/practice/plan`, drills, revenge, mistakes, `POST /questions/:id/report`.

Reports: `/reports/result/:sessionId`, `/reports/prediction`, `/reports/readiness`, PDF jobs.

Rewards: `/me/xp`, `/me/streak`, `/me/badges`, `/me/qotd`, `/me/home`, groups and leaderboards.

Sharing: `/share-cards`, `/challenges`, `/me/referrals`.

Billing: `/billing/plans`, `/billing/quote`, `/billing/checkout`, `/billing/payments/:ref`, `/billing/vouchers/redeem`.

Notifications: `/me/notification-settings`, `/me/devices`, `/me/notifications`.

Real results: `/me/real-results`, `/me/results-consent`.

Privacy: `GET /me/data-export`, `POST /me/data-requests/delete`.

## Parent, teacher, school, reseller

Parent: `/parent/link`, `/parent/children`, reports, consent, school-sharing, pay for a child.

Teacher: `/classes`, assignments, supervised sittings (`/classes/:id/sittings`).

School: `/school/overview`, seats, term PDF, results CSV, invoices.

Reseller: `/reseller/vouchers`, `/reseller/vouchers/sold`, `/reseller/commission`.

## Admin CMS

Questions, import, syllabus, exam editions, cut-offs, institutions and courses, plans/prices/seasons/coupons, voucher batches, licences, payments/refunds/grants, real-results queue, question-error reports, KPI, users (search + revoke sessions), data-request queue, audit log.

Every mutating admin call is permission-checked and, when the permission is in the audited set, written to `audit_log`.
