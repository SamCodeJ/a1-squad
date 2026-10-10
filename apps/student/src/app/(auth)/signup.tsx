import { useRouter } from "expo-router";
import { useState } from "react";
import { ApiError } from "@a1/client";
import { useAuth } from "../../lib/auth";
import { api } from "../../lib/api";
import { messageOf, useAction } from "../../lib/hooks";
import { Banner, Button, Chip, Field, Row, Screen, T } from "../../ui";

const DOB = /^\d{4}-\d{2}-\d{2}$/;

export default function SignUp() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [nickname, setNickname] = useState("");
  const [nickState, setNickState] = useState<"unknown" | "ok" | "taken" | "invalid">("unknown");
  const [nickMsg, setNickMsg] = useState<string | null>(null);
  const [dob, setDob] = useState("");
  const [referral, setReferral] = useState("");
  const [terms, setTerms] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);

  const sendCode = useAction(async () => {
    await api.auth.requestOtp(phone.trim(), "signup");
    setSent(true);
  });

  const checkNick = async () => {
    if (nickname.trim().length < 3) return;
    try {
      const r = await api.auth.nicknameAvailable(nickname.trim());
      setNickState(r.available ? "ok" : "taken");
      setNickMsg(r.available ? null : "That nickname is taken. Try another one.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) {
        setNickState("invalid");
        setNickMsg(e.message);
      }
    }
  };

  const submit = useAction(async () => {
    setFieldError(null);
    if (!DOB.test(dob)) return setFieldError("Enter your date of birth like 2009-05-21 (year-month-day).");
    if (!terms) return setFieldError("Please tick the box to accept the Terms and Privacy Policy.");
    try {
      await api.auth.registerStudent({ phone: phone.trim(), otp: otp.trim(), nickname: nickname.trim(), dateOfBirth: dob, referralCode: referral.trim() || undefined, acceptTerms: true });
    } catch (e) {
      setFieldError(messageOf(e));
      return;
    }
    // the root navigator now shows the signed-in screens; onboarding is the first one
    await refresh();
    router.replace("/(app)/onboarding");
  });

  return (
    <Screen>
      <T variant="headline">Let's get you started</T>
      <T tone="secondary">Your nickname is what other students see. Never use your real name.</T>

      <Field label="Phone number" keyboardType="phone-pad" autoComplete="tel" value={phone} onChangeText={setPhone} help="We send a 6-digit code to confirm it. Example: 0803 123 4567" editable={!sent} />
      {!sent ? <Button label="Send me a code" onPress={() => void sendCode.run()} busy={sendCode.busy} disabled={phone.trim().length < 8} /> : null}
      {sendCode.error ? <T tone="error">{sendCode.error}</T> : null}

      {sent ? (
        <>
          <Banner text="We sent a code by SMS. It can take a minute." />
          <Field label="6-digit code" keyboardType="number-pad" maxLength={6} value={otp} onChangeText={setOtp} />
          <Field label="Nickname" autoCapitalize="none" value={nickname} onChangeText={(v) => (setNickname(v), setNickState("unknown"))} onBlur={() => void checkNick()} help="3 to 20 letters or numbers" error={nickState === "ok" || nickState === "unknown" ? null : nickMsg} />
          {nickState === "ok" ? (
            <T tone="success" variant="small">
              ✓ Nickname is available
            </T>
          ) : null}
          <Field label="Date of birth" keyboardType="numbers-and-punctuation" placeholder="YYYY-MM-DD" value={dob} onChangeText={setDob} help="If you are under 18, a parent or guardian will be asked to confirm your account." />
          <Field label="Referral code (optional)" autoCapitalize="characters" value={referral} onChangeText={setReferral} />
          <Row>
            <Chip label="I accept the Terms and Privacy Policy" selected={terms} onPress={() => setTerms(!terms)} />
          </Row>
          {fieldError ? <T tone="error">{fieldError}</T> : null}
          {submit.error ? <T tone="error">{submit.error}</T> : null}
          <Button label="Create account" onPress={() => void submit.run()} busy={submit.busy} disabled={otp.length !== 6 || nickname.trim().length < 3 || !dob} />
          <Button label="Send the code again" kind="ghost" onPress={() => void sendCode.run()} busy={sendCode.busy} />
        </>
      ) : null}
    </Screen>
  );
}
