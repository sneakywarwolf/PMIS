-- NPCI: a compliance type / template category of its own. Additive only; no existing row changes.
ALTER TYPE "ComplianceType" ADD VALUE IF NOT EXISTS 'NPCI';
ALTER TYPE "TemplateCategory" ADD VALUE IF NOT EXISTS 'NPCI';
