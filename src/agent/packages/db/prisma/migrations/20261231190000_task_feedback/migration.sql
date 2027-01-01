CREATE TABLE "task_feedback" (
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "useful" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_feedback_pkey" PRIMARY KEY ("runId")
);

CREATE INDEX "task_feedback_userId_createdAt_idx" ON "task_feedback"("userId", "createdAt");

ALTER TABLE "task_feedback" ADD CONSTRAINT "task_feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
