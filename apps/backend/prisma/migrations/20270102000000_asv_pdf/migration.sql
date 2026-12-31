-- ASV: the Qualys PDF that goes with the scan CSV. Additive only.
ALTER TABLE "projects" ADD COLUMN "asv_pdf_path" TEXT,
  ADD COLUMN "asv_pdf_name" TEXT;
