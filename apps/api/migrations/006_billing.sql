-- Milestone 5: plans, prices, seasons, coupons, payments, refunds, receipts, vouchers,
-- reseller commission and school invoices.
-- Money is integer kobo (bigint). Anything an admin can change is a row here, not code.

-- ------------------------------------------------------------ plan prices and settings
CREATE TABLE plan_prices (
  plan          text PRIMARY KEY CHECK (plan IN ('weekly','season')),
  name          text NOT NULL,
  amount_kobo   bigint NOT NULL CHECK (amount_kobo >= 10000),      -- never below N100
  duration_days integer CHECK (duration_days > 0),                 -- null: runs to the end of the season
  active        boolean NOT NULL DEFAULT true,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES users(id)
);

-- Free-form but validated at the API: 'limits' (per-plan overrides), 'min_charge_kobo',
-- 'sibling_discount_percent', 'reseller_commission_rate', 'commission_basis', 'school_price_per_student_kobo'.
CREATE TABLE plan_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id)
);

ALTER TABLE seasons ADD COLUMN early_bird_price_kobo bigint CHECK (early_bird_price_kobo >= 10000);
ALTER TABLE seasons ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE seasons ADD CONSTRAINT seasons_early_bird_before_end CHECK (early_bird_until IS NULL OR early_bird_until < ends_on);
CREATE INDEX seasons_edition_idx ON seasons (exam_edition_id, ends_on);

-- ------------------------------------------------------------ coupons
CREATE TABLE coupons (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE CHECK (code = upper(code) AND length(code) BETWEEN 3 AND 32),
  kind             text NOT NULL CHECK (kind IN ('percent','fixed')),
  value            bigint NOT NULL CHECK (value > 0),
  plans            text[] NOT NULL DEFAULT '{}',                   -- empty = any pass
  exam_id          uuid REFERENCES exams(id),
  starts_at        timestamptz,
  ends_at          timestamptz,
  max_redemptions  integer CHECK (max_redemptions > 0),
  per_user_limit   integer NOT NULL DEFAULT 1 CHECK (per_user_limit > 0),
  active           boolean NOT NULL DEFAULT true,
  note             text,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'percent' OR value <= 100),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);

-- ------------------------------------------------------------ payments
CREATE SEQUENCE receipt_seq START 1;
CREATE SEQUENCE invoice_seq START 1;

CREATE TABLE invoices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number             text NOT NULL UNIQUE,
  school_id          uuid NOT NULL REFERENCES schools(id),
  licence_id         uuid REFERENCES school_licences(id),
  description        text NOT NULL,
  amount_kobo        bigint NOT NULL CHECK (amount_kobo > 0),
  status             text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','paid','void')),
  due_on             date NOT NULL,
  issued_at          timestamptz NOT NULL DEFAULT now(),
  paid_at            timestamptz,
  paid_method        text CHECK (paid_method IN ('card_link','bank_transfer','cash','other')),
  paid_reference     text,
  note               text,
  created_by         uuid REFERENCES users(id),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL))
);
CREATE INDEX invoices_school_idx ON invoices (school_id, issued_at DESC);

-- A licence that has not been paid for does not give access: it sits as 'pending' until its invoice is paid.
ALTER TABLE school_licences DROP CONSTRAINT IF EXISTS school_licences_status_check;
ALTER TABLE school_licences ADD CONSTRAINT school_licences_status_check CHECK (status IN ('pending','active','expired','cancelled'));

CREATE TABLE payments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference             text NOT NULL UNIQUE,
  purpose               text NOT NULL CHECK (purpose IN ('pass','school_invoice')),
  payer_id              uuid NOT NULL REFERENCES users(id),
  student_id            uuid REFERENCES users(id),                  -- who gets the pass
  plan                  text CHECK (plan IN ('weekly','season')),
  exam_id               uuid REFERENCES exams(id),
  season_id             uuid REFERENCES seasons(id),
  invoice_id            uuid REFERENCES invoices(id),
  gateway               text NOT NULL CHECK (gateway IN ('paystack','flutterwave')),
  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','success','failed','flagged','refunded','partially_refunded')),
  currency              text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  amount_kobo           bigint NOT NULL CHECK (amount_kobo >= 10000),
  list_kobo             bigint NOT NULL,
  early_bird            boolean NOT NULL DEFAULT false,
  discount_source       text CHECK (discount_source IN ('coupon','sibling')),
  discount_kobo         bigint NOT NULL DEFAULT 0 CHECK (discount_kobo >= 0),
  coupon_id             uuid REFERENCES coupons(id),
  credit_kobo           bigint NOT NULL DEFAULT 0 CHECK (credit_kobo >= 0),
  credit_payment_ids    uuid[] NOT NULL DEFAULT '{}',               -- weekly payments this one deducts
  credited_to           uuid REFERENCES payments(id),               -- the Season payment that consumed this one
  refunded_kobo         bigint NOT NULL DEFAULT 0 CHECK (refunded_kobo >= 0 AND refunded_kobo <= amount_kobo),
  processed_event_ids   text[] NOT NULL DEFAULT '{}',
  provider_id           text,                                       -- the gateway's own transaction id
  checkout_url          text,
  flag_reason           text,
  receipt_no            text UNIQUE,
  subscription_id       uuid REFERENCES subscriptions(id),
  paid_at               timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_pass_shape CHECK (purpose <> 'pass' OR (student_id IS NOT NULL AND plan IS NOT NULL AND exam_id IS NOT NULL)),
  CONSTRAINT payment_invoice_shape CHECK (purpose <> 'school_invoice' OR invoice_id IS NOT NULL)
);
CREATE INDEX payments_payer_idx ON payments (payer_id, created_at DESC);
CREATE INDEX payments_student_idx ON payments (student_id, exam_id, status);

-- One row per webhook delivery. (gateway, event_id) is unique, so a re-delivered event is detected even
-- before the payment row is looked at, and every event we ever acted on can be audited.
CREATE TABLE payment_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway     text NOT NULL,
  event_id    text NOT NULL,
  reference   text NOT NULL,
  outcome     text NOT NULL,
  amount_kobo bigint,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gateway, event_id)
);

CREATE TABLE coupon_redemptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id   uuid NOT NULL REFERENCES coupons(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  payment_id  uuid NOT NULL UNIQUE REFERENCES payments(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coupon_redemptions_idx ON coupon_redemptions (coupon_id, user_id);

CREATE TABLE refunds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id    uuid NOT NULL REFERENCES payments(id),
  amount_kobo   bigint NOT NULL CHECK (amount_kobo > 0),
  reason        text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  status        text NOT NULL CHECK (status IN ('processed','recorded_manually')),   -- manually: refunded outside the gateway, recorded here
  provider_ref  text,
  access_ended  boolean NOT NULL DEFAULT false,
  requested_by  uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refunds_payment_idx ON refunds (payment_id);

ALTER TABLE subscriptions ADD COLUMN payment_id uuid REFERENCES payments(id);

-- ------------------------------------------------------------ vouchers and resellers
CREATE TABLE voucher_batches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL,
  plan              text NOT NULL CHECK (plan IN ('weekly','season')),
  exam_id           uuid REFERENCES exams(id),                 -- null: the redeemer picks the exam
  face_value_kobo   bigint NOT NULL CHECK (face_value_kobo >= 0),
  reseller_id       uuid REFERENCES users(id),
  expires_on        date,                                      -- last day a code can be redeemed
  quantity          integer NOT NULL CHECK (quantity BETWEEN 1 AND 5000),
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vouchers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id         uuid NOT NULL REFERENCES voucher_batches(id),
  code_hash        text NOT NULL UNIQUE,                       -- keyed hash; the code itself is shown once, at creation
  code_hint        text NOT NULL,                              -- last 4 characters, for support
  status           text NOT NULL DEFAULT 'available' CHECK (status IN ('available','sold','redeemed','void')),
  sold_at          timestamptz,
  sold_by          uuid REFERENCES users(id),
  redeemed_at      timestamptz,
  redeemed_by      uuid REFERENCES users(id),
  subscription_id  uuid REFERENCES subscriptions(id),
  voided_reason    text,
  commission_kobo  bigint CHECK (commission_kobo >= 0),         -- reseller commission, frozen when it is earned
  commission_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vouchers_batch_idx ON vouchers (batch_id, status);

CREATE TABLE commission_payouts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reseller_id   uuid NOT NULL REFERENCES users(id),
  amount_kobo   bigint NOT NULL CHECK (amount_kobo > 0),
  reference     text,
  note          text,
  paid_at       timestamptz NOT NULL DEFAULT now(),
  recorded_by   uuid NOT NULL REFERENCES users(id)
);
CREATE INDEX commission_payouts_idx ON commission_payouts (reseller_id, paid_at);
