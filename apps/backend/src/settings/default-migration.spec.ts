import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_SETTINGS } from './settings.defaults';

// The migration that moves stored old defaults must move them to what the defaults are.
describe('new default colours and dates reach saved settings', () => {
  const sql = readFileSync(join(__dirname, '../../prisma/migrations/20261229000000_new_default_colours_and_dates/migration.sql'), 'utf8');
  const sets = new Map([...sql.matchAll(/jsonb_set\("data", '\{([^}]+)\}', '"([^"]+)"'\)/g)].map((m) => [m[1], m[2]]));

  it('covers every severity colour and both date formats, with the current values', () => {
    for (const [severity, colour] of Object.entries(DEFAULT_SETTINGS.workflow.severityColors)) {
      expect(sets.get(`workflow,severityColors,${severity}`)).toBe(colour);
    }
    expect(sets.get('formatting,reportDateFormat')).toBe(DEFAULT_SETTINGS.formatting.reportDateFormat);
    expect(sets.get('formatting,placeholderDates,endDate')).toBe(DEFAULT_SETTINGS.formatting.placeholderDates.endDate);
  });
});
