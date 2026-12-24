/* global process, console */

import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { Client } from "pg";

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email || process.argv.length > 3) {
    throw new Error("Give the account's email address, for example: node reset-password.mjs you@example.com");
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");

  const password = randomBytes(12).toString("base64url");
  const passwordHash = await hashPassword(password);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  try {
    await client.query("BEGIN");
    const { rows: [user] } = await client.query("SELECT id FROM users WHERE email = $1", [email]);
    if (!user) throw new Error(`No account uses ${email}`);

    await client.query("DELETE FROM sessions WHERE user_id = $1", [user.id]);
    await client.query(
      "DELETE FROM verifications WHERE value = $1 AND identifier LIKE 'reset-password:%'",
      [user.id],
    );
    const { rowCount } = await client.query(
      "UPDATE accounts SET password = $2, updated_at = now() WHERE user_id = $1 AND provider_id = 'credential'",
      [user.id, passwordHash],
    );
    if (!rowCount) {
      await client.query(
        "INSERT INTO accounts (id, user_id, account_id, provider_id, password) VALUES ($1, $2, $2, 'credential', $3)",
        [randomUUID(), user.id, passwordHash],
      );
    }
    await client.query("COMMIT");
  } finally {
    await client.end();
  }

  console.log(`Password reset for ${email}. Every device has been signed out.`);
  console.log(`Temporary password: ${password}`);
  console.log("Sign in with it, then choose your own in Settings > Password.");
}

main().catch((error) => {
  console.error("Password not reset:", error instanceof Error ? error.message : error);
  process.exit(1);
});
