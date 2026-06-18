-- One trigger per (flow, env, type). Previously enforced only by application
-- code (findFirst → create), which races and could leave duplicate active rows
-- after a failed teardown. This makes the DB the source of truth.

-- Deduplicate any pre-existing collisions first, else the unique index fails to
-- build. Keep the best row per group: active over non-active, then most recently
-- updated. Runs as the migration superuser (BYPASSRLS), so it spans all orgs.
DELETE FROM "Trigger" t
USING (
  SELECT id,
         row_number() OVER (
           PARTITION BY "flowId", "env", "type"
           ORDER BY ("status" = 'active') DESC, "updatedAt" DESC, id
         ) AS rn
  FROM "Trigger"
) ranked
WHERE t.id = ranked.id AND ranked.rn > 1;

-- CreateIndex
CREATE UNIQUE INDEX "Trigger_flowId_env_type_key" ON "Trigger"("flowId", "env", "type");
