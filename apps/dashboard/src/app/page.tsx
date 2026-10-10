"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { homeFor, useAuth } from "../lib/auth";
import { Button } from "../ui/ui";

export default function Home() {
  const { status, me } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (status === "signedIn" && me) router.replace(homeFor(me));
  }, [status, me, router]);

  return (
    <div className="hero">
      <div className="brand-block">
        <span className="gold">A1</span>
        <h1>A1 Squad</h1>
        <p>Practice for UTME, WASSCE, NECO and Post-UTME. Predicted scores, class views and a content manager.</p>
      </div>
      <p>Students use the mobile app. This site is for parents, teachers, schools and the content team.</p>
      <div className="row">
        <Link href="/login">
          <Button>Sign in</Button>
        </Link>
        <Link href="/signup">
          <Button kind="secondary">Create a parent or teacher account</Button>
        </Link>
      </div>
      <p className="muted">
        School looking for a licence? <Link href="/schools/request">Request one here</Link>.
      </p>
      <p className="muted">
        <Link href="/privacy">Privacy</Link> · <Link href="/terms">Terms</Link>
      </p>
    </div>
  );
}
