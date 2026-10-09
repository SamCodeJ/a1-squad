-- Milestone 3: difficulty-adjusted scores, prediction snapshots, targets and
-- cut-offs, readiness reports and report (PDF) jobs.

ALTER TABLE session_results
  ADD COLUMN adjusted_percent  numeric(5,2),   -- difficulty-adjusted overall percent (null for drills)
  ADD COLUMN adjusted_subjects jsonb;          -- [{code, percent, rawPercent}]

-- Response matrix for later item-response-theory calibration: one row per first-time answer,
-- with the difficulty the question carried at the time. Read-only by design.
CREATE VIEW irt_responses AS
  SELECT a.student_id, a.question_id, a.question_version_id, a.session_id, a.kind, a.correct,
         a.selected_option, a.time_spent_ms, v.difficulty AS served_difficulty, v.subject, a.topic_id, a.created_at
  FROM attempts a JOIN question_versions v ON v.id = a.question_version_id;

-- ------------------------------------------------------------ institutions, courses, cut-offs

CREATE TABLE institutions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  short_name  text,
  kind        text NOT NULL DEFAULT 'university' CHECK (kind IN ('university','polytechnic','college_of_education','other')),
  state       text,
  active      boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX institutions_name_uq ON institutions (lower(name));

CREATE TABLE courses (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name    text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  active  boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX courses_name_uq ON courses (lower(name));

CREATE TABLE cutoffs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id),
  course_id      uuid NOT NULL REFERENCES courses(id),
  exam_id        uuid NOT NULL REFERENCES exams(id),
  year           integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  min_score      numeric(6,1) NOT NULL CHECK (min_score >= 0),
  -- every figure must say where it came from, so it can be checked and refreshed
  source         text NOT NULL CHECK (length(source) BETWEEN 3 AND 300),
  published_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, course_id, exam_id, year)
);
CREATE INDEX cutoffs_exam_idx ON cutoffs (exam_id, year DESC);

CREATE TABLE student_targets (
  student_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id          uuid NOT NULL REFERENCES exams(id),
  cutoff_id        uuid REFERENCES cutoffs(id) ON DELETE SET NULL,
  target_score     integer NOT NULL CHECK (target_score >= 0),
  institution_name text,
  course_name      text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, exam_id)
);

-- ------------------------------------------------------------ predictions and readiness

CREATE TABLE predictions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_edition_id  uuid NOT NULL REFERENCES exam_editions(id),
  created_at       timestamptz NOT NULL,
  basis            text NOT NULL CHECK (basis IN ('full_mocks','diagnostic')),
  low              numeric(6,1),
  mid              numeric(6,1),
  high             numeric(6,1),
  detail           jsonb NOT NULL,                 -- the full forecast as shown
  based_on         uuid[] NOT NULL,                -- session ids used
  beta             boolean NOT NULL DEFAULT true
);
CREATE INDEX predictions_student_idx ON predictions (student_id, exam_edition_id, created_at DESC);

CREATE TABLE report_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          text NOT NULL CHECK (type IN ('readiness_pdf')),
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','failed')),
  params        jsonb NOT NULL DEFAULT '{}',
  content       bytea,
  content_type  text,
  error         text,
  created_at    timestamptz NOT NULL,
  completed_at  timestamptz
);
CREATE INDEX report_jobs_student_idx ON report_jobs (student_id, created_at DESC);

CREATE TABLE readiness_reports (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_edition_id  uuid NOT NULL REFERENCES exam_editions(id),
  status           text NOT NULL CHECK (status IN ('ready','ready_with_work','high_risk','not_enough_data')),
  inputs           jsonb NOT NULL,
  job_id           uuid REFERENCES report_jobs(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL
);
CREATE INDEX readiness_reports_student_idx ON readiness_reports (student_id, created_at DESC);
