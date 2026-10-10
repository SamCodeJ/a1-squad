"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "../../lib/api";
import { homeFor, useAuth } from "../../lib/auth";
import { useAction } from "../../lib/hooks";
import { Banner, Button, Chip, Field } from "../../ui/ui";

export default function SignUp() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [kind, setKind] = useState<"parent" | "teacher">("parent");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [realName, setRealName] = useState("");
  const [schoolId, setSchoolId] = useState("");
  const [terms, setTerms] = useState(false);

  const send = useAction(async () => {
    await api.auth.requestOtp(phone.trim(), "signup");
    setSent(true);
  });
  const submit = useAction(async () => {
    if (!terms) return;
    const common = { phone: phone.trim() || undefined, otp: otp.trim() || undefined, email: email.trim() || undefined, password: password || undefined, realName: realName.trim() || undefined, acceptTerms: true as const };
    if (kind === "parent") await api.auth.registerParent(common);
    else await api.auth.registerTeacher({ ...common, schoolId: schoolId.trim() });
    const me = await refresh();
    router.replace(me ? homeFor(me) : "/");
  });

  return (
    <div className="hero stack">
      <h1>Create an account</h1>
      <div className="row">
        <Chip label="I am a parent" selected={kind === "parent"} onClick={() => setKind("parent")} />
        <Chip label="I am a teacher" selected={kind === "teacher"} onClick={() => setKind("teacher")} />
      </div>
      <Field label="Phone number" value={phone} onChange={(e) => setPhone(e.currentTarget.value)} help="We send a 6-digit code to confirm it." />
      {!sent ? (
        <Button kind="secondary" onClick={() => void send.run()} busy={send.busy} disabled={phone.trim().length < 8}>
          Send me a code
        </Button>
      ) : (
        <Field label="6-digit code" value={otp} onChange={(e) => setOtp(e.currentTarget.value)} maxLength={6} />
      )}
      <Field label="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
      <Field label="Password (optional if you use the phone code)" type="password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
      <Field label="Your name (optional, private)" value={realName} onChange={(e) => setRealName(e.currentTarget.value)} />
      {kind === "teacher" ? <Field label="School id" value={schoolId} onChange={(e) => setSchoolId(e.currentTarget.value)} help="Ask your school admin for this. Your account stays pending until they approve you." /> : null}
      <Chip label="I accept the Terms and Privacy Policy" selected={terms} onClick={() => setTerms(!terms)} />
      {send.error ? <Banner kind="error" text={send.error} /> : null}
      {submit.error ? <Banner kind="error" text={submit.error} /> : null}
      <Button onClick={() => void submit.run()} busy={submit.busy} disabled={!terms || (!otp && !password)}>
        Create account
      </Button>
      <p className="muted">
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </div>
  );
}
