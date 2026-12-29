-- A person's verdicts in a validation walkthrough are stored as a report beside the agent's walkthrough.
ALTER TYPE "ReportType" ADD VALUE IF NOT EXISTS 'VALIDATION_PROGRESS';
