import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { saveFile } from "../../lib/files";
import { useAction, useAsync } from "../../lib/hooks";
import { openLink } from "../../lib/links";
import { PRIVACY_URL, TERMS_URL } from "../../lib/config";
import { Banner, Button, Card, Field, Load, Pill, Screen, Section, T, Title } from "../../ui";

const PURPOSE: Record<string, string> = {
  account_processing: "Using your information to run your account",
  parent_reports: "Sending your parent progress reports",
  school_data_sharing: "Sharing your progress with your school",
  results_use: "Using your real exam results to help improve predictions",
  marketing: "Offers and news",
};

export default function Privacy() {
  const { signOut } = useAuth();
  const requests = useAsync(() => api.privacy.requests(), []);
  const consents = useAsync(() => api.privacy.consents(), []);
  const [password, setPassword] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const download = useAction(async () => {
    const f = await api.privacy.exportMine();
    await saveFile(f.bytes, "a1-squad-my-data.json", f.contentType);
    setNotice("Your data has been saved. Keep the file safe: it has your private information in it.");
    await requests.reload();
  });
  const del = useAction(async () => {
    const r = await api.privacy.requestDeletion(password || undefined);
    setNotice(r.message);
    setConfirming(false);
    setPassword("");
    if (r.status === "done") {
      await signOut();
      return;
    }
    await requests.reload();
  });
  const cancel = useAction(async (id: string) => {
    await api.privacy.cancelDeletion(id);
    setNotice("Deletion cancelled. Your account stays as it is.");
    await requests.reload();
  });
  const stopSchool = useAction(async () => {
    await api.studentClasses.stopSharing();
    await consents.reload();
  });
  const stopResults = useAction(async () => {
    await api.realResults.withdrawConsent();
    await consents.reload();
  });

  const pending = (requests.data?.requests ?? []).find((r: Doc) => r.kind === "delete" && r.status === "open");

  return (
    <Screen>
      <Title text="Your data" />
      {notice ? <Banner text={notice} /> : null}

      <Section title="Download my data">
        <Card>
          <T tone="secondary">Get a copy of everything we keep about you: your profile, practice, results, payments and messages. It saves as one file.</T>
          {download.error ? <T tone="error">{download.error}</T> : null}
          <Button label="Download my data" kind="secondary" onPress={() => void download.run()} busy={download.busy} />
        </Card>
      </Section>

      <Section title="What you have agreed to">
        <Load state={consents}>
          {(c) =>
            c.consents.length === 0 ? (
              <T tone="secondary">Nothing recorded yet.</T>
            ) : (
              c.consents.map((x: Doc, i: number) => (
                <Card key={`${x.purpose}-${i}`}>
                  <T bold>{PURPOSE[x.purpose] ?? x.purpose}</T>
                  <T variant="small" tone="secondary">
                    {x.active ? "Agreed" : "Withdrawn"} on {String(x.active ? x.grantedAt : x.withdrawnAt).slice(0, 10)}
                    {x.grantedBy === "parent" ? " by your parent or guardian" : ""}
                  </T>
                  <Pill text={x.active ? "On" : "Off"} icon={x.active ? "✓" : "–"} />
                  {x.active && x.purpose === "school_data_sharing" && x.grantedBy !== "parent" ? <Button label="Stop sharing with my school" kind="ghost" small onPress={() => void stopSchool.run()} busy={stopSchool.busy} /> : null}
                  {x.active && x.purpose === "results_use" && x.grantedBy !== "parent" ? <Button label="Withdraw" kind="ghost" small onPress={() => void stopResults.run()} busy={stopResults.busy} /> : null}
                </Card>
              ))
            )
          }
        </Load>
        {stopSchool.error || stopResults.error ? <T tone="error">{stopSchool.error ?? stopResults.error}</T> : null}
      </Section>

      <Section title="Delete my account">
        {pending ? (
          <Card>
            <T bold>Deletion is scheduled</T>
            <T tone="secondary">Your account will be deleted on {String(pending.executeAfter).slice(0, 10)}. Until then you can change your mind.</T>
            {cancel.error ? <T tone="error">{cancel.error}</T> : null}
            <Button label="Keep my account" onPress={() => void cancel.run(pending.id)} busy={cancel.busy} />
          </Card>
        ) : !confirming ? (
          <Card>
            <T tone="secondary">
              This removes your profile, practice history, groups and messages. A short waiting period lets you change your mind. We keep payment records because the law requires it, with no link to your name.
            </T>
            <Button label="I want to delete my account" kind="secondary" onPress={() => setConfirming(true)} />
          </Card>
        ) : (
          <Card>
            <T bold>Are you sure?</T>
            <T tone="secondary">Type your password if you have one, then confirm.</T>
            <Field label="Password (if you have one)" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" />
            {del.error ? <T tone="error">{del.error}</T> : null}
            <Button label="Yes, delete my account" onPress={() => void del.run()} busy={del.busy} />
            <Button label="No, go back" kind="ghost" onPress={() => setConfirming(false)} />
          </Card>
        )}
      </Section>

      <Section title="Our policies">
        <T tone="secondary">Your predicted score shows where you are now, not a guarantee.</T>
        <Button label="Privacy policy" kind="secondary" onPress={() => void openLink(PRIVACY_URL)} />
        <Button label="Terms of use" kind="secondary" onPress={() => void openLink(TERMS_URL)} />
      </Section>
    </Screen>
  );
}
