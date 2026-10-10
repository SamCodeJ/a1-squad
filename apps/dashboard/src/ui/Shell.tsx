"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode, useEffect } from "react";
import { RoleName, homeFor, useAuth } from "../lib/auth";

export interface NavItem {
  href: string;
  label: string;
}

export function Shell({ title, nav, allow, children }: { title: string; nav: NavItem[]; allow: RoleName[]; children: ReactNode }) {
  const { status, me, signOut, has } = useAuth();
  const router = useRouter();
  const path = usePathname();

  useEffect(() => {
    if (status === "signedOut") router.replace("/login");
    if (status === "signedIn" && me && !allow.some((r) => has(r))) router.replace(homeFor(me));
  }, [status, me, allow, has, router]);

  if (status !== "signedIn" || !me) return <p className="muted pad">Opening…</p>;

  return (
    <div className="shell">
      <aside>
        <Link href={homeFor(me)} className="brand">
          A1 Squad
        </Link>
        <p className="muted small">{me.nickname}</p>
        <nav>
          {nav.map((n) => (
            <Link key={n.href} href={n.href} className={path === n.href || path.startsWith(n.href + "/") ? "nav-on" : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <button type="button" className="btn btn-ghost" onClick={() => void signOut().then(() => router.push("/login"))}>
          Sign out
        </button>
      </aside>
      <main>
        <header className="page-head">
          <h1>{title}</h1>
        </header>
        {children}
      </main>
    </div>
  );
}
