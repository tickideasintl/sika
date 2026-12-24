import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/receipts/scan/route";
import { db } from "@/db/client";
import { aiProviderSettings, storedObjects, users } from "@/db/schema";
import { auth } from "@/lib/auth";
import { endpointRequiresApiKey, updateSettings } from "@/lib/db/ai-provider-settings";
import * as transactions from "@/lib/db/transactions";
import * as workspaces from "@/lib/db/workspaces";
import { uploadReceipt } from "@/lib/storage";

const S3_KEYS = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_PUBLIC_URL"];
const ENV_KEYS = [...S3_KEYS, "OPENAI_API_KEY", "SIKA_ALLOW_PRIVATE_AI_ENDPOINTS", "BETTER_AUTH_SECRET"];
const extracted = { amount: 12.5, date: "2026-12-20", vendor: "Corner Cafe", category: "Food & Dining" };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe("receipt scan route", () => {
  const userId = crypto.randomUUID();
  const environment = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  let workspaceId: string;
  let ai: Awaited<ReturnType<typeof listen>>;
  let s3: Awaited<ReturnType<typeof listen>>;
  let aiAuthorization: (string | undefined)[];
  let aiStatus: number;
  let s3Requests: string[];
  let s3Mode: "ok" | "denied" | "silent";

  const scan = async () => {
    const body = new FormData();
    body.append("file", new File([png], "receipt.png", { type: "image/png" }));
    const response = await POST(
      new NextRequest("http://localhost/api/receipts/scan", {
        method: "POST",
        body,
        headers: { "x-forwarded-for": crypto.randomUUID() },
      }),
    );
    return { status: response.status, body: await response.json() };
  };

  const configureS3 = () => {
    process.env.S3_ENDPOINT = s3.url;
    process.env.S3_BUCKET = "test";
    process.env.S3_ACCESS_KEY_ID = "test";
    process.env.S3_SECRET_ACCESS_KEY = "test";
  };

  before(async () => {
    process.env.SIKA_ALLOW_PRIVATE_AI_ENDPOINTS = "true";
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    ai = await listen((request, response) => {
      aiAuthorization.push(request.headers.authorization);
      response.statusCode = aiStatus;
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(extracted) } }] }));
    });
    s3 = await listen((request, response) => {
      s3Requests.push(`${request.method} ${request.url?.split("?")[0]}`);
      request.resume();
      if (s3Mode === "silent") return;
      response.statusCode = s3Mode === "ok" ? 200 : 403;
      response.end();
    });
    await db.insert(users).values({ id: userId, name: "Scan user", email: `scan-${userId}@example.com` });
    workspaceId = (await workspaces.getOrCreateDefault(userId)).id;

    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": workspaceId }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: userId } })) as never);
    mock.method(console, "error", () => {});
  });

  beforeEach(async () => {
    for (const key of [...S3_KEYS, "OPENAI_API_KEY"]) delete process.env[key];
    aiAuthorization = [];
    aiStatus = 200;
    s3Requests = [];
    s3Mode = "ok";
    await updateSettings(userId, { provider: "ollama", apiEndpoint: `${ai.url}/v1`, apiKey: "", model: "llava" });
  });

  after(async () => {
    mock.restoreAll();
    await db.delete(storedObjects).where(eq(storedObjects.workspaceId, workspaceId));
    await db.delete(aiProviderSettings).where(eq(aiProviderSettings.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
    for (const { server } of [ai, s3]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("returns savable details without S3 and says the image was not kept", async () => {
    const { status, body } = await scan();
    assert.equal(status, 200);
    assert.deepEqual(body, {
      ...extracted, storageId: null, receiptUrl: null, imageNotKept: "storage_not_configured",
    });
    assert.deepEqual(s3Requests, []);

    const saved = await transactions.create(workspaceId, {
      amount: body.amount, date: body.date, type: "expense", category: body.category,
      payee: body.vendor, receiptStorageId: body.storageId,
    });
    assert.equal(saved.payee, extracted.vendor);
    assert.equal(saved.receiptStorageId, null);
  });

  it("treats partly configured S3 as not configured", async () => {
    configureS3();
    delete process.env.S3_BUCKET;
    const { status, body } = await scan();
    assert.equal(status, 200);
    assert.equal(body.imageNotKept, "storage_not_configured");
    assert.deepEqual(s3Requests, []);
  });

  it("stores the image and keeps the existing response shape when S3 is configured", async () => {
    configureS3();
    process.env.S3_PUBLIC_URL = "https://cdn.example.test/";
    const { status, body } = await scan();
    assert.equal(status, 200);
    assert.match(body.storageId, /^receipts\/.+\.png$/);
    assert.deepEqual(body, {
      ...extracted, storageId: body.storageId, receiptUrl: `https://cdn.example.test/${body.storageId}`,
    });
    assert.deepEqual(s3Requests, [`PUT /test/${body.storageId}`]);
    const [owned] = await db.select().from(storedObjects).where(eq(storedObjects.storageKey, body.storageId));
    assert.equal(owned.workspaceId, workspaceId);
  });

  it("returns the details when the S3 upload fails", async () => {
    configureS3();
    s3Mode = "denied";
    const { status, body } = await scan();
    assert.equal(status, 200);
    assert.deepEqual(body, {
      ...extracted, storageId: null, receiptUrl: null, imageNotKept: "upload_failed",
    });
    assert.equal(s3Requests.length, 1);
  });

  it("gives up on storage that never answers", { timeout: 10_000 }, async () => {
    configureS3();
    s3Mode = "silent";
    await assert.rejects(uploadReceipt(png, "image/png", workspaceId, 200), { name: "AbortError" });
  });

  it("sends an Authorization header only when there is a key", async () => {
    assert.equal((await scan()).status, 200);
    await updateSettings(userId, { apiKey: "user-key" });
    assert.equal((await scan()).status, 200);
    assert.deepEqual(aiAuthorization, [undefined, "Bearer user-key"]);
  });

  it("does not send a saved key after the provider or the address changes", async () => {
    await updateSettings(userId, { apiKey: "user-key" });
    await updateSettings(userId, { provider: "custom", apiEndpoint: `${ai.url}/v1` });
    assert.equal((await scan()).status, 200);

    await updateSettings(userId, { apiKey: "user-key" });
    await updateSettings(userId, { apiEndpoint: `${ai.url}/other/v1` });
    assert.equal((await scan()).status, 200);
    assert.deepEqual(aiAuthorization, [undefined, undefined]);
  });

  it("asks for a key when a keyless request is refused", async () => {
    aiStatus = 401;
    const { status, body } = await scan();
    assert.equal(status, 400);
    assert.equal(body.code, "API_KEY_MISSING");
  });

  it("asks for a key before calling a hosted provider", async () => {
    await updateSettings(userId, { provider: "openai", apiEndpoint: "https://api.openai.com/v1" });
    const { status, body } = await scan();
    assert.equal(status, 400);
    assert.equal(body.code, "API_KEY_MISSING");

    assert.equal(endpointRequiresApiKey("https://openrouter.ai/api/v1"), true);
    assert.equal(endpointRequiresApiKey("https://ai.example.com/v1"), false);
    assert.equal(endpointRequiresApiKey(""), false);
  });

  it("carries the not-kept reason from the scan into the review form", () => {
    const form = readFileSync(new URL("../components/dashboard/transaction-form.tsx", import.meta.url), "utf8");
    assert.match(form, /setImageNotKept\(data\.imageNotKept \?\? null\)/);
    assert.match(form, /RECEIPT_IMAGE_NOT_KEPT_NOTICE\[imageNotKept\]/);
  });
});
