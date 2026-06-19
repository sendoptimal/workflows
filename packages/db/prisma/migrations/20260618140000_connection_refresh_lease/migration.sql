-- Single-flight lease for OAuth token refresh. Prevents the refresher cron and
-- the on-demand connection loader from refreshing the same connection at the
-- same time, which would double-POST a rotating/single-use refresh token and
-- lock the connection out. NULL or a past timestamp = free to refresh.
ALTER TABLE "Connection" ADD COLUMN "refreshLeaseUntil" TIMESTAMP(3);
