-- Test runs persist detailed results separately from the monitor verdict.
ALTER TYPE "ReportType" ADD VALUE IF NOT EXISTS 'TEST_REPORT';
