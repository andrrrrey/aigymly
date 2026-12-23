-- Lists are always read per user; without these SQLite scans the whole table.
CREATE INDEX IF NOT EXISTS "Workout_userId_date_idx" ON "Workout"("userId", "date");
CREATE INDEX IF NOT EXISTS "Program_userId_createdAt_idx" ON "Program"("userId", "createdAt");
