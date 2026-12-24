import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { sessions, users, verifications } from "@/db/schema";

const ORIGIN = "https://sika.example.com";
const OLD_PASSWORD = "old-password-123";
const NEW_PASSWORD = "new-password-456";

/** A mail server that can hold its greeting to imitate slow delivery. */
function startMailServer() {
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  let held: Array<() => void> | null = null;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    let inData = false;
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      while (true) {
        const end = inData ? buffer.indexOf("\r\n.\r\n") : buffer.indexOf("\r\n");
        if (end === -1) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          messages.push(part.replace(/=\r\n/g, "").replace(/=3D/g, "="));
          inData = false;
          socket.write("250 queued\r\n");
        } else if (part === "DATA") {
          inData = true;
          socket.write("354 go\r\n");
        } else if (part === "QUIT") {
          socket.end("221 bye\r\n");
        } else {
          socket.write("250 ok\r\n");
        }
      }
    });
    const greet = () => socket.write("220 ready\r\n");
    if (held) held.push(greet);
    else greet();
  });
  return {
    messages,
    listen: () => new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    }),
    hold: () => { held = []; },
    release: () => {
      held?.forEach((greet) => greet());
      held = null;
    },
    close: () => {
      sockets.forEach((socket) => socket.destroy());
      server.close();
    },
  };
}

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the email");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("password change and reset", () => {
  const mail = startMailServer();
  let auth: typeof import("./auth").auth;
  let userId: string;
  let email: string;
  let nextIp = 1;

  before(async () => {
    const port = await mail.listen();
    // Better Auth enables its rate limits only in production.
    Object.assign(process.env, {
      NODE_ENV: "production",
      BETTER_AUTH_SECRET: "password-reset-test-secret-0123456789",
      PUBLIC_URL: ORIGIN,
      SMTP_URL: `smtp://127.0.0.1:${port}`,
      SMTP_FROM: "Sika <sika@example.com>",
    });
    ({ auth } = await import("./auth"));
  });

  after(() => mail.close());

  function request(path: string, body?: object, options: { cookie?: string; ip?: string } = {}) {
    return auth.handler(new Request(`${ORIGIN}/api/auth${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        "x-forwarded-for": options.ip ?? `192.0.2.${nextIp++}`,
        ...(options.cookie ? { Cookie: options.cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }));
  }

  async function signIn(password: string) {
    const response = await request("/sign-in/email", { email, password });
    const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    return { status: response.status, cookie };
  }

  async function isSignedIn(cookie: string) {
    return (await (await request("/get-session", undefined, { cookie })).json()) !== null;
  }

  async function requestLink() {
    const count = mail.messages.length;
    assert.equal((await request("/request-password-reset", { email })).status, 200);
    await waitFor(() => mail.messages.length > count);
    const link = mail.messages.at(-1)!.match(/https:\/\/\S+\/api\/auth\/reset-password\/\S+/)![0];
    return new URL(link);
  }

  const tokenFrom = (link: URL) => link.pathname.split("/").at(-1)!;

  beforeEach(async () => {
    mail.messages.length = 0;
    userId = crypto.randomUUID();
    email = `password-${userId}@example.com`;
    const context = await auth.$context;
    await db.insert(users).values({ id: userId, name: "Password tester", email });
    await context.internalAdapter.createAccount({
      userId,
      accountId: userId,
      providerId: "credential",
      password: await context.password.hash(OLD_PASSWORD),
    });
  });

  afterEach(async () => {
    mail.release();
    await db.delete(verifications).where(eq(verifications.value, userId));
    await db.delete(users).where(eq(users.id, userId));
  });

  it("changes the password only with the current one, keeping just this device signed in", async () => {
    const { cookie } = await signIn(OLD_PASSWORD);
    const other = await signIn(OLD_PASSWORD);
    const link = await requestLink();
    const change = (currentPassword: string) => request(
      "/change-password",
      { currentPassword, newPassword: NEW_PASSWORD, revokeOtherSessions: true },
      { cookie },
    );

    const refused = await change("wrong-password");
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).code, "INVALID_PASSWORD");
    assert.equal(await isSignedIn(other.cookie), true);

    const changed = await change(OLD_PASSWORD);
    assert.equal(changed.status, 200);
    const renewed = changed.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    assert.equal(await isSignedIn(renewed), true);
    assert.equal(await isSignedIn(other.cookie), false);
    assert.equal((await signIn(OLD_PASSWORD)).status, 401);
    assert.equal((await signIn(NEW_PASSWORD)).status, 200);

    const staleLink = await request("/reset-password", {
      token: tokenFrom(link),
      newPassword: "another-password-789",
    });
    assert.equal(staleLink.status, 400, "a link requested before the change stops working");
  });

  it("requires a session to change a password", async () => {
    const response = await request("/change-password", {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    assert.equal(response.status, 401);
  });

  it("resets by email once, signing out every device and cancelling other links", async () => {
    const { cookie } = await signIn(OLD_PASSWORD);
    const otherLink = await requestLink();
    const link = await requestLink();
    assert.equal(link.origin, ORIGIN);

    const landing = await request(`${link.pathname.replace("/api/auth", "")}${link.search}`);
    assert.equal(
      landing.headers.get("location"),
      `${ORIGIN}/auth/reset-password?token=${tokenFrom(link)}`,
    );

    const reset = (token: string, newPassword: string) =>
      request("/reset-password", { token, newPassword });
    assert.equal((await reset(tokenFrom(link), "short")).status, 400);
    assert.equal((await reset(tokenFrom(link), NEW_PASSWORD)).status, 200);
    assert.equal(await isSignedIn(cookie), false);
    assert.equal((await signIn(OLD_PASSWORD)).status, 401);
    assert.equal((await signIn(NEW_PASSWORD)).status, 200);

    assert.equal((await reset(tokenFrom(link), OLD_PASSWORD)).status, 400);
    assert.equal((await reset(tokenFrom(otherLink), OLD_PASSWORD)).status, 400);
  });

  it("keeps where to go after signing in, but not a different landing page", async () => {
    const landingFor = async (redirectTo: string) => {
      const count = mail.messages.length;
      await request("/request-password-reset", { email, redirectTo });
      await waitFor(() => mail.messages.length > count);
      return new URL(mail.messages.at(-1)!.match(/https:\/\/\S+\/api\/auth\/reset-password\/\S+/)![0])
        .searchParams.get("callbackURL");
    };
    const invitation = encodeURIComponent("/auth/signup?invite=abc");
    assert.equal(
      await landingFor(`/auth/reset-password?callbackUrl=${invitation}`),
      `/auth/reset-password?callbackUrl=${invitation}`,
    );
    assert.equal(
      await landingFor(`/somewhere-else?callbackUrl=${encodeURIComponent("https://evil.example")}`),
      "/auth/reset-password",
    );
  });

  it("refuses an expired link", async () => {
    const link = await requestLink();
    await db
      .update(verifications)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(verifications.value, userId));

    const landing = await request(`${link.pathname.replace("/api/auth", "")}${link.search}`);
    assert.equal(
      landing.headers.get("location"),
      `${ORIGIN}/auth/reset-password?error=INVALID_TOKEN`,
    );
    const reset = await request("/reset-password", {
      token: tokenFrom(link),
      newPassword: NEW_PASSWORD,
    });
    assert.equal(reset.status, 400);
    assert.equal((await signIn(OLD_PASSWORD)).status, 200);
  });

  it("answers the same for unknown addresses, without waiting for the mail server", async () => {
    mail.hold();
    const known = await request("/request-password-reset", { email });
    const unknown = await request("/request-password-reset", { email: `nobody-${userId}@example.com` });
    assert.equal(mail.messages.length, 0, "the answer does not wait for delivery");
    assert.equal(known.status, unknown.status);
    assert.equal(await known.text(), await unknown.text());

    mail.release();
    await waitFor(() => mail.messages.length === 1);
    assert.match(mail.messages[0], new RegExp(`To: ${email}`));
  });

  it("limits reset requests per IP address and reset emails per account", async () => {
    const ip = "198.51.100.7";
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const body = { email: `nobody-${attempt}-${userId}@example.com` };
      statuses.push((await request("/request-password-reset", body, { ip })).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);

    for (let attempt = 0; attempt < 3; attempt += 1) await requestLink();
    assert.equal((await request("/request-password-reset", { email })).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(mail.messages.length, 3, "a fourth email is not sent, and the answer does not say so");
  });

  it("lets the host reset a password from the command line", async () => {
    const { cookie } = await signIn(OLD_PASSWORD);
    const link = await requestLink();
    const run = (address: string) => promisify(execFile)(
      process.execPath,
      ["scripts/reset-password.mjs", address],
    );

    await assert.rejects(run(`nobody-${userId}@example.com`), /No account uses/);
    assert.equal(await isSignedIn(cookie), true);

    const { stdout } = await run(email.toUpperCase());
    const temporaryPassword = stdout.match(/^Temporary password: (\S+)$/m)![1];
    assert.equal(await isSignedIn(cookie), false);
    assert.equal((await db.select().from(sessions).where(eq(sessions.userId, userId))).length, 0);
    assert.equal((await signIn(OLD_PASSWORD)).status, 401);
    assert.equal((await signIn(temporaryPassword)).status, 200);
    const staleLink = await request("/reset-password", {
      token: tokenFrom(link),
      newPassword: NEW_PASSWORD,
    });
    assert.equal(staleLink.status, 400);
  });
});
