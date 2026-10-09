-- Milestone 8: share cards, challenge links (playable without an account) and referrals.

-- ------------------------------------------------------------------ share cards
-- What a student chose to share. The payload holds only the fields they ticked (nickname or first name, never full name, school or photo).
CREATE TABLE share_cards (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('drill_score','mock_improvement','streak_milestone','badge')),
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL
);
CREATE INDEX share_cards_student_idx ON share_cards (student_id, created_at DESC);

-- ------------------------------------------------------------------ challenges
-- A fixed set of questions someone can play from a link, with no account. Question versions are fixed when the challenge is made.
CREATE TABLE challenges (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id             uuid NOT NULL REFERENCES exams(id),
  subject             text NOT NULL,
  title               text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 80),
  question_version_ids uuid[] NOT NULL CHECK (cardinality(question_version_ids) BETWEEN 5 AND 30),
  token               text NOT NULL UNIQUE,                    -- unguessable
  creator_correct     integer,                                 -- the challenger's own score, when made from a finished drill
  creator_total       integer,
  show_score          boolean NOT NULL DEFAULT false,          -- the score is shown to players only if the creator ticked it
  source_session_id   uuid REFERENCES exam_sessions(id) ON DELETE SET NULL,
  expires_at          timestamptz NOT NULL,
  created_at          timestamptz NOT NULL,
  CHECK ((creator_correct IS NULL) = (creator_total IS NULL))
);
CREATE INDEX challenges_creator_idx ON challenges (creator_id, created_at DESC);

-- One row per play. An anonymous play stores NO personal data: no IP, no name, no device id; only a hash of a random play token.
CREATE TABLE challenge_plays (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id   uuid NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id        uuid REFERENCES users(id) ON DELETE CASCADE,  -- set when a player signs up and claims their play
  token_hash     text NOT NULL UNIQUE,
  seed           text NOT NULL,
  started_at     timestamptz NOT NULL,
  completed_at   timestamptz,
  correct        integer,
  total          integer,
  percent        numeric(5,2),
  claimed_at     timestamptz
);
CREATE INDEX challenge_plays_challenge_idx ON challenge_plays (challenge_id);
CREATE INDEX challenge_plays_user_idx ON challenge_plays (user_id) WHERE user_id IS NOT NULL;

-- ------------------------------------------------------------------ referrals
CREATE TABLE referrals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_id    uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,   -- a person can be referred once
  via            text NOT NULL DEFAULT 'code' CHECK (via IN ('code','challenge')),
  status         text NOT NULL DEFAULT 'signed_up' CHECK (status IN ('signed_up','diagnostic_done','rewarded','rejected')),
  reward_days    integer CHECK (reward_days IS NULL OR reward_days > 0),
  rewarded_at    timestamptz,
  fraud_flags    text[] NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL,
  CHECK (referrer_id <> referred_id),
  CHECK (status <> 'rewarded' OR (reward_days IS NOT NULL AND rewarded_at IS NOT NULL))
);
CREATE INDEX referrals_referrer_idx ON referrals (referrer_id, status);
CREATE INDEX referrals_pending_idx ON referrals (created_at) WHERE status IN ('signed_up','diagnostic_done');
