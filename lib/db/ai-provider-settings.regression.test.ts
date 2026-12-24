import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { aiProviderSettings, users } from "@/db/schema";
import * as aiSettings from "./ai-provider-settings";

describe(
  "AI provider settings regression",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    it("keeps the operator key away from custom endpoints and encrypts stored keys", async () => {
      const userId = crypto.randomUUID();
      const previousKey = process.env.OPENAI_API_KEY;
      const previousSecret = process.env.BETTER_AUTH_SECRET;
      process.env.OPENAI_API_KEY = "sk-operator-canary";
      process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
      await db.insert(users).values({
        id: userId,
        name: "AI settings user",
        email: `ai-${userId.slice(0, 8)}@example.com`,
      });

      try {
        assert.equal((await aiSettings.getActiveSettings(userId))?.apiKey, "sk-operator-canary");

        await assert.rejects(
          aiSettings.updateSettings(userId, { provider: "custom", apiEndpoint: "http://127.0.0.1:9999/v1" }),
          /https/,
        );
        await assert.rejects(
          aiSettings.updateSettings(userId, { provider: "custom", apiEndpoint: "https://10.0.0.5/v1" }),
          /private-network/,
        );

        await assert.rejects(aiSettings.updateSettings(userId, { provider: "ollama" }), /https/);

        await aiSettings.updateSettings(userId, {
          provider: "custom",
          apiEndpoint: "https://attacker.example/v1",
          apiKey: "",
        });
        assert.equal((await aiSettings.getActiveSettings(userId))?.apiKey, null);

        await aiSettings.updateSettings(userId, { apiKey: "sk-user-own" });
        const [row] = await db
          .select({ apiKey: aiProviderSettings.apiKey })
          .from(aiProviderSettings)
          .where(eq(aiProviderSettings.userId, userId));
        assert.ok(row.apiKey?.startsWith("v1:"));
        assert.ok(!row.apiKey?.includes(Buffer.from("sk-user-own").toString("base64")));
        assert.equal((await aiSettings.getActiveSettings(userId))?.apiKey, "sk-user-own");

        await db
          .update(aiProviderSettings)
          .set({ apiKey: `enc:${Buffer.from("sk-legacy").toString("base64")}` })
          .where(eq(aiProviderSettings.userId, userId));
        assert.equal((await aiSettings.getOrCreateSettings(userId)).apiKey, "sk-legacy");
        const [upgraded] = await db
          .select({ apiKey: aiProviderSettings.apiKey })
          .from(aiProviderSettings)
          .where(eq(aiProviderSettings.userId, userId));
        assert.ok(upgraded.apiKey?.startsWith("v1:"));
      } finally {
        await db.delete(aiProviderSettings).where(eq(aiProviderSettings.userId, userId));
        await db.delete(users).where(eq(users.id, userId));
        if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previousKey;
        if (previousSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
        else process.env.BETTER_AUTH_SECRET = previousSecret;
      }
    });

    describe("saved key ownership", () => {
      const userId = crypto.randomUUID();
      const openai = { provider: "openai", apiEndpoint: "https://api.openai.com/v1" } as const;
      const previousKey = process.env.OPENAI_API_KEY;
      const previousSecret = process.env.BETTER_AUTH_SECRET;
      const active = async () => {
        const settings = await aiSettings.getActiveSettings(userId);
        return [settings?.endpoint, settings?.apiKey];
      };

      before(async () => {
        delete process.env.OPENAI_API_KEY;
        process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
        await db.insert(users).values({
          id: userId,
          name: "AI key user",
          email: `ai-key-${userId}@example.com`,
        });
      });

      beforeEach(async () => {
        await aiSettings.updateSettings(userId, { ...openai, apiKey: "sk-openai", model: "gpt-4o" });
      });

      after(async () => {
        await db.delete(aiProviderSettings).where(eq(aiProviderSettings.userId, userId));
        await db.delete(users).where(eq(users.id, userId));
        if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previousKey;
        if (previousSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
        else process.env.BETTER_AUTH_SECRET = previousSecret;
      });

      it("removes the key when the provider changes, and does not bring it back", async () => {
        const saved = await aiSettings.updateSettings(userId, { provider: "groq" });
        assert.equal(saved.apiKey, null);
        assert.deepEqual(await active(), ["https://api.groq.com/openai/v1", null]);

        await aiSettings.updateSettings(userId, openai);
        assert.deepEqual(await active(), [openai.apiEndpoint, null]);
      });

      it("removes the key when only the provider name changes", async () => {
        await aiSettings.updateSettings(userId, { provider: "custom" });
        assert.deepEqual(await active(), [openai.apiEndpoint, null]);
      });

      it("removes the key when only the address changes", async () => {
        await aiSettings.updateSettings(userId, { apiEndpoint: "https://proxy.example.com/v1" });
        assert.deepEqual(await active(), ["https://proxy.example.com/v1", null]);
      });

      it("saves a key entered together with the switch", async () => {
        await aiSettings.updateSettings(userId, { provider: "groq", apiKey: "gsk-groq" });
        assert.deepEqual(await active(), ["https://api.groq.com/openai/v1", "gsk-groq"]);
      });

      it("keeps the key while the provider and address stay the same", async () => {
        await aiSettings.updateSettings(userId, { ...openai, model: "gpt-4o-mini", isEnabled: true });
        await aiSettings.updateSettings(userId, { apiEndpoint: "https://api.openai.com/v1/" });
        await aiSettings.updateSettings(userId, { provider: "openai" });
        assert.deepEqual(await active(), [`${openai.apiEndpoint}/`, "sk-openai"]);
      });

      it("keeps a custom address and its key when the same provider is sent again", async () => {
        const proxy = "https://proxy.example.com/v1";
        await aiSettings.updateSettings(userId, { apiEndpoint: proxy, apiKey: "sk-proxy" });
        await aiSettings.updateSettings(userId, { provider: "openai" });
        assert.deepEqual(await active(), [proxy, "sk-proxy"]);
      });

      it("keeps the key when only AI features are switched off and on", async () => {
        await aiSettings.updateSettings(userId, { isEnabled: false });
        await aiSettings.updateSettings(userId, { isEnabled: true });
        assert.deepEqual(await active(), [openai.apiEndpoint, "sk-openai"]);
      });

      it("keeps a key saved before this rule, including a legacy one", async () => {
        await db
          .update(aiProviderSettings)
          .set({ apiKey: `enc:${Buffer.from("sk-legacy").toString("base64")}` })
          .where(eq(aiProviderSettings.userId, userId));
        await aiSettings.updateSettings(userId, { ...openai, model: "gpt-4o-mini" });
        assert.deepEqual(await active(), [openai.apiEndpoint, "sk-legacy"]);
      });

      it("switches to a provider that needs no key without carrying one over", async () => {
        await aiSettings.updateSettings(userId, {
          provider: "custom",
          apiEndpoint: "https://keyless.example.com/v1",
          model: "llava",
        });
        assert.deepEqual(await active(), ["https://keyless.example.com/v1", null]);
        await aiSettings.updateSettings(userId, { model: "llama3.2-vision" });
        assert.deepEqual(await active(), ["https://keyless.example.com/v1", null]);
      });

      it("never pairs one provider's key with another when saves overlap", async () => {
        const groqEndpoint = "https://api.groq.com/openai/v1";
        for (let round = 0; round < 20; round += 1) {
          await aiSettings.updateSettings(userId, { ...openai, apiKey: "sk-openai" });
          await Promise.all([
            aiSettings.updateSettings(userId, { provider: "groq", apiKey: "gsk-groq" }),
            aiSettings.updateSettings(userId, { ...openai, model: "gpt-4o-mini" }),
          ]);
          const [endpoint, apiKey] = await active();
          assert.ok(apiKey === null || (endpoint === groqEndpoint) === (apiKey === "gsk-groq"));
        }
      });
    });
  },
);
