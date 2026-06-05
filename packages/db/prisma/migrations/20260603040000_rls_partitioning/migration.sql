-- ============================================================================
-- RLS + partitioning + append-only audit.
--
-- Applied AFTER the baseline `init` migration (which creates all tables).
-- This migration adds the cross-cutting database-level invariants Prisma
-- cannot express in `schema.prisma`:
--
--   1. Row-level security on every tenant-scoped table, keyed off
--      `current_setting('app.current_org')` (and `app.current_project` for
--      project-scoped tables).
--   2. Daily partitioning of "RunEvent" on "createdAt".
--   3. Monthly partitioning of "AuditEvent" on "createdAt".
--   4. UPDATE/DELETE revoked from `ncb_app` on the append-only event tables.
--   5. A `ncb_app` NOLOGIN role used by the application connection. The
--      migration runs as the superuser (postgres) which BYPASSRLS by default.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Roles + helpers
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ncb_app') THEN
    CREATE ROLE ncb_app NOLOGIN;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION current_org_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_org', TRUE), '')::uuid
$$;

CREATE OR REPLACE FUNCTION current_project_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_project', TRUE), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- 1. Row-level security on every tenant-scoped table.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  tenant_tables text[] := ARRAY[
    'Project',
    'Environment',
    'Flow',
    'FlowVersion',
    'FlowDeployment',
    'Connection',
    'ConnectionVersion',
    'OAuthClient',
    'Trigger',
    'TriggerSample',
    'TriggerDedupe',
    'Run',
    'RunStep',
    'RunWait',
    'RunLog',
    'WebhookSubscription',
    'WebhookDelivery',
    'UsageEvent'
  ];
  t text;
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);

    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON %I
        USING ("orgId" = current_org_id())
        WITH CHECK ("orgId" = current_org_id())
    $p$, t);

    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO ncb_app', t);
  END LOOP;
END
$$;

-- ProjectMember has no orgId column; gate access via its parent Project row.
ALTER TABLE "ProjectMember" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ProjectMember" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ProjectMember"
  USING (
    EXISTS (
      SELECT 1 FROM "Project" p
      WHERE p.id = "ProjectMember"."projectId"
        AND p."orgId" = current_org_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM "Project" p
      WHERE p.id = "ProjectMember"."projectId"
        AND p."orgId" = current_org_id()
    )
  );
GRANT SELECT, INSERT, UPDATE, DELETE ON "ProjectMember" TO ncb_app;

-- OAuthClient permits NULL orgId for the platform default; widen its policy.
DROP POLICY tenant_isolation ON "OAuthClient";
CREATE POLICY tenant_isolation ON "OAuthClient"
  USING ("orgId" IS NULL OR "orgId" = current_org_id())
  WITH CHECK ("orgId" = current_org_id());

-- ---------------------------------------------------------------------------
-- 2. Partition "RunEvent" by day on "createdAt".
--
-- The baseline migration created "RunEvent" as a normal table. Rename it,
-- create a partitioned parent of identical shape, copy rows, drop the legacy.
-- ---------------------------------------------------------------------------

ALTER TABLE "RunEvent" RENAME TO "RunEvent_legacy";
ALTER INDEX "RunEvent_pkey" RENAME TO "RunEvent_legacy_pkey";
ALTER INDEX "RunEvent_orgId_runId_createdAt_idx" RENAME TO "RunEvent_legacy_orgId_runId_createdAt_idx";
ALTER INDEX "RunEvent_type_createdAt_idx"        RENAME TO "RunEvent_legacy_type_createdAt_idx";

CREATE TABLE "RunEvent" (
  LIKE "RunEvent_legacy" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
) PARTITION BY RANGE ("createdAt");

CREATE INDEX "RunEvent_orgId_runId_createdAt_idx" ON "RunEvent" ("orgId", "runId", "createdAt");
CREATE INDEX "RunEvent_type_createdAt_idx"        ON "RunEvent" ("type", "createdAt");

ALTER TABLE "RunEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "RunEvent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "RunEvent"
  USING ("orgId" = current_org_id())
  WITH CHECK ("orgId" = current_org_id());
-- Append-only: INSERT + SELECT only on the parent (inherits to partitions).
GRANT SELECT, INSERT ON "RunEvent" TO ncb_app;

CREATE OR REPLACE FUNCTION "RunEvent_ensure_partition"(day date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  part_name text := format('RunEvent_%s', to_char(day, 'YYYYMMDD'));
  start_ts  timestamp := day;
  end_ts    timestamp := day + INTERVAL '1 day';
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF "RunEvent" FOR VALUES FROM (%L) TO (%L)',
    part_name, start_ts, end_ts
  );
END
$$;

-- Rolling window: yesterday, today, +7 days.
DO $$
DECLARE d date;
BEGIN
  FOR d IN SELECT generate_series(current_date - 1, current_date + 7, INTERVAL '1 day')::date LOOP
    PERFORM "RunEvent_ensure_partition"(d);
  END LOOP;
END
$$;

INSERT INTO "RunEvent" SELECT * FROM "RunEvent_legacy";
DROP TABLE "RunEvent_legacy";

-- ---------------------------------------------------------------------------
-- 3. Partition "AuditEvent" by month + revoke UPDATE/DELETE.
-- ---------------------------------------------------------------------------

ALTER TABLE "AuditEvent" RENAME TO "AuditEvent_legacy";
ALTER INDEX "AuditEvent_pkey" RENAME TO "AuditEvent_legacy_pkey";
ALTER INDEX "AuditEvent_orgId_createdAt_idx"               RENAME TO "AuditEvent_legacy_orgId_createdAt_idx";
ALTER INDEX "AuditEvent_orgId_resourceType_resourceId_idx" RENAME TO "AuditEvent_legacy_orgId_resourceType_resourceId_idx";
ALTER INDEX "AuditEvent_actorUserId_createdAt_idx"         RENAME TO "AuditEvent_legacy_actorUserId_createdAt_idx";

CREATE TABLE "AuditEvent" (
  LIKE "AuditEvent_legacy" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
) PARTITION BY RANGE ("createdAt");

CREATE INDEX "AuditEvent_orgId_createdAt_idx"               ON "AuditEvent" ("orgId", "createdAt");
CREATE INDEX "AuditEvent_orgId_resourceType_resourceId_idx" ON "AuditEvent" ("orgId", "resourceType", "resourceId");
CREATE INDEX "AuditEvent_actorUserId_createdAt_idx"         ON "AuditEvent" ("actorUserId", "createdAt");

ALTER TABLE "AuditEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AuditEvent"
  USING ("orgId" = current_org_id())
  WITH CHECK ("orgId" = current_org_id());

GRANT SELECT, INSERT ON "AuditEvent" TO ncb_app;
REVOKE UPDATE, DELETE ON "AuditEvent" FROM PUBLIC;
REVOKE UPDATE, DELETE ON "AuditEvent" FROM ncb_app;

CREATE OR REPLACE FUNCTION "AuditEvent_ensure_partition"(month date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  part_name text := format('AuditEvent_%s', to_char(date_trunc('month', month), 'YYYYMM'));
  start_ts  timestamp := date_trunc('month', month);
  end_ts    timestamp := date_trunc('month', month) + INTERVAL '1 month';
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF "AuditEvent" FOR VALUES FROM (%L) TO (%L)',
    part_name, start_ts, end_ts
  );
END
$$;

SELECT "AuditEvent_ensure_partition"(current_date);
SELECT "AuditEvent_ensure_partition"((current_date + INTERVAL '1 month')::date);

INSERT INTO "AuditEvent" SELECT * FROM "AuditEvent_legacy";
DROP TABLE "AuditEvent_legacy";

REVOKE UPDATE, DELETE ON "RunEvent" FROM PUBLIC;
REVOKE UPDATE, DELETE ON "RunEvent" FROM ncb_app;

-- ---------------------------------------------------------------------------
-- 4. set_tenant() — single round-trip to install both session vars.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_tenant(p_org uuid, p_project uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.current_org', p_org::text, TRUE);
  IF p_project IS NULL THEN
    PERFORM set_config('app.current_project', '', TRUE);
  ELSE
    PERFORM set_config('app.current_project', p_project::text, TRUE);
  END IF;
END
$$;

GRANT EXECUTE ON FUNCTION set_tenant(uuid, uuid) TO ncb_app;
GRANT EXECUTE ON FUNCTION current_org_id() TO ncb_app;
GRANT EXECUTE ON FUNCTION current_project_id() TO ncb_app;
GRANT EXECUTE ON FUNCTION "RunEvent_ensure_partition"(date) TO ncb_app;
GRANT EXECUTE ON FUNCTION "AuditEvent_ensure_partition"(date) TO ncb_app;
