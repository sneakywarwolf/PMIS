export const SITE_MAP_IMPORT_QUEUE = 'site-map-import';
export interface SiteMapImportJobData {
  importId: string;
}
/** Large imports queue up: this many run at once (each parses in its own worker thread). */
export const SITE_MAP_CONCURRENCY = Math.max(1, parseInt(process.env.SITE_MAP_CONCURRENCY || '', 10) || 1);
