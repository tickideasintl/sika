import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isNavItemActive, mobileMoreGroups, navGroups, visibleNavItems } from "../components/dashboard/nav-items";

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

  it("lists Projects in the sidebar and the phone menu of a business only", () => {
    for (const groups of [navGroups, mobileMoreGroups]) {
      const lists = (isBusiness: boolean) =>
        groups.some((group) => visibleNavItems(group, false, isBusiness).some(({ label }) => label === "Projects"));
      assert(lists(true));
      assert(!lists(false));
    }
  });
});
