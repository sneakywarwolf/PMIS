import { NotificationsModule } from '../notifications/notifications.module';
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ReportsModule } from '../reports/reports.module';
import { SiteMapImportService } from './site-map/site-map-import.service';
import { SiteMapImportProcessor } from './site-map/site-map-import.processor';
import { SITE_MAP_IMPORT_QUEUE } from './site-map/site-map-import.types';
import { ProjectTransferService } from './transfer/project-transfer.service';
import { ProjectsService } from './projects.service';
import { ProjectsController } from './projects.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { ProjectPurgeModule } from '../common/project-purge.module';

@Module({
  imports: [PrismaModule, AuditModule, ProjectPurgeModule, NotificationsModule, ReportsModule, BullModule.registerQueue({ name: SITE_MAP_IMPORT_QUEUE })],
  controllers: [ProjectsController],
  providers: [ProjectsService, ProjectTransferService, SiteMapImportService, SiteMapImportProcessor],
  exports: [ProjectsService],
})
export class ProjectsModule {}
