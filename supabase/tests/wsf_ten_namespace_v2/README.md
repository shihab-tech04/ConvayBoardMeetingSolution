# TEN-03 registry namespace compatibility rehearsal (not activation)

Fresh hosted read-only inventory: 183 registry records, including 104 with
`tenant_id IS NULL`; the original global primary key plus five global unique
index shapes (document acknowledgement, external document ID, governance
body name/type, ballot voter/session and ballot vote ID). The earlier
all-tenants-assigned rehearsal cannot safely represent this baseline.

This disposable candidate preserves null ownership and all existing row
payloads, revisions, actor/time lineage. A generated, non-forgeable namespace
separates legacy from company UUIDs and qualifies all six uniqueness protections.
The matrix uses the real historic governance index plus the four pre-existing
fixture definitions, reproduces the old collision, verifies legacy and two
company namespaces, validates 18 same-namespace duplicate denials, and
rolls back the complete DDL and data. No production migration, no new grants
and no tenant creation in production.

**Not a tenant-isolation certificate.** Live catalog source scan identified
166 registry-referencing routines; 23 do not contain a literal tenant_id,
which is only a review heuristic. It is not permission or correctness proof.
Before promotion:
1. Review and qualify all actual registry readers/writers, joins, integrity
   triggers and conflict targets using authoritative tenant or legacy scope.
   Preserve legacy-only business users and prevent revoked-company fallback.
2. Reconcile canonical IDs and tenant-qualified document/Storage objects,
   agenda bindings, session/room and other dependent cross-system keys.
3. Confirm PostgREST PK/caching/realtime and Edge/client query contracts.
4. Verify all existing tenants/legacy data in a native restore, signed
   two-tenant and legacy Auth, API, Storage and media journeys, and reviewed
   release/rollback.
No implicit backfill from email, role or the only active tenant.
