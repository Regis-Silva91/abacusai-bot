import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isAuthorized } from "./security.js";
import { agentStorageStatus, runAgentReadOnly } from "./agent-runtime.js";

const pagePath = new URL("../public/index.html", import.meta.url);
const MAX_BODY_BYTES = 1_000_000;
const MAX_MEMORY_CHARS = 12_000;
const USER_ID = process.env.MCP_USER_ID || "primary";
const PROVIDER_KEYS = ["OPENAI_API_KEY","ANTHROPIC_API_KEY","OPENROUTER_API_KEY","GEMINI_API_KEY","DEEPSEEK_API_KEY","BASETEN_API_KEY","CEREBRAS_API_KEY","FIREWORKS_API_KEY","GROQ_API_KEY","HF_TOKEN","MINIMAX_API_KEY","MISTRAL_API_KEY","MOONSHOT_API_KEY","NVIDIA_API_KEY","OPENCODE_API_KEY","AI_GATEWAY_API_KEY","XAI_API_KEY","ZAI_API_KEY"];

function json(res,status,value){res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store"});res.end(JSON.stringify(value));}
async function body(req){let raw="";for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>MAX_BODY_BYTES)throw new Error("Request body too large");}return raw?JSON.parse(raw):{};}

export async function handleWebApp(req,res,{pool,accessToken}){
  const pathname=req.url?.split("?")[0];
  if(req.method==="GET"&&pathname==="/app"){
    try{const html=await readFile(fileURLToPath(pagePath),"utf8");res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"});res.end(html);}catch{json(res,500,{error:"Interface indisponível"});}return true;
  }
  const routes=["/api/status","/api/memory/search","/api/memory/save","/api/agent/run"];
  if(!routes.includes(pathname))return false;
  if(!isAuthorized(req,accessToken)){json(res,401,{error:"Chave de acesso inválida"});return true;}
  try{
    if(pathname==="/api/status"&&req.method==="GET"){
      await pool.query("SELECT 1");
      json(res,200,{gateway:"online",persistent_memory:"connected",agent_execution:"read_only_plan",agent_storage:agentStorageStatus(),model_provider_configured:PROVIDER_KEYS.some(k=>Boolean(process.env[k])),note:"A execução do agente pode exigir uma credencial de provedor de modelo."});return true;
    }
    if(req.method!=="POST"){res.setHeader("Allow",pathname==="/api/status"?"GET":"POST");json(res,405,{error:"Método não permitido"});return true;}
    const input=await body(req);
    if(pathname==="/api/memory/search"){
      const query=String(input.query||"").trim();if(!query||query.length>500){json(res,400,{error:"A pesquisa deve ter entre 1 e 500 caracteres"});return true;}
      const result=await pool.query("SELECT id,category,content,created_at FROM chatgpt_private.chatgpt_memory WHERE user_id=$1 AND content ILIKE $2 ORDER BY created_at DESC LIMIT 20",[USER_ID,"%"+query+"%"]);
      json(res,200,{notes:result.rows});return true;
    }
    if(pathname==="/api/memory/save"){
      const content=String(input.content||"").trim();const category=String(input.category||"geral").trim().slice(0,40)||"geral";
      if(!content||content.length>MAX_MEMORY_CHARS){json(res,400,{error:"A nota está vazia ou ultrapassa 12.000 caracteres"});return true;}
      const result=await pool.query("INSERT INTO chatgpt_private.chatgpt_memory(user_id,category,content) VALUES($1,$2,$3) RETURNING id,category,content,created_at",[USER_ID,category,content]);
      json(res,201,result.rows[0]);return true;
    }
    if(pathname==="/api/agent/run"){
      const prompt=String(input.prompt||"").trim();if(!prompt||prompt.length>12_000){json(res,400,{error:"A solicitação deve ter entre 1 e 12.000 caracteres"});return true;}
      const answer=await runAgentReadOnly(prompt);json(res,200,{answer});return true;
    }
  }catch(error){
    const message=String(error?.message||error);
    const status=message.includes("Request body too large")?413:message.includes("JSON")?400:500;
    json(res,status,{error:status===500?"A operação falhou. Verifique os logs do servidor.":message});
  }
  return true;
}
