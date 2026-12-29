-- Saving any setting stored all of them, defaults included, so an installation that ever saved one kept the old severity
-- colours and date formats after the defaults changed. A value still equal to the old default moves to the new one; a value
-- that differs from it was chosen, and stays. Runs once: choosing an old value again later is kept.
UPDATE "app_settings" SET "data" = jsonb_set("data", '{workflow,severityColors,Critical}', '"#c00000"') WHERE lower("data" #>> '{workflow,severityColors,Critical}') = '#ef4444';
UPDATE "app_settings" SET "data" = jsonb_set("data", '{workflow,severityColors,High}', '"#ff0000"') WHERE lower("data" #>> '{workflow,severityColors,High}') = '#f97316';
UPDATE "app_settings" SET "data" = jsonb_set("data", '{workflow,severityColors,Medium}', '"#ffc000"') WHERE lower("data" #>> '{workflow,severityColors,Medium}') = '#eab308';
UPDATE "app_settings" SET "data" = jsonb_set("data", '{workflow,severityColors,Low}', '"#ffff00"') WHERE lower("data" #>> '{workflow,severityColors,Low}') = '#3b82f6';
UPDATE "app_settings" SET "data" = jsonb_set("data", '{workflow,severityColors,Info}', '"#92d050"') WHERE lower("data" #>> '{workflow,severityColors,Info}') = '#6b7280';
UPDATE "app_settings" SET "data" = jsonb_set("data", '{formatting,reportDateFormat}', '"DD-MM-YYYY"') WHERE "data" #>> '{formatting,reportDateFormat}' = 'YYYY-MM-DD';
UPDATE "app_settings" SET "data" = jsonb_set("data", '{formatting,placeholderDates,endDate}', '"Month DD, YYYY"') WHERE "data" #>> '{formatting,placeholderDates,endDate}' = 'DD-MM-YYYY';
