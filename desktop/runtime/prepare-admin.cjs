'use strict';
// Run in the backend folder before the API starts. Gives the single local user a working Admin account with this launch's
// password, whatever state it was left in. Profile details (name, designation: they appear in reports) are not touched.
const { createRequire } = require('module');
const path = require('path');

const need = createRequire(path.join(process.cwd(), 'package.json'));
const { PrismaClient } = need('@prisma/client');
const argon2 = need('argon2');
const contactRules = require('./contacts.cjs');

(async () => {
  const prisma = new PrismaClient();
  try {
    const passwordHash = await argon2.hash(process.env.ADMIN_PASSWORD, { type: argon2.argon2id });
    await prisma.user.update({
      where: { username: 'admin' },
      data: { passwordHash, role: 'ADMIN', isActive: true, deletedAt: null, isForcePasswordChange: false },
    });
    for (const statement of contactRules) await prisma.$executeRawUnsafe(statement);
  } finally {
    await prisma.$disconnect();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
