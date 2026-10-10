# A1 Squad

Mobile-first exam preparation for Nigerian secondary-school students (UTME, WASSCE, NECO, Post-UTME).
Owner: Readefined Solutions, Ibadan.

**Core loop:** diagnostic mock → topic-level marks-lost report + predicted score range → targeted daily drills → repeat mock every 2–4 weeks → school / teacher / parent views.

## Repository layout

```
apps/
  api/         NestJS REST API (PostgreSQL or embedded PGlite)
  student/     Expo / React Native student app (Android first; `npm run web` is the student website)
  dashboard/   Next.js: parent, teacher, school, admin/CMS, public challenge pages
packages/
  theme/       "Royal Gold" design tokens (the only place colours are defined)
  core/        Domain rules. Front ends import `@a1/core/client` (no Node crypto)
  client/      Typed fetch client + answer autosave queue
docs/
  PROJECT_CONTEXT.md   Product brief
  R1_DESIGN.md         Data model, API, screens, assumptions
  API.md               REST documentation (also GET /docs)
  OPERATIONS.md        Environments, security, day-to-day ops
  R1_TRACE.md          Release 1 requirement checklist
```

## One-command start (local)

You need a `.env` next to this README. Copy `.env.example` and set `JWT_ACCESS_SECRET` and `OTP_PEPPER` (16+ characters each).

```bash
npm install
npm start
```

That starts the API on http://localhost:3000 (embedded PGlite in `./.data` when `DATABASE_URL` is unset) and the dashboards on http://localhost:3001. API docs: http://localhost:3000/docs

Optional:

```bash
npm test
npm run typecheck
npm run dev:student      # Expo. Press w for the student website (http://localhost:8081)
docker compose up -d     # Postgres + Redis if you want a real database
docker compose --profile apps up --build   # API + dashboards in containers
```

The API allows the dashboard origin (`PUBLIC_WEB_URL`, default `http://localhost:3001`) and the student website (`CORS_ORIGINS`, default `http://localhost:8081`).

On a phone on the same Wi-Fi, start the API bound to your LAN address and set `EXPO_PUBLIC_API_URL` to that address (Android emulator: `http://10.0.2.2:3000`).

## Ground rules

- **Colours** only come from `@a1/theme`. A test fails the build if a hex colour appears anywhere else.
- **Scores** are computed on the server. The device only sends selected options and sequence numbers.
- **Predicted score** uses only server-validated eligible mocks. XP, streaks and badges cannot reach it.
- **Money** is integer kobo. **Days** are Africa/Lagos days.
- Under-18 accounts stay on the diagnostic until a parent confirms.

## What still needs a person

Prices and season dates, counsel on school consent for minors, hosting in a West Africa region, Paystack/Flutterwave sandbox keys, a Firebase `google-services.json` for push, store icons, and an external security test. See `R1_DESIGN.md` section 5 and `OPERATIONS.md`.
