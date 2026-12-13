import { createDb, runAsSystem } from "@mycellios/db";
import { bootstrapOwnerAccount } from "../owner-bootstrap.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const { prisma, pool } = createDb(required("DATABASE_URL"));
try {
  await runAsSystem("private account bootstrap", async () => {
    const result = await bootstrapOwnerAccount(prisma, {
      email: required("OWNER_EMAIL"),
      password: process.env.OWNER_PASSWORD,
      baseURL: process.env.BETTER_AUTH_URL ?? "",
      secret: process.env.BETTER_AUTH_SECRET ?? "",
    });
    if (result.verified) process.stdout.write("Account verified\n");
  });
} finally {
  await prisma.$disconnect();
  await pool.end();
}
