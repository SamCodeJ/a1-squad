"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { api } from "../../../lib/api";
import { STUDENT_WEB_URL } from "../../../lib/config";
import { useAsync } from "../../../lib/hooks";
import { Load } from "../../../ui/ui";

export default function Referral() {
  const { code } = useParams<{ code: string }>();
  const data = useAsync(() => api.sharing.referralLanding(code), [code]);
  return (
    <div className="hero stack">
      <h1>Join A1 Squad</h1>
      <Load state={data}>
        {(d) =>
          d.valid ? (
            <>
              <p>{d.nickname} invited you. Sign up in the student app and use code {code}.</p>
              <Link href={STUDENT_WEB_URL}>Open the student app</Link>
            </>
          ) : (
            <p>That invite is not valid. You can still create an account.</p>
          )
        }
      </Load>
    </div>
  );
}
