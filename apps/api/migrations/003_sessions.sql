-- Milestone 2: exam sessions (diagnostic, full mock, drill), served questions,
-- autosaved answers, the first-attempt ledger and stored results.

CREATE TABLE exam_sessions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_edition_id   uuid NOT NULL REFERENCES exam_editions(id),
  kind              text NOT NULL CHECK (kind IN ('diagnostic','full_mock','drill')),
  subjects          text[] NOT NULL CHECK (cardinality(subjects) >= 1),
  topic_id          uuid REFERENCES topics(id),          -- drills focused on one topic
  status            text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted','auto_submitted','abandoned')),
  seed              text NOT NULL,                        -- reproduces question and option order
  supervised        boolean NOT NULL DEFAULT false,       -- set by a teacher-run class session (M6)
  class_session_id  uuid,
  question_count    integer NOT NULL CHECK (question_count > 0),
  short             boolean NOT NULL DEFAULT false,       -- fewer questions than the full target (content gaps)
  time_limit_seconds integer CHECK (time_limit_seconds IS NULL OR time_limit_seconds > 0),
  started_at        timestamptz NOT NULL,
  deadline_at       timestamptz,                          -- start + limit + time paused
  submitted_at      timestamptz,
  last_seen_at      timestamptz,
  paused_at         timestamptz,
  pause_count       integer NOT NULL DEFAULT 0 CHECK (pause_count >= 0),
  hints_used        integer NOT NULL DEFAULT 0 CHECK (hints_used >= 0),
  CONSTRAINT timed_unless_drill CHECK (kind = 'drill' OR (time_limit_seconds IS NOT NULL AND deadline_at IS NOT NULL))
);
-- one unfinished mock or diagnostic at a time; the app resumes it instead of starting another
CREATE UNIQUE INDEX one_unfinished_mock_uq ON exam_sessions (student_id) WHERE status = 'in_progress' AND kind IN ('diagnostic','full_mock');
CREATE INDEX exam_sessions_student_idx ON exam_sessions (student_id, started_at DESC);
CREATE INDEX exam_sessions_due_idx ON exam_sessions (deadline_at) WHERE status = 'in_progress';

CREATE TABLE session_questions (
  session_id           uuid NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  position             integer NOT NULL CHECK (position >= 1),
  question_id          uuid NOT NULL REFERENCES questions(id),
  question_version_id  uuid NOT NULL REFERENCES question_versions(id),   -- exactly what the student saw
  subject              text NOT NULL REFERENCES subjects(code),
  topic_id             uuid NOT NULL REFERENCES topics(id),
  option_order         jsonb NOT NULL,                                   -- original option index shown at each position
  PRIMARY KEY (session_id, position),
  UNIQUE (session_id, question_id)
);
CREATE INDEX session_questions_question_idx ON session_questions (question_id);

CREATE TABLE session_answers (
  session_id          uuid NOT NULL,
  question_id         uuid NOT NULL,
  selected_option     smallint,          -- ORIGINAL option index (null = cleared)
  selected_position   smallint,          -- what the student tapped
  client_seq          integer NOT NULL DEFAULT 0,   -- ignores stale autosaves arriving late
  time_spent_ms       integer CHECK (time_spent_ms IS NULL OR time_spent_ms >= 0),
  change_count        integer NOT NULL DEFAULT 0 CHECK (change_count >= 0),
  flagged             boolean NOT NULL DEFAULT false,
  first_answered_at   timestamptz,
  answered_at         timestamptz,       -- SERVER time of the last change
  PRIMARY KEY (session_id, question_id),
  FOREIGN KEY (session_id, question_id) REFERENCES session_questions (session_id, question_id) ON DELETE CASCADE
);

-- The first-attempt ledger. Leaderboards and accuracy statistics read this.
CREATE TABLE attempts (
  id                   bigserial PRIMARY KEY,       -- assigned by the server on receipt: "first" means lowest id
  student_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id          uuid NOT NULL REFERENCES questions(id),
  question_version_id  uuid NOT NULL REFERENCES question_versions(id),
  session_id           uuid NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  kind                 text NOT NULL CHECK (kind IN ('diagnostic','full_mock','drill')),
  subject              text NOT NULL,
  topic_id             uuid NOT NULL REFERENCES topics(id),
  selected_option      smallint NOT NULL,
  correct              boolean NOT NULL,
  server_validated     boolean NOT NULL DEFAULT true,
  time_spent_ms        integer,
  created_at           timestamptz NOT NULL,
  UNIQUE (session_id, question_id)
);
CREATE INDEX attempts_student_question_idx ON attempts (student_id, question_id, id);
CREATE INDEX attempts_student_topic_idx ON attempts (student_id, topic_id);

CREATE TABLE session_results (
  session_id               uuid PRIMARY KEY REFERENCES exam_sessions(id) ON DELETE CASCADE,
  student_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_edition_id          uuid NOT NULL REFERENCES exam_editions(id),
  kind                     text NOT NULL CHECK (kind IN ('diagnostic','full_mock','drill')),
  total_points             numeric(7,2) NOT NULL,
  total_max                numeric(7,2) NOT NULL,
  overall_percent          numeric(5,2) NOT NULL,
  subjects                 jsonb NOT NULL,
  topic_loss               jsonb NOT NULL,
  eligible_for_prediction  boolean NOT NULL,
  ineligible_reasons       text[] NOT NULL DEFAULT '{}',
  supervised               boolean NOT NULL,
  -- results only ever come from the server's own scoring
  server_validated         boolean NOT NULL DEFAULT true CHECK (server_validated),
  time_management          jsonb NOT NULL,
  auto_submitted           boolean NOT NULL DEFAULT false,
  taken_at                 timestamptz NOT NULL,
  submitted_at             timestamptz NOT NULL,
  -- a result that counts toward the predicted score must be clean
  CONSTRAINT eligible_means_clean CHECK (NOT eligible_for_prediction OR (kind = 'full_mock' AND cardinality(ineligible_reasons) = 0))
);
CREATE INDEX session_results_student_idx ON session_results (student_id, taken_at DESC);
