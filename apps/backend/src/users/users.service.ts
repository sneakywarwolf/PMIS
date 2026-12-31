import { assertCan } from '../common/permissions';
import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { RedisService } from '../redis/redis.service';
import { validateCsvHeaders, parseCsv } from '../common/csv-validation.util';
import { User, UserRole } from '@prisma/client';
import * as argon2 from 'argon2';
import { randomInt } from 'crypto';
import { CreateUserDto, UpdateUserDto } from '../auth/dto/auth.dto';

// Roles that can lead a team (be assigned testers). Admins can act as team leads too.
const TL_ROLES: UserRole[] = [UserRole.TEAM_LEAD, UserRole.AVP, UserRole.ADMIN];

/**
 * Settings > RBAC lets an Admin hand user-management features to other roles. That must never become a route to
 * higher privilege or to other teams: a non-Admin (or an unknown caller) may only create users as Testers of their own
 * team, and may only edit, reset or deactivate Testers assigned to them: the same scope findOne/findAll apply.
 */
function assertMayAssignRole(actorRole: string | undefined, role: string | undefined) {
  if (actorRole !== UserRole.ADMIN && role !== undefined && role !== UserRole.TESTER) {
    throw new ForbiddenException('You can only manage Tester accounts.');
  }
}
function assertMayManageTarget(actorRole: string | undefined, actorId: string, target: { role: string; assignedTlId?: string | null }) {
  if (actorRole === UserRole.ADMIN) return;
  if (target.role !== UserRole.TESTER || target.assignedTlId !== actorId) {
    throw new ForbiddenException('You can only manage Tester accounts assigned to you.');
  }
}

/** Phone numbers saved without a country code get +91. Blank stays blank. */
export const withDefaultPrefix = (phone?: string | null) => {
  const p = phone?.trim();
  return p ? (p.startsWith('+') ? p : `+91 ${p}`) : phone;
};

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private auditService: AuditService,
    private notificationsService: NotificationsService,
    private settingsService: SettingsService,
    private redisService: RedisService,
  ) {}

  async findAll(requestingUser: User) {
    const where: any = {
      // Deleted users stay visible for a 24h grace period (undo via
      // Activate), then drop out of the list entirely.
      OR: [{ deletedAt: null }, { deletedAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) } }],
    };

    if (requestingUser.role === UserRole.TEAM_LEAD || requestingUser.role === UserRole.AVP) {
      where.assignedTlId = requestingUser.id;
    } else if (requestingUser.role !== UserRole.ADMIN) {
      // A Tester granted users.list sees their own team. Without a Team Lead that is only themselves: filtering on
      // "no lead" would list every unassigned account, Admins included.
      const lead = requestingUser.assignedTlId;
      where.AND = lead ? { OR: [{ id: requestingUser.id }, { id: lead }, { assignedTlId: lead }] } : { id: requestingUser.id };
    }

    const users = await this.prisma.user.findMany({
      where,
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        fullName: true,
        phone: true,
        designation: true,
        assignedTlId: true,
        managerId: true,
        isActive: true,
        deletedAt: true,
        isForcePasswordChange: true,
        createdAt: true,
        lastLoginAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return users;
  }

  async findOne(id: string, requestingUser: User) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        fullName: true,
        phone: true,
        designation: true,
        assignedTlId: true,
        managerId: true,
        isActive: true,
        isForcePasswordChange: true,
        createdAt: true,
        lastLoginAt: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (requestingUser.role === UserRole.TEAM_LEAD || requestingUser.role === UserRole.AVP) {
      if (user.role !== UserRole.TESTER || user.assignedTlId !== requestingUser.id) {
        throw new NotFoundException('User not found');
      }
    } else if (requestingUser.role !== UserRole.ADMIN && user.id !== requestingUser.id) {
      const lead = requestingUser.assignedTlId;
      if (!lead || (user.id !== lead && user.assignedTlId !== lead)) throw new NotFoundException('User not found');
    }

    return user;
  }

  async create(dto: CreateUserDto, adminId: string, ipAddress: string, userAgent: string, actorRole?: string) {
    assertMayAssignRole(actorRole, dto.role);
    if (actorRole !== UserRole.ADMIN) {
      if (dto.assignedTlId && dto.assignedTlId !== adminId) throw new ForbiddenException('You can only add Testers to your own team.');
      dto = { ...dto, assignedTlId: adminId };
    }
    const existing = await this.prisma.user.findFirst({
      // Case-insensitive: login also matches emails ignoring case, so two accounts differing only by case would be ambiguous.
      where: {
        OR: [{ username: { equals: dto.username, mode: 'insensitive' } }, { email: { equals: dto.email, mode: 'insensitive' } }],
      },
    });

    if (existing) {
      throw new BadRequestException('Username or email already exists');
    }

    if (dto.role === UserRole.TESTER && dto.assignedTlId) {
      const tl = await this.prisma.user.findUnique({
        where: { id: dto.assignedTlId },
      });
      if (!tl || !TL_ROLES.includes(tl.role)) {
        throw new BadRequestException('Invalid team lead assignment');
      }
    }

    // Random one-time password, shown to the admin once; the user must change
    // it on first login (isForcePasswordChange, enforced in JwtAuthGuard).
    const tempPassword = await this.newTempPassword();
    const passwordHash = await this.hashPassword(tempPassword);

    const user = await this.prisma.user.create({
      data: {
        username: dto.username,
        email: dto.email,
        passwordHash,
        role: dto.role,
        fullName: dto.fullName,
        phone: withDefaultPrefix(dto.phone),
        designation: dto.designation,
        assignedTlId: dto.role === UserRole.TESTER ? dto.assignedTlId : null,
        managerId: dto.managerId || null,
        isForcePasswordChange: true,
      },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        fullName: true,
        assignedTlId: true,
        isActive: true,
        createdAt: true,
      },
    });

    await this.auditService.log({
      actorId: adminId,
      action: 'USER_CREATED',
      targetType: 'USER',
      targetId: user.id,
      ipAddress,
      userAgent,
      details: { username: user.username, role: user.role },
    });

    // Notify new user
    await this.notificationsService.create({
      userId: user.id,
      type: 'USER_CREATED',
      title: 'Welcome to STT',
      message: `Your account has been created with role: ${user.role}. Please login and change your password.`,
    });

    // Notify admins/TLs
    await this.notificationsService.notifyAdminsAndTLs({
      type: 'USER_CREATED',
      title: 'New User Created',
      message: `User "${user.username}" (${user.role}) was created by admin.`,
      relatedId: user.id,
      excludeUserId: adminId,
    });

    return { ...user, tempPassword };
  }

  async update(id: string, dto: UpdateUserDto, adminId: string, ipAddress: string, userAgent: string, actorRole?: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    assertMayManageTarget(actorRole, adminId, user);
    assertMayAssignRole(actorRole, dto.role);
    // Turning an account on or off is its own permission, also when it arrives as part of an edit.
    if (dto.isActive !== undefined && dto.isActive !== user.isActive) {
      assertCan({ role: actorRole }, dto.isActive ? 'users.activate' : 'users.deactivate');
    }
    if (actorRole !== UserRole.ADMIN && dto.assignedTlId !== undefined && dto.assignedTlId !== adminId) {
      throw new ForbiddenException('You can only keep Testers in your own team.');
    }

    // Check for duplicate username/email on other users
    if (dto.username || dto.email) {
      const duplicate = await this.prisma.user.findFirst({
        where: {
          OR: [
            ...(dto.username ? [{ username: { equals: dto.username, mode: 'insensitive' as const } }] : []),
            ...(dto.email ? [{ email: { equals: dto.email, mode: 'insensitive' as const } }] : []),
          ],
          id: { not: id },
        },
      });
      if (duplicate) {
        throw new BadRequestException('Username or email already exists');
      }
    }

    const updateData: any = {};
    if (dto.username) updateData.username = dto.username;
    if (dto.email) updateData.email = dto.email;
    if (dto.role) updateData.role = dto.role;
    if (dto.assignedTlId !== undefined) {
      if (dto.role === UserRole.TESTER || user.role === UserRole.TESTER) {
        updateData.assignedTlId = dto.assignedTlId || null;
      }
    }
    if (dto.fullName !== undefined) updateData.fullName = dto.fullName;
    if (dto.phone !== undefined) updateData.phone = withDefaultPrefix(dto.phone);
    if (dto.designation !== undefined) updateData.designation = dto.designation;
    if (dto.managerId !== undefined) updateData.managerId = dto.managerId || null;
    if (dto.isActive !== undefined) {
      updateData.isActive = dto.isActive;
      if (dto.isActive) updateData.deletedAt = null;
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        fullName: true,
        phone: true,
        designation: true,
        assignedTlId: true,
        managerId: true,
        isActive: true,
        updatedAt: true,
      },
    });

    if (dto.isActive === false) await this.endSessions(id);

    await this.auditService.log({
      actorId: adminId,
      action: 'USER_UPDATED',
      targetType: 'USER',
      targetId: id,
      ipAddress,
      userAgent,
      details: updateData,
    });

    // Notify the user whose profile was updated
    await this.notificationsService.create({
      userId: id,
      type: 'USER_UPDATED',
      title: 'Profile Updated',
      message: `Your profile was updated by an admin.`,
    });

    return updated;
  }

  async forcePasswordReset(userId: string, adminId: string, ipAddress: string, userAgent: string, actorRole?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    assertMayManageTarget(actorRole, adminId, user);

    const { settings } = await this.settingsService.get();
    const tempPassword = this.generateSecurePassword(
      settings.security.passwordMinLength,
      settings.security.passwordRequireComplexity,
    );
    const passwordHash = await argon2.hash(tempPassword, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });

    // A forced change needs no current password, so no session that predates the reset (e.g. stolen) may pick the new one.
    // Ended before the write, so none survives the gap; and again after it, for a sign-in that started in between.
    await this.redisService.bumpSessionGeneration(userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        isForcePasswordChange: true,
      },
    });
    await this.endSessions(userId);

    await this.auditService.log({
      actorId: adminId,
      action: 'ADMIN_OVERRIDE',
      targetType: 'USER',
      targetId: userId,
      ipAddress,
      userAgent,
      details: { action: 'password_reset' },
    });

    return { tempPassword };
  }

  private async endSessions(userId: string): Promise<void> {
    await this.redisService.bumpSessionGeneration(userId);
    await this.redisService.revokeAllUserTokens(userId);
    await this.redisService.clearActiveSession(userId);
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        assignedTl: { select: { id: true, username: true, fullName: true } },
        manager: { select: { id: true, username: true, fullName: true } },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      phone: user.phone,
      designation: user.designation,
      teamLead: user.assignedTl,
      manager: user.manager,
      isForcePasswordChange: user.isForcePasswordChange,
    };
  }

  async updateProfile(userId: string, dto: { fullName?: string; phone?: string; designation?: string }) {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.fullName !== undefined && { fullName: dto.fullName }),
        ...(dto.phone !== undefined && { phone: withDefaultPrefix(dto.phone) }),
        ...(dto.designation !== undefined && { designation: dto.designation }),
      },
      select: {
        id: true,
        username: true,
        email: true,
        fullName: true,
        phone: true,
        designation: true,
      },
    });
  }

  async softDelete(id: string, adminId: string, ipAddress: string, userAgent: string, actorRole?: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    assertMayManageTarget(actorRole, adminId, user);

    // Data is purged by the retention cron after the 24h grace period expires
    // (see RetentionService.deleteExpiredUsers), not here — reactivating
    // within the window must restore the user with data fully intact.
    await this.prisma.user.update({
      where: { id },
      data: { isActive: false, deletedAt: new Date() },
    });
    await this.endSessions(id); // so that a reactivation does not revive them

    await this.auditService.log({
      actorId: adminId,
      action: 'USER_DELETED',
      targetType: 'USER',
      targetId: id,
      ipAddress,
      userAgent,
      details: { gracePeriodHours: 24 },
    });

    // Let the people responsible for this user know the 24h undo window is open.
    const label = user.fullName || user.username;
    for (const recipientId of new Set([user.assignedTlId, user.managerId])) {
      if (!recipientId || recipientId === adminId) continue;
      await this.notificationsService.create({
        userId: recipientId,
        type: 'USER_UPDATED',
        title: 'User scheduled for deletion',
        message: `${label} was deleted by an admin. Their data is permanently removed in 24 hours unless an admin reactivates them.`,
      });
    }

    return {
      message: 'User deactivated. Data will be permanently deleted in 24 hours unless reactivated.',
    };
  }

  /**
   * The caller's own team, safe for any role: names and designations only (no email/phone),
   * and only people on the caller's team. A tester's team is their lead's; a lead's is their own.
   */
  async getMyTeam(user: Pick<User, 'id' | 'role' | 'assignedTlId'>) {
    const leadId = user.role === UserRole.TESTER ? user.assignedTlId : user.id;
    if (!leadId) return null;

    const person = { id: true, fullName: true, username: true, designation: true } as const;
    const [lead, members] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: leadId }, select: { ...person, manager: { select: person } } }),
      this.prisma.user.findMany({ where: { assignedTlId: leadId, isActive: true }, select: person, orderBy: { fullName: 'asc' } }),
    ]);
    if (!lead || (user.role !== UserRole.TESTER && members.length === 0)) return null;

    const shape = (u: { id: string; fullName: string | null; username: string; designation: string | null }) => ({
      id: u.id,
      name: u.fullName || u.username,
      designation: u.designation,
    });
    return {
      teamLead: shape(lead),
      manager: lead.manager ? shape(lead.manager) : null,
      members: members.map((m) => ({ ...shape(m), isMe: m.id === user.id })),
      iAmLead: leadId === user.id,
    };
  }

  async getTeamHierarchy() {
    const teamLeads = await this.prisma.user.findMany({
      where: { role: { in: TL_ROLES }, isActive: true },
      select: {
        id: true,
        username: true,
        email: true,
        testers: {
          where: { isActive: true },
          select: {
            id: true,
            username: true,
            email: true,
            role: true,
          },
        },
      },
    });

    return teamLeads;
  }

  async getTeamLeads() {
    return this.prisma.user.findMany({
      where: { role: { in: TL_ROLES }, isActive: true },
      select: {
        id: true,
        username: true,
        fullName: true,
        email: true,
      },
      orderBy: { username: 'asc' },
    });
  }

  async getManagers() {
    return this.prisma.user.findMany({
      where: { role: UserRole.AVP, isActive: true },
      select: {
        id: true,
        username: true,
        fullName: true,
        email: true,
      },
      orderBy: { username: 'asc' },
    });
  }

  private async newTempPassword(): Promise<string> {
    const { settings } = await this.settingsService.get();
    return this.generateSecurePassword(settings.security.passwordMinLength, settings.security.passwordRequireComplexity);
  }

  private hashPassword(password: string) {
    return argon2.hash(password, { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 });
  }

  /**
   * Temp password sized to the admin-configured policy (security.passwordMinLength).
   * When complexity is required, one character from each class is guaranteed so
   * the temp password itself satisfies the policy. Uses crypto.randomInt (CSPRNG).
   */
  private generateSecurePassword(length: number, requireComplexity: boolean): string {
    const classes = ['abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789', '!@#$%^&*'];
    const charset = classes.join('');
    const pick = (set: string) => set[randomInt(set.length)];

    const chars = requireComplexity ? classes.map(pick) : [];
    while (chars.length < length) chars.push(pick(charset));
    // Fisher–Yates so the guaranteed characters aren't always first.
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  }

  // ─── Bulk Upload ───

  private readonly USER_CSV_HEADERS = ['S.No', 'Full Name', 'Email', 'Mobile', 'Designation', 'Role', 'Team Lead', 'Manager'];

  getSampleCsv(): string {
    const headers = this.USER_CSV_HEADERS.join(',');
    const sampleRow = [
      '1',
      'John Doe',
      'john.doe@example.com',
      '+91-9876543210',
      'Senior Security Analyst',
      'Tester',
      'Alice Smith',
      'Bob Johnson',
    ].map(v => this.escapeCsv(v)).join(',');
    return `${headers}\n${sampleRow}\n`;
  }

  async bulkUpload(csvContent: string, adminId: string, ipAddress: string, userAgent: string, actorRole?: string) {
    const allRows = parseCsv(csvContent.trim());
    if (allRows.length < 2) {
      throw new BadRequestException('CSV file is empty or missing data rows.');
    }

    const headers = allRows[0].map(h => h.trim());

    // Validate headers by name before reading any data row — order doesn't
    // matter since `get()` below looks columns up by header name.
    validateCsvHeaders(headers, this.USER_CSV_HEADERS);
    const normalize = (h: string) => h.toLowerCase().replace(/\s+/g, '').replace(/[-_]/g, '');

    const get = (expectedHeader: string, cols: string[]) => {
      const idx = headers.findIndex(h => normalize(h) === normalize(expectedHeader));
      return idx >= 0 ? cols[idx]?.trim() : '';
    };

    // Pre-fetch all active users for name lookups
    const allUsers = await this.prisma.user.findMany({
      where: { isActive: true },
      select: { id: true, fullName: true, username: true, email: true, role: true },
    });

    const allExistingEmails = new Set(allUsers.map(u => u.email.toLowerCase()));
    const allExistingUsernames = new Set(allUsers.map(u => u.username.toLowerCase()));

    const results = { added: 0, skipped: 0, errors: [] as string[], credentials: [] as { fullName: string; email: string; username: string; tempPassword: string }[] };

    for (let i = 1; i < allRows.length; i++) {
      const cols = allRows[i];
      if (cols.length === 1 && cols[0].trim() === '') continue; // blank line

      if (cols.length > headers.length) {
        results.errors.push(`Row ${i + 1}: has ${cols.length} column(s) but the header row has ${headers.length}. Check for an unescaped comma or unquoted value in that row.`);
        continue;
      }
      // Excel/Sheets often drop trailing commas for empty trailing cells —
      // pad those back out rather than rejecting a row that's only short
      // at the end.
      while (cols.length < headers.length) cols.push('');
      const fullName = get('Full Name', cols);
      const email = get('Email', cols);
      const mobile = get('Mobile', cols);
      const designation = get('Designation', cols);
      const roleStr = get('Role', cols);
      const tlName = get('Team Lead', cols);
      const managerName = get('Manager', cols);

      const requiredFields: [string, string][] = [['Full Name', fullName], ['Email', email], ['Role', roleStr]];
      const emptyFields = requiredFields.filter(([, value]) => !value).map(([label]) => label);
      if (emptyFields.length > 0) {
        results.errors.push(`Row ${i + 1}: Missing required field(s): ${emptyFields.join(', ')}.`);
        continue;
      }

      // Skip if email already exists
      if (allExistingEmails.has(email.toLowerCase())) {
        results.skipped++;
        continue;
      }

      // Map role
      const role = this.mapRole(roleStr);
      if (!role) {
        results.errors.push(`Row ${i + 1}: Invalid role "${roleStr}". Valid: Admin, AVP, Team Lead, Tester.`);
        continue;
      }
      if (role !== UserRole.TESTER && actorRole !== UserRole.ADMIN) {
        results.errors.push(`Row ${i + 1}: You can only add Tester accounts.`);
        continue;
      }

      // Generate username from email prefix
      let username = email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
      let originalUsername = username;
      let suffix = 1;
      while (allExistingUsernames.has(username.toLowerCase())) {
        username = `${originalUsername}${suffix}`;
        suffix++;
      }
      allExistingUsernames.add(username.toLowerCase());

      // Look up TL by full name (case-insensitive, active, role TEAM_LEAD or AVP)
      let assignedTlId: string | null = null;
      if (tlName) {
        const tl = allUsers.find(u =>
          u.fullName?.toLowerCase() === tlName.toLowerCase() &&
          TL_ROLES.includes(u.role)
        );
        if (tl) assignedTlId = tl.id;
      }
      if (actorRole !== UserRole.ADMIN) assignedTlId = adminId; // non-Admins add Testers to their own team only

      // Look up Manager by full name (case-insensitive, active, role AVP)
      let managerId: string | null = null;
      if (managerName) {
        const mgr = allUsers.find(u =>
          u.fullName?.toLowerCase() === managerName.toLowerCase() &&
          u.role === UserRole.AVP
        );
        if (mgr) managerId = mgr.id;
      }

      const tempPassword = await this.newTempPassword();
      const passwordHash = await this.hashPassword(tempPassword);

      try {
        await this.prisma.user.create({
          data: {
            username,
            email,
            passwordHash,
            role,
            fullName,
            phone: withDefaultPrefix(mobile) || null,
            designation: designation || null,
            assignedTlId: role === UserRole.TESTER ? assignedTlId : null,
            managerId,
            isForcePasswordChange: true,
          },
        });
        results.added++;
        results.credentials.push({ fullName, email, username, tempPassword });
      } catch (error: any) {
        results.errors.push(`Row ${i + 1}: ${error.message || 'Failed to create user'}`);
      }
    }

    // Audit log
    if (results.added > 0) {
      await this.auditService.log({
        actorId: adminId,
        action: 'ADMIN_OVERRIDE',
        targetType: 'USER',
        ipAddress,
        userAgent,
        details: { action: 'bulk_upload', added: results.added, skipped: results.skipped },
      });
    }

    return results;
  }

  private mapRole(roleStr: string): UserRole | null {
    const normalized = roleStr.toLowerCase().replace(/\s+/g, '').replace(/[-_]/g, '');
    if (normalized === 'admin') return UserRole.ADMIN;
    if (normalized === 'avp') return UserRole.AVP;
    if (normalized === 'teamlead' || normalized === 'tl') return UserRole.TEAM_LEAD;
    if (normalized === 'tester') return UserRole.TESTER;
    return null;
  }

  private escapeCsv(value: string): string {
    if (!value) return '';
    // Neutralize CSV/formula injection — a leading =, +, -, @, tab, or CR is
    // interpreted as a formula by Excel/Sheets when the file is reopened.
    if (/^[=+\-@\t\r]/.test(value)) value = `'${value}`;
    const needsQuotes = /[",\r\n]/.test(value);
    const escaped = value.replace(/"/g, '""');
    return needsQuotes ? `"${escaped}"` : escaped;
  }
}
