#!/usr/bin/env node
/**
 * Push API Vault values from a local file into the dashboard's API Vault
 * (Shoaib, 2026-12-03: "APIs local per save ker skyn aur yahan se api vault
 * mai add ker dyn").
 *
 * The file lives OUTSIDE the repo, next to the other secrets:
 *   Shared/secrets/abs-api-vault.env   (override with --file <path>)
 *
 *   node scripts/api-vault-push.mjs template   write the file with every
 *       service and its field names (values empty); never overwrites
 *   node scripts/api-vault-push.mjs check      show which sections are filled
 *   node scripts/api-vault-push.mjs            encrypt and save every filled
 *       section, then read each one back to prove it decrypts
 *   node scripts/api-vault-push.mjs gmb meta_posting   only these sections
 *
 * File format (values are never printed):
 *   [gmb]
 *   label = Socially Snap — GBP
 *   client_id = ...
 *   client_secret = ...
 *   service_account = @file:C:/path/key.json   (multi-line value from a file)
 *
 *   [booking:elegant]                (hotel booking source, by project id)
 *   project_id = ...
 *   supabase_url = https://....supabase.co
 *   key = ...                        (the hotel's service role key)
 *
 * A section with every value empty is skipped. A filled section replaces
 * that service's whole field set (old values can't be decrypted anyway).
 * Needs API_VAULT_ENCRYPTION_KEY (env, or Shared/secrets/abs-hostinger.env)
 * and the Supabase service key in .env.local. It must be the SAME key the
 * server uses, or the server can't read what this saves.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const secretsDir = path.resolve(repo, "../../Shared/secrets");
const args = process.argv.slice(2);
const fileIdx = args.indexOf("--file");
const vaultFile = fileIdx >= 0 ? path.resolve(args[fileIdx + 1]) : path.join(secretsDir, "abs-api-vault.env");
const rest = fileIdx >= 0 ? args.filter((_, i) => i !== fileIdx && i !== fileIdx + 1) : args;
const mode = ["template", "check"].includes(rest[0]) ? rest[0] : "push";
const only = mode === "push" ? rest : [];

function readEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

const local = readEnv(path.join(repo, ".env.local"));
const supabaseUrl = local.NEXT_PUBLIC_SUPABASE_URL || local.SUPABASE_URL;
const serviceKey = local.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) throw new Error(".env.local needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

// Same derivation as lib/api-vault-crypto.ts.
function vaultKey() {
  const raw =
    process.env.API_VAULT_ENCRYPTION_KEY ||
    readEnv(path.join(secretsDir, "abs-hostinger.env")).API_VAULT_ENCRYPTION_KEY ||
    local.API_VAULT_ENCRYPTION_KEY;
  if (!raw) throw new Error("API_VAULT_ENCRYPTION_KEY not found (env, Shared/secrets/abs-hostinger.env or .env.local).");
  return scryptSync(raw, "adsbyshoaib-api-vault", 32);
}
function encrypt(key, plaintext) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
function decrypt(key, payload) {
  const buf = Buffer.from(payload, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

/** [section] blocks of name = value; "@file:path" reads a multi-line value. */
function parseVaultFile() {
  if (!fs.existsSync(vaultFile)) throw new Error(`No file at ${vaultFile}. Run: node scripts/api-vault-push.mjs template`);
  const sections = [];
  let cur = null;
  for (const line of fs.readFileSync(vaultFile, "utf8").split(/\r?\n/)) {
    if (/^\s*(#|;|$)/.test(line)) continue;
    const h = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (h) {
      cur = { name: h[1].trim(), label: "", fields: {} };
      sections.push(cur);
      continue;
    }
    const m = line.match(/^\s*([^=]+?)\s*=\s*(.*)$/);
    if (!m || !cur) continue;
    let value = m[2].trim();
    if (value.startsWith("@file:")) value = fs.readFileSync(value.slice(6).trim(), "utf8").trim();
    if (m[1] === "label") cur.label = value;
    else cur.fields[m[1]] = value;
  }
  return sections;
}
const filled = (s) =>
  s.name.startsWith("booking:") ? Boolean(s.fields.key) : Object.values(s.fields).some((v) => v);

async function template() {
  if (fs.existsSync(vaultFile)) return console.log(`Already exists, not overwritten: ${vaultFile}`);
  const { data: creds, error } = await db.from("api_credentials").select("service, label, fields, is_active").order("service");
  if (error) throw error;
  const { data: books } = await db.from("project_booking_sources").select("project_id, kind, supabase_url");
  const lines = [
    "# API Vault values. Fill and run: node scripts/api-vault-push.mjs",
    "# Never commit or paste this file. Multi-line values: name = @file:C:/path/file.json",
    "",
  ];
  for (const c of creds ?? []) {
    if (c.is_active === false) continue;
    lines.push(`[${c.service}]`, `label = ${c.label ?? ""}`);
    for (const f of Object.keys(c.fields ?? {})) lines.push(`${f} = `);
    lines.push("");
  }
  for (const b of books ?? []) {
    lines.push(`[booking:${b.kind}]`, `project_id = ${b.project_id}`, `supabase_url = ${b.supabase_url ?? ""}`, "key = ", "");
  }
  fs.writeFileSync(vaultFile, lines.join("\n"), "utf8");
  console.log(`Written: ${vaultFile} (${creds?.length ?? 0} services, ${books?.length ?? 0} booking sources)`);
}

async function check() {
  for (const s of parseVaultFile()) {
    const names = Object.keys(s.fields);
    const set = names.filter((n) => s.fields[n]);
    console.log(`${filled(s) ? "ready  " : "empty  "} [${s.name}] ${set.length}/${names.length} values`);
  }
}

async function push() {
  const key = vaultKey();
  const sections = parseVaultFile().filter((s) => filled(s) && (!only.length || only.includes(s.name) || only.includes(s.name.replace(/^booking:/, ""))));
  if (!sections.length) return console.log("Nothing to save (no filled sections).");
  for (const s of sections) {
    try {
      if (s.name.startsWith("booking:")) {
        const { project_id, supabase_url, key: hotelKey } = s.fields;
        if (!project_id || !supabase_url || !hotelKey) throw new Error("needs project_id, supabase_url and key");
        const { error } = await db
          .from("project_booking_sources")
          .update({ supabase_url, key_enc: encrypt(key, hotelKey), updated_at: new Date().toISOString() })
          .eq("project_id", project_id);
        if (error) throw error;
        const { data } = await db.from("project_booking_sources").select("key_enc").eq("project_id", project_id).single();
        if (decrypt(key, data.key_enc) !== hotelKey) throw new Error("read-back mismatch");
        console.log(`saved  [${s.name}] key, read back OK`);
        continue;
      }
      const fields = {};
      for (const [n, v] of Object.entries(s.fields)) if (v) fields[n] = encrypt(key, v);
      const { data: existing } = await db.from("api_credentials").select("id").eq("service", s.name).eq("is_active", true).limit(1).maybeSingle();
      const row = { fields, updated_at: new Date().toISOString(), ...(s.label ? { label: s.label } : {}) };
      const { error } = existing
        ? await db.from("api_credentials").update(row).eq("id", existing.id)
        : await db.from("api_credentials").insert({ service: s.name, label: s.label || s.name, ...row });
      if (error) throw error;
      const { data } = await db.from("api_credentials").select("fields").eq("service", s.name).eq("is_active", true).limit(1).single();
      for (const [n, ct] of Object.entries(data.fields)) if (decrypt(key, ct) !== s.fields[n]) throw new Error(`read-back mismatch on ${n}`);
      console.log(`saved  [${s.name}] ${Object.keys(fields).length} values${existing ? "" : " (new)"}, read back OK`);
    } catch (e) {
      console.log(`FAILED [${s.name}] ${e.message}`);
      process.exitCode = 1;
    }
  }
}

await { template, check, push }[mode]();
