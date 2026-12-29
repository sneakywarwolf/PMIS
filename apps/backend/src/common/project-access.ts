import { User, UserRole } from '@prisma/client';

/** Which projects a user may open. Used wherever projects, or things inside them, are listed or searched. */
export function projectAccessWhere(user: User): any {
  if (user.role === UserRole.TESTER) return { testerId: user.id };
  if (user.role === UserRole.TEAM_LEAD || user.role === UserRole.AVP) {
    return { OR: [{ tlId: user.id }, { tester: { assignedTlId: user.id } }] };
  }
  return {};
}
