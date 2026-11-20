import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { SiteMapImportService } from './site-map-import.service';
import { SITE_MAP_CONCURRENCY, SITE_MAP_IMPORT_QUEUE, SiteMapImportJobData } from './site-map-import.types';

/** Imports queue here and run SITE_MAP_CONCURRENCY at a time; the parsing itself happens in a worker thread. */
@Processor(SITE_MAP_IMPORT_QUEUE, { concurrency: SITE_MAP_CONCURRENCY, lockDuration: 120_000 })
export class SiteMapImportProcessor extends WorkerHost {
  constructor(private readonly imports: SiteMapImportService) {
    super();
  }
  async process(job: Job<SiteMapImportJobData>): Promise<void> {
    await this.imports.process(job.data.importId);
  }
}
