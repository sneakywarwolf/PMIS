'use strict';
// Run in the backend folder with the services' environment. Reading every row of every table makes PostgreSQL report damaged
// pages; then each stored file the database refers to is looked for. Prints one JSON object.
const { createRequire } = require('module');
const { existsSync } = require('fs');
const path = require('path');

const need = createRequire(path.join(process.cwd(), 'package.json'));
const { PrismaClient } = need('@prisma/client');
const { objectPath } = require(path.join(process.cwd(), 'dist', 'src', 'reports', 'storage-name.js'));

(async () => {
  const prisma = new PrismaClient();
  const result = { tables: 0, rows: 0, files: 0, problems: [] };
  try {
    const tables = await prisma.$queryRawUnsafe(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`);
    for (const { name } of tables) {
      try {
        const [{ count }] = await prisma.$queryRawUnsafe(`SELECT count(t::text) AS count FROM "${name.replace(/"/g, '""')}" t`);
        result.tables++;
        result.rows += Number(count);
      } catch (error) {
        result.problems.push(`Table ${name} cannot be read: ${String(error.message).split('\n').pop()}`);
      }
    }
    const failed = await prisma.$queryRawUnsafe('SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL');
    for (const m of failed) result.problems.push(`Database upgrade ${m.name} did not finish.`);

    const keys = [
      ...(await prisma.reportTemplate.findMany({ select: { filePath: true } })).map((t) => t.filePath),
      ...(await prisma.reportGeneration.findMany({ select: { docxPath: true } })).map((r) => r.docxPath),
      ...(await prisma.pocStep.findMany({ select: { imagePath: true, extraImagePaths: true } })).flatMap((s) => [s.imagePath, ...s.extraImagePaths]),
    ].filter(Boolean);
    const missing = keys.filter((key) => !existsSync(objectPath(process.env.PMIS_FILES_DIR, key)));
    result.files = keys.length;
    if (missing.length) result.problems.push(`${missing.length} stored file(s) are missing, for example ${missing[0]}`);
  } catch (error) {
    result.problems.push(`The database could not be checked: ${String(error.message).split('\n').pop()}`);
  } finally {
    await prisma.$disconnect();
  }
  process.stdout.write(JSON.stringify(result));
})();
