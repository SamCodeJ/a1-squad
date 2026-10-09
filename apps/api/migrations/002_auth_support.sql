-- Milestone 1 (API): OTP subject binding, parent consent requests, invite code
-- hardening, teacher/school-admin support.

-- An OTP can be bound to the student it concerns (parent consent codes).
ALTER TABLE otp_challenges ADD COLUMN subject_user_id uuid REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE otp_challenges ADD COLUMN contact_name text;

-- Parent consent requests: student asks, parent confirms on the public page.
CREATE TABLE consent_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_phone    text NOT NULL,
  otp_id          uuid NOT NULL REFERENCES otp_challenges(id),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','expired','cancelled')),
  expires_at      timestamptz NOT NULL,
  confirmed_at    timestamptz,
  consent_id      uuid REFERENCES consents(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_requests_student_idx ON consent_requests (student_id, status);

-- Users accepted the policy versions at sign-up.
CREATE TABLE policy_acceptances (
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  policy_version_id  uuid NOT NULL REFERENCES policy_versions(id),
  accepted_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, policy_version_id)
);

-- Anyone can join groups/classes with a code, but only while the code is valid.
CREATE INDEX invite_codes_owner_idx ON invite_codes (owner_id, kind);

-- The platform admin creates school admins; school admins verify teachers.
ALTER TABLE teacher_verifications ADD COLUMN note text;
