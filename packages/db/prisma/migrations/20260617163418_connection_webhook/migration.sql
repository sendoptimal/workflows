-- NOTE: Prisma also wanted to ADD PRIMARY KEY on "AuditEvent" and "RunEvent",
-- but those are RANGE-partitioned (by "createdAt", see the rls_partitioning
-- migration). Postgres requires a partitioned table's PK to include the
-- partition key, so a PK on ("id") alone is invalid. Those tables are managed
-- by raw SQL in the partitioning migration; we intentionally drop those two
-- generated statements here.

-- AlterTable
ALTER TABLE "Trigger" ADD COLUMN     "connectionId" UUID;

-- CreateTable
CREATE TABLE "ConnectionWebhook" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "env" TEXT NOT NULL,
    "packKey" TEXT NOT NULL,
    "packVersion" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "hmacSecret" BYTEA,
    "externalId" TEXT,
    "externalUri" TEXT,
    "enabledEvents" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectionWebhook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TriggerCursor" (
    "triggerId" UUID NOT NULL,
    "cursor" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TriggerCursor_pkey" PRIMARY KEY ("triggerId")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConnectionWebhook_publicId_key" ON "ConnectionWebhook"("publicId");

-- CreateIndex
CREATE INDEX "ConnectionWebhook_orgId_idx" ON "ConnectionWebhook"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectionWebhook_connectionId_env_key" ON "ConnectionWebhook"("connectionId", "env");

-- AddForeignKey
ALTER TABLE "TriggerCursor" ADD CONSTRAINT "TriggerCursor_triggerId_fkey" FOREIGN KEY ("triggerId") REFERENCES "Trigger"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Row-level security for the new tables (mirrors rls_partitioning). Without
-- this the application role `ncb_app` has no access and tenants aren't isolated.
-- ---------------------------------------------------------------------------

-- ConnectionWebhook is org-scoped (has an "orgId" column).
ALTER TABLE "ConnectionWebhook" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectionWebhook" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ConnectionWebhook"
  USING ("orgId" = current_org_id())
  WITH CHECK ("orgId" = current_org_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "ConnectionWebhook" TO ncb_app;

-- TriggerCursor has no "orgId"; gate via its parent Trigger row (like ProjectMember).
ALTER TABLE "TriggerCursor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TriggerCursor" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "TriggerCursor"
  USING (
    EXISTS (
      SELECT 1 FROM "Trigger" t
      WHERE t.id = "TriggerCursor"."triggerId"
        AND t."orgId" = current_org_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM "Trigger" t
      WHERE t.id = "TriggerCursor"."triggerId"
        AND t."orgId" = current_org_id()
    )
  );
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "TriggerCursor" TO ncb_app;
