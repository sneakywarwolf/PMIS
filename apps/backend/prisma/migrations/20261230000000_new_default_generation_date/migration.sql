-- The report generation date now defaults to YYYY-MM-DD. An installation that saved any setting holds the old default,
-- which moves; another format was chosen, and stays. Runs once.
UPDATE "app_settings" SET "data" = jsonb_set("data", '{formatting,placeholderDates,generationDate}', '"YYYY-MM-DD"') WHERE "data" #>> '{formatting,placeholderDates,generationDate}' = 'Month DD, YYYY';
