import { describe, expect, it } from "vitest";
import { defineInput } from "@forge-core/core-agentkit";
import { createRegistry, genManifest, genSkillMd, renderTestingLine } from "../src/index.js";

describe("core-agent",()=>{
  it("generates action manifest with distinct function keys, camel-cased exports and selected Rovo modules",()=>{const input=defineInput<{issueKey:string}>({issueKey:{type:"string",title:"Issue",description:"Issue key",required:true}});const registry=createRegistry([{key:"list-my-pending-approvals",name:"Pending",description:"List pending items",verb:"GET",identity:"user",input,handler:async()=>[]}]);const yaml=genManifest(registry,{agent:{key:"agent",name:"Test Agent",prompt:"Prompt",conversationStarters:["Start"]},mcp:{key:"mcp",name:"Tools",tools:["list-my-pending-approvals"]}});expect(yaml).toContain("key: \"list-my-pending-approvals-function\"");expect(yaml).toContain("handler: actions.listMyPendingApprovals");expect(yaml).toContain("function: \"list-my-pending-approvals-function\"");expect(yaml).toContain("rovo:mcp:");expect(yaml).not.toContain("confirm:");});
  it("creates a bounded skill and testing connect sentence",()=>{const registry=createRegistry([]);const md=genSkillMd(registry,{name:"test-skill",description:"Test description",when:["Need help"],steps:["Review"],guardrails:["Do not write"]});expect(md).toContain("## Guardrails");expect(renderTestingLine({appName:"Forge Test",judgeAppUuid:"abc"})).toContain("/forge/abc");});
});
