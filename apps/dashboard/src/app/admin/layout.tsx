"use client";

import { ReactNode } from "react";
import { Shell } from "../../ui/Shell";

const NAV = [
  { href: "/admin", label: "KPI" },
  { href: "/admin/questions", label: "Questions" },
  { href: "/admin/import", label: "Import" },
  { href: "/admin/topics", label: "Topics" },
  { href: "/admin/exams", label: "Exams" },
  { href: "/admin/cutoffs", label: "Cut-offs" },
  { href: "/admin/billing", label: "Plans" },
  { href: "/admin/schools", label: "Schools" },
  { href: "/admin/support", label: "Support" },
  { href: "/admin/audit", label: "Audit log" },
  { href: "/admin/results", label: "Real results" },
  { href: "/admin/reports", label: "Error reports" },
];

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Shell title="Content & admin" nav={NAV} allow={["platform_admin", "content_reviewer"]}>
      {children}
    </Shell>
  );
}
