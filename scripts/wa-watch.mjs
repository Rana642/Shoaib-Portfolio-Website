#!/usr/bin/env node
// WhatsApp watcher for a running Claude Code session. Prints ONE line per new inbound message, so
// Claude's Monitor tool turns each line into a notification, even while Claude is busy.
//   node scripts/wa-watch.mjs
// The key is read from Shared/secrets/wa-watch.env (WA_WATCH_KEY=abswatch_…); it is never printed.
// The last position is kept per PC, so a restart (the Monitor re-arms every 30 minutes) misses nothing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const API = process.env.WA_WATCH_URL || "https://adsbyshoaib.com/api/wa-watch/v1/new";
const POLL_MS = 15_000;
const here = dirname(fileURLToPath(import.meta.url));
const keyFile = resolve(here, "../../../Shared/secrets/wa-watch.env");
const stateDir = join(process.env.LOCALAPPDATA || homedir(), "wa-watch");
const stateFile = join(stateDir, "state.json");

function readKey() {
  if (process.env.WA_WATCH_KEY) return process.env.WA_WATCH_KEY.trim();
  if (!existsSync(keyFile)) return null;
  const line = readFileSync(keyFile, "utf8").split(/\r?\n/).find((l) => l.startsWith("WA_WATCH_KEY="));
  return line ? line.slice("WA_WATCH_KEY=".length).trim() : null;
}

function loadState() {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return { after: new Date().toISOString(), seen: [] }; // first run: only messages from now on
  }
}

function saveState(state) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
}

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

const key = readKey();
if (!key) {
  console.log(`WA WATCH ERROR: no key. Put WA_WATCH_KEY=… in ${keyFile}`);
  process.exit(1);
}

const state = loadState();
let lastProblem = "";
console.log(`WA WATCH started, watching from ${state.after}`);

for (;;) {
  try {
    const res = await fetch(`${API}?after=${encodeURIComponent(state.after)}`, { headers: { authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { messages } = await res.json();
    const seen = new Set(state.seen);
    for (const m of messages) {
      if (seen.has(m.id)) continue;
      const who = m.name ? `${oneLine(m.name)} (+${m.from})` : `+${m.from}`;
      const what = m.text ? `"${oneLine(m.text).slice(0, 300)}"` : `[${m.type}]`;
      console.log(`WA NEW ${m.at} | from ${who} | to ${oneLine(m.to)} | ${m.type} | ${what} | id ${m.id}`);
      seen.add(m.id);
    }
    if (messages.length) {
      const newest = messages[messages.length - 1].at;
      // Ids at the newest time are kept, because the next query starts at that same time.
      state.seen = messages.filter((m) => m.at === newest).map((m) => m.id);
      state.after = newest;
      saveState(state);
    }
    if (lastProblem) {
      console.log("WA WATCH back to normal");
      lastProblem = "";
    }
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    if (problem !== lastProblem) console.log(`WA WATCH ERROR: ${problem} (still trying every ${POLL_MS / 1000} s)`);
    lastProblem = problem;
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
