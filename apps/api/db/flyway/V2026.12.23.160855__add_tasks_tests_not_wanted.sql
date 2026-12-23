-- A person's choice that a Mockup wants no Tests: reason, person and time.
-- Kept apart from sections so content edits cannot erase it and recording it
-- never changes what a Test's snapshot of the Mockup covers.
ALTER TABLE "tasks" ADD COLUMN "tests_not_wanted" JSONB;
