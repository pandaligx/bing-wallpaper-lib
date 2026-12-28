import { appInfo, colorScheme, computed, effect, reduceMotion, signal, View, WebView, type WebViewRef } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Library } from "wallpaper-native";
import type { Command, State } from "../contracts";
import { active, catalog, checking, collection, downloadingUpdate, jobs, localFiles, localFolder,
  mediaKind, month, page, saved, source, sourcePreference, transfers, update } from "../library";
import { directorySize, friendly, imported, importing, installing, installFailure, installPercent, inventory,
  localVersion, motionHidden, player, playerBusy, repair, savedVersion } from "../motion";
import { canApply, canSetLockScreen, dailyEnabled, isError, preferences, retryNotice, status, t, translations } from "../preferences";
import { screens } from "../ui/WallpaperAction";
import { glass, opaqueMaterials } from "../ui/Glass";
import { type Actions, commands, taskRows } from "./commands";

type Host = {
  actions: Omit<Actions,"watch">;
  back: boolean; forward: boolean;
  exit: State["exit"];
  installed: State["installed"];
  ready: boolean;
  fail: (reason:string)=>void;
  painted: ()=>void;
  useNative: ()=>void;
};

// Never keep a DOM, a decoder or an in-memory photo across a deep sleep.
// Only the last bounded UI state survives. Downloads, the desktop player and
// scheduled tasks are owned by the host outside this component.
let resume="";
export function DesktopGlass(props: Host) {
  const sleeping=signal(motionHidden());
  effect(()=>{
    if(!motionHidden()) { sleeping.set(false); return; }
    // Retain the document across a quick Alt+Tab. Longer hides dispose it.
    const release=setTimeout(()=>sleeping.set(true),1200);
    return ()=>clearTimeout(release);
  });
  return <View testID="glass-window" class="flex-1" style={glass("canvas")}
    onFileDrop={({uris}) => {
      if ((page()==="local" || page()==="motion") && uris.length) props.actions.importFiles(uris);
    }}>
    <If when={!sleeping()}>
      <Surface host={props} restore={()=>resume} save={value=>{resume=value;}}/>
    </If>
  </View>;
}

function Surface(props:{host:Host; restore:()=>string;save:(value:string)=>void}) {
  const win=currentWindow();
  const grip=signal({brandLeft:0,brandWidth:0,left:0,width:0});
  const session=Library.beginSurface();
  if (!session) {
    void Promise.resolve().then(()=>props.host.fail("Local document unavailable"));
    return <View/>;
  }
  const origin=session.slice(0,session.indexOf("/",8));
  const mounted=signal(false);
  const watching=signal(false);
  const bridge=commands(session,{...props.host.actions,watch:watching.set});
  let node:WebViewRef|undefined, live=true, ticket=0;
  const painted=signal(false);
  const fail=(reason:string) => {
    if (!live) return;
    // Do not log an origin, a private path or a message body.
    props.host.fail(reason);
  };
  function send(value:unknown){
    if(live && node)node.postMessage(JSON.stringify(value));
  }
  function expose<K extends keyof State>(key:K,read:()=>State[K]) {
    effect(()=>{
      if(!mounted())return;
      const value=read();
      send({patch:{[key]:value}});
    });
  }
  const timeout=setTimeout(()=>{if(!painted()&&!motionHidden())fail("Timed out waiting for a document frame");},12500);
  effect(()=>()=> {
    live=false;
    clearTimeout(timeout);
    bridge.stop();
    node=undefined;
    Library.endSurface(session);
  });
  expose("app",()=>({version:Library.appVersion(),build:String(appInfo().build),host:Library.hostOs(),tray:Library.trayAvailable()}));
  expose("labels",translations);
  expose("hidden",motionHidden);
  expose("theme",()=>({dark:colorScheme()==="dark",reduced:reduceMotion(),solid:opaqueMaterials(),bar:win.titleBar()}));
  expose("prefs",()=>({...preferences()!,auto_wallpaper_enabled:dailyEnabled()}));
  expose("route",()=>({key:page(),collection:collection(),month:month(),media:mediaKind(),
    back:props.host.back, forward:props.host.forward}));
  expose("library",()=>({revision:Library.catalogRevision(),photos:catalog().length,ready:props.host.ready}));
  expose("saved",saved);
  expose("local",()=>({folder:localFolder(),files:localFiles()}));
  expose("capacity",()=>({apply:canApply(),lock:canSetLockScreen(),screens:screens()}));
  expose("live",()=>({inventory:inventory(),directory:directorySize(),localChange:localVersion(),
    savedChange:savedVersion(),player:player(),busy:playerBusy(),importing:importing()}));
  expose("updates",()=>({available:update(),checking:checking(),downloading:downloadingUpdate(),
    source:source(),region:sourcePreference()}));
  expose("installed",()=>props.host.installed);
  expose("summary",()=>({count:jobs().length,active:active().length}));
  expose("transfers",transfers);
  expose("exit",()=>props.host.exit);
  expose("codec",()=>({reason:repair()?.reason??"",progress:installPercent(),installing:installing(),error:installFailure()}));
  expose("status",()=>({message:status(),error:isError(),retry:!!retryNotice()}));
  const taskCount=computed(()=>jobs().length);
  // The native queue can contain thousands of finished files. Only send
  // rows to a visible consumer. Coalesce bursts without starving a busy list.
  let queued=false;
  effect(()=>{
    if(!mounted() || !watching())return;
    void jobs();
    if(queued)return;
    queued=true;
    setTimeout(()=>{
      queued=false;
      if(live && watching())send({patch:{tasks:taskCount()?taskRows():[]}});
    },60);
  });
  effect(()=>{
    if(!mounted()||!imported())return;
    send({imported:imported()});
    imported.set(null);
  });
  function receive({data}:{data:string}) {
    if(!live || data.length>4_000_000)return;
    let req:Command | {system:string;value?:unknown};
    try { req=JSON.parse(data); } catch { return; }
    if(!req || typeof req!=="object") return;
    if("system" in req) {
      if(req.system==="ready" && !mounted()) {
        send({restore:props.restore()});
        mounted.set(true);
      } else if(req.system==="painted" && mounted() && !painted()) {
        clearTimeout(timeout);
        painted.set(true);
        props.host.painted();
      } else if(req.system==="title" && mounted() && Array.isArray(req.value)) {
        // Only allow two horizontal drag intervals in the native caption.
        // Client content, resize borders and the OS controls stay untouched.
        const [brandLeft,brandWidth,left,width]=req.value;
        if([brandLeft,brandWidth,left,width].every(n=>typeof n==="number" && Number.isFinite(n) && n>=0 && n<=32768)) {
          grip.set({brandLeft,brandWidth,left,width});
        }
      } else if(req.system==="fatal") {
        fail("The glass document could not render");
      } else if(req.system==="save" && mounted() && "value" in req && typeof req.value==="string" && req.value.length<32768){
        props.save(req.value);
      }
      return;
    }
    if(!mounted() || !Number.isSafeInteger(req.id)||req.id<=ticket)return;
    ticket=req.id;
    void bridge.run(req).then(result=>send({id:req.id,result:result??null}),
      err=>send({id:req.id,error:friendly(err)}));
  }
  // The browser occupies the entire client, including the title strip.
  // Empty drag regions are native hit targets, with no second painted bar.
  return <View class="flex-1 relative">
    <WebView class="flex-1" style={{backgroundColor:"transparent"}} testID="glass-document" accessibilityLabel={t("Bing Wallpaper Library")} incognito
    ref={ref=>{node=ref;}} allowOrigin={origin} src={session+"index.html"}
      onMessage={receive} onError={({code})=>fail(code||"WebView unavailable")} />
    {/* Windows composition hosts may expose only the WebView container to
        UI Automation. Let assistive technology invoke the existing native view
        from the brand without treating pointer drags as presses. */}
    <View testID="glass-brand-drag" desktop={{windowDrag:true}}
      role="button" accessibilityLabel={t("Use screen reader controls")}
      accessibilityState={{disabled:!painted()}} accessibilityActions={[{name:"activate"}]}
      onAccessibilityAction={({actionName})=>{if(actionName==="activate" && painted())props.host.useNative()}}
      style={{position:"absolute",top:0,left:grip().brandLeft,width:grip().brandWidth,height:win.titleBar().height}}/>
    <View testID="glass-title-drag" desktop={{windowDrag:true}}
      style={{position:"absolute",top:0,left:grip().left,width:grip().width,height:win.titleBar().height}}/>
  </View>;
}
