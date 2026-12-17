import assert from "node:assert/strict";
import { test } from "node:test";
import { apiUrl, costOf, fillFiles, liftMedia, mediaType, redact } from "./core";

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3001, 7)]);
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(3000)]);

test("a path stays inside the service's API", () => {
  assert.equal(apiUrl("openai", "images/generations").href, "https://api.openai.com/v1/images/generations");
  assert.equal(apiUrl("openai", "/v1/models").href, "https://api.openai.com/v1/models");
  assert.equal(apiUrl("byteplus", "contents/generations/tasks", { page_size: 1 }).href, "https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks?page_size=1");
  assert.equal(apiUrl("gemini", "v1beta/files/abc:download", { alt: "media" }).href, "https://generativelanguage.googleapis.com/v1beta/files/abc:download?alt=media");
});

test("a path can't send the key anywhere else", () => {
  for (const bad of ["", "https://evil.example/x?y", "../admin", "a/../../b", "a/./b", "x?key=1", "a#b", "%2e%2e/x", "a\\b", "user@evil.example"]) assert.throws(() => apiUrl("openai", bad), Error);
  for (const odd of ["https://evil.example/x", "//evil.example/x", "evil:80/x"]) assert.equal(apiUrl("elevenlabs", odd).origin, "https://api.elevenlabs.io");
});

test("the key never shows", () => {
  assert.equal(redact("bad key a+b/c and a%2Bb%2Fc", "a+b/c"), "bad key [key] and [key]");
});

test("files are told from their bytes", () => {
  assert.equal(mediaType(png, "audio/mpeg")?.mime, "image/png");
  assert.equal(mediaType(mp4)?.ext, "mp4");
  assert.equal(mediaType(Buffer.from("ID3" + "x".repeat(40)))?.ext, "mp3");
  assert.equal(mediaType(Buffer.from(`<?xml version="1.0"?><svg xmlns="x">${" ".repeat(20)}</svg>`))?.ext, "svg");
  assert.equal(mediaType(Buffer.from("<html><script>alert(1)</script></html>"), "text/html"), null);
});

test("generated files become links, other long data is left out", async () => {
  const saved: string[] = [];
  const save = async (file: Buffer, type: { ext: string }) => {
    saved.push(`${type.ext}:${file.length}`);
    return `https://x/${saved.length}.${type.ext}`;
  };
  const words = "long text ".repeat(400);
  const answer = {
    data: [{ b64_json: png.toString("base64") }],
    steps: [{ content: [{ type: "video", mime_type: "video/mp4", data: mp4.toString("base64"), signature: Buffer.alloc(3000, 1).toString("base64") }] }],
    note: words,
    short: "aGk=",
  };
  const { value, links } = await liftMedia(answer, save);
  assert.deepEqual(links, ["https://x/1.png", "https://x/2.mp4"]);
  assert.deepEqual(saved, [`png:${png.length}`, `mp4:${mp4.length}`]);
  const v = value as typeof answer;
  assert.equal(v.data[0].b64_json, "https://x/1.png");
  assert.match(v.steps[0].content[0].signature, /left out/);
  assert.equal(v.note, words);
  assert.equal(v.short, "aGk=");
});

test("a file link in a body becomes the file", async () => {
  const load = async () => ({ buffer: png, contentType: "image/png" });
  const body = (await fillFiles({ input: [{ data: { $file_base64: "https://a/b.png" } }, { url: { $file_data_uri: "https://a/b.png" } }], n: 1 }, load)) as { input: { data?: string; url?: string }[]; n: number };
  assert.equal(body.input[0].data, png.toString("base64"));
  assert.ok(body.input[1].url?.startsWith("data:image/png;base64,"));
  assert.equal(body.n, 1);
});

test("the cost is told only when the answer says it", () => {
  assert.equal(costOf("elevenlabs", undefined, null, new Headers({ "character-cost": "73" })), "73 ElevenLabs credits");
  const usage = { input_tokens_details: { text_tokens: 1000, image_tokens: 0 }, output_tokens: 1000 };
  assert.match(costOf("openai", "gpt-image-2.6-flare", { usage }, new Headers())!, /^about \$0\.0350 /);
  assert.equal(costOf("openai", "some-other-model", { usage }, new Headers()), null);
  assert.equal(costOf("gemini", undefined, {}, new Headers()), null);
});
