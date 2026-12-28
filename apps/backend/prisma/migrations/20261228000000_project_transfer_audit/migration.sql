-- Audit events for project export and import. Additive only: existing rows and values are untouched.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'PROJECT_EXPORTED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'PROJECT_IMPORTED';
