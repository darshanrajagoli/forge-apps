/* eslint-disable */
// @ts-nocheck
/* eslint-disable */
import { invoke } from "@forge/bridge";
export async function call(name: string, payload: Record<string, unknown> = {}): Promise<any> {
  try { return await invoke(name, payload); }
  catch (e: any) { return { ok: false, code: "OFFLINE", message: "Could not reach Letter to File. Check your connection and retry." }; }
}
