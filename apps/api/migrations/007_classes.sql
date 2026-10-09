-- 007: classes, assignments, supervised class sessions, real results, parent weekly reports (Release 1, milestone 6)

-- ------------------------------------------------------------------ classes
CREATE TABLE classes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id    uuid NOT NULL REFERENCES schools(id),
  teacher_id   uuid NOT NULL REFERENCES users(id),
  exam_id      uuid NOT NULL REFERENCES exams(id),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 60),
  created_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz
);
CREATE INDEX classes_teacher_idx ON classes (teacher_id) WHERE archived_at IS NULL;
CREATE INDEX classes_school_idx ON classes (school_id) WHERE archived_at IS NULL;

CREATE TABLE class_members (
  class_id    uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at   timestamptz NOT NULL DEFAULT now(),
  left_at     timestamptz,
  PRIMARY KEY (class_id, student_id)
);
CREATE INDEX class_members_student_idx ON class_members (student_id) WHERE left_at IS NULL;

-- ------------------------------------------------------------ assignments
-- Work set by a teacher: a fixed list of questions, so every student in the class gets the same ones.
CREATE TABLE class_assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id      uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('drill','challenge')),
  title         text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 80),
  subject       text NOT NULL,
  topic_id      uuid REFERENCES topics(id),
  question_ids  uuid[] NOT NULL CHECK (cardinality(question_ids) BETWEEN 1 AND 50),
  due_at        timestamptz NOT NULL,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  cancelled_at  timestamptz
);
CREATE INDEX class_assignments_class_idx ON class_assignments (class_id, due_at);

-- ------------------------------------------------------ supervised sittings
-- A teacher-run test: students enter a short start code while the window is open.
CREATE TABLE class_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id    uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('diagnostic','full_mock')),
  code        text NOT NULL UNIQUE,
  opens_at    timestamptz NOT NULL,
  closes_at   timestamptz NOT NULL,
  closed_at   timestamptz,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (closes_at > opens_at)
);

ALTER TABLE exam_sessions DROP CONSTRAINT IF EXISTS exam_sessions_purpose_check;
ALTER TABLE exam_sessions
  ADD CONSTRAINT exam_sessions_purpose_check CHECK (purpose IN ('practice','plan','revenge','mistakes','assignment')),
  ADD COLUMN assignment_id uuid REFERENCES class_assignments(id) ON DELETE SET NULL,
  ADD CONSTRAINT exam_sessions_class_session_fk FOREIGN KEY (class_session_id) REFERENCES class_sessions(id) ON DELETE SET NULL;
CREATE INDEX exam_sessions_assignment_idx ON exam_sessions (assignment_id) WHERE assignment_id IS NOT NULL;
CREATE INDEX exam_sessions_class_session_idx ON exam_sessions (class_session_id) WHERE class_session_id IS NOT NULL;

-- ------------------------------------------------------------ real results
-- What students actually scored in the real exam. Collected in R1 so the predictor can be checked
-- against reality (milestone 9); schools may upload them only for students who share data with the school.
CREATE TABLE real_results (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id      uuid NOT NULL REFERENCES exams(id),
  exam_year    integer NOT NULL CHECK (exam_year BETWEEN 2000 AND 2100),
  subject      text,                                        -- null = the overall score
  score        integer CHECK (score IS NULL OR score BETWEEN 0 AND 400),
  grade        text CHECK (grade IS NULL OR grade ~ '^[A-F][1-9]$'),
  source       text NOT NULL CHECK (source IN ('school_upload','self_reported')),
  school_id    uuid REFERENCES schools(id),
  uploaded_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (score IS NOT NULL OR grade IS NOT NULL)
);
CREATE UNIQUE INDEX real_results_uq ON real_results (student_id, exam_id, exam_year, coalesce(subject, ''), source);

-- ------------------------------------------------------ parent weekly reports
CREATE TABLE parent_reports (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start           date NOT NULL,                       -- Monday, Lagos
  summary              jsonb NOT NULL,
  channels             text[] NOT NULL DEFAULT '{}',        -- in_app, email, sms
  student_notified_at  timestamptz,
  read_at              timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (parent_id, student_id, week_start)
);
CREATE INDEX parent_reports_student_idx ON parent_reports (student_id, week_start DESC);

-- ------------------------------------------------------ adults agree in the app
ALTER TABLE consents DROP CONSTRAINT IF EXISTS consents_method_check;
ALTER TABLE consents ADD CONSTRAINT consents_method_check CHECK (method IN
  ('otp_sms','email_link','in_app_parent_account','signed_form','school_bulk_agreement','in_app'));
