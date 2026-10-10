import Link from "next/link";

export const metadata = { title: "Terms of Use · A1 Squad" };

export default function Terms() {
  return (
    <article className="legal">
      <h1>Terms of Use</h1>
      <p className="muted">Placeholder for counsel. Last updated 9 October 2026. This is not legal advice and will be replaced before launch.</p>
      <p>By creating an account you agree to use A1 Squad for exam practice. Scores, predicted scores and readiness verdicts are computed on our servers. A predicted score is a range, labelled Beta, and is not a guarantee of any exam result.</p>
      <h2>Accounts</h2>
      <p>One person, one account. Nicknames must not contain a phone number, email or abuse. Children need a parent or guardian to confirm the account. Teachers must be verified by their school.</p>
      <h2>Payments</h2>
      <p>Passes are sold in naira. Access is granted only after the payment provider confirms the payment. Refunds are handled by the platform team. A school licence is for the named school and its seated students.</p>
      <h2>Content</h2>
      <p>Questions and explanations are for personal study. You may not copy them into another product. If a question looks wrong, report it in the app; we will review it.</p>
      <h2>Acceptable use</h2>
      <p>No sharing of answer keys during a live mock, no creating fake accounts to farm referral rewards, and no uploading another person&apos;s result slip.</p>
      <p>
        <Link href="/">Home</Link> · <Link href="/privacy">Privacy</Link>
      </p>
    </article>
  );
}
