import { mkdir, readdir, readFile, writeFile, lstat } from "node:fs/promises";
import path from "node:path";
import { AbacusBotSession } from "@abacus-ai/agent";

const dataDir = path.resolve(process.env.AGENT_DATA_DIR || path.join(process.cwd(), ".agent-data"));
const userId = (process.env.MCP_USER_ID || "primary").replace(/[^a-zA-Z0-9_-]/g, "_");
const workspace = path.join(dataDir, "workspaces", userId);
const home = path.join(dataDir, "abacus-home");
const timeoutMs = Math.min(300_000, Math.max(30_000, Number(process.env.AGENT_TURN_TIMEOUT_MS || 180_000)));

let storagePool;
let session;
let startPromise;
let turnQueue = Promise.resolve();
let activeTurn = null;

export function configureAgentStorage(pool) {
  storagePool = pool;
}

export function agentStorageStatus() {
  return {
    data_directory: dataDir,
    persistent_storage_configured: Boolean(storagePool),
    storage_mode: storagePool ? "neon_postgresql_snapshot" : "ephemeral",
    durable_memory: "postgresql_neon",
    snapshot_scope: storagePool ? "agent_workspace_and_home" : "none"
  };
}

const MAX_SNAPSHOT_FILES = 500;
const MAX_SNAPSHOT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOT_TOTAL_BYTES = 8 * 1024 * 1024;

async function collectFiles(root, prefix, output, budget) {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (output.length >= MAX_SNAPSHOT_FILES) break;
    const full = path.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await collectFiles(full, path.join(prefix, entry.name), output, budget);
      continue;
    }
    if (!entry.isFile()) continue;
    const info = await lstat(full);
    if (info.size > MAX_SNAPSHOT_FILE_BYTES || budget.bytes + info.size > MAX_SNAPSHOT_TOTAL_BYTES) continue;
    const data = await readFile(full);
    output.push({ root: prefix.split(path.sep)[0], path: path.join(prefix.split(path.sep).slice(1).join(path.sep), entry.name).split(path.sep).join("/"), data: data.toString("base64") });
    budget.bytes += data.length;
  }
}

async function restoreWorkspace() {
  if (!storagePool) return;
  const result = await storagePool.query(
    "SELECT snapshot FROM chatgpt_private.agent_workspace_snapshots WHERE user_id = $1", [userId]
  );
  const files = result.rows[0]?.snapshot?.files;
  if (!Array.isArray(files)) return;
  for (const item of files) {
    if (!item || !["workspace", "home"].includes(item.root) || typeof item.path !== "string" || typeof item.data !== "string") continue;
    const parts = item.path.split("/");
    if (parts.some(part => !part || part === "." || part === "..")) continue;
    const root = item.root === "workspace" ? workspace : home;
    const target = path.resolve(root, ...parts);
    if (!target.startsWith(root + path.sep)) continue;
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(item.data, "base64"));
  }
}

async function persistWorkspace() {
  if (!storagePool) return;
  const files = [];
  const budget = { bytes: 0 };
  await collectFiles(workspace, "workspace", files, budget);
  await collectFiles(home, "home", files, budget);
  await storagePool.query(
    "INSERT INTO chatgpt_private.agent_workspace_snapshots(user_id, snapshot, updated_at) VALUES($1, $2::jsonb, NOW()) ON CONFLICT(user_id) DO UPDATE SET snapshot = EXCLUDED.snapshot, updated_at = NOW()",
    [userId, JSON.stringify({ version: 1, files })]
  );
}

async function getSession() {
  if (session) return session;
  if (!startPromise) {
    startPromise = (async () => {
      await mkdir(workspace, { recursive: true });
      await mkdir(home, { recursive: true });
      await restoreWorkspace();
      process.env.ABACUSAI_BOT_HOME = home;
      // Do not use Abacus.AI's hosted account, billing, or model endpoint.
      delete process.env.ABACUS_API_KEY;
      const instance = new AbacusBotSession({
        cwd: workspace,
        mode: "PLAN",
        hostServices: false,
        ...(process.env.AGENT_MODEL ? { model: process.env.AGENT_MODEL } : {}),
        emit: event => activeTurn?.(event)
      });
      await instance.start();
      session = instance;
      return instance;
    })().catch(error => {
      startPromise = undefined;
      throw error;
    });
  }
  return startPromise;
}

export async function runAgentReadOnly(prompt) {
  const text = String(prompt || "").trim();
  if (!text || text.length > 12_000) throw new Error("Prompt vazio ou acima do limite de 12.000 caracteres.");

  const run = async () => {
    const instance = await getSession();
    let finalReply;
    let streamed = "";
    activeTurn = event => {
      if (event?.type !== "event" || !event.event) return;
      if (event.event.type === "text_delta" && typeof event.event.content === "string") {
        streamed += event.event.content;
      }
      if (event.event.type === "turn_reply") finalReply = event.event;
    };

    let timer;
    try {
      await Promise.race([
        instance.send(text),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("A execução ultrapassou o limite de tempo.")), timeoutMs);
        })
      ]);
    } catch (error) {
      if (String(error?.message || error).includes("limite de tempo")) {
        await instance.stop().catch(() => {});
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      activeTurn = null;
    }

    const answer = finalReply?.text || streamed;
    if (finalReply?.failed) throw new Error(answer || "O agente informou que a execução falhou.");
    if (!answer) throw new Error("O agente terminou sem retornar texto. Verifique se há uma chave de modelo configurada.");
    try { await persistWorkspace(); } catch (error) { console.error("[agent-storage] snapshot save failed:", error?.message || error); }
    return answer;
  };

  const current = turnQueue.then(run, run);
  turnQueue = current.then(() => undefined, () => undefined);
  return current;
}

export async function closeAgentRuntime() {
  if (session) {
    session.dispose();
    session = undefined;
    startPromise = undefined;
  }
}
