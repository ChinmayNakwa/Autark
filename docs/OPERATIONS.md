# Operations: health, readiness and metrics

Three endpoints on the API (not forwarded by the web app's proxy, so reach them on the API's own address).

| Endpoint | For | Answers |
|---|---|---|
| `GET /healthz` | Render's health check | `200` while the database answers, else `503` (a restart is due). One cheap query. |
| `GET /readyz` | You, uptime monitors | Full picture, below. `503` only when the database is gone. |
| `GET /metrics` | Prometheus / Grafana | Numbers in Prometheus text format. Needs the `x-admin-token` header; off when `ADMIN_TOKEN` is unset. |

## /readyz
`status` is `ok`, `degraded` or `down`, with a plain `problems` list.
- **database**: answers, and its schema version.
- **dependencies**: the Hedera mirror node and the payment facilitator, each probed with a 3 s timeout and cached for 15 s. A slow or failing service makes the status `degraded`, never `503`: restarting the API would not fix someone else's outage.
- **workers**: the last pass of each background loop that has run in this process, how long ago, and `stalled` when it has been silent for three times its interval.
- **leader**: whether the money and chain loops' lease is free, held by this process, or held by another one.
- **backups**: whether the Backblaze settings are present. This says "configured", not "replicating"; check Litestream's own log line for that.

## What to alert on (metrics)
| Metric | Alert when |
|---|---|
| `autark_worker_stalled{worker}` | `== 1` for 5 minutes |
| `autark_worker_ok{worker}` | `== 0` for 10 minutes |
| `autark_ledger_unconfirmed_oldest_age_seconds` | above 1800: a payment's outcome has been unknown for 30 minutes |
| `autark_workers_lease_held` | summed over all processes is `0` for 2 minutes (nobody runs the loops) or above `1` |
| `autark_backups_configured` | `== 0` on the production deploy |
| `autark_uptime_seconds` | drops often: crash loop |

Workers appear only in the process that runs them: with `RUN_WORKERS=off` the web server shows only the per-instance loops (credibility, ENS sync, MCP checks), and the worker process shows the rest.
