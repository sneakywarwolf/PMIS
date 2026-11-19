import { PrismaService } from '../prisma/prisma.service';
import { NmapPortRecord } from './nmap-parser.util';

/**
 * Read-modify-write of a project's Port Results under a lock on the project row, so two imports (or an import and a
 * delete) running at the same moment are applied one after the other, each on the other's result: no lost update and
 * no duplicate row from both reading the same "before". `change` returns the new list (null = nothing to write).
 */
export async function updatePortResults<T>(
  prisma: PrismaService,
  projectId: string,
  change: (current: NmapPortRecord[]) => { next: NmapPortRecord[] | null; result: T },
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`;
    const row = await tx.project.findUnique({ where: { id: projectId }, select: { nmapPorts: true } });
    const { next, result } = change(((row?.nmapPorts as unknown) as NmapPortRecord[] | null) || []);
    if (next) await tx.project.update({ where: { id: projectId }, data: { nmapPorts: next as any } });
    return result;
  });
}
