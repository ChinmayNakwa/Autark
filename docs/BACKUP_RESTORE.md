# Backups and restore

The API keeps everything in one SQLite file on the Render disk (`DB_PATH=/var/data/autark.db`): listings, the ledger and sales,
sessions and the encrypted agent-wallet keys. Litestream copies every change to a Backblaze B2 bucket within seconds.

## One-time setup
1. In Backblaze, create a **private** bucket and an application key limited to that bucket (read and write).
2. In the Render dashboard, set: `B2_BUCKET`, `B2_ENDPOINT` (e.g. `https://s3.us-west-004.backblazeb2.com`), `B2_REGION` (`us-west-004`), `B2_KEY_ID`, `B2_APP_KEY`. Optional: `LITESTREAM_SHA256` of the Litestream tarball.
3. Deploy. The log line `litestream: ... replicating` confirms it. With the `B2_*` values missing the API still starts but prints `WARNING: backups are OFF`.

The bucket holds only what is in the database, so the wallet keys in it are still encrypted by `SECRETS_KEY`. That secret is **not** in the bucket: keep your own copy somewhere safe, or a restored database cannot be read.

## What happens on a lost or empty disk
`ops/render-start.sh` sees there is no database file and runs `litestream restore -if-replica-exists` before starting the API. A brand-new deploy with an empty bucket just starts empty.

## Restore drill (do this once, then after any change to the setup)
On any machine with Litestream and the same `B2_*` values in the environment:
```bash
litestream restore -config ops/litestream.yml -o /tmp/restore-test.db /var/data/autark.db
npm run restore:check -w @autark/api -- /tmp/restore-test.db
```
`restore:check` opens the copy read-only and prints SQLite's integrity result, the schema version and row counts. It exits non-zero if the copy is damaged or was never migrated. Compare the counts with the live site.

## Other safety nets
- Before the one migration that rewrites the ledger table, the API copies the database to `<db>.pre-v12.bak` (only for databases that still need it).
- A database newer than the code is refused at boot, so an old deploy cannot damage a newer schema.

## Limits
- One disk, one machine. Litestream protects against losing the disk, not against running two API copies at once.
- Replication lags by a few seconds, so a crash can lose the last few seconds of writes.
- `SELLER_PROCESSES=on` gives each seller its own database file under `data/sellers/`; those are not replicated. Keep it off in production.
