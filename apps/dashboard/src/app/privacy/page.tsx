import Link from "next/link";

export const metadata = { title: "Privacy Policy · A1 Squad" };

export default function Privacy() {
  return (
    <article className="legal">
      <h1>Privacy Policy</h1>
      <p className="muted">Placeholder for counsel. Last updated 9 October 2026. This is not legal advice and will be replaced before launch.</p>
      <p>A1 Squad is operated by Readefined Solutions, Ibadan. We help secondary-school students in Nigeria practise for UTME, WASSCE, NECO and Post-UTME.</p>
      <h2>What we collect</h2>
      <p>Phone number or email, a nickname (never your full name in public), date of birth (to know if a parent must confirm the account), optional school and class, practice answers, scores, payments and the consents you give. We do not collect precise location, contacts, or the contents of your camera roll except a result slip you choose to send.</p>
      <h2>Children</h2>
      <p>If you are under 18, a parent or guardian must confirm your account before we process more than a diagnostic test. They can withdraw that consent at any time. A school may record that it holds signed guardian consent when it assigns a licence seat — that is for counsel to confirm.</p>
      <h2>Predicted scores</h2>
      <p>Your predicted score shows where you are now, not a guarantee. It is shown as a range and labelled Beta.</p>
      <h2>Who sees your results</h2>
      <p>You, a linked parent, and a school or teacher only when you (or your parent) have agreed to share and you hold a seat on that school&apos;s licence. Share cards show only the nickname and the fields you tick. Nothing is posted for you.</p>
      <h2>Your rights (NDPA)</h2>
      <p>You can download a copy of your data and ask us to delete your account from the app (Me → Your data) or this site. Deletion waits a short grace period so you can change your mind. We keep closed consent records and anonymised scores that no longer identify you.</p>
      <h2>Contact</h2>
      <p>Write to the data protection contact once appointed. Until then, use the in-app support channel.</p>
      <p>
        <Link href="/">Home</Link> · <Link href="/terms">Terms</Link>
      </p>
    </article>
  );
}
