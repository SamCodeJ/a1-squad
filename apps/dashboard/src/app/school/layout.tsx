"use client";

import { ReactNode } from "react";
import { Shell } from "../../ui/Shell";

const NAV = [
  { href: "/school", label: "Overview" },
  { href: "/school/seats", label: "Seats" },
  { href: "/school/teachers", label: "Teachers" },
  { href: "/school/results", label: "Results" },
  { href: "/school/billing", label: "Licence" },
];

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Shell title="School" nav={NAV} allow={["school_admin"]}>
      {children}
    </Shell>
  );
}
