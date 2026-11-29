import { createServer } from "node:http";
import { Pool } from "pg";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { agentStorageStatus, closeAgentRuntime, configureAgentStorage, runAgentReadOnly } from "./agent-runtime.js";
import { isAccessTokenConfigured, isAuthorized } from "./security.js";
import { handleWebApp } from "./web-app.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from "@modelcontextprotocol/sdk/types.js";

const PORT = Number(process.env.PORT || 8080);
const ACCESS_TOKEN = process.env.MCP_ACCESS_TOKEN || "";
const USER_ID = process.env.MCP_USER_ID || "primary";
const DATABASE_URL = process.env.DATABASE_URL || "";
const MAX_BODY_BYTES = 1_000_000;
const MAX_MEMORY_CHARS = 12_000;

if (!isAccessTokenConfigured(ACCESS_TOKEN)) throw new Error("MCP_ACCESS_TOKEN must contain at least 32 characters.");
if (!DATABASE_URL) throw new Error("DATABASE_URL is required; use a dedicated database for this integration.");

function secureDatabaseUrl(raw) {
  if (process.env.PGSSLMODE === "disable") return raw;
  try {
    const url = new URL(raw);
    url.searchParams.set("sslmode", "verify-full");
    return url.toString();
  } catch {
    return raw;
  }
}

const pool = new Pool({
  connectionString: secureDatabaseUrl(DATABASE_URL),
  ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true },
  max: 5,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000
});

await pool.query("CREATE SCHEMA IF NOT EXISTS chatgpt_private");
await pool.query("REVOKE ALL ON SCHEMA chatgpt_private FROM PUBLIC");
await pool.query(`
  CREATE TABLE IF NOT EXISTS chatgpt_private.chatgpt_memory (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`);
await pool.query("ALTER TABLE chatgpt_private.chatgpt_memory ENABLE ROW LEVEL SECURITY");
await pool.query("CREATE INDEX IF NOT EXISTS chatgpt_memory_user_created_idx ON chatgpt_private.chatgpt_memory (user_id, created_at DESC)");
await pool.query("CREATE TABLE IF NOT EXISTS chatgpt_private.agent_workspace_snapshots (user_id TEXT PRIMARY KEY, snapshot JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
await pool.query("REVOKE ALL ON chatgpt_private.agent_workspace_snapshots FROM PUBLIC");
await pool.query("ALTER TABLE chatgpt_private.agent_workspace_snapshots ENABLE ROW LEVEL SECURITY");
configureAgentStorage(pool);

function json(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

function textResult(text) {
  return { content: [{ type: "text", text }] };
}

function makeMcpServer() {
  const server = new Server(
    { name: "abacusai-bot-independent-gateway", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "integration_status",
        description: "Check the independent gateway and persistent memory status.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false }
      },
      {
        name: "agent_run",
        description: "Run the AbacusAI Bot agent in read-only Plan mode. It can analyze, research, and plan, but cannot modify files or execute shell commands through this gateway.",
        inputSchema: {
          type: "object",
          properties: { prompt: { type: "string", minLength: 1, maxLength: 12000 } },
          required: ["prompt"],
          additionalProperties: false
        }
      },
      {
        name: "memory_search",
        description: "Search durable notes saved for this ChatGPT integration.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", minLength: 1, maxLength: 500 },
            limit: { type: "integer", minimum: 1, maximum: 20 }
          },
          required: ["query"],
          additionalProperties: false
        }
      },
      {
        name: "memory_save",
        description: "Save a durable note for future conversations. Do not save secrets, passwords, or API keys.",
        inputSchema: {
          type: "object",
          properties: {
            content: { type: "string", minLength: 1, maxLength: MAX_MEMORY_CHARS },
            category: { type: "string", minLength: 1, maxLength: 40 }
          },
          required: ["content"],
          additionalProperties: false
        }
      }
    ]
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    try {
      if (name === "integration_status") {
        await pool.query("SELECT 1");
        return textResult(JSON.stringify({
          gateway: "online",
          persistent_memory: "connected",
          agent_execution: "runtime_adapter_added_read_only",
          agent_storage: agentStorageStatus(),
          model_provider_configured: ["OPENAI_API_KEY","ANTHROPIC_API_KEY","OPENROUTER_API_KEY","GEMINI_API_KEY","DEEPSEEK_API_KEY","BASETEN_API_KEY","CEREBRAS_API_KEY","FIREWORKS_API_KEY","GROQ_API_KEY","HF_TOKEN","MINIMAX_API_KEY","MISTRAL_API_KEY","MOONSHOT_API_KEY","NVIDIA_API_KEY","OPENCODE_API_KEY","AI_GATEWAY_API_KEY","XAI_API_KEY","ZAI_API_KEY"].some(key => Boolean(process.env[key])),
          project_data: "isolated"
        }));
      }

      if (name === "agent_run") {
        const prompt = String(args.prompt || "").trim();
        if (!prompt) return textResult("Escreva a tarefa para o agente.");
        const answer = await runAgentReadOnly(prompt);
        return textResult(answer);
      }

      if (name === "memory_search") {
        const query = String(args.query || "").trim();
        const limit = Math.min(20, Math.max(1, Number(args.limit || 10)));
        if (!query) return textResult("Informe um termo para pesquisar.");
        const result = await pool.query(
          "SELECT id, category, content, created_at FROM chatgpt_private.chatgpt_memory WHERE user_id = $1 AND content ILIKE $2 ORDER BY created_at DESC LIMIT $3",
          [USER_ID, `%${query}%`, limit]
        );
        return textResult(JSON.stringify(result.rows));
      }

      if (name === "memory_save") {
        const content = String(args.content || "").trim();
        const category = String(args.category || "general").trim().slice(0, 40) || "general";
        if (!content || content.length > MAX_MEMORY_CHARS) {
          return textResult("O conteúdo está vazio ou ultrapassa o limite permitido.");
        }
        const result = await pool.query(
          "INSERT INTO chatgpt_private.chatgpt_memory (user_id, category, content) VALUES ($1, $2, $3) RETURNING id, category, content, created_at",
          [USER_ID, category, content]
        );
        return textResult(JSON.stringify(result.rows[0]));
      }

      return { isError: true, content: [{ type: "text", text: "Ferramenta não encontrada." }] };
    } catch (error) {
      console.error("[mcp] tool failed: operation_error");
      return { isError: true, content: [{ type: "text", text: "A ferramenta falhou. Consulte os logs do servidor." }] };
    }
  });

  return server;
}

const httpServer = createServer(async (req, res) => {
  const pathname = req.url?.split("?")[0];
  if (await handleWebApp(req, res, { pool, accessToken: ACCESS_TOKEN })) return;
  if (req.method === "GET" && (pathname === "/health" || pathname === "/")) {
    try {
      await pool.query("SELECT 1");
      return json(res, 200, {
        status: "ok",
        service: "abacusai-bot-chatgpt-mcp",
        persistent_memory: "connected",
        agent_workspace: agentStorageStatus().storage_mode
      });
    } catch {
      return json(res, 503, { status: "degraded" });
    }
  }

  if (pathname !== "/mcp") return json(res, 404, { error: "Not found" });
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return json(res, 405, { error: "Method not allowed" });
  }
  if (!isAuthorized(req, ACCESS_TOKEN)) return json(res, 401, { error: "Unauthorized" });

  const declaredLength = Number(req.headers["content-length"] || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return json(res, 413, { error: "Request body too large" });
  }

  const mcp = makeMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  try {
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  } catch (error) {
    console.error("[mcp] request failed: transport_error");
    if (!res.headersSent) json(res, 500, { error: "MCP request failed" });
    else res.end();
  } finally {
    await transport.close().catch(() => {});
    await mcp.close().catch(() => {});
  }
});

httpServer.requestTimeout = 300_000;
httpServer.headersTimeout = 15_000;
httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`[gateway] listening on ${PORT}`);
});

async function shutdown() {
  httpServer.close();
  await closeAgentRuntime();
  await pool.end();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
