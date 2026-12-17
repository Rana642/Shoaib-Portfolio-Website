#!/usr/bin/env node
// The errors behind the client portal's "This page couldn't load" page, newest
// last: `node scripts/portal-errors.mjs` (last 3 days), `… 14` (days) or
// `… B1A2C3D` (one code, last 30 days, with the stack). Read-only.
import { config } from "dotenv";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

config({ path: ".env.local", quiet: true });
const arg = process.argv[2] ?? "3";
const days = /^\d{1,2}$/.test(arg) ? Number(arg) : null;
const Bucket = process.env.S3_BUCKET;
const s3 = new S3Client({
  region: process.env.S3_REGION || "auto",
  endpoint: process.env.S3_ENDPOINT,
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
  forcePathStyle: true,
});

let found = 0;
for (let back = (days ?? 30) - 1; back >= 0; back--) {
  const day = new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
  let ContinuationToken;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: `portal-errors/${day}/`, ContinuationToken }));
    for (const { Key } of page.Contents ?? []) {
      if (!days && !Key.includes(`-${arg}-`)) continue;
      const r = JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket, Key }))).Body.transformToString());
      found++;
      console.log(`${r.at} (UTC)  ${r.code}  ${r.from}  ${r.path}\n  ${r.message}\n  user ${r.userId ?? "-"}  ${JSON.stringify(r.details)}`);
      if (!days && r.stack) console.log(r.stack);
    }
    ContinuationToken = page.NextContinuationToken;
  } while (ContinuationToken);
}
console.log(found ? `${found} found.` : "Nothing found.");
