# Drive Backup API

Use this API to back up your app into a Google Drive folder from a cron job or a script. Your key works only in your own backup folder. It cannot see or change anything else in Drive.

- **Base URL:** `https://adsbyshoaib.com/api/backup/v1`
- **Auth:** send `Authorization: Bearer absbk_…` on every request. Keep the key on the server, for example in an environment variable. Never put it in a browser or an app bundle.
- **Limits:**
  - 60 requests a minute per key. Over the limit you get `429`.
  - Each file can be up to the size your key allows. The default is 5 GB.
- **Errors:** every error is JSON, `{ "error": "…" }`, with a status code:
  - `400`: bad input
  - `401`: bad or revoked key
  - `404`: no such file in your folder
  - `429`: too many requests
  - `502`: Google Drive refused; try again later
  - `503`: service down; try again later

The full guide is `Drive-Backup-API-Guide.pdf`, next to this file. It adds Python examples, restore steps and troubleshooting.

## Connect your Google Drive (one time)
Backups go to your own Google Drive and use your storage.

1. `POST /connect` (with your key) returns `{ "connect_url": "…", "expires_in": "30 minutes" }`.
2. Open `connect_url` in a browser. Sign in with the Google account that should hold the backups, tick Google Drive, and click Allow. The consent screen may show "Socially Snap", the app that runs this API.
3. The API makes the folder "Backups — <key label>" in that Drive.
   - It can only see files it creates itself (Google's `drive.file` permission), nothing else in your Drive.
   - Until you connect, every other call answers `409`.

## Endpoints

### Check the key
`GET /` returns `{ "ok": true, "label": "…", "max_file_bytes": 5368709120 }`.

### List backups
`GET /files?page_size=50&page_token=…` lists the files in your folder, newest first.

```json
{
  "files": [
    { "id": "1AbC…", "name": "db-2026-11-28.sql.gz", "size": "1048576", "mimeType": "application/gzip", "createdTime": "2026-11-28T02:00:04.000Z", "md5Checksum": "…" }
  ],
  "next_page_token": null
}
```

- `page_size` can be 1 to 100. The default is 50.
- When `next_page_token` is not null, pass it as `page_token` to get the next page.

### Upload a backup
Uploading takes two steps, so large files never pass through our server.

**Step 1.** Send `POST /files` with a JSON body:

```json
{ "name": "db-2026-11-28.sql.gz", "size": 1048576, "mime_type": "application/gzip" }
```

- `size` is the exact size of the file in bytes.
- `mime_type` is optional. The default is `application/octet-stream`.
- The response is `201` with an `upload_url`. That URL works for this one upload only and expires after about a week.

**Step 2.** `PUT` the file bytes to `upload_url` with the same `Content-Type`. Google answers `200` or `201` with the new file's `id`.

If the upload breaks halfway, ask Google how much it already has, then send the rest. See Google's guide to resumable uploads ("Resume an interrupted upload").

### Download a backup
`GET /files/{id}` streams the file. Each download must finish within 5 minutes, so download very large files on a fast connection.

### Delete an old backup
`DELETE /files/{id}` moves the file to the Drive trash and returns `{ "trashed": true, "id": "…" }`. Google empties the trash after 30 days.

## Example: nightly cron job (bash)

The script below does three things:
1. Dumps the database and compresses it.
2. Uploads the dump.
3. Keeps the 14 newest backups and trashes the rest.

It needs `curl` and `jq`.

```bash
#!/usr/bin/env bash
set -euo pipefail
API="https://adsbyshoaib.com/api/backup/v1"
KEY="$BACKUP_API_KEY"            # set in the server's environment, never in the script
KEEP=14

FILE="/tmp/db-$(date -u +%F-%H%M).sql.gz"
pg_dump "$DATABASE_URL" | gzip > "$FILE"
SIZE=$(stat -c %s "$FILE")
NAME=$(basename "$FILE")

UPLOAD_URL=$(curl -fsS -X POST "$API/files" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d "{\"name\":\"$NAME\",\"size\":$SIZE,\"mime_type\":\"application/gzip\"}" | jq -r .upload_url)

curl -fsS -T "$FILE" -H "Content-Type: application/gzip" "$UPLOAD_URL" > /dev/null
rm -f "$FILE"

# Keep the newest $KEEP files, trash the rest.
curl -fsS "$API/files?page_size=100" -H "Authorization: Bearer $KEY" \
  | jq -r ".files[$KEEP:][].id" \
  | while read -r ID; do
      curl -fsS -X DELETE "$API/files/$ID" -H "Authorization: Bearer $KEY" > /dev/null
    done
```

Crontab, every night at 02:00:

```
0 2 * * * BACKUP_API_KEY=absbk_… DATABASE_URL=… /opt/backup.sh >> /var/log/backup.log 2>&1
```

## If the key leaks
Tell us at once. We revoke the key and send you a new one. Your files already in Drive are not affected.
