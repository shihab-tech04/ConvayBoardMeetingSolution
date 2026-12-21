import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router";
import { unverifiedAuditTrailView } from "../app/pages/archive-reports/auditTrailEvidence";

const accessState = vi.hoisted(() => ({
  loaded: true,
  is_super_admin: false,
  permissions: [] as string[],
}));

vi.mock("../app/services/supabase/convayAccess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/services/supabase/convayAccess")>();
  return {
    ...actual,
    useAccessSnapshot: () => ({
      loaded: accessState.loaded,
      is_super_admin: accessState.is_super_admin,
      permissions: accessState.permissions,
    }),
    hasAccess: (perm: string, snap?: { loaded?: boolean; is_super_admin?: boolean; permissions?: string[] }) => {
      const target = snap ?? accessState;
      if (!target.loaded) return false;
      if (target.is_super_admin) return true;
      return (target.permissions ?? []).includes(perm);
    },
  };
});

import { AuditTrailPage } from "../app/pages/archive-reports/AuditTrailPage";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("AU-01 / AD-07 fail-closed Audit Trail", () => {
  beforeEach(() => {
    accessState.loaded = true;
    accessState.is_super_admin = false;
    accessState.permissions = [];
  });

  it("removes fabricated @nccbank.com.bd users and static IPs from modulePageConfigs", () => {
    const configsSource = read("src/app/data/modulePageConfigs.ts");
    const routesSource = read("src/app/routes.tsx");

    expect(configsSource).not.toContain("@nccbank.com.bd");
    expect(configsSource).not.toContain("192.168.1.101");
    expect(configsSource).not.toContain("Md. Rafiqul Islam");
    expect(routesSource).toContain("function AuditTrailRoute()              { return <AuditTrailPage />; }");
    expect(routesSource).toContain('loader: async () => redirect("/archive-reports/audit-trail")');
  });

  it("keeps unverifiedAuditTrailView rows empty and explicit", () => {
    const evidence = unverifiedAuditTrailView();
    expect(evidence.rows).toEqual([]);
    expect(evidence.unavailableReason).toContain("no fabricated users");
  });

  it("fails closed when user lacks admin_audit_log permission", () => {
    render(
      <MemoryRouter>
        <AuditTrailPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Audit trail access denied")).toBeInTheDocument();
    expect(screen.getByText(/admin_audit_log permission/i)).toBeInTheDocument();
    expect(screen.queryByText(/nccbank/i)).not.toBeInTheDocument();
  });

  it("shows honest unavailable state when authorized until tenant-wide SQL feed is connected", () => {
    accessState.permissions = ["admin_audit_log"];
    render(
      <MemoryRouter>
        <AuditTrailPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Tenant-wide audit trail unavailable")).toBeInTheDocument();
    expect(screen.getByText(/no fabricated users/i)).toBeInTheDocument();
  });
});
