-- 008: ranks, badges, question of the day, hints, exam dates, groups, leaderboards settings (Release 1, milestone 7)

-- ------------------------------------------------------------------ ranks
-- Names and XP thresholds are configurable in the CMS. These are the starting ladder.
CREATE TABLE rank_tiers (
  position  integer PRIMARY KEY CHECK (position >= 0),
  at_xp     integer NOT NULL UNIQUE CHECK (at_xp >= 0),
  name      text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 30)
);
INSERT INTO rank_tiers (position, at_xp, name) VALUES
  (0, 0, 'JSS Rookie'), (1, 100, 'Junior Scholar'), (2, 300, 'SS1 Challenger'), (3, 700, 'SS2 Contender'),
  (4, 1500, 'SS3 Achiever'), (5, 3000, 'Exam Warrior'), (6, 6000, 'Distinction Seeker'), (7, 10000, 'Distinction Legend');

-- ------------------------------------------------------------------ badges
CREATE TABLE badges (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('milestone','topic_mastery')),
  sort_order   integer NOT NULL DEFAULT 0,
  active       boolean NOT NULL DEFAULT true
);
INSERT INTO badges (code, name, description, kind, sort_order) VALUES
  ('first_diagnostic', 'First Steps', 'Finished your first diagnostic.', 'milestone', 1),
  ('first_drill', 'Warm-up', 'Finished your first practice drill.', 'milestone', 2),
  ('first_mock', 'Mock Starter', 'Finished your first full mock.', 'milestone', 3),
  ('streak_3', '3-day Streak', 'Practised 3 days in a row.', 'milestone', 4),
  ('streak_7', 'Week Warrior', 'Practised 7 days in a row.', 'milestone', 5),
  ('streak_30', 'Unstoppable', 'Practised 30 days in a row.', 'milestone', 6),
  ('correct_100', 'Centurion', 'Got 100 questions right on the first try.', 'milestone', 7),
  ('comeback_5', 'Comeback Kid', 'Turned 5 mistakes into questions you now get right.', 'milestone', 8),
  ('topic_mastery', 'Topic Master', 'At least 80% right over 20 or more first-try questions in one topic.', 'topic_mastery', 9);

CREATE TABLE student_badges (
  id          bigserial PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_code  text NOT NULL REFERENCES badges(code),
  ref         text NOT NULL DEFAULT '',                 -- the topic, for topic mastery
  label       text NOT NULL,
  earned_at   timestamptz NOT NULL,
  UNIQUE (student_id, badge_code, ref)
);
CREATE INDEX student_badges_student_idx ON student_badges (student_id, earned_at DESC);

-- ------------------------------------------------------------------ question of the day
-- One question per exam per Lagos day, the same for everyone.
CREATE TABLE qotd (
  day                  date NOT NULL,
  exam_id              uuid NOT NULL REFERENCES exams(id),
  question_id          uuid NOT NULL REFERENCES questions(id),
  question_version_id  uuid NOT NULL REFERENCES question_versions(id),
  PRIMARY KEY (day, exam_id)
);
CREATE INDEX qotd_question_idx ON qotd (question_id, day DESC);

CREATE TABLE qotd_answers (
  day              date NOT NULL,
  exam_id          uuid NOT NULL REFERENCES exams(id),
  student_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  selected_option  smallint NOT NULL,
  correct          boolean NOT NULL,
  answered_at      timestamptz NOT NULL,
  PRIMARY KEY (day, exam_id, student_id),
  FOREIGN KEY (day, exam_id) REFERENCES qotd (day, exam_id)
);

-- ------------------------------------------------------------------ hints
-- Hints are bought with practice points only. Each spend is one row; one hint per question per session.
CREATE TABLE point_spends (
  id           bigserial PRIMARY KEY,
  student_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount       integer NOT NULL CHECK (amount > 0),
  reason       text NOT NULL CHECK (reason IN ('hint')),
  session_id   uuid NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  question_id  uuid NOT NULL REFERENCES questions(id),
  created_at   timestamptz NOT NULL,
  UNIQUE (session_id, question_id, reason)
);
CREATE INDEX point_spends_student_idx ON point_spends (student_id);

-- ------------------------------------------------------------------ exam dates (home-screen countdown)
CREATE TABLE exam_dates (
  exam_edition_id  uuid PRIMARY KEY REFERENCES exam_editions(id),
  exam_date        date NOT NULL,
  note             text
);

-- ------------------------------------------------------------------ friend groups
CREATE TABLE friend_groups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id      uuid NOT NULL REFERENCES exams(id),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 40),
  max_size     integer NOT NULL CHECK (max_size BETWEEN 2 AND 500),
  boards       text[] NOT NULL DEFAULT '{improved,consistency}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz
);
CREATE INDEX friend_groups_owner_idx ON friend_groups (owner_id) WHERE archived_at IS NULL;

CREATE TABLE friend_group_members (
  group_id    uuid NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
  joined_at   timestamptz NOT NULL DEFAULT now(),
  left_at     timestamptz,
  PRIMARY KEY (group_id, student_id)
);
CREATE INDEX friend_group_members_student_idx ON friend_group_members (student_id) WHERE left_at IS NULL;

-- Everyone in the group takes the same question set by a deadline (class challenges are class_assignments of kind 'challenge').
CREATE TABLE friend_challenges (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id      uuid NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
  title         text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 80),
  subject       text NOT NULL,
  topic_id      uuid REFERENCES topics(id),
  question_ids  uuid[] NOT NULL CHECK (cardinality(question_ids) BETWEEN 1 AND 50),
  due_at        timestamptz NOT NULL,
  created_by    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  cancelled_at  timestamptz
);
CREATE INDEX friend_challenges_group_idx ON friend_challenges (group_id, due_at);

ALTER TABLE exam_sessions ADD COLUMN friend_challenge_id uuid REFERENCES friend_challenges(id) ON DELETE SET NULL;
CREATE INDEX exam_sessions_friend_challenge_idx ON exam_sessions (friend_challenge_id) WHERE friend_challenge_id IS NOT NULL;

-- A group goal, e.g. 1,000 questions this week, for a class or a friend group.
CREATE TABLE group_goals (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type        text NOT NULL CHECK (scope_type IN ('class','friends')),
  scope_id          uuid NOT NULL,
  title             text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 80),
  target_questions  integer NOT NULL CHECK (target_questions BETWEEN 10 AND 100000),
  starts_on         date NOT NULL,
  ends_on           date NOT NULL,
  created_by        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  cancelled_at      timestamptz,
  CHECK (ends_on >= starts_on)
);
CREATE INDEX group_goals_scope_idx ON group_goals (scope_type, scope_id, ends_on);

-- ------------------------------------------------------------------ leaderboard settings
-- Group admins choose which boards the group shows.
ALTER TABLE classes ADD COLUMN boards text[] NOT NULL DEFAULT '{improved,consistency}';
-- A student can step off every leaderboard.
ALTER TABLE student_profiles ADD COLUMN show_on_leaderboards boolean NOT NULL DEFAULT true;
