import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actorCan, actorLabel, actorSeesProject, canGoOut, mcpPlannerActor } from "./planner-access";

const CLIENT = ["p1", "p2", "p3"];
const owner = { client_id: "c1", role: "owner", permissions: [], project_ids: null };

describe("mcpPlannerActor", () => {
  it("gives an Owner exactly the client's current portal features", () => {
    const actor = mcpPlannerActor("Serge@Mail.com", owner, ["planner", "uploads", "edit_posts", "publish_posts", "contacts", "nope"], ["p1", "p2"], CLIENT)!;
    assert.deepEqual(actor.features, ["planner", "uploads", "edit_posts", "publish_posts", "contacts"]);
    assert.equal(actor.email, "serge@mail.com");
    assert.equal(actor.via, "mcp");
  });

  it("follows the portal when a feature is switched off", () => {
    const actor = mcpPlannerActor("a@b.co", owner, ["planner"], ["p1"], CLIENT)!;
    assert.equal(actorCan(actor, "planner"), true);
    assert.equal(actorCan(actor, "publish_posts"), false);
    assert.equal(actorCan(actor, "edit_posts"), false);
  });

  it("gives a member only their ticked features, never team", () => {
    const member = { client_id: "c1", role: "member", permissions: ["planner", "team", "publish_posts"], project_ids: ["p1"] };
    const actor = mcpPlannerActor("a@b.co", member, ["planner", "uploads", "team"], ["p1", "p2"], CLIENT)!;
    assert.deepEqual(actor.features, ["planner"]);
  });

  it("only opens projects that are the client's, granted on the MCP and within the portal login's reach", () => {
    assert.deepEqual(mcpPlannerActor("a@b.co", owner, ["planner"], ["p1", "p2", "other-client"], CLIENT)!.projectIds, ["p1", "p2"]);
    const member = { client_id: "c1", role: "member", permissions: ["planner"], project_ids: ["p2"] };
    const actor = mcpPlannerActor("a@b.co", member, ["planner"], ["p1", "p2"], CLIENT)!;
    assert.deepEqual(actor.projectIds, ["p2"]);
    assert.equal(actorSeesProject(actor, "p1"), false);
    assert.equal(actorSeesProject(actor, "p2"), true);
  });

  it("gives nothing without a portal login", () => {
    assert.equal(mcpPlannerActor("a@b.co", null, ["planner"], ["p1"], CLIENT), null);
  });

  it("labels MCP changes for Shoaib's report", () => {
    assert.equal(actorLabel({ clientId: "c", features: [], projectIds: [], email: "s@x.co", via: "mcp" }), "s@x.co (via Claude/ChatGPT)");
    assert.equal(actorLabel({ clientId: "c", features: [], projectIds: null, email: "s@x.co", via: "portal" }), "s@x.co");
  });
});

describe("canGoOut", () => {
  it("refuses a project with nothing connected", () => {
    assert.equal(canGoOut("post", [], null), false);
    assert.equal(canGoOut("reel", [], null), false);
  });

  it("sends pictures anywhere but YouTube, and never to Pinterest unless it is picked", () => {
    assert.equal(canGoOut("post", ["linkedin"], null), true);
    assert.equal(canGoOut("post", ["google_business"], null), true);
    assert.equal(canGoOut("post", ["youtube"], null), false);
    assert.equal(canGoOut("post", ["pinterest"], null), false);
    assert.equal(canGoOut("post", ["pinterest"], ["pinterest"]), true);
  });

  it("needs a platform that takes Reels for a video", () => {
    assert.equal(canGoOut("reel", ["linkedin", "google_business"], null), false);
    assert.equal(canGoOut("reel", ["linkedin", "instagram"], null), true);
  });

  it("ignores a picked platform that is no longer connected", () => {
    assert.equal(canGoOut("post", ["linkedin"], ["facebook"]), false);
  });
});
