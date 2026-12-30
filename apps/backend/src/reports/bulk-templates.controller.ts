import { BadRequestException, Body, Controller, Get, Param, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TemplateCategory, TemplateSubType, User } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { assertCan, Permission } from '../common/permissions';
import { BULK_MAX_TEMPLATES, BULK_ZIP_MAX_BYTES } from './bulk-templates';
import { BulkSelection, BulkTemplatesService } from './bulk-templates.service';
import { assertValidClassification } from './template-subtypes';

const zipUpload = () => FileInterceptor('file', { limits: { fileSize: BULK_ZIP_MAX_BYTES, files: 1 } });

function zipBuffer(file: Express.Multer.File | undefined): Buffer {
  if (!file?.buffer || !/\.zip$/i.test(file.originalname)) throw new BadRequestException('Choose a .zip file.');
  return file.buffer;
}

function parseSelections(raw: unknown): BulkSelection[] {
  let items: any;
  try {
    items = JSON.parse(String(raw));
  } catch {
    throw new BadRequestException('The list of templates to import is not valid.');
  }
  if (!Array.isArray(items) || items.length === 0 || items.length > BULK_MAX_TEMPLATES) {
    throw new BadRequestException('Select at least one template to import.');
  }
  return items.map((i) => {
    if (typeof i?.path !== 'string' || !Array.isArray(i.subTypes) || i.subTypes.length === 0 || i.subTypes.length > Object.keys(TemplateSubType).length) {
      throw new BadRequestException('Every template needs a Compliance Type and a Testing Type.');
    }
    if (!(Object.values(TemplateCategory) as unknown[]).includes(i.category)) throw new BadRequestException(`"${i.path}": choose a Compliance Type.`);
    for (const subType of i.subTypes) assertValidClassification(i.category, subType);
    // A file can be held back as a draft while the others are activated.
    return { path: i.path, category: i.category, subTypes: [...new Set<TemplateSubType>(i.subTypes)], activate: i.activate !== false };
  });
}

@ApiTags('Reports & Templates')
@Controller('reports/templates/bulk')
export class BulkTemplatesController {
  constructor(private readonly bulk: BulkTemplatesService) {}

  @Post('preview')
  @Permission('templates.upload')
  @UseInterceptors(zipUpload())
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'List the templates in a .zip with the types detected from their names (nothing is stored)' })
  preview(@UploadedFile() file: Express.Multer.File) {
    return this.bulk.preview(zipBuffer(file));
  }

  @Get('progress/:id')
  @Permission('templates.upload')
  @ApiOperation({ summary: 'How many templates of a running bulk import are done' })
  progress(@Param('id') id: string, @CurrentUser() user: User) {
    return { progress: this.bulk.progress(user.id, id) };
  }

  @Post('import')
  @Permission('templates.upload')
  @UseInterceptors(zipUpload())
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload the selected templates of a .zip, optionally activating those that pass validation' })
  import(
    @UploadedFile() file: Express.Multer.File,
    @Body() body: { items: string; activate?: string; effectiveFrom: string; progressId?: string },
    @CurrentUser() user: User,
    @Req() request: any,
  ) {
    const activate = String(body.activate) === 'true';
    if (activate) assertCan(user, 'templates.activate');
    const effectiveFrom = new Date(body.effectiveFrom);
    if (Number.isNaN(effectiveFrom.getTime())) throw new BadRequestException('Effective from must be a valid date');
    return this.bulk.import(zipBuffer(file), parseSelections(body.items), { activate, effectiveFrom }, {
      id: user.id,
      ipAddress: request.ip || 'unknown',
      userAgent: request.headers['user-agent'] || 'unknown',
    }, body.progressId);
  }
}
