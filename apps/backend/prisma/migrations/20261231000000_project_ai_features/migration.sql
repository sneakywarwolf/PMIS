-- "AI Features" tick on a project, read by the {#AI}...{/AI} report block. Existing projects start unticked.
ALTER TABLE "projects" ADD COLUMN "ai_features" BOOLEAN NOT NULL DEFAULT false;
