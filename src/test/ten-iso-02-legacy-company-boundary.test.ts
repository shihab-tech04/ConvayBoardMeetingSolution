import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  "supabase/migrations/20261124052133_convay_tenant_legacy_visibility_boundary.sql",
  "utf8",
);

describe("TEN-ISO-02 legacy records cannot become a company data bypass", () => {
  it("keeps existing unscoped records for active, non-company legacy users", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION convay_private.legacy_unscoped_authorized()");
    expect(migration).toContain("p.account_status='active'");
    expect(migration).toContain("p.account_role='super_admin'");
    expect(migration).toContain("NOT EXISTS (");
    expect(migration).toContain("FROM convay_private.tenant_memberships m");
    expect(migration).toContain("m.user_id=p.user_id");
    expect(migration).toContain("m.membership_state='active'");
    expect(migration).toContain("m.revoked_at IS NULL");
    expect(migration).toContain("t.lifecycle_state<>'offboarded'");
  });

  it("uses authenticated SQL identity, not editable metadata or claims", () => {
    expect(migration).toContain("p.user_id=(SELECT auth.uid())");
    expect(migration).not.toContain("user_metadata");
    expect(migration).not.toContain("raw_user_meta_data");
    expect(migration).not.toMatch(/CREATE POLICY.*PERMISSIVE/);
    expect(migration).toContain("REVOKE ALL ON FUNCTION convay_private.legacy_unscoped_authorized()");
    expect(migration).toContain("TO authenticated");
  });

  it("cannot change existing Agenda ownership or reduce tenant membership restrictions", () => {
    expect(migration).toContain("AS RESTRICTIVE FOR ALL TO PUBLIC");
    expect(migration).toContain("WITH CHECK (");
    expect(migration).toContain("OR (tenant_id IS NULL AND convay_private.legacy_unscoped_authorized())");
    expect(migration).toContain("OR convay_private.tenant_member_active(tenant_id)");
    expect(migration).toContain("'bms.agenda','bms.agendaDocumentLinks','bms.meetingAgendaLinks'");
    expect(migration).not.toContain("DROP POLICY convay_agenda_tenant_boundary");
    expect(migration).not.toMatch(/UPDATE public\.convay_entity_records|DELETE FROM public\.convay_entity_records/i);
  });

  it("applies the same legacy ownership boundary to document storage", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION convay_private.storage_tenant_member_active(p_path text)");
    expect(migration).toContain("SELECT count(*)=1 AND bool_and(");
    expect(migration).toContain("WHEN tenant_id IS NULL");
    expect(migration).toContain("THEN convay_private.legacy_unscoped_authorized()");
    expect(migration).toContain("ELSE convay_private.tenant_member_active(tenant_id)");
    expect(migration).not.toContain("DROP POLICY convay_storage_tenant_boundary");
    expect(migration).not.toMatch(/GRANT (SELECT|INSERT|UPDATE|DELETE|ALL) ON (public\.convay_entity_records|storage\.objects)/i);
  });
});

// Original migration is immutable. This later migration is the effective
// legacy predicate after the historical migration chain is replayed.
describe("TEN-03 / TEN-08 current revocation-safe legacy boundary", () => {
  const fix = readFileSync(
    "supabase/migrations/20270101021943_convay_tenant_legacy_revocation_boundary.sql",
    "utf8",
  );
  it("excludes any retained membership, not just a currently active tenant", () => {
    expect(fix).toMatch(/not exists\s*\(\s*select 1\s+from convay_private\.tenant_memberships m\s+where m\.user_id=p\.user_id\s*\)/i);
    expect(fix).not.toMatch(/m\.membership_state|m\.revoked_at|t\.lifecycle_state/i);
    expect(fix).toContain("p.account_status='active'");
    expect(fix).toContain("p.account_role='super_admin'");
    expect(fix).toContain("p.user_id=(select auth.uid())");
  });
  it("preserves feature grants, tenant and Storage policies and legacy records", () => {
    expect(fix).toMatch(/revoke all on function convay_private\.legacy_unscoped_authorized\(\)\s+from public,anon,authenticated/i);
    expect(fix).toMatch(/grant execute on function convay_private\.legacy_unscoped_authorized\(\)\s+to authenticated/i);
    expect(fix).not.toMatch(/(create|drop|alter)\s+policy|(?:update|delete from|insert into)\s+public\.convay_entity_records/i);
  });
});

describe("TEN-03 / TEN-08 / QM-01 dependent legacy scope", () => {
  const fix = readFileSync(
    "supabase/migrations/20270101023046_convay_tenant_legacy_guard_dependents.sql",
    "utf8",
  );
  it("covers privileged legacy meeting mutation and refuses legacy roster/notification fallback", () => {
    expect(fix).toContain("CASE WHEN OLD.tenant_id IS NULL THEN convay_private.legacy_unscoped_authorized()");
    expect(fix).toContain("FOR EACH ROW WHEN (OLD.entity_key='bms.meetings')");
    expect(fix).toContain("WHERE m.user_id=p_user");
    expect(fix).toContain("SELECT 1 FROM convay_private.tenant_memberships m WHERE m.user_id=u");
  });
  it("retains service-only Quick host scope but does not treat a previously enrolled host as legacy", () => {
    expect(fix).toContain("if v_count=0 then");
    expect(fix).toContain("if exists (select 1 from convay_private.tenant_memberships m where m.user_id=p_owner_id)");
    expect(fix).toContain("REVOKE ALL ON FUNCTION public.convay_quick_host_scope(uuid) FROM public,anon,authenticated");
    expect(fix).toContain("GRANT EXECUTE ON FUNCTION public.convay_quick_host_scope(uuid) TO service_role");
  });
});
