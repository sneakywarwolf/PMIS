import { Module, forwardRef } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ReportsService } from './reports.service';
import { ReportsController } from './reports.controller';
import { StorageService } from './storage.service';
import { BulkTemplatesController } from './bulk-templates.controller';
import { BulkTemplatesService } from './bulk-templates.service';
import { DocxManipulatorService } from './docx-manipulator.service';
import { XlsxTemplateService } from './xlsx-template.service';
import { ReportGenerationProcessor } from './report-generation.processor';
import { REPORT_GENERATION_QUEUE } from './report-generation.types';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [
    PrismaModule,
    AuditModule,
    forwardRef(() => SettingsModule),
    BullModule.registerQueue({ name: REPORT_GENERATION_QUEUE }),
  ],
  controllers: [ReportsController, BulkTemplatesController],
  providers: [BulkTemplatesService, ReportsService, StorageService, DocxManipulatorService, XlsxTemplateService, ReportGenerationProcessor],
  exports: [ReportsService, StorageService, DocxManipulatorService],
})
export class ReportsModule {}
