import type { Clock, JiraClient, KvStore } from "@forge-core/core-common";
import { CoreError, systemClock } from "@forge-core/core-common";
import { callerFrom, validateInput, type Caller, type InputValidator } from "@forge-core/core-agentkit";

export interface ActionDef<I=unknown,O=unknown> { key:string; name:string; description:string; verb:"GET"|"CREATE"|"UPDATE"|"DELETE"|"TRIGGER"; input:InputValidator<I>; identity:"user"|"app"; admin?:boolean; confirm?:boolean; maxItems?:number; summarize?:(o:O)=>string; handler:(args:{input:I;caller:Caller;jira:JiraClient;kv:KvStore;clock:Clock})=>Promise<O> }
export interface Registry { actions: ActionDef[]; byKey: Map<string,ActionDef> }
export type ActionResult<O>={ok:true;data:O;summary?:string;truncated?:boolean}|{ok:false;error:{code:string;message:string;retriable:boolean;hint?:string}};
export interface ActionRuntime { jira:(identity:"user"|"app")=>Promise<JiraClient>|JiraClient; kv:KvStore; clock?:Clock; quota?:(key:string)=>Promise<void> }
/** Defines one validated Forge action. */
export function defineAction<I,O>(action:ActionDef<I,O>):ActionDef<I,O>{return action;}
/** Creates a registry and rejects duplicate or malformed action keys. */
export function createRegistry(actions:readonly unknown[]):Registry {
  const defs=actions as ActionDef[];const byKey=new Map<string,ActionDef>();for(const action of defs){if(!/^[a-z][a-z0-9-]{0,62}$/.test(action.key))throw new CoreError("INVALID_ACTION_KEY",`Invalid action key ${action.key}`);if(byKey.has(action.key))throw new CoreError("DUPLICATE_ACTION",`Duplicate action ${action.key}`);byKey.set(action.key,action);}return {actions:[...defs],byKey};
}
/** Builds named handler functions for an action registry. */
export function exportHandlers(registry:Registry,runtime:ActionRuntime):Record<string,(request:{payload?:unknown;context?:unknown})=>Promise<ActionResult<unknown>>> {
  const handlers:Record<string,(request:{payload?:unknown;context?:unknown})=>Promise<ActionResult<unknown>>>={};
  for(const action of registry.actions){const exportName=action.key.replace(/-([a-z0-9])/g,(_,c:string)=>c.toUpperCase());handlers[exportName]=async request=>{
    try{
      const input=validateInput(action.input,request.payload);if(!input.ok)return {ok:false,error:{code:"VALIDATION",message:input.error.map(x=>x.message).join("; "),retriable:false}};
      const caller=callerFrom(request.context);if(action.admin&&!(request.context as Record<string,unknown>|undefined)?.isAdmin)throw new CoreError("FORBIDDEN","Administrator permission required");
      await runtime.quota?.(action.key);const work=action.handler({input:input.value,caller,jira:await runtime.jira(action.identity),kv:runtime.kv,clock:runtime.clock??systemClock});
      const timeout=new Promise<never>((_,reject)=>setTimeout(()=>reject(new CoreError({code:"ACTION_TIMEOUT",message:"Action exceeded its 50 second budget",retriable:true})),50000));let data=await Promise.race([work,timeout]);let truncated=false;
      if(Array.isArray(data)&&data.length>(action.maxItems??50)){data=data.slice(0,action.maxItems??50);truncated=true;}
      const summary=action.summarize?.(data);while(new TextEncoder().encode(JSON.stringify(data)).length>4_000_000&&Array.isArray(data)&&data.length){data=data.slice(0,Math.max(1,Math.floor(data.length/2)));truncated=true;}
      return {ok:true,data,...(summary?{summary}:{}),...(truncated?{truncated:true}:{})};
    }catch(error){const e=error instanceof CoreError?error:new CoreError({code:"ACTION_FAILED",message:"Action failed",retriable:false});return {ok:false,error:{code:e.code,message:e.message,retriable:e.retriable,...(e.hint?{hint:e.hint}:{})}};}
  };}
  return handlers;
}
export interface ManifestOptions { functions?:{key:string;handler:string;timeoutSeconds?:number}[];agent?:{key:string;name:string;description?:string;prompt:string;conversationStarters:string[];actions?:string[];skills?:string[]};mcp?:{key:string;name:string;tools:string[]};skills?:{key:string;name:string;description:string;tools:string[]}[] }
const q=(s:string)=>JSON.stringify(s);
/** Generates Forge action, function, agent, MCP and skill YAML from one registry. */
export function genManifest(registry:Registry,o:ManifestOptions={}):string {
  if(o.agent&&o.agent.name.length>30)throw new CoreError("MANIFEST_LIMIT","Agent name exceeds 30 characters");if(o.mcp&&o.mcp.tools.length>50)throw new CoreError("MANIFEST_LIMIT","MCP has more than 50 tools");
  const lines=["modules:","  function:"];
  for(const fn of o.functions??[])lines.push(`    - key: ${q(fn.key)}`,`      handler: ${fn.handler}`,...(fn.timeoutSeconds?[`      timeoutSeconds: ${fn.timeoutSeconds}`]:[]));
  for(const action of registry.actions){const exp=action.key.replace(/-([a-z0-9])/g,(_,c:string)=>c.toUpperCase());lines.push(`    - key: ${q(`${action.key}-function`)}`,`      handler: actions.${exp}`);}
  lines.push("  action:");for(const action of registry.actions){if(action.key.length>=64)throw new CoreError("MANIFEST_LIMIT","Action key must be under 64 characters");lines.push(`    - key: ${q(action.key)}`,`      name: ${q(action.name)}`,`      description: ${q(action.description)}`,`      function: ${q(`${action.key}-function`)}`,`      actionVerb: ${action.verb}`,"      inputs:");for(const [key,p] of Object.entries(action.input.schema)){lines.push(`        ${q(key)}:`,`          title: ${q(p.title)}`,`          description: ${q(p.description)}`,`          type: ${p.type}`,...(p.required?["          required: true"]:[]),...(p.enum?[`          enum: [${p.enum.map(q).join(", ")}]`]:[]));}}
  if(o.agent){const acts=o.agent.actions??registry.actions.map(x=>x.key);for(const key of acts)if(!registry.byKey.has(key))throw new CoreError("MANIFEST_ACTION_MISSING",`Unknown action ${key}`);lines.push("  rovo:agent:",`    - key: ${q(o.agent.key)}`,`      name: ${q(o.agent.name)}`,`      description: ${q(o.agent.description??o.agent.name)}`,`      prompt: ${q(o.agent.prompt)}`,"      conversationStarters:",...o.agent.conversationStarters.map(x=>`        - ${q(x)}`),"      actions:",...acts.map(x=>`        - ${q(x)}`));if(o.agent.skills?.length)lines.push("      skills:",...o.agent.skills.map(x=>`        - ${q(x)}`));}
  if(o.mcp){lines.push("  rovo:mcp:",`    - key: ${q(o.mcp.key)}`,`      name: ${q(o.mcp.name)}`,"      tools:",...o.mcp.tools.map(x=>`        - ${q(x)}`));}
  if(o.skills?.length){lines.push("  rovo:skill:");for(const s of o.skills)lines.push(`    - key: ${q(s.key)}`,`      source:`,`        dir: skills/${s.name}`,`      dependencies:`,`        tools:`,...s.tools.map(x=>`          - ${q(x)}`));}
  return `${lines.join("\n")}\n`;
}
/** Generates an Agent Skills compatible SKILL.md with a judge install connect line. */
export function genSkillMd(registry:Registry,o:{name:string;description:string;when:string[];steps:string[];guardrails:string[];judgeAppUuid?:string}):string {
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(o.name)||o.name.length>64||!o.description||o.description.length>1024)throw new CoreError("INVALID_SKILL","Invalid skill name or description");
  const tools=registry.actions.map(a=>`- ${a.key}: ${a.description}`);const content=["---",`name: ${o.name}`,`description: ${o.description}`,"---","", "## When to use",...o.when.map(x=>`- ${x}`),"", "## Tools",...tools,"", "## Steps",...o.steps.map((x,i)=>`${i+1}. ${x}`),"", "## Guardrails",...o.guardrails.map(x=>`- ${x}`)];if(o.judgeAppUuid)content.push("",`Connect to the judge app: https://mcp.atlassian.com/forge/${o.judgeAppUuid}`);if(content.length>500)throw new CoreError("SKILL_TOO_LONG","Skill exceeds 500 lines");return `${content.join("\n")}\n`;
}
/** Returns the tested MCP setup sentence for the judge app UUID. */
export function renderTestingLine(o:{appName:string;judgeAppUuid:string;site?:string}):string {return `Enable MCP tools: Atlassian Administration > Apps > Sites > (${o.site??"site"}) > Connected apps > (${o.appName}) > Tools > turn on. Endpoint https://mcp.atlassian.com/forge/${o.judgeAppUuid}; add with claude mcp add --transport http ${o.appName.toLowerCase().replace(/[^a-z0-9-]/g,"-")} https://mcp.atlassian.com/forge/${o.judgeAppUuid} then /mcp.`;}
export { callerFrom };
