"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "../../lib/api";
import { homeFor, useAuth } from "../../lib/auth";
import { useAction } from "../../lib/hooks";
import { Banner, Button, Chip, Field } from "../../ui/ui";

export default function Login() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [mode, setMode] = useState<"password" | "otp">("password");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);

  const send = useAction(async () => {
    await api.auth.requestOtp(identifier.trim(), "login");
    setSent(true);
  });
  const signIn = useAction(async () => {
    if (mode === "password") await api.auth.login(identifier.trim(), password);
    else await api.auth.loginOtp(identifier.trim(), otp.trim());
    const me = await refresh();
    router.replace(me ? homeFor(me) : "/");
  });

  return (
    <div className="hero stack">
      <h1>Sign in</h1>
      <div className="row">
        <Chip label="Password" selected={mode === "password"} onClick={() => setMode("password")} />
        <Chip label="SMS code" selected={mode === "otp"} onClick={() => setMode("otp")} />
      </div>
      <Field label={mode === "password" ? "Phone, email or nickname" : "Phone number"} value={identifier} onChange={(e) => setIdentifier(e.currentTarget.value)} autoCapitalize="none" />
      {mode === "password" ? (
        <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
      ) : sent ? (
        <Field label="6-digit code" value={otp} onChange={(e) => setOtp(e.currentTarget.value)} maxLength={6} />
      ) : (
        <Button kind="secondary" onClick={() => void send.run()} busy={send.busy} disabled={identifier.trim().length < 8}>
          Send me a code
        </Button>
      )}
      {send.error ? <Banner kind="error" text={send.error} /> : null}
      {signIn.error ? <Banner kind="error" text={signIn.error} /> : null}
      <Button onClick={() => void signIn.run()} busy={signIn.busy} disabled={!identifier || (mode === "password" ? !password : otp.length !== 6)}>
        Sign in
      </Button>
      <p className="muted">
        No account? <Link href="/signup">Create one</Link>
      </p>
    </div>
  );
}
