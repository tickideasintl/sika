import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildLoginHref,
  consumeIntentionalSignOut,
  markIntentionalSignOut,
  sanitizeCallbackUrl,
} from "./auth-redirect";

describe("auth redirect helpers", () => {
  it("keeps safe relative callback URLs and defaults unsafe or auth routes to /dashboard", () => {
    assert.equal(sanitizeCallbackUrl("/dashboard/transactions?type=expense"), "/dashboard/transactions?type=expense");
    assert.equal(sanitizeCallbackUrl("/auth/signup?invite=abc"), "/auth/signup?invite=abc");
    assert.equal(sanitizeCallbackUrl(undefined), "/dashboard");
    assert.equal(sanitizeCallbackUrl(""), "/dashboard");
    assert.equal(sanitizeCallbackUrl("/"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("/auth/login"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("/auth/login?next=/dashboard"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("//evil.example/steal"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("/.//evil.example/steal"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("/\\evil.example"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("/\t/evil.example"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("/\n/evil.example"), "/dashboard");
    assert.equal(sanitizeCallbackUrl("https://evil.example"), "/dashboard");
  });

  it("builds direct / login hrefs while preserving deep-linked dashboard destinations", () => {
    assert.equal(buildLoginHref("/dashboard"), "/");
    assert.equal(buildLoginHref("/"), "/");
    assert.equal(buildLoginHref("/dashboard/outgoings"), "/?callbackUrl=%2Fdashboard%2Foutgoings");
    assert.equal(
      buildLoginHref("/dashboard/transactions", "?type=giving"),
      "/?callbackUrl=%2Fdashboard%2Ftransactions%3Ftype%3Dgiving",
    );
  });

  it("consumes intentional sign-out once", () => {
    assert.equal(consumeIntentionalSignOut(), false);
    markIntentionalSignOut();
    assert.equal(consumeIntentionalSignOut(), true);
    assert.equal(consumeIntentionalSignOut(), false);
  });
});
