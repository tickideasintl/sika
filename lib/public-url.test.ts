import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { DEFAULT_PUBLIC_URL, getPublicUrl } from "./public-url";

const original = {
  PUBLIC_URL: process.env.PUBLIC_URL,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
};

afterEach(() => {
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

it("reads the operator's runtime URL in preference to the legacy setting", () => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://old.example";
  process.env.PUBLIC_URL = " https://sika.example ";
  assert.equal(getPublicUrl(), "https://sika.example");
  process.env.PUBLIC_URL = "https://other.example";
  assert.equal(getPublicUrl(), "https://other.example");
});

it("falls back to the legacy URL when PUBLIC_URL is blank", () => {
  process.env.PUBLIC_URL = " ";
  process.env.NEXT_PUBLIC_SITE_URL = " https://old.example ";
  assert.equal(getPublicUrl(), "https://old.example");
});

it("leaves the URL unset when no origin is configured so callers can choose a default", () => {
  delete process.env.PUBLIC_URL;
  process.env.NEXT_PUBLIC_SITE_URL = "";
  assert.equal(getPublicUrl(), undefined);
  assert.equal(getPublicUrl() ?? DEFAULT_PUBLIC_URL, "http://localhost:3000");
});
