-- Milestone 1: identity, roles, consent, schools, exam configuration, syllabus,
-- content bank, imports, review, audit.
-- Conventions: UUID primary keys, timestamptz in UTC, text + CHECK instead of
-- enums (easier to evolve), money as integer kobo. Rules that protect children
-- and exam integrity are enforced HERE as well as in application code.

-- ---------------------------------------------------------------- schools
CREATE TABLE schools (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  state        text,
  lga          text,
  listed       boolean NOT NULL DEFAULT true,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX schools_name_idx ON schools (lower(name));

-- ------------------------------------------------------------------ users
CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone           text,
  email           text,
  password_hash   text,
  nickname        text NOT NULL,
  real_name       text,                       -- optional and private
  date_of_birth   date,
  status          text NOT NULL DEFAULT 'pending_consent'
                  CHECK (status IN ('active','pending_consent','suspended','deleted')),
  locale          text NOT NULL DEFAULT 'en-NG',
  last_seen_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  CONSTRAINT users_contact CHECK (phone IS NOT NULL OR email IS NOT NULL),
  CONSTRAINT users_nickname_len CHECK (char_length(nickname) BETWEEN 3 AND 20)
);
CREATE UNIQUE INDEX users_phone_uq    ON users (phone) WHERE phone IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX users_email_uq    ON users (lower(email)) WHERE email IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX users_nickname_uq ON users (lower(nickname)) WHERE deleted_at IS NULL;

CREATE TABLE user_roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         text NOT NULL CHECK (role IN
               ('student','parent','teacher','school_admin','content_reviewer','platform_admin','reseller')),
  school_id    uuid REFERENCES schools(id),
  verified_at  timestamptz,
  verified_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- teachers and school admins always belong to a school
  CONSTRAINT role_school CHECK (role NOT IN ('teacher','school_admin') OR school_id IS NOT NULL)
);
CREATE UNIQUE INDEX user_roles_uq ON user_roles (user_id, role, COALESCE(school_id, '00000000-0000-0000-0000-000000000000'));

CREATE TABLE otp_challenges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target       text NOT NULL,                 -- phone or email
  purpose      text NOT NULL CHECK (purpose IN ('login','signup','parent_consent','parent_link','password_reset')),
  code_hash    text NOT NULL,                 -- never store the code itself
  expires_at   timestamptz NOT NULL,
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at  timestamptz,
  ip           inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_target_idx ON otp_challenges (target, purpose, created_at DESC);

CREATE TABLE refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  device      text,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------ exam config
CREATE TABLE exams (
  id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code  text NOT NULL UNIQUE CHECK (code IN ('UTME','WASSCE','NECO','POST_UTME')),
  name  text NOT NULL
);

CREATE TABLE subjects (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  uses_latex  boolean NOT NULL DEFAULT false
);

CREATE TABLE exam_editions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id     uuid NOT NULL REFERENCES exams(id),
  year        integer NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  active      boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','live')),
  -- structure, timing, scoring, grade bands, diagnostic fraction, calculator rules, open CONFIRM items.
  -- Validated by @a1/core validateExamConfig before saving; never hard-coded in screens.
  config      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_id, year),
  -- cannot go live while CONFIRM items are open
  CONSTRAINT edition_live_requires_confirmed
    CHECK (status <> 'live' OR jsonb_array_length(COALESCE(config->'confirm','[]'::jsonb)) = 0)
);

CREATE TABLE seasons (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_edition_id   uuid NOT NULL REFERENCES exam_editions(id),
  starts_on         date NOT NULL,
  ends_on           date NOT NULL,
  early_bird_until  date,
  CHECK (ends_on > starts_on)
);

CREATE TABLE syllabus_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id     uuid NOT NULL REFERENCES exams(id),
  year        integer NOT NULL,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_id, year)
);

CREATE TABLE topics (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  syllabus_version_id   uuid NOT NULL REFERENCES syllabus_versions(id) ON DELETE CASCADE,
  subject               text NOT NULL REFERENCES subjects(code),
  parent_id             uuid REFERENCES topics(id),
  code                  text NOT NULL,
  name                  text NOT NULL,
  sort_order            integer NOT NULL DEFAULT 0,
  weight                numeric(6,3) CHECK (weight IS NULL OR weight >= 0),
  UNIQUE (syllabus_version_id, code)
);
CREATE INDEX topics_subject_idx ON topics (syllabus_version_id, subject);

CREATE TABLE topic_prerequisites (
  topic_id               uuid NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  prerequisite_topic_id  uuid NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  PRIMARY KEY (topic_id, prerequisite_topic_id),
  CHECK (topic_id <> prerequisite_topic_id)
);

-- --------------------------------------------------------- student profile
CREATE TABLE student_profiles (
  user_id               uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  class_level           text CHECK (class_level IN ('SS1','SS2','SS3','graduate')),
  school_id             uuid REFERENCES schools(id),
  school_name_free_text text,                 -- "not listed"
  daily_minutes         integer CHECK (daily_minutes BETWEEN 5 AND 240),
  notify_time           time,
  target_score          integer CHECK (target_score >= 0),
  referral_code         text UNIQUE,
  referred_by           uuid REFERENCES users(id),
  joined_via            text NOT NULL DEFAULT 'direct' CHECK (joined_via IN ('direct','school','referral','challenge')),
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE student_exams (
  student_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_edition_id  uuid NOT NULL REFERENCES exam_editions(id),
  subjects         text[] NOT NULL CHECK (cardinality(subjects) >= 1),
  is_primary       boolean NOT NULL DEFAULT false,
  PRIMARY KEY (student_id, exam_edition_id)
);

-- ---------------------------------------------------- parents and consent
CREATE TABLE parent_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','revoked')),
  method      text NOT NULL CHECK (method IN ('invite_code','consent_otp')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (parent_id, student_id),
  CHECK (parent_id <> student_id)
);

CREATE TABLE invite_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  kind        text NOT NULL CHECK (kind IN ('parent_link','class_join','friend_group')),
  owner_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id   uuid,
  max_uses    integer CHECK (max_uses IS NULL OR max_uses > 0),
  uses        integer NOT NULL DEFAULT 0,
  expires_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (max_uses IS NULL OR uses <= max_uses)
);

CREATE TABLE policy_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN ('privacy','terms','results_sharing')),
  version       text NOT NULL,
  published_at  timestamptz NOT NULL DEFAULT now(),
  body_url      text,
  UNIQUE (kind, version)
);

CREATE TABLE consents (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose                  text NOT NULL CHECK (purpose IN
                           ('account_processing','school_data_sharing','parent_reports','results_sharing','marketing')),
  granted_by_type          text NOT NULL CHECK (granted_by_type IN ('self','parent','school')),
  granted_by_user_id       uuid REFERENCES users(id),
  granted_by_school_id     uuid REFERENCES schools(id),
  method                   text NOT NULL CHECK (method IN
                           ('otp_sms','email_link','in_app_parent_account','signed_form','school_bulk_agreement')),
  policy_version_id        uuid NOT NULL REFERENCES policy_versions(id),
  evidence                 jsonb NOT NULL DEFAULT '{}'::jsonb,   -- masked phone, otp challenge id; no secrets
  granted_at               timestamptz NOT NULL DEFAULT now(),
  withdrawn_at             timestamptz,
  -- who granted it must be recorded and must match the type
  CONSTRAINT consent_grantor CHECK (
    (granted_by_type = 'self'   AND granted_by_user_id = student_id) OR
    (granted_by_type = 'parent' AND granted_by_user_id IS NOT NULL AND granted_by_user_id <> student_id) OR
    (granted_by_type = 'school' AND granted_by_school_id IS NOT NULL)
  ),
  CONSTRAINT consent_withdrawn_after CHECK (withdrawn_at IS NULL OR withdrawn_at >= granted_at)
);
CREATE INDEX consents_student_idx ON consents (student_id, purpose) WHERE withdrawn_at IS NULL;

CREATE TABLE data_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  kind          text NOT NULL CHECK (kind IN ('export','delete')),
  requested_by  uuid NOT NULL REFERENCES users(id),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','processing','done','rejected')),
  due_by        timestamptz NOT NULL,
  completed_at  timestamptz,
  file_key      text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------- school licences
CREATE TABLE school_licence_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_name        text NOT NULL,
  contact_name       text NOT NULL,
  contact_phone      text,
  contact_email      text,
  estimated_students integer CHECK (estimated_students > 0),
  status             text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','converted','declined')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (contact_phone IS NOT NULL OR contact_email IS NOT NULL)
);

CREATE TABLE school_licences (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id             uuid NOT NULL REFERENCES schools(id),
  seats_purchased       integer NOT NULL CHECK (seats_purchased > 0),
  pilot_waiver          boolean NOT NULL DEFAULT false,
  price_per_seat_kobo   bigint NOT NULL CHECK (price_per_seat_kobo >= 0),
  billing_cycle         text NOT NULL CHECK (billing_cycle IN ('term','year')),
  period_start          date NOT NULL,
  period_end            date NOT NULL,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','cancelled')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end > period_start),
  -- minimum 50 students unless an admin explicitly marks a pilot
  CONSTRAINT licence_min_seats CHECK (seats_purchased >= 50 OR pilot_waiver)
);

CREATE TABLE licence_seats (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_id   uuid NOT NULL REFERENCES school_licences(id),
  student_id   uuid NOT NULL REFERENCES users(id),
  consent_id   uuid REFERENCES consents(id),
  assigned_at  timestamptz NOT NULL DEFAULT now(),
  released_at  timestamptz
);
-- a student holds at most one active seat
CREATE UNIQUE INDEX licence_seats_active_uq ON licence_seats (student_id) WHERE released_at IS NULL;

CREATE TABLE teacher_verifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  school_id   uuid NOT NULL REFERENCES schools(id),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  decided_by  uuid REFERENCES users(id),
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, school_id)
);

-- ---------------------------------------------------------- content bank
CREATE TABLE questions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Each version is its own row. Students are served the single APPROVED version.
-- Editing creates a new draft version while the approved one keeps serving;
-- approving the new one retires the old one in the same transaction.
CREATE TABLE question_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id         uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  version             integer NOT NULL CHECK (version >= 1),
  subject             text NOT NULL REFERENCES subjects(code),
  topic_id            uuid NOT NULL REFERENCES topics(id),
  difficulty          smallint NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  difficulty_source   text NOT NULL DEFAULT 'reviewer_estimate' CHECK (difficulty_source IN ('reviewer_estimate','data')),
  source_type         text NOT NULL CHECK (source_type IN ('past_question','original')),
  source_year         integer,
  stem                text NOT NULL CHECK (btrim(stem) <> ''),
  options             jsonb NOT NULL,
  correct_index       smallint NOT NULL,
  worked_solution     text NOT NULL DEFAULT '',
  option_explanations jsonb NOT NULL DEFAULT '[]'::jsonb,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','approved','retired')),
  retired_reason      text CHECK (retired_reason IN ('superseded','withdrawn')),
  author_id           uuid NOT NULL REFERENCES users(id),
  reviewer_id         uuid REFERENCES users(id),
  reviewed_at         timestamptz,
  change_note         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (question_id, version),
  CONSTRAINT qv_option_count CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) IN (4,5)),
  CONSTRAINT qv_correct_in_range CHECK (correct_index >= 0 AND correct_index < jsonb_array_length(options)),
  CONSTRAINT qv_past_year CHECK (source_type <> 'past_question' OR (source_year IS NOT NULL AND source_year BETWEEN 1978 AND 2100)),
  -- only approved questions are ever shown, and only if a DIFFERENT person reviewed them
  CONSTRAINT qv_approval_needs_other_reviewer CHECK (
    status <> 'approved' OR (reviewer_id IS NOT NULL AND reviewer_id <> author_id AND reviewed_at IS NOT NULL)),
  CONSTRAINT qv_approval_needs_solution CHECK (
    status <> 'approved' OR btrim(worked_solution) <> '')
);
-- at most one approved (servable) version per question
CREATE UNIQUE INDEX qv_one_approved_uq ON question_versions (question_id) WHERE status = 'approved';
CREATE INDEX qv_serve_idx ON question_versions (subject, topic_id, difficulty) WHERE status = 'approved';

-- Approved content is immutable: no silent edits to what students have seen.
-- Only retiring it, or data-driven difficulty recalibration, is allowed.
CREATE FUNCTION qv_protect_approved() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'approved' THEN
    IF NEW.stem IS DISTINCT FROM OLD.stem
       OR NEW.options IS DISTINCT FROM OLD.options
       OR NEW.correct_index IS DISTINCT FROM OLD.correct_index
       OR NEW.worked_solution IS DISTINCT FROM OLD.worked_solution
       OR NEW.option_explanations IS DISTINCT FROM OLD.option_explanations
       OR NEW.topic_id IS DISTINCT FROM OLD.topic_id
       OR NEW.subject IS DISTINCT FROM OLD.subject
       OR NEW.author_id IS DISTINCT FROM OLD.author_id THEN
      RAISE EXCEPTION 'Approved question versions are immutable; create a new version instead';
    END IF;
    IF NEW.status NOT IN ('approved','retired') THEN
      RAISE EXCEPTION 'An approved question can only be retired';
    END IF;
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'Retired question versions cannot be reactivated';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER qv_protect_approved_trg BEFORE UPDATE ON question_versions
  FOR EACH ROW EXECUTE FUNCTION qv_protect_approved();

CREATE TABLE question_exams (
  question_version_id  uuid NOT NULL REFERENCES question_versions(id) ON DELETE CASCADE,
  exam_id              uuid NOT NULL REFERENCES exams(id),
  PRIMARY KEY (question_version_id, exam_id)
);

CREATE TABLE question_skills (
  question_version_id  uuid NOT NULL REFERENCES question_versions(id) ON DELETE CASCADE,
  topic_id             uuid NOT NULL REFERENCES topics(id),
  PRIMARY KEY (question_version_id, topic_id)
);

CREATE TABLE media_assets (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key       text NOT NULL UNIQUE,
  mime      text NOT NULL CHECK (mime IN ('image/webp','image/png','image/jpeg','image/svg+xml')),
  width     integer,
  height    integer,
  bytes     integer NOT NULL CHECK (bytes > 0),
  variants  jsonb NOT NULL DEFAULT '[]'::jsonb,  -- compressed renditions
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE question_version_media (
  question_version_id  uuid NOT NULL REFERENCES question_versions(id) ON DELETE CASCADE,
  media_id             uuid NOT NULL REFERENCES media_assets(id),
  position             integer NOT NULL DEFAULT 0,
  PRIMARY KEY (question_version_id, media_id)
);

-- ------------------------------------------------------------- imports
CREATE TABLE import_batches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uploaded_by  uuid NOT NULL REFERENCES users(id),
  format       text NOT NULL CHECK (format IN ('readefined_a','readefined_b','csv')),
  file_key     text,
  status       text NOT NULL DEFAULT 'previewed' CHECK (status IN ('previewed','committed','discarded')),
  total_rows   integer NOT NULL DEFAULT 0,
  valid_rows   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz
);

CREATE TABLE import_rows (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id   uuid NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  row_no     integer NOT NULL,
  raw        text,
  parsed     jsonb,
  errors     jsonb NOT NULL DEFAULT '[]'::jsonb,
  warnings   jsonb NOT NULL DEFAULT '[]'::jsonb,
  question_version_id uuid REFERENCES question_versions(id),  -- set on commit
  UNIQUE (batch_id, row_no)
);

-- ------------------------------------------------- AI drafts and reports
CREATE TABLE ai_drafts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_version_id  uuid NOT NULL REFERENCES question_versions(id) ON DELETE CASCADE,
  requested_by         uuid NOT NULL REFERENCES users(id),
  model                text NOT NULL,
  output               jsonb NOT NULL,           -- { workedSolution, optionExplanations[] }
  computed_check       text NOT NULL DEFAULT 'not_applicable' CHECK (computed_check IN ('match','mismatch','not_applicable')),
  status               text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','accepted','rejected')),
  decided_by           uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE question_reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id  uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  reporter_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  reason       text NOT NULL CHECK (btrim(reason) <> ''),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','fixed','dismissed')),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE blocklist_terms (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  term      text NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('profanity','contact')),
  added_by  uuid REFERENCES users(id),
  UNIQUE (kind, term)
);

-- ------------------------------------------------------------ audit log
CREATE TABLE audit_log (
  id           bigserial PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  actor_id     uuid NOT NULL,           -- no FK: the log must outlive deleted users
  actor_role   text NOT NULL,
  permission   text NOT NULL,
  target_type  text NOT NULL,
  target_id    text NOT NULL,
  before       jsonb,
  after        jsonb,
  ip           inet
);
CREATE INDEX audit_target_idx ON audit_log (target_type, target_id);
CREATE INDEX audit_actor_idx ON audit_log (actor_id, at DESC);

-- append-only
CREATE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();
