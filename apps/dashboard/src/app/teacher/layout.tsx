"use client";

import { ReactNode } from "react";
import { Shell } from "../../ui/Shell";

const NAV = [
  { href: "/teacher", label: "Classes" },
];

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Shell title="Teacher" nav={NAV} allow={["teacher", "school_admin"]}>
      {children}
    </Shell>
  );
}
