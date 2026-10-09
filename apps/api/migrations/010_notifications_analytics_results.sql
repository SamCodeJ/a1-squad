-- Milestone 9: notifications (R1.15), analytics events for the KPI dashboard (R1.14), real results collection (R1.12).

-- ------------------------------------------------------------------ analytics
-- One row per thing a student did that the KPI dashboard or a funnel needs. Properties are small and never hold
-- names, phone numbers, emails or tokens (the service drops those keys). Anonymous events have no user.
CREATE TABLE analytics_events (
  id         bigserial PRIMARY KEY,
  event      text NOT NULL,
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
  props      jsonb NOT NULL DEFAULT '{}'::jsonb,
  at         timestamptz NOT NULL,
  lagos_day  date NOT NULL
);
CREATE INDEX analytics_events_event_idx ON analytics_events (event, at);
CREATE INDEX analytics_events_user_idx ON analytics_events (user_id, event) WHERE user_id IS NOT NULL;

-- the comeback scan and the streak reminder ask who was active when
CREATE INDEX attempts_student_created_idx ON attempts (student_id, created_at DESC);

-- ------------------------------------------------------------------ notifications
CREATE TABLE push_devices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token       text NOT NULL UNIQUE,
  platform    text NOT NULL CHECK (platform IN ('android','ios','web')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_devices_user_idx ON push_devices (user_id);

-- What each student has chosen. No row means the defaults (everything on, push only).
-- The time of the daily reminder is student_profiles.notify_time.
CREATE TABLE notification_prefs (
  user_id            uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  push_enabled       boolean NOT NULL DEFAULT true,
  reminders_enabled  boolean NOT NULL DEFAULT true,
  promo_enabled      boolean NOT NULL DEFAULT true,
  extra_channel      text CHECK (extra_channel IN ('sms','whatsapp')),   -- optional; service messages only
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('daily_reminder','streak_at_risk','comeback','assignment_due','challenge_result','exam_countdown')),
  category       text NOT NULL CHECK (category IN ('service','promo')),
  title          text NOT NULL,
  body           text NOT NULL,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- the same reminder is never created twice, however often the scheduler runs
  dedupe_key     text NOT NULL,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','skipped','failed')),
  skip_reason    text,
  attempts       integer NOT NULL DEFAULT 0,
  channels       text[] NOT NULL DEFAULT '{}',
  scheduled_for  timestamptz NOT NULL,
  sent_at        timestamptz,
  read_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_inbox_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_due_idx ON notifications (scheduled_for) WHERE status = 'queued';
CREATE INDEX notifications_promo_idx ON notifications (user_id, sent_at) WHERE category = 'promo' AND status = 'sent';

-- Comeback reward: XP counts double until valid_until.
CREATE TABLE xp_boosts (
  id           bigserial PRIMARY KEY,
  student_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  multiplier   integer NOT NULL CHECK (multiplier BETWEEN 2 AND 5),
  reason       text NOT NULL,
  ref          text NOT NULL,
  valid_from   timestamptz NOT NULL,
  valid_until  timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, reason, ref),
  CHECK (valid_until > valid_from)
);
CREATE INDEX xp_boosts_student_idx ON xp_boosts (student_id, valid_until DESC);

-- ------------------------------------------------------------------ real results
-- Students may submit what they really scored once the admin has marked the results as released.
ALTER TABLE exam_dates ADD COLUMN results_released_on date;

CREATE TABLE result_submissions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id               uuid NOT NULL REFERENCES exams(id),
  exam_year             integer NOT NULL CHECK (exam_year BETWEEN 2000 AND 2100),
  status                text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  overall_score         integer CHECK (overall_score IS NULL OR overall_score BETWEEN 0 AND 400),
  subjects              jsonb NOT NULL DEFAULT '[]'::jsonb,       -- [{subject, score?, grade?}]
  -- the last predicted range the student saw before the exam, kept next to the real result
  predicted_low         numeric(6,1),
  predicted_mid         numeric(6,1),
  predicted_high        numeric(6,1),
  prediction_id         uuid REFERENCES predictions(id) ON DELETE SET NULL,
  prediction_at         timestamptz,
  consent_id            uuid REFERENCES consents(id),
  consent_confirmed_at  timestamptz NOT NULL,
  submitted_at          timestamptz NOT NULL,
  decided_by            uuid REFERENCES users(id),
  decided_at            timestamptz,
  decision_note         text,
  reward_days           integer,
  rewarded_at           timestamptz,
  CHECK (overall_score IS NOT NULL OR jsonb_array_length(subjects) > 0)
);
-- one live (pending or verified) submission per student, exam and year; a rejected one can be redone
CREATE UNIQUE INDEX result_submissions_live_uq ON result_submissions (student_id, exam_id, exam_year) WHERE status <> 'rejected';
CREATE INDEX result_submissions_queue_idx ON result_submissions (status, submitted_at);

CREATE TABLE result_slips (
  submission_id  uuid PRIMARY KEY REFERENCES result_submissions(id) ON DELETE CASCADE,
  content_type   text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  data           bytea NOT NULL,
  bytes          integer NOT NULL CHECK (bytes > 0)
);

ALTER TABLE real_results ADD COLUMN submission_id uuid REFERENCES result_submissions(id) ON DELETE SET NULL;
