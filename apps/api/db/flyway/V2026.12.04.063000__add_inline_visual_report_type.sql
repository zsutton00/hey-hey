-- Inline visuals agents place in their replies are stored as reports.
ALTER TYPE "ReportType" ADD VALUE IF NOT EXISTS 'INLINE_VISUAL';
