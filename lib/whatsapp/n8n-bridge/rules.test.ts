import assert from "node:assert/strict";
import { test } from "node:test";
import { googleTarget, keyMatches, mayReach, messageEvent, parseBridgeConfig, withLabels } from "./rules";

const FIELDS = { bridge_key: "k".repeat(40), n8n_webhook_url: "https://n8n.example.com/webhook/wa-leads", phone: "+92 300 0000001", test_numbers: "0300 1234567", alert_email: "salon@example.com", drive_folder_id: "F".repeat(33) };
const cfg = parseBridgeConfig(FIELDS)!;
const FILE = "S".repeat(44);

test("a complete vault entry is read", () => {
  assert.equal(cfg.phone, "923000000001");
  assert.deepEqual(cfg.testNumbers, ["923001234567"]);
  assert.equal(parseBridgeConfig({ ...FIELDS, test_numbers: "all" })!.testNumbers, null);
});

test("a half-filled or wrong entry keeps the bridge off", () => {
  for (const bad of [{ bridge_key: "short" }, { n8n_webhook_url: "http://n8n.example.com" }, { n8n_webhook_url: "" }, { phone: "" }, { test_numbers: "" }, { test_numbers: "abc" }, { alert_email: "salon" }, { drive_folder_id: "x" }])
    assert.equal(parseBridgeConfig({ ...FIELDS, ...bad }), null, JSON.stringify(bad));
  assert.equal(parseBridgeConfig({}), null);
});

test("only the exact key opens the bridge", () => {
  assert.ok(keyMatches(FIELDS.bridge_key, cfg));
  for (const k of [null, "", "k".repeat(39), "K".repeat(40)]) assert.equal(keyMatches(k, cfg), false);
});

test("only the bot's own number, and in a test only the listed customers", () => {
  const chat = { id: "1", wa_id: "923001234567", account_phone: "+92 300 0000001" };
  assert.ok(mayReach(cfg, chat));
  assert.equal(mayReach(cfg, { ...chat, account_phone: "+92 311 0000002" }), false);
  assert.equal(mayReach(cfg, { ...chat, account_phone: null }), false);
  assert.equal(mayReach(cfg, { ...chat, wa_id: "923009999999" }), false);
  assert.ok(mayReach({ ...cfg, testNumbers: null }, { ...chat, wa_id: "923009999999" }));
});

test("customer messages in the bot's shape", () => {
  const m = (type: string, raw: Record<string, unknown>) => messageEvent({ contactId: "c1", wamid: "w1", type, raw }, "923001234567");
  assert.deepEqual(m("text", { text: { body: "Keratin?" }, referral: { source_type: "ad", source_id: "120" } }), { kind: "message", type: "text", contact_id: "c1", phone: "923001234567", message_id: "w1", text: "Keratin?", button_id: null, ad_id: "120" });
  const tap = m("interactive", { interactive: { button_reply: { id: "day:2027-01-01", title: "Kal" } } });
  assert.deepEqual([tap?.type, tap?.button_id, tap?.text], ["button", "day:2027-01-01", "Kal"]);
  assert.equal(m("audio", {})?.type, "audio");
  assert.equal(m("reaction", {}), null);
});

test("only the Google calls the bot needs", () => {
  assert.equal(googleTarget("GET", `sheets/${FILE}/values:batchGet`, "?ranges=Rates!A2:J")?.url, `https://sheets.googleapis.com/v4/spreadsheets/${FILE}/values:batchGet?ranges=Rates!A2:J`);
  assert.ok(googleTarget("GET", `sheets/${FILE}/values/Leads!A2%3AQ`, ""));
  assert.ok(googleTarget("POST", `sheets/${FILE}/values/Leads!A1%3AQ1:append`, "?valueInputOption=RAW"));
  assert.ok(googleTarget("POST", `sheets/${FILE}/values:batchUpdate`, ""));
  assert.ok(googleTarget("GET", `drive/${FILE}/export`, "?mimeType=text/plain"));
  for (const [method, path] of [["DELETE", `drive/${FILE}`], ["GET", `drive/${FILE}`], ["POST", `drive/${FILE}/export`], ["POST", `drive/${FILE}/permissions`], ["GET", "drive"], ["POST", `sheets/${FILE}:batchUpdate`], ["POST", `sheets/${FILE}/values/Leads!A1:clear`], ["GET", `sheets/${FILE}/values:batchUpdate`], ["POST", `sheets/${FILE}/values:batchGet`], ["GET", `sheets/${FILE}/values/../../x`], ["GET", "gmail/messages"]])
    assert.equal(googleTarget(method, path, ""), null, `${method} ${path}`);
});

test("a new bot label replaces the old one and keeps the staff's", () => {
  assert.deepEqual(withLabels(["warm", "VIP"], ["qualified"]), ["VIP", "qualified"]);
  assert.deepEqual(withLabels(["VIP"], ["anything"]), ["VIP"]);
});
