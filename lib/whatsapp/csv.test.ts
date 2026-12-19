import { test } from "node:test";
import assert from "node:assert/strict";
import { csvCell, csvRows } from "./csv";

test("plain values stay as they are", () => {
  assert.equal(csvCell("hello"), "hello");
  assert.equal(csvCell(42), "42");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(undefined), "");
});

test("commas, quotes and new lines are quoted", () => {
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("line1\nline2"), '"line1\nline2"');
});

test("formula-like text is made safe for Excel", () => {
  assert.equal(csvCell("=SUM(A1)"), "'=SUM(A1)");
  assert.equal(csvCell("+923001234567"), "'+923001234567");
  assert.equal(csvCell("@user"), "'@user");
});

test("rows end with CRLF and keep the header first", () => {
  assert.equal(csvRows(["a", "b"], [[1, "x,y"]]), 'a,b\r\n1,"x,y"\r\n');
});
