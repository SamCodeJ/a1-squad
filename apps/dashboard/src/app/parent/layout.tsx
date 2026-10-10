"use client";

import { ReactNode } from "react";
import { Shell } from "../../ui/Shell";

const NAV = [
  { href: "/parent", label: "Children" },
  { href: "/parent/reports", label: "Weekly reports" },
  { href: "/parent/pay", label: "Buy a pass" },
];

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Shell title="Parent" nav={NAV} allow={["parent"]}>
      {children}
    </Shell>
  );
}
