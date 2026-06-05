-- Webhook lifecycle: persist the provider's subscription handles so the
-- platform can DELETE the webhook on undeploy, plus the pinned pack version
-- so the ingress can resolve the trigger definition for verify().
ALTER TABLE "Trigger" ADD COLUMN "externalId" TEXT;
ALTER TABLE "Trigger" ADD COLUMN "externalUri" TEXT;
ALTER TABLE "Trigger" ADD COLUMN "packVersion" TEXT;
