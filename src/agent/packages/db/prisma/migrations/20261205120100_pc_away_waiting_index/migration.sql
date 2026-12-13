-- Sole statement so CREATE INDEX CONCURRENTLY runs outside an implicit transaction. Only runs
-- that wait for their PC are indexed: the release and the reconciler read them by device.
CREATE INDEX CONCURRENTLY "runs_waiting_for_device_idx" ON "runs" ("spaceId", "waitingForDevice")
  WHERE "waitingForDevice" IS NOT NULL AND status = 'queued';
