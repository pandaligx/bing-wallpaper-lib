import { useEffect, useSyncExternalStore } from "react";
import { toast } from "@/components/liquid-glass/glass-toast";
import type { Calls, State, VideoCard } from "../../desktop/src/contracts";
export type * from "../../desktop/src/contracts";

declare global {
  interface Window { nsh?: {postMessage(data:string): void} }
}

const store: Partial<State> = { tasks: [] };
const events = new Map<string, Set<() => void>>();
const pending = new Map<number, {
  resolve: (value:unknown)=>void;
  reject: (error:Error)=>void;
  timeout:number;
}>();
const initial: (keyof State)[] = ["app","labels","prefs","theme","route","library","local","saved","capacity",
  "live","summary","transfers","updates","installed","exit","codec","status","hidden"];

function post(packet:object) {
  window.nsh!.postMessage(JSON.stringify(packet));
}
function listen(event:string, cb:()=>void) {
  const subs = events.get(event) ?? new Set<()=>void>();
  events.set(event, subs);
  subs.add(cb);
  return () => { subs.delete(cb); };
}
function notify(event:string) {
  events.get(event)?.forEach(f=>f());
}
export function useHost<K extends keyof State>(key:K):State[K] {
  return useSyncExternalStore(cb=>listen(key,cb),()=>store[key] as State[K]);
}
export function t(key:string){return store.labels?.labels[key] || key}
export function useText(){useHost("labels");return t}
export function report(error:unknown) {
  toast.error((error instanceof Error ? error.message : String(error)).slice(0,500) || t("Failed"));
}
let sequence=0;
export function call<M extends keyof Calls>(method:M,arg:Calls[M][0]):Promise<Calls[M][1]>{
  return new Promise<Calls[M][1]>((resolve,reject)=>{
    const id = ++sequence;
    // The host can be busy while its own file chooser is open. A timed out
    // write must never be automatically re-sent.
    const timeout=window.setTimeout(()=>{
      pending.delete(id);
      reject(Error(t("Timed out")));
    }, method==="control" ? 600000 : 180000);
    pending.set(id,{resolve:resolve as (v:unknown)=>void,reject,timeout});
    try {post({id,method,arg})}
    catch (error) {clearTimeout(timeout);pending.delete(id);reject(error)}
  });
}
export function act<M extends keyof Calls>(method:M,arg:Calls[M][0]) {
  void call(method,arg).catch(report);
}
export function control(action:Calls["control"][0]){act("control",action)}
export const change=(patch:Calls["settings"][0])=>act("settings",patch);

export type Snapshot = {
  collapsed:boolean;
  search:string;
  scope:boolean;
  searching:boolean;
  topic:string;
  subtopic?:string;
  videoQuery:string;
  view?: {kind:"photo"|"local";key:string}|{kind:"video";key:string;slug:string};
  scroll:Record<string,number>;
  years: string[];
  download?: {kind:string;month:string;from:string;until:string};
};
export const snapshot:Snapshot = {
  collapsed:false,search:"",searching:false,scope:false,topic:"home",videoQuery:"",scroll:{},years:[]
};
let saveTimeout = 0;
function flush() {
  if(saveTimeout)clearTimeout(saveTimeout);
  saveTimeout = 0;
  const keys=Object.keys(snapshot.scroll);
  for(const k of keys.slice(0,-80)) delete snapshot.scroll[k];
  post({system:"save",value:JSON.stringify(snapshot)});
}
export function save(patch:Partial<Snapshot>) {
  Object.assign(snapshot,patch);
  if(!saveTimeout)saveTimeout=window.setTimeout(flush,180);
}
let imported:VideoCard|undefined;
export function useImports(open:(card:VideoCard)=>void) {
  useEffect(()=>{
    const pick=()=>{if(imported){ const item=imported; imported=undefined; open(item) }};
    const off=listen("imported",pick);
    pick();
    return off;
  },[open]);
}
export function titleRegions(bounds:number[]){post({system:"title",value:bounds})}
export function painted(){post({system:"painted"})}
export function fatal(){post({system:"fatal"})}

export function connect(render:()=>void) {
  let started=false;
  window.addEventListener("message",e=>{
    // NSH dispatches a synthetic MessageEvent on the active document.
    // Ignore messages from frames, other origins and other windows.
    if(e.source != null || e.origin || typeof e.data!=="string")return;
    let packet;
    try {packet=JSON.parse(e.data)} catch {return}
    if(!packet || typeof packet !== "object")return;
    if("id" in packet) {
      const req=pending.get(packet.id);
      if(!req)return;
      pending.delete(packet.id);clearTimeout(req.timeout);
      if("error" in packet)req.reject(Error(packet.error));
      else req.resolve(packet.result);
      return;
    }
    if("restore" in packet && !started && packet.restore) {
      try {
        const old=JSON.parse(packet.restore);
        if(old && old.scroll && Array.isArray(old.years))Object.assign(snapshot,old);
      } catch { /* Only a hint from our last mounted window. */ }
    }
    if(packet.imported){imported=packet.imported;notify("imported")}
    if(!packet.patch)return;
    Object.assign(store,packet.patch);
    for(const key of Object.keys(packet.patch))notify(key);
    if(packet.patch.hidden && started)flush();
    if(!started && initial.every(key=>Object.hasOwn(store,key))){
      started=true;
      render();
    }
  });
  function boot(){
    if(!window.nsh){window.setTimeout(boot,25);return}
    post({system:"ready"});
  }
  boot();
}
