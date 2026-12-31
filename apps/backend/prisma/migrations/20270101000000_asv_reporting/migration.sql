-- ASV reporting. Additive only.
CREATE TYPE "ReportVariant" AS ENUM ('EXECUTIVE', 'TECHNICAL');
ALTER TABLE "report_templates" ADD COLUMN "variant" "ReportVariant";
ALTER TABLE "projects" ADD COLUMN "asv_details" JSONB,
  ADD COLUMN "asv_scan_path" TEXT,
  ADD COLUMN "asv_scan_name" TEXT;
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'ASV_SCAN_UPLOADED';
