import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loginReason, portalLoginPath } from "./login-reason";

describe("loginReason", () => {
  it("reads back the reason every portal redirect carries, so the proxy doesn't loop", () => {
    for (const reason of ["signed-out", "no-access"] as const) {
      assert.equal(loginReason(new URL(portalLoginPath(reason), "https://x.test").searchParams), reason);
    }
  });

  it("ignores a missing or made-up reason", () => {
    for (const query of ["", "reason=", "reason=hello", "reason=toString"]) {
      assert.equal(loginReason(new URLSearchParams(query)), null);
    }
  });
});
