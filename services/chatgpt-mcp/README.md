# Independent ChatGPT MCP gateway

This service is an isolated integration layer. It does not move, import, or modify any existing Maná Diário or VivaFit data.

## Current scope

- Authenticated MCP endpoint at `POST /mcp` using a bearer token.
- Health endpoint at `GET /health`.
- Persistent memory tools backed by a dedicated PostgreSQL database:
  - `integration_status`
  - `memory_search`
  - `memory_save`
- Stateless Streamable HTTP transport, suitable for a remote MCP client.

The Abacus agent execution engine is deliberately reported as `not_connected_yet`. The gateway is not considered a completed Abacus-to-ChatGPT integration until the agent runtime is safely decoupled, connected here, deployed, and tested end to end.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | HTTP port; defaults to 8080 |
| `MCP_ACCESS_TOKEN` | Yes | Random bearer token, at least 32 characters |
| `DATABASE_URL` | Yes | Dedicated PostgreSQL connection string |
| `MCP_USER_ID` | No | Memory namespace; defaults to `primary` |
| `PGSSLMODE` | No | Set to `disable` only for a trusted local database |

Never commit credentials. Add them only to the hosting provider's secret/environment settings.

## Deploy

Use this directory as the service root in the hosting provider. Build command: `npm install`. Start command: `npm start`. Health check path: `/health`.

A persistent PostgreSQL database is required. Do not use an ephemeral filesystem for memory.

## Security boundaries

- All MCP requests require bearer authentication.
- The memory namespace is fixed by server configuration, not supplied by callers.
- SQL uses parameterized queries.
- No arbitrary shell, filesystem, or account-connector tools are exposed.
- Do not expose this gateway publicly until a strong token and a dedicated database are configured.
