import { useRouter } from "expo-router";
import { useState } from "react";
import { api } from "../../lib/api";
import { useAction } from "../../lib/hooks";
import { Banner, Button, Field, Screen, T } from "../../ui";

export default function Forgot() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [sent, setSent] = useState(false);
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);

  const send = useAction(async () => {
    await api.auth.forgotPassword(identifier.trim());
    setSent(true);
  });
  const reset = useAction(async () => {
    await api.auth.resetPassword(identifier.trim(), otp.trim(), password);
    setDone(true);
  });

  if (done) {
    return (
      <Screen>
        <Banner text="Your password has been changed. You can sign in now." />
        <Button label="Go to sign in" onPress={() => router.replace("/(auth)/login")} />
      </Screen>
    );
  }
  return (
    <Screen>
      <T tone="secondary">Enter the phone number or email on your account. If it exists, we send a code.</T>
      <Field label="Phone or email" autoCapitalize="none" value={identifier} onChangeText={setIdentifier} editable={!sent} />
      {!sent ? <Button label="Send code" onPress={() => void send.run()} busy={send.busy} disabled={identifier.trim().length < 3} /> : null}
      {send.error ? <T tone="error">{send.error}</T> : null}
      {sent ? (
        <>
          <Banner text="If that account exists, a code is on its way." />
          <Field label="6-digit code" keyboardType="number-pad" maxLength={6} value={otp} onChangeText={setOtp} />
          <Field label="New password" secureTextEntry autoCapitalize="none" value={password} onChangeText={setPassword} help="At least 8 characters." />
          {reset.error ? <T tone="error">{reset.error}</T> : null}
          <Button label="Change password" onPress={() => void reset.run()} busy={reset.busy} disabled={otp.length !== 6 || password.length < 8} />
        </>
      ) : null}
    </Screen>
  );
}
