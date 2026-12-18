import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import { collisionSafeKey, createSeeder, registerAdapter, seedConsumer, seedResolvers, validateManifest, type SeedManifest, type StepAdapter } from "../src/index.js";

describe("core-seed",()=>{
  it("detects cycles and missing references",()=>{const manifest={version:1,seedId:"sample-seed",app:"test",steps:[{id:"one",kind:"test",after:["two"]},{id:"two",kind:"test",after:["one"]}]} as SeedManifest;expect(validateManifest(manifest).ok).toBe(false);});
  it("rejects undeclared fields and allocates a pinned collision-safe key",async()=>{const manifest={version:1,seedId:"sample-seed",app:"test",steps:[{id:"one",kind:"test"}],extra:true};expect(validateManifest(manifest).ok).toBe(false);const kv=memoryKv();const calls:string[]=[];const available=async(key:string)=>{calls.push(key);return key==="PRJ3";};expect(await collisionSafeKey(kv,"project","PRJ",available)).toBe("PRJ3");expect(await collisionSafeKey(kv,"project","PRJ",available)).toBe("PRJ3");expect(calls).toEqual(["PRJ","PRJ2","PRJ3"]);});
  it("runs in dependency order, resumes idempotently, and resets in reverse",async()=>{const manifest={version:1,seedId:"sample-seed",app:"test",steps:[{id:"first",kind:"test"},{id:"second",kind:"test",after:["first"]}]} as SeedManifest;const kv=memoryKv();const order:string[]=[];const reg=new Map<string,StepAdapter>();registerAdapter(reg,{kind:"test",paramsSchema:{},apply:async(_p,ctx)=>{order.push(ctx.step.id);return {id:ctx.step.id};},delete:async(_r,ctx)=>{order.push(`delete-${ctx.step.id}`);}});const seeder=createSeeder({manifest,adapters:reg,kv,clock:fixedClock("2026-11-19T00:00:00Z")});const run=await seeder.start();if(!run.ok)throw run.error;expect(await seeder.runSlice(run.value.runId)).toBe("done");expect(await seeder.runSlice(run.value.runId)).toBe("done");expect(order).toEqual(["first","second"]);await seeder.reset();expect(order.slice(-2)).toEqual(["delete-second","delete-first"]);});
  it("resolves row templates and resumes row ledger entries",async()=>{const manifest={version:1,seedId:"sample-seed",app:"test",steps:[{id:"rows",kind:"test",params:{summary:"{{row.title}}",at:"{{now}}"},rows:[{key:"a",title:"First"},{key:"b",title:"Second"}]}]} as SeedManifest;const received:unknown[]=[];const adapters=new Map<string,StepAdapter>();registerAdapter(adapters,{kind:"test",paramsSchema:{},apply:async(params)=>{received.push(params);return {id:String((params as {summary:string}).summary)};}});const seeder=createSeeder({manifest,adapters,clock:fixedClock("2026-11-19T00:00:00Z")});const run=await seeder.start();if(!run.ok)throw run.error;expect(await seeder.runSlice(run.value.runId)).toBe("done");expect(received).toEqual([{summary:"First",at:"2026-11-19T00:00:00.000Z"},{summary:"Second",at:"2026-11-19T00:00:00.000Z"}]);});
  it("enforces recreate drift and onExists fail",async()=>{
    const driftManifest={version:1,seedId:"drift-seed",app:"test",options:{drift:"recreate"},steps:[{id:"step1",kind:"test",params:{v:2}}]} as SeedManifest;
    const kv=memoryKv();const events:string[]=[];const reg=new Map<string,StepAdapter>();
    registerAdapter(reg,{kind:"test",paramsSchema:{},apply:async(p)=>{events.push(`apply-${(p as {v:number}).v}`);return {id:"obj1"};},delete:async(r)=>{events.push(`delete-${r.id}`);}});
    await kv.set("seed:drift-seed:L:step1",{state:"done",result:{id:"obj1"},paramsHash:JSON.stringify({v:1}),at:"2026-11-19T00:00:00Z"});
    const seeder=createSeeder({manifest:driftManifest,adapters:reg,kv,clock:fixedClock("2026-11-19T00:00:00Z")});
    const run=await seeder.start();if(!run.ok)throw run.error;
    expect(await seeder.runSlice(run.value.runId)).toBe("done");
    expect(events).toEqual(["delete-obj1","apply-2"]);

    const failManifest={version:1,seedId:"fail-seed",app:"test",steps:[{id:"step_f",kind:"test",onExists:"fail"}]} as SeedManifest;
    const failReg=new Map<string,StepAdapter>();
    registerAdapter(failReg,{kind:"test",paramsSchema:{},find:async()=>({id:"existing"}),apply:async()=>({id:"new"})});
    const failSeeder=createSeeder({manifest:failManifest,adapters:failReg,clock:fixedClock("2026-11-19T00:00:00Z")});
    const failRun=await failSeeder.start();if(!failRun.ok)throw failRun.error;
    expect(await failSeeder.runSlice(failRun.value.runId)).toBe("done");
    const st=await failSeeder.status();
    expect(st.state).toBe("failed");
  });
  it("classifies 403 errors and handles slice budget",async()=>{
    const errManifest={version:1,seedId:"err-seed",app:"test",steps:[{id:"step_forbidden",kind:"forbidden"}]} as SeedManifest;
    const errReg=new Map<string,StepAdapter>();
    registerAdapter(errReg,{kind:"forbidden",paramsSchema:{},apply:async()=>{const err=new Error("Forbidden");(err as {status?:number}).status=403;throw err;}});
    const errSeeder=createSeeder({manifest:errManifest,adapters:errReg,clock:fixedClock("2026-11-19T00:00:00Z")});
    const errRun=await errSeeder.start();if(!errRun.ok)throw errRun.error;
    await errSeeder.runSlice(errRun.value.runId);
    expect((await errSeeder.status()).state).toBe("failed");

    const budgetManifest={version:1,seedId:"b-seed",app:"test",steps:[{id:"s1",kind:"test"},{id:"s2",kind:"test",after:["s1"]}]} as SeedManifest;
    let t=1000;
    const clock={now:()=>{const d=fixedClock("2026-11-19T00:00:00Z").now();d.setTime(t);return d;}};
    const bReg=new Map<string,StepAdapter>();
    registerAdapter(bReg,{kind:"test",paramsSchema:{},apply:async()=>{t+=100;return {id:"ok"};}});
    const bSeeder=createSeeder({manifest:budgetManifest,adapters:bReg,clock,budgetMs:50});
    const bRun=await bSeeder.start();if(!bRun.ok)throw bRun.error;
    const slice1=await bSeeder.runSlice(bRun.value.runId);
    expect(slice1).toBe("continue");
    const slice2=await bSeeder.runSlice(bRun.value.runId);
    expect(slice2).toBe("done");
  });
  it("invokes resolvers, consumer and volatile refresh",async()=>{
    const manifest={version:1,seedId:"res-seed",app:"test",steps:[{id:"v_step",kind:"test",volatile:true},{id:"u_step",kind:"test",as:"user"}]} as SeedManifest;
    const kv=memoryKv();const reg=new Map<string,StepAdapter>();
    registerAdapter(reg,{kind:"test",paramsSchema:{},apply:async(_p,ctx)=>({id:ctx.step.id})});
    const seeder=createSeeder({manifest,adapters:reg,kv,clock:fixedClock("2026-11-19T00:00:00Z")});
    const resolvers=seedResolvers(seeder);const consumer=seedConsumer(seeder);
    const startRes=(await resolvers["seed.start"]!({})) as {ok:boolean;value:{runId:string}};
    expect(startRes.ok).toBe(true);
    await consumer({body:{runId:startRes.value.runId}});
    expect(((await resolvers["seed.status"]!({})) as {state:string}).state).toBe("done");
    const uRes=(await resolvers["seed.userSlice"]!({payload:{runId:startRes.value.runId}})) as {done:boolean};
    expect(uRes.done).toBe(true);
    expect(await kv.get("seed:res-seed:L:v_step")).toBeDefined();
    await resolvers["seed.refresh"]!({});
    expect(await kv.get("seed:res-seed:L:v_step")).toBeUndefined();
  });
});
