You are building A1 Squad, a mobile-first exam preparation platform for Nigerian
secondary school students preparing for UTME (JAMB), WASSCE (WAEC), NECO SSCE and
Post-UTME examinations. The product owner is Readefined Solutions, an EdTech and
technology services company in Ibadan, Nigeria.

## 1. What the product does

A1 Squad tells each student which syllabus topics are costing them marks, gives
them targeted practice on those topics, and proves improvement with repeat timed
mocks in the real computer-based test (CBT) format. It is sold both directly to
students (freemium) and to schools (per-student licence). Schools get dashboards,
supervised classroom mocks and reports.

The core learning loop:
1. Diagnostic mock in the real CBT format, timed.
2. Topic-level report: marks lost per topic, and a predicted score range.
3. Targeted daily drills on the weakest topics, with worked solutions.
4. Repeat mock every 2-4 weeks to show the score moving.
5. School, teacher and parent views of progress and at-risk students.

## 2. Users and roles

- Student (most are under 18; usually aged 14-19).
- Parent/guardian (linked to one or more students; often the payer).
- Teacher (creates class groups, assigns work, sees class progress).
- School admin/principal (manages the school licence, sees all classes).
- Content reviewer (subject teacher who reviews questions and explanations).
- Platform admin (Readefined staff: content, plans, pricing, schools, support).
- Reseller/agent (sells voucher codes for a commission).

## 3. Product principles (must hold in every release)

1. Points, XP, streaks, badges and leaderboards reward EFFORT. They must never
   feed into the predicted score.
2. The predicted score comes ONLY from timed, full-length mocks taken under exam
   conditions (no hints, no pausing). Supervised school mocks carry more weight
   than unsupervised home mocks.
3. Rewards are earned by learning, never by time spent in the app. No loot boxes,
   no paid random rewards, no buying an advantage (hints and power-ups are earned
   with practice points only).
4. Only results validated by the server count for leaderboards, predictions,
   prizes and rewards. Never trust scores computed on the device.
5. Count only a student's first attempt at each question for leaderboards and
   accuracy statistics. Randomise question order and option order in mocks.
6. Predicted scores are always shown as a range with a plain-language note:
   "Your predicted score shows where you are now, not a guarantee."
7. Free users must still learn something every day; the paywall gates the
   score-raising depth, not all learning.
8. Growth features (sharing, challenges, groups, leaderboards, Question of the
   Day, streaks) are free on every plan.

## 4. Child safety and data protection (non-negotiable)

- Comply with the Nigeria Data Protection Act 2023 (NDPA). Treat users under 18
  as children: collect parental or school consent before processing their data,
  record when and how consent was given, and allow withdrawal.
- Collect the minimum personal data needed. No precise location tracking.
- No direct messages between students who are not in the same school group or
  an invite-only group they joined. No direct messages from strangers, ever.
- Public leaderboards and share cards show a nickname or first name only, never
  full name, school or photo, unless the student opts in and is in a school-only
  scope.
- Nothing is posted to social media automatically. Every share is an explicit
  action by the student.
- Exam results and reports are private to the student, linked parents, and their
  school (if under a school licence and consented).
- Provide account deletion and data export on request.
- All user-generated text (group names, nicknames, any comments) passes a
  profanity and contact-detail filter (phone numbers, social handles) and can be
  reported.

## 5. Exams and content model

- Exams: UTME, WASSCE, NECO SSCE, Post-UTME (which ones are active depends on
  the release). Each exam has a configurable structure: subjects, number of
  questions per subject, time limit, scoring scale and grading bands.
  - UTME: Use of English is compulsory plus three other subjects; total score is
    out of 400. [CONFIRM the current number of questions per subject and time
    limit from the latest JAMB brochure before launch.]
  - WASSCE and NECO: grades A1-F9 per subject; the key benchmark is five credits
    including English Language and Mathematics. [CONFIRM the current CBT paper
    structure per subject for 2027.]
  Store all of these as configuration, not code.
- Every question has: exam(s), subject, syllabus topic, prerequisite skill(s),
  difficulty (1-5, reviewer-estimated until data replaces it), source type
  (past question with year, or original), stem, 4 options (some subjects may
  need 5 [CONFIRM]), correct option, worked solution, an explanation for each
  wrong option, status (draft / in review / approved / retired), reviewer, and
  version history.
- Maths, physics and chemistry content is written in LaTeX and rendered with
  KaTeX on all clients. Images (diagrams) are supported and compressed.
- The syllabus topic map (topics, sub-topics, prerequisite links) is data, managed
  in the admin CMS, versioned per exam year.

## 6. Non-functional requirements

- Mobile-first. Must run well on low-end Android phones (2 GB RAM, Android 8+).
  Target Android app size under 30 MB.
- Data-light: a 20-question drill session should use under 1 MB of data
  (excluding images). Compress and cache aggressively.
- Tolerate unstable networks: a mock in progress must survive brief connection
  drops without losing answers (local autosave, resume, server sync).
- Handle seasonal peaks: traffic spikes around UTME registration (Jan-Feb) and
  before exams (Mar-Jul). Design for horizontal scaling.
- Security: OWASP top 10, rate limiting, secure password and OTP flows, role-
  based access control on every endpoint, audit log for admin actions,
  encrypted backups, secrets never in code.
- Accessibility: readable font sizes, sufficient contrast, works with Android
  font scaling.
- All prices in Nigerian naira (₦). Time zone Africa/Lagos.
- Write automated tests for scoring, prediction, entitlements, payments and
  permissions. Provide seed data and a staging environment.

## 7. Recommended technology stack

Use this stack unless the product owner specifies another; if another stack is
used, keep every requirement in these prompts.

- Backend API: Node.js with TypeScript (NestJS), PostgreSQL, Redis (cache, queues,
  leaderboards), background job queue for reports and notifications.
- Student app: Android first, built with Flutter or React Native (choose one and
  justify). Also a responsive web app for students.
- Web dashboards: Next.js (React, TypeScript) for school, teacher, parent and
  platform-admin views.
- Payments: Paystack or Flutterwave (cards, bank transfer, USSD). Webhooks are
  the source of truth for payment status.
- Notifications: push (Firebase Cloud Messaging), email, and SMS/WhatsApp through
  a Nigerian-friendly provider (e.g. Termii) for parent reports and OTPs.
- Maths rendering: KaTeX. PDF reports: server-side generation.
- Analytics: event tracking stored in your own database plus a simple internal
  KPI dashboard.
- Hosting: any reliable cloud with a region near West Africa; CDN for static
  assets and images.

## 8. Brand

- Name: A1 Squad. Tone: encouraging, energetic, Nigerian, never mocking.
- Speak to students as capable people aiming for A1. Celebrate improvement, not
  just top scores.
- Use clean, high-contrast design that works in bright sunlight on cheap screens.

## 9. Colour palette ("Royal Gold")

Define these as design tokens (named variables) in one shared theme file used by
the Android app, the student web app and all dashboards. Never hard-code colour
values in individual screens.

| Token              | Hex      | Use                                              |
|--------------------|----------|--------------------------------------------------|
| primary            | #1E2A78  | Deep indigo: headers, main buttons, navigation,  |
|                    |          | logo, links                                      |
| accent-gold        | #F5B700  | A1 gold: XP, badges, ranks, streak counts,       |
|                    |          | "A1" highlights, celebrations                    |
| energy             | #D9381E  | Flame orange: streak flame, challenges,          |
|                    |          | "Battle" / "Play now" buttons                    |
| success            | #16804A  | Correct answers, improvement, "Ready"            |
| error              | #C62828  | Wrong answers, "High risk"                       |
| text-primary       | #111827  | Main text                                        |
| text-secondary     | #4B5563  | Labels, hints, timestamps                        |
| background         | #FFFFFF  | Screens                                          |
| surface            | #F5F6FA  | Cards, panels, input backgrounds                 |
| dark-background    | #0F1535  | Dark mode screens                                |

Dark mode: use dark-background for screens, a slightly lighter indigo surface for
cards, white (#FFFFFF) for main text, and keep accent-gold for achievements.
Derive any other dark-mode shades from the palette and check their contrast.

Verified contrast ratios (WCAG AA requires at least 4.5:1 for normal text):
white on primary 12.7:1; text-primary on white 17.7:1; text-primary on
accent-gold 9.9:1; primary on accent-gold 7.0:1; white on energy 4.6:1; white
on success 5.0:1; white on error 5.6:1; accent-gold on dark-background 9.9:1.

Colour rules:
- NEVER put white text on accent-gold; use text-primary or primary on gold.
- Use accent-gold sparingly and only for achievement, so it stays special.
- success and error are reserved for correct/wrong and ready/at-risk meanings.
  Never use them for decoration.
- Never rely on colour alone to show meaning. Correct and wrong answers also show
  a check or cross icon and a text label, for colour-blind students.
- Any new colour or colour pairing must meet WCAG AA contrast (4.5:1 for normal
  text, 3:1 for large text and icons). Add an automated contrast check for the
  theme tokens to the test suite.
- Share cards use primary as the background with accent-gold highlights and
  white text, so they are instantly recognisable as A1 Squad.
- Before launch, test the palette outdoors on two or three low-cost Android
  phones and adjust only if readability suffers.
