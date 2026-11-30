import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isNavItemActive } from "../components/dashboard/nav-items";

describe("dashboard navigation", () => {
  it("keeps the parent destination active on detail routes", () => {
    for (const section of ["clients", "debts", "loans"]) {
      const href = `/dashboard/${section}`;
      assert(isNavItemActive(href, href));
      assert(isNavItemActive(`${href}/123`, href));
      assert(!isNavItemActive(`${href}-archive/123`, href));
    }
  });

  it("only activates Overview on the exact dashboard route", () => {
    assert(isNavItemActive("/dashboard", "/dashboard"));
    assert(!isNavItemActive("/dashboard/clients/123", "/dashboard"));
  });
});
