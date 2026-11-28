import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bearerKey, cleanFileName, hashBackupKey, inFolder, newBackupKey, pageSizeOf, parseUploadRequest } from "./core";

describe("backup keys", () => {
  it("makes a key that only its own hash matches", () => {
    const a = newBackupKey();
    const b = newBackupKey();
    assert.match(a.key, /^absbk_[A-Za-z0-9_-]{43}$/);
    assert.equal(a.hash, hashBackupKey(a.key));
    assert.notEqual(a.hash, b.hash);
    assert.ok(!a.hint.includes(a.key.slice(10, -4)), "the hint never holds the secret part");
  });

  it("reads only a well-formed Bearer key", () => {
    const { key } = newBackupKey();
    assert.equal(bearerKey(`Bearer ${key}`), key);
    assert.equal(bearerKey(key), null);
    assert.equal(bearerKey(`Bearer ${key}x`), null);
    assert.equal(bearerKey("Bearer ya29.google-token"), null);
    assert.equal(bearerKey(null), null);
  });
});

describe("upload requests", () => {
  const MAX = 1000;
  it("accepts a plain file and defaults its type", () => {
    assert.deepEqual(parseUploadRequest({ name: " db-2026-11-28.sql.gz ", size: 500 }, MAX), { name: "db-2026-11-28.sql.gz", size: 500, mimeType: "application/octet-stream" });
    assert.deepEqual(parseUploadRequest({ name: "a.zip", size: 1000, mime_type: "application/zip" }, MAX), { name: "a.zip", size: 1000, mimeType: "application/zip" });
  });

  it("refuses bad names, sizes over the key's limit, and Google's own types", () => {
    for (const body of [
      null,
      { name: "../x", size: 1 },
      { name: "a\nb", size: 1 },
      { name: "..", size: 1 },
      { name: "x".repeat(201), size: 1 },
      { name: "a", size: 0 },
      { name: "a", size: 1.5 },
      { name: "a", size: "10" },
      { name: "a", size: 1001 },
      { name: "a", size: 1, mime_type: "application/vnd.google-apps.folder" },
      { name: "a", size: 1, mime_type: "APPLICATION/VND.GOOGLE-APPS.SHORTCUT" },
      { name: "a", size: 1, mime_type: "text/plain\r\nx: y" },
    ]) {
      assert.equal(typeof parseUploadRequest(body, MAX), "string", JSON.stringify(body));
    }
  });

  it("cleans names", () => {
    assert.equal(cleanFileName("ok.tar"), "ok.tar");
    assert.equal(cleanFileName("a\\b"), null);
    assert.equal(cleanFileName(5), null);
  });
});

describe("folder and paging", () => {
  it("knows a file is in the folder only when the folder is its parent", () => {
    assert.equal(inFolder(["F1", "F2"], "F2"), true);
    assert.equal(inFolder(["F1"], "F2"), false);
    assert.equal(inFolder(undefined, "F2"), false);
  });

  it("keeps page sizes between 1 and 100", () => {
    assert.equal(pageSizeOf(null), 50);
    assert.equal(pageSizeOf("10"), 10);
    assert.equal(pageSizeOf("500"), 50);
    assert.equal(pageSizeOf("abc"), 50);
  });
});

describe("connect state", async () => {
  const { connectState, readConnectState, grantedDriveFile } = await import("./core");
  const KEY = "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b";
  const NOW = Date.UTC(2026, 10, 28, 12);
  it("reads back only our own, unexpired state", () => {
    const state = connectState(KEY, NOW, "s1");
    assert.equal(readConnectState(state, NOW + 60_000, "s1"), KEY);
    assert.equal(readConnectState(state, NOW + 31 * 60_000, "s1"), null, "expired after 30 minutes");
    assert.equal(readConnectState(state, NOW, "other secret"), null);
    assert.equal(readConnectState(state.replace(KEY, "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5c"), NOW, "s1"), null, "another key id");
    assert.equal(readConnectState(state.replace(/\.(\d+)\./, (_m, e) => `.${Number(e) + 9999}.`), NOW, "s1"), null, "a stretched expiry");
    assert.equal(readConnectState("yt:" + KEY, NOW, "s1"), null);
    assert.equal(readConnectState("bk:not-a-uuid.1.x", NOW, "s1"), null);
  });

  it("needs the drive.file scope to have been granted", () => {
    assert.equal(grantedDriveFile("openid https://www.googleapis.com/auth/drive.file email"), true);
    assert.equal(grantedDriveFile("openid email"), false);
    assert.equal(grantedDriveFile(undefined), false);
  });
});
