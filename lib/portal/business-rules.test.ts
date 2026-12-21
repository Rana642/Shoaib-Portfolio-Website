import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNewBusiness, MAX_BUSINESSES } from "./business-rules";
import { DELEGABLE, effectiveFeatures } from "./features";

test("a new business is cleaned up", () => {
  assert.deepEqual(checkNewBusiness({ name: "  Aya \n Studio ", website: "aya.com" }, []), { name: "Aya Studio", website: "https://aya.com" });
  assert.deepEqual(checkNewBusiness({ name: "Aya", website: "" }, []), { name: "Aya", website: "" });
});

test("bad names, repeats and addresses are refused", () => {
  for (const name of ["", " ", "a", "x".repeat(81)]) assert.ok("error" in checkNewBusiness({ name, website: "" }, []));
  assert.ok("error" in checkNewBusiness({ name: "clif", website: "" }, ["CLIF"]));
  for (const website of ["javascript:alert(1)", "nodot", "https://user@bank.com", "ftp://x.com"]) assert.ok("error" in checkNewBusiness({ name: "Aya", website }, []), website);
  assert.ok("error" in checkNewBusiness(null, []));
});

test("the limit counts every business the client has", () => {
  const names = Array.from({ length: MAX_BUSINESSES }, (_, i) => `B${i}`);
  assert.ok("error" in checkNewBusiness({ name: "One more", website: "" }, names));
  assert.ok("name" in checkNewBusiness({ name: "One more", website: "" }, names.slice(1)));
});

test("only an Owner can add a business, and can't pass it on", () => {
  assert.ok(effectiveFeatures("owner", ["businesses"], []).includes("businesses"));
  assert.deepEqual(effectiveFeatures("member", ["businesses", "team", "planner"], ["businesses", "team", "planner"]), ["planner"]);
  assert.ok(!DELEGABLE.includes("businesses") && !DELEGABLE.includes("team"));
});
