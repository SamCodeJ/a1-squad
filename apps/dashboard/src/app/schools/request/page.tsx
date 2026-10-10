"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "../../../lib/api";
import { useAction } from "../../../lib/hooks";
import { Banner, Button, Field } from "../../../ui/ui";

export default function LicenceRequest() {
  const [schoolName, setSchoolName] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [estimated, setEstimated] = useState("50");
  const [done, setDone] = useState(false);
  const send = useAction(async () => {
    await api.school.requestLicence({ schoolName, contactName, phone: phone || undefined, email: email || undefined, estimatedStudents: Number(estimated) || undefined });
    setDone(true);
  });

  if (done) {
    return (
      <div className="hero stack">
        <h1>Request received</h1>
        <p>Thank you. We will contact you about a school licence. Nothing is charged yet.</p>
        <Link href="/">Back home</Link>
      </div>
    );
  }

  return (
    <div className="hero stack">
      <h1>Request a school licence</h1>
      <p>For 50 or more students. A school admin can assign seats once the licence is paid.</p>
      <Field label="School name" value={schoolName} onChange={(e) => setSchoolName(e.currentTarget.value)} />
      <Field label="Your name" value={contactName} onChange={(e) => setContactName(e.currentTarget.value)} />
      <Field label="Phone" value={phone} onChange={(e) => setPhone(e.currentTarget.value)} />
      <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
      <Field label="About how many students?" value={estimated} onChange={(e) => setEstimated(e.currentTarget.value)} />
      {send.error ? <Banner kind="error" text={send.error} /> : null}
      <Button onClick={() => void send.run()} busy={send.busy} disabled={schoolName.length < 2 || contactName.length < 2}>
        Send request
      </Button>
    </div>
  );
}
