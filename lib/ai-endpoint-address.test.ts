import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSameAiEndpoint } from "./ai-endpoint-address";

describe("AI endpoint comparison", () => {
  it("treats spellings of one address as the same", () => {
    assert.equal(isSameAiEndpoint("https://api.example.com/v1", "https://API.example.com:443/v1/"), true);
    assert.equal(isSameAiEndpoint("https://api.example.com", "https://api.example.com/"), true);
    assert.equal(isSameAiEndpoint("", ""), true);
  });

  it("tells apart a different host, scheme, port or path", () => {
    for (const other of [
      "https://api.example.com.evil.test/v1",
      "http://api.example.com/v1",
      "https://api.example.com:8443/v1",
      "https://api.example.com/other/v1",
      "",
    ]) {
      assert.equal(isSameAiEndpoint("https://api.example.com/v1", other), false, other);
    }
  });
});
