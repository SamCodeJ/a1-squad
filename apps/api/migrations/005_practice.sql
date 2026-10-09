-- Milestone 4: practice engine - passes (entitlements), daily plan, revenge rounds,
-- mistake bank, XP ledger, and report-an-error.

-- ------------------------------------------------------------ passes
-- Weekly and Season passes. Payments (milestone 5) create rows here; vouchers, referral
-- rewards and admin grants do too, so `source` says where each one came from.
CREATE TABLE subscriptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan        text NOT NULL CHECK (plan IN ('weekly','season')),
  exam_id     uuid REFERENCES exams(id),                    -- a pass covers one exam; null = any (admin grants)
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','expired')),
  starts_at   timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  source      text NOT NULL CHECK (source IN ('payment','voucher','referral','admin','sponsor')),
  source_ref  text,                                         -- payment reference, voucher code, ...
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > starts_at)
);
CREATE INDEX subscriptions_user_idx ON subscriptions (user_id, expires_at DESC);

-- ------------------------------------------------------------ sessions: why a drill was started
ALTER TABLE exam_sessions
  ADD COLUMN purpose        text NOT NULL DEFAULT 'practice' CHECK (purpose IN ('practice','plan','revenge','mistakes')),
  ADD COLUMN daily_plan_id  uuid,
  ADD COLUMN plan_item      integer;

-- ------------------------------------------------------------ daily plan
CREATE TABLE daily_plans (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id          uuid NOT NULL REFERENCES exams(id),
  lagos_day        date NOT NULL,
  items            jsonb NOT NULL,                         -- [{kind, topicId?, subject?, count, reason, sessionId?, doneAt?}]
  total_questions  integer NOT NULL,
  created_at       timestamptz NOT NULL,
  completed_at     timestamptz,
  UNIQUE (student_id, exam_id, lagos_day)
);
ALTER TABLE exam_sessions ADD CONSTRAINT exam_sessions_plan_fk FOREIGN KEY (daily_plan_id) REFERENCES daily_plans(id) ON DELETE SET NULL;

-- ------------------------------------------------------------ revenge rounds
CREATE TABLE revenge_items (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id          uuid NOT NULL REFERENCES questions(id),
  source_attempt_id    bigint REFERENCES attempts(id) ON DELETE SET NULL,
  stage                smallint NOT NULL CHECK (stage IN (1,3,7)),
  due_on               date NOT NULL,                      -- Lagos day
  done_at              timestamptz,
  was_correct          boolean,
  answered_session_id  uuid REFERENCES exam_sessions(id) ON DELETE SET NULL,
  UNIQUE (student_id, question_id, stage),
  CHECK ((done_at IS NULL) = (was_correct IS NULL))
);
CREATE INDEX revenge_due_idx ON revenge_items (student_id, due_on) WHERE done_at IS NULL;

-- ------------------------------------------------------------ mistake bank
CREATE TABLE mistake_bank (
  student_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id              uuid NOT NULL REFERENCES questions(id),
  subject                  text NOT NULL,
  topic_id                 uuid NOT NULL REFERENCES topics(id),
  last_question_version_id uuid NOT NULL REFERENCES question_versions(id),
  last_selected_option     smallint NOT NULL,              -- original option index the student chose
  wrong_count              integer NOT NULL DEFAULT 1 CHECK (wrong_count >= 1),
  saved_at                 timestamptz NOT NULL,
  last_wrong_at            timestamptz NOT NULL,
  mastered_at              timestamptz,                    -- answered correctly on a later revenge/mistake round
  PRIMARY KEY (student_id, question_id)
);
CREATE INDEX mistake_bank_filter_idx ON mistake_bank (student_id, subject, topic_id);

-- ------------------------------------------------------------ XP ledger (effort rewards only)
-- One row per award; the unique key makes every award idempotent. Milestone 7 adds ranks, streaks and badges on top.
CREATE TABLE xp_ledger (
  id          bigserial PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta       integer NOT NULL CHECK (delta > 0),
  reason      text NOT NULL,
  ref_type    text NOT NULL,
  ref_id      text NOT NULL,
  lagos_day   date NOT NULL,
  created_at  timestamptz NOT NULL,
  UNIQUE (student_id, reason, ref_type, ref_id)
);
CREATE INDEX xp_ledger_day_idx ON xp_ledger (student_id, lagos_day);

-- ------------------------------------------------------------ report-an-error
ALTER TABLE question_reports
  ADD COLUMN category     text NOT NULL DEFAULT 'other' CHECK (category IN ('wrong_answer','typo','unclear','image_problem','inappropriate','other')),
  ADD COLUMN detail       text CHECK (detail IS NULL OR length(detail) <= 1000),
  ADD COLUMN session_id   uuid REFERENCES exam_sessions(id) ON DELETE SET NULL,
  ADD COLUMN resolved_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN resolved_at  timestamptz,
  ADD COLUMN note         text;
-- a student can have one open report per question
CREATE UNIQUE INDEX question_reports_open_uq ON question_reports (reporter_id, question_id) WHERE status = 'open';
CREATE INDEX question_reports_queue_idx ON question_reports (status, question_id);
