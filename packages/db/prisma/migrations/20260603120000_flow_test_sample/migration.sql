-- FlowTestSample: per-user cache of "last successful test output" for a node.
-- Keyed by (flowId, userId, nodeId). RLS via orgId.

CREATE TABLE "FlowTestSample" (
  "flowId"     uuid NOT NULL,
  "userId"     uuid NOT NULL,
  "nodeId"     text NOT NULL,
  "orgId"      uuid NOT NULL,
  "output"     jsonb NOT NULL,
  "capturedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"  timestamp(3) NOT NULL,

  CONSTRAINT "FlowTestSample_pkey" PRIMARY KEY ("flowId", "userId", "nodeId"),
  CONSTRAINT "FlowTestSample_flowId_fkey"
    FOREIGN KEY ("flowId") REFERENCES "Flow"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "FlowTestSample_orgId_flowId_idx" ON "FlowTestSample" ("orgId", "flowId");
CREATE INDEX "FlowTestSample_userId_updatedAt_idx" ON "FlowTestSample" ("userId", "updatedAt");

ALTER TABLE "FlowTestSample" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FlowTestSample" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "FlowTestSample"
  USING ("orgId" = current_org_id())
  WITH CHECK ("orgId" = current_org_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "FlowTestSample" TO ncb_app;
