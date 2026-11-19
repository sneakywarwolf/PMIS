import { Controller, Get, Post, Put, Delete, Body, Param, Req, UseGuards, UseInterceptors, UploadedFile, BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AttachmentSizeGuard, assertAttachmentSize, attachmentMulterLimits } from '../common/attachment-upload';
import { ApiTags, ApiOperation, ApiConsumes } from '@nestjs/swagger';
import { ProjectsService } from './projects.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

import { CreateProjectDto, UpdateProjectDto, ReassignProjectDto } from './dto/project.dto';
import { User, UserRole } from '@prisma/client';
import { parseNetworkScopeFile } from '../common/network-scope-import.util';
import { parseSiteMapFile } from '../common/site-map-import.util';
import { Permission } from '../common/permissions';

@ApiTags('Projects')
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Get()
  @Permission('projects.view')
  @ApiOperation({ summary: 'List projects (role-filtered)' })
  async findAll(@CurrentUser() user: User) {
    return this.projectsService.findAll(user);
  }

  // Declared before ':id' so "search" isn't treated as a project id.
  @Get('search')
  @Permission('projects.view')
  @ApiOperation({ summary: 'Projects the caller may open, for the Ctrl+K palette' })
  async search(@CurrentUser() user: User) {
    return this.projectsService.searchProjects(user);
  }

  @Get(':id')
  @Permission('projects.view')
  @ApiOperation({ summary: 'Get project by ID' })
  async findOne(@Param('id') id: string, @CurrentUser() user: User) {
    return this.projectsService.findOne(id, user);
  }

  @Post()
  @Permission('projects.create')
  @ApiOperation({ summary: 'Create new project' })
  async create(
    @Body() dto: CreateProjectDto,
    @CurrentUser() user: User,
    @Req() request: any,
  ) {
    const ipAddress = request.ip || 'unknown';
    const userAgent = request.headers['user-agent'] || 'unknown';
    
    // Testers create projects for themselves; TLs/Admin can specify
    const testerId = user.role === UserRole.TESTER ? user.id : user.id;
    const tlId = user.assignedTlId || user.id;
    
    return this.projectsService.create(dto, testerId, tlId, ipAddress, userAgent);
  }

  @Put(':id')
  @Permission('projects.edit')
  @ApiOperation({ summary: 'Update project' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateProjectDto,
    @CurrentUser() user: User,
    @Req() request: any,
  ) {
    const ipAddress = request.ip || 'unknown';
    const userAgent = request.headers['user-agent'] || 'unknown';
    return this.projectsService.update(id, dto, user, ipAddress, userAgent);
  }

  @Post(':id/reassign')
  @Permission('projects.reassign')
  @ApiOperation({ summary: 'Reassign project to another tester' })
  async reassign(
    @Param('id') id: string,
    @Body() dto: ReassignProjectDto,
    @CurrentUser() user: User,
    @Req() request: any,
  ) {
    const ipAddress = request.ip || 'unknown';
    const userAgent = request.headers['user-agent'] || 'unknown';
    return this.projectsService.reassign(id, dto, user, ipAddress, userAgent);
  }

  @Delete(':id')
  @Permission('projects.delete')
  @ApiOperation({ summary: 'Permanently delete a project and all related data (Admin only)' })
  async remove(@Param('id') id: string, @CurrentUser() actor: User, @Req() request: any) {
    const ipAddress = request.ip || 'unknown';
    const userAgent = request.headers['user-agent'] || 'unknown';
    return this.projectsService.remove(id, actor, ipAddress, userAgent);
  }

  // Stateless: validates and returns rows; the caller adds them to its scope table and saves with the project as usual.
  @Post('network-scope/parse')
  @Permission('projects.scope_import')
  @UseGuards(AttachmentSizeGuard('scope'))
  @UseInterceptors(FileInterceptor('file', attachmentMulterLimits('scope')))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Parse a Network Scope import file (.txt, .csv, .xlsx)' })
  async parseNetworkScope(@UploadedFile() file: Express.Multer.File, @Body('existing') existing?: string) {
    assertAttachmentSize('scope', file);
    let current: any[] = [];
    try {
      current = existing ? JSON.parse(existing) : [];
    } catch {
      // unreadable "existing" just means no rows to de-duplicate against
    }
    const rows = (Array.isArray(current) ? current : [])
      .filter((r) => r && typeof r.ip === 'string')
      .map((r) => ({ ip: r.ip, domainHostname: String(r.domainHostname ?? ''), purpose: '' }));
    return parseNetworkScopeFile(file, rows);
  }

  @Post(':id/site-map')
  @Permission('projects.scope_import')
  @UseGuards(AttachmentSizeGuard('siteMap'))
  @UseInterceptors(FileInterceptor('file', attachmentMulterLimits('siteMap')))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload the Site Map (.csv/.xlsx with Directory Name, File Name) of an SCR project; replaces the previous one' })
  async importSiteMap(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @CurrentUser() user: User) {
    assertAttachmentSize('siteMap', file);
    return this.projectsService.importSiteMap(id, file, user);
  }

  @Post(':id/ports/delete')
  @Permission('projects.port_delete')
  @ApiOperation({ summary: 'Delete the selected Port Results of a Network project (one or many, all-or-nothing)' })
  async deletePortResults(@Param('id') id: string, @Body('ids') ids: string[], @CurrentUser() user: User, @Req() request: any) {
    if (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string')) throw new BadRequestException('ids must be a list of port result ids');
    return this.projectsService.deletePortResults(id, ids, user, request.ip || 'unknown', request.headers['user-agent'] || 'unknown');
  }

  @Post(':id/nmap-import')
  @Permission('projects.scope_import')
  @UseGuards(AttachmentSizeGuard('nmap'))
  @UseInterceptors(FileInterceptor('file', attachmentMulterLimits('nmap')))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Import an Nmap XML port scan into a Network project' })
  async importNmapScan(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: User,
  ) {
    assertAttachmentSize('nmap', file);
    return this.projectsService.importNmapScan(id, file, user);
  }
}
