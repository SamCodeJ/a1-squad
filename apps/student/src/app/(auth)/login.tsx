import { Link, useRouter } from "expo-router";
import { useState } from "react";
import { useAuth } from "../../lib/auth";
import { api } from "../../lib/api";
import { useAction } from "../../lib/hooks";
import { Button, Chip, Field, Row, Screen, T } from "../../ui";

export default function Login() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [mode, setMode] = useState<"password" | "otp">("password");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);

  const sendCode = useAction(async () => {
    await api.auth.requestOtp(identifier.trim(), "login");
    setSent(true);
  });

  const signIn = useAction(async () => {
    if (mode === "password") await api.auth.login(identifier.trim(), password);
    else await api.auth.loginOtp(identifier.trim(), otp.trim());
    await refresh();
    router.replace("/");
  });

  return (
    <Screen>
      <Row wrap>
        <Chip label="Password" selected={mode === "password"} onPress={() => setMode("password")} />
        <Chip label="SMS code" selected={mode === "otp"} onPress={() => setMode("otp")} />
      </Row>
      <Field label={mode === "password" ? "Phone, email or nickname" : "Phone number"} autoCapitalize="none" value={identifier} onChangeText={setIdentifier} />
      {mode === "password" ? (
        <Field label="Password" secureTextEntry autoCapitalize="none" value={password} onChangeText={setPassword} />
      ) : sent ? (
        <Field label="6-digit code" keyboardType="number-pad" maxLength={6} value={otp} onChangeText={setOtp} />
      ) : (
        <Button label="Send me a code" kind="secondary" onPress={() => void sendCode.run()} busy={sendCode.busy} disabled={identifier.trim().length < 8} />
      )}
      {sendCode.error ? <T tone="error">{sendCode.error}</T> : null}
      {signIn.error ? <T tone="error">{signIn.error}</T> : null}
      <Button label="Sign in" onPress={() => void signIn.run()} busy={signIn.busy} disabled={!identifier || (mode === "password" ? !password : otp.length !== 6)} />
      <Link href="/(auth)/forgot" asChild>
        <T tone="link" bold center accessibilityRole="link">
          Forgot your password?
        </T>
      </Link>
    </Screen>
  );
}
