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

## Security boundaries

- All MCP requests require bearer authentication.
- The agent is deliberately fixed to Plan mode: no arbitrary file edits or shell execution through `agent_run`.
- Host services and the Abacus.AI hosted account are disabled in this adapter.
- The memory namespace is fixed by server configuration, not supplied by callers.
- Memory tables live in a non-exposed schema with RLS enabled; SQL uses parameterized queries.
- No arbitrary shell, filesystem, or account-connector tools are exposed directly by the MCP gateway.
- Do not expose this gateway publicly until a strong token, dedicated database, model-provider key, and persistent storage are configured.
