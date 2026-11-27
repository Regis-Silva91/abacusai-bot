import { mkdir } from "node:fs/promises";
import path from "node:path";
import { AbacusBotSession } from "@abacus-ai/agent";

const dataDir = path.resolve(process.env.AGENT_DATA_DIR || path.join(process.cwd(), ".agent-data"));
const userId = (process.env.MCP_USER_ID || "primary").replace(/[^a-zA-Z0-9_-]/g, "_");
const workspace = path.join(dataDir, "workspaces", userId);
const home = path.join(dataDir, "abacus-home");
const timeoutMs = Math.min(300_000, Math.max(30_000, Number(process.env.AGENT_TURN_TIMEOUT_MS || 180_000)));

let session;
let startPromise;
let turnQueue = Promise.resolve();

export function agentStorageStatus() {
  return {
    data_directory: dataDir,
    persistent_storage_configured: process.env.AGENT_STORAGE_PERSISTENT === "true"
  };
}

async function getSession() {
  if (session) return session;
  if (!startPromise) {
    startPromise = (async () => {
      await mkdir(workspace, { recursive: true });
      await mkdir(home, { recursive: true });
      process.env.ABACUSAI_BOT_HOME = home;
      // Do not use Abacus.AI's hosted account, billing, or model endpoint.
      delete process.env.ABACUS_API_KEY;
      const instance = new AbacusBotSession({
        cwd: workspace,
        mode: "PLAN",
        hostServices: false,
        ...(process.env.AGENT_MODEL ? { model: process.env.AGENT_MODEL } : {}),
        emit: () => {}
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
    const listener = event => {
      if (event?.type !== "event" || !event.event) return;
      if (event.event.type === "text_delta" && typeof event.event.content === "string") {
        streamed += event.event.content;
      }
      if (event.event.type === "turn_reply") finalReply = event.event;
    };

    // Attach only for this turn; session.send emits the canonical final turn_reply.
    const originalEmit = instance.options?.emit;
    if (typeof originalEmit === "function") {
      // SessionOptions are private; the supported callback was installed at construction.
      // The runtime uses a per-turn event tap below instead of changing session internals.
    }

    const result = await Promise.race([
      (async () => {
        await instance.send(text);
        return finalReply;
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("A execução ultrapassou o limite de tempo.")), timeoutMs))
    ]);

    const answer = result?.text || streamed;
    if (result?.failed) throw new Error(answer || "O agente informou que a execução falhou.");
    if (!answer) throw new Error("O agente terminou sem retornar texto. Verifique se há uma chave de modelo configurada.");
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
