# Independent ChatGPT MCP gateway

This service is an isolated integration layer. It does not move, import, or modify any existing Maná Diário or VivaFit data.

## Current scope

- Authenticated MCP endpoint at `POST /mcp` using a bearer token.
- Health endpoint at `GET /health`.
- `agent_run`: invokes the Abacus agent runtime in **Plan mode (read-only)**. It can analyze and plan, but it cannot modify files or run shell commands through this gateway.
- Persistent memory tools backed by a dedicated PostgreSQL database, in a non-exposed `chatgpt_private` schema with RLS enabled:
  - `integration_status`
  - `memory_search`
  - `memory_save`
- The Abacus runtime's own conversation/session files are stored under `AGENT_DATA_DIR`; that directory must be backed by persistent storage in production.

This is a foundation, not a completed deployment. The gateway must be built, supplied with a model-provider key, connected to a persistent database and persistent disk, and tested end to end before it is considered ready.

## Prepared configuration files

- `sql/001_chatgpt_memory.sql`: idempotent database setup for the private memory schema. The server also creates the same schema automatically at startup.
- `.env.example`: names and safe placeholders for the hosting environment; it contains no real secrets.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | HTTP port; defaults to 8080 |
| `MCP_ACCESS_TOKEN` | Yes | Random bearer token, at least 32 characters |
| `DATABASE_URL` | Yes | Dedicated PostgreSQL connection string |
| `MCP_USER_ID` | No | Memory namespace; defaults to `primary` |
| `AGENT_DATA_DIR` | Recommended | Persistent directory for agent workspace and conversation files |
| `AGENT_STORAGE_PERSISTENT` | No | Set to `true` only when the directory is on a persistent volume |
| `AGENT_MODEL` | No | Optional provider/model reference |
| `AGENT_TURN_TIMEOUT_MS` | No | Agent turn timeout; defaults to 180000 |
| `PGSSLMODE` | No | Set to `disable` only for a trusted local database without TLS; TLS verification is on by default |
| `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, etc. | One required | Key for a model provider supported by the agent |

The Abacus.AI hosted provider is intentionally disabled. ChatGPT's consumer subscription is not an API key and cannot be used as the Abacus agent's model-provider credential. ChatGPT connects to this gateway as an MCP client; the agent runtime uses its separately configured model provider.

Never commit credentials. Add them only to the hosting provider's secret/environment settings.

## Build and deploy

This is a pnpm monorepo workspace. Build from the repository root, not from this directory alone:

```sh
corepack enable
pnpm install --no-frozen-lockfile
pnpm --filter @abacus-ai/agent... build
node services/chatgpt-mcp/src/index.js
```

For a hosted deployment, use the repository root as the build context. The start command is `node services/chatgpt-mcp/src/index.js`; the health check path is `/health`. Configure a dedicated PostgreSQL database and persistent storage mounted at the value of `AGENT_DATA_DIR`. A free ephemeral filesystem is not sufficient to preserve agent conversations across restarts.


## Oracle Cloud + Cloudflare R2 deployment

The intended no-monthly-cost hosting target is an **OCI Always Free-eligible VM** with its boot/block volume in the tenancy's home region. Mount the persistent volume and set `AGENT_DATA_DIR` to a directory on that volume. The runtime writes both its workspace and `ABACUSAI_BOT_HOME` beneath this directory, so backing up this one directory captures the agent's local state.

OCI's published Always Free allowance currently includes up to 2 Ampere A1 OCPUs, 12 GB RAM, 200 GB combined block volume and five volume backups, subject to home-region availability and eligibility. OCI may reclaim Always Free compute instances it classifies as idle; therefore a persistent disk alone is not a complete disaster-recovery plan. See the official [Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

### Off-site backups to Cloudflare R2

The scripts in `scripts/` create timestamped compressed snapshots, upload the archive and its SHA-256 checksum to an R2 bucket using the S3-compatible API, and restore a selected snapshot only after checksum validation. A restore preserves the existing data directory under a `.pre-restore.<timestamp>` name instead of deleting it.

Install AWS CLI v2 on the VM. Create an R2 bucket and an API token with object read/write permissions for that bucket. Configure these values in a root-readable environment file (never commit it):

```sh
AGENT_DATA_DIR=/var/lib/abacusai/data
R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
R2_BUCKET=<bucket-name>
R2_PREFIX=abacusai-bot
AWS_ACCESS_KEY_ID=<R2-access-key-id>
AWS_SECRET_ACCESS_KEY=<R2-secret-access-key>
```

Clone this branch to `/opt/abacusai-bot` (or change the absolute script path in the service unit), copy the environment file to `/etc/abacusai-mcp-backup.env`, and restrict it with `chmod 600`. Install the units with `sudo cp services/chatgpt-mcp/deploy/systemd/abacus-agent-backup.* /etc/systemd/system/`, then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now abacus-agent-backup.timer`. Run a first backup manually with `sudo systemctl start abacus-agent-backup.service` and verify the uploaded archive and checksum in the R2 dashboard.

To restore, stop the gateway first, load the same environment file, and run:

```sh
services/chatgpt-mcp/scripts/restore-agent-data.sh <R2-object-key-of-the-tar.gz>
```

R2's current free monthly allowance is 10 GB-month of Standard storage, 1 million Class A requests and 10 million Class B requests; usage above those limits is billed. Set a usage alert and keep the bucket below the free allowance. See [R2 pricing](https://developers.cloudflare.com/r2/pricing/).

**Important limitations:** no cloud provider can promise that data is literally impossible to lose. OCI can reclaim idle free compute, accounts can be suspended, credentials can be revoked, and free-tier quotas can change. R2 provides a separate recovery copy, but only after credentials are configured and a backup/restore test succeeds. Do not mark the deployment ready until a restore test has been completed. The scripts do not automatically provision OCI or R2 accounts, create credentials, or enable billing.

## Security boundaries

- All MCP requests require bearer authentication.
- The agent is deliberately fixed to Plan mode: no arbitrary file edits or shell execution through `agent_run`.
- Host services and the Abacus.AI hosted account are disabled in this adapter.
- The memory namespace is fixed by server configuration, not supplied by callers.
- Memory tables live in a non-exposed schema with RLS enabled; SQL uses parameterized queries.
- No arbitrary shell, filesystem, or account-connector tools are exposed directly by the MCP gateway.
- Do not expose this gateway publicly until a strong token, dedicated database, model-provider key, and persistent storage are configured.
