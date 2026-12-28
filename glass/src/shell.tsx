import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, Check, ChevronDown, ChevronLeft, ChevronRight, CircleArrowDown, Download, Film, FolderOpen, Heart, House, Images, Languages, Monitor, Palette, PanelLeft, RefreshCw, Search, Settings2, X } from "lucide-react";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { GlassTabs } from "@/components/liquid-glass";
import { GlassToaster, toast } from "@/components/liquid-glass/glass-toast";
import { noteRows } from "../../desktop/src/releaseNotes";
import { act, call, control, fatal, painted, report, save, snapshot, t, titleRegions, useHost, useText, type Photo } from "./client";
import { Prompt, Field, IconButton, Item, MenuItem, Tools, WindowTools, Empty, Busy } from "./widgets";
import { themes,languages,onTheme,onLanguage,Settings } from "./settings";
import { Photos } from "./photos";
import { Downloads, bytes } from "./downloads";
import { Videos } from "./videos";

function UpdateButton({staged,busy,onClick}:{staged:boolean;busy:boolean;onClick:()=>void}){
  const title=t(staged?"Restart to finish updating":busy?"Download progress":"Update available");
  const Icon=staged?RefreshCw:CircleArrowDown;
  return <button type="button" className="update-action" aria-label={title} title={title} onClick={onClick}>
    <Icon/>{staged&&<span>{title}</span>}
  </button>;
}
function Counter(){
  const [fps,setFps]=useState(0);
  useEffect(()=>{
    let raf=0,last=0,count=0;
    function frame(now:number){
      if(!last)last=now;
      else count++;
      if(now-last>=750){
        setFps(Math.round(count*1000/(now-last)));
        count=0;last=now;
      }
      raf=requestAnimationFrame(frame);
    }
    raf=requestAnimationFrame(frame);
    return ()=>cancelAnimationFrame(raf);
  },[]);
  return <span className="fps" title={t("Show FPS")}>{fps||"–"}</span>
}
function Rail({photos,total,collapsed,hide}:{photos:Photo[];total:number;collapsed:boolean;hide:()=>void}){
  const tr=useText();
  const {key,month,collection}=useHost("route");
  const live=useHost("live");
  const inventory=live.inventory;
  const bing=collection==="bing"?photos.length:total-photos.length;
  const counts={
    bing,spotlight:total-bing,motion:live.directory,local:useHost("local").files.length+inventory.local,
    favorites:useHost("saved").length+inventory.saved,downloads:useHost("summary").count
  };
  const locale=useHost("labels").locale;
  const years=useMemo(()=>{
    const byYear=new Map<string,Map<string,number>>();
    for(const p of photos){
      const date=p.date.slice(0,7),y=date.slice(0,4);
      const months=byYear.get(y)??new Map<string,number>();
      months.set(date,(months.get(date)||0)+1);byYear.set(y,months);
    }
    return [...byYear];
  },[photos]);
  const [expanded,setExpanded]=useState(()=>snapshot.years);
  const expandedByUser=useRef(snapshot.years.length>0);
  const newestYear=(month||photos[0]?.date||"").slice(0,4);
  useEffect(()=>{
    if(!expandedByUser.current && newestYear)setExpanded([newestYear]);
  },[newestYear]);
  const months=useMemo(()=>new Intl.DateTimeFormat(locale||"en",{month:"long",timeZone:"UTC"}),[locale]);
  function toggle(y:string){
    expandedByUser.current=true;
    const years=expanded.includes(y)?expanded.filter(a=>a!==y):[...expanded,y];
    setExpanded(years);save({years});
  }
  const [sources,showSources]=useState(true);
  const library=key==="home"||key==="month";
  const primary=[
    ["bing","Bing wallpapers",Images],["spotlight","Spotlight wallpapers",Monitor],
    ["motion","Live wallpapers",Film]
  ] as const;
  const folders=[
    ["favorites","Favorites",Heart],["local","Local library",FolderOpen],
    ["downloads","Download center",Download]
  ] as const;
  const options=[...(sources||collapsed?primary:[]),...folders].map(([value,text,Icon])=>{
    const count=counts[value],title=tr(text),nested=value==="bing"||value==="spotlight"||value==="motion";
    return {value,"aria-label":title,label:
      <span className={"nav-label"+(nested?" source":"")} data-page={value} title={title+(count!=null?" · "+count:"")}>
        {(collapsed||!nested)&&<Icon/>}
        {!collapsed&&<><span>{title}</span>{count!=null&&<small>{count}</small>}</>}
      </span>};
  });
  const active=key==="home" ? collection : key==="month"||key==="settings" ? null : key;
  function go(value:typeof options[number]["value"]){
    if(value==="bing"||value==="spotlight")act("page",{key:"home",month:"",collection:value});
    else act("page",{key:value});
    hide();
  }
  return <aside className={"sidebar"+(collapsed?" compact":"")} aria-label={tr("Navigation")}>
    {!collapsed&&<button className="home-link nav-label" data-page="home" aria-label={tr("Home")}
      aria-expanded={sources} aria-current={library&&!sources?"page":undefined}
      onClick={()=>{
        if(key==="home")showSources(open=>!open);
        else {showSources(true);act("page",{key:"home",month:""});hide()}
      }}>
      <House/><span>{tr("Home")}</span><small>{photos.length}</small>{sources?<ChevronDown/>:<ChevronRight/>}
    </button>}
    <SegmentedControl<typeof options[number]["value"]> className="rail-tabs" orientation="vertical" aria-label={tr("Navigation")}
      value={options.some(o=>o.value===active)?active:null} onValueChange={value=>{if(value)go(value)}}>
      {options.map(o=><SegmentedControlItem key={o.value} value={o.value} aria-label={o["aria-label"]}>
        {o.label}
      </SegmentedControlItem>)}
    </SegmentedControl>
    {!collapsed&&<section className="archive">
      <h2><Archive size={14}/>{tr("Archive")}</h2>
      <div className="years scroller">
        {years.map(([y,dates])=><div key={y}>
          <button onClick={()=>toggle(y)} aria-expanded={expanded.includes(y)} className="year">
            {expanded.includes(y)?<ChevronDown/>:<ChevronRight/>}{y}
          </button>
          {expanded.includes(y)&&[...dates].map(([id,count])=>
            <button key={id} className="month" aria-current={key==="month"&&id===month?"page":undefined}
              onClick={()=>{act("page",{key:"month",month:id});hide()}}>
              {months.format(new Date(id+"-01T00:00:00Z"))}<small>{count}</small>
            </button>)}
        </div>)}
      </div>
    </section>}
    <button type="button" data-action="settings" data-page="settings" className="rail-settings nav-label"
      title={tr("Settings")} aria-label={tr("Settings")} aria-current={key==="settings"?"page":undefined}
      onClick={()=>{act("page",{key:"settings"});hide()}}>
      <Settings2/>{!collapsed&&<span>{tr("Settings")}</span>}
    </button>
  </aside>
}

function Notices({details,close}:{details:boolean;close:()=>void}){
  const tr=useText();
  const app=useHost("app"),exit=useHost("exit"),installed=useHost("installed"),codec=useHost("codec");
  const {available,checking,downloading,source}=useHost("updates");
  const transfers=useHost("transfers");
  const updateTransfer=transfers.find(row=>row.update);
  const active=useHost("summary").active;
  const status=useHost("status");
  const live=useHost("live");
  const last=useRef("");
  useEffect(()=>{
    if(status.message&&status.message!==last.current){
      const options={duration:status.error?5200:2800,
        action:status.retry?{label:tr("Retry"),onAction:()=>control("retry")}:undefined};
      if(status.error)toast.error(status.message,options);else toast(status.message,options);
    }
    last.current=status.message;
  },[status,tr]);
  const cancel=()=>act("exit","cancel");
  const notes=installed?.text||available?.notes||"";
  const updating=!installed&&available?.state==="staged";
  const release=installed?.version||available?.version||"";
  const dismiss=()=>{if(installed)control("notes");close()};
  const dismissInstall=()=>{if(!codec.installing)control("skipPlayer")};
  const repair=()=>control("installPlayer");
  const installFrom=(region:"cn"|"international")=>void call("region",region).then(repair).catch(report);
  return <>
    <GlassToaster gather={false} offset={18} labels={{less:tr("Close"),clear:tr("Clear list")}}/>
    <Prompt open={exit.confirm} title={tr("Quit wallpaper library?")} cancel={cancel}
      description={[live.player.key?live.player.title:"",active?tr("Active")+" · "+active:""].filter(Boolean).join("  ")}
      actions={[{label:"Cancel",quiet:true,run:cancel,disabled:exit.saving},
        ...(app.tray?[{label:"Minimize to tray",run:()=>act("exit","tray"),disabled:exit.saving}]:[]),
        {label:"Exit",danger:true,run:()=>act("exit","quit"),disabled:exit.saving}]}/>
    <Prompt open={!!codec.reason&&!exit.confirm} title={tr("Video playback component")} cancel={dismissInstall}
      description={codec.error||tr(codec.reason==="desktop"?"Install once to play this wallpaper on your desktop.":"Install once to preview this video.")}
      actions={codec.installing?[]:[{label:"Cancel",run:dismissInstall,quiet:true},...(source?
        [{label:codec.error?"Retry":"Install and play",run:repair}]:
        [{label:"GitCode",run:()=>installFrom("cn")},{label:"GitHub",run:()=>installFrom("international")}])]}>
      <p className="hint">FFmpeg · LGPL 2.1+ {live.player.packageBytes?" · "+bytes(live.player.packageBytes):""}</p>
      {codec.installing&&<progress max={100} value={codec.progress}/>}
    </Prompt>
    <Prompt alert={false} open={!exit.confirm&&!codec.reason&&(!!installed||details&&!!available)} cancel={dismiss}
      title={(installed?(installed.cn?"更新内容":"What’s new"):tr(updating?"Restart to finish updating":"Update available"))+" · "+release}
      actions={installed?[{label:installed.cn?"完成":"Done",run:dismiss}]:[
        {label:"Later",run:close,quiet:true},
        {label:updating?"Restart to update":"Download",disabled:checking,run:()=>{control(updating?"update":"fetch");close()}}
      ]}>
      <div className="release-notes scroller">
        {noteRows(notes).map((row,i)=>row.heading?<h3 key={i}>{row.text}</h3>:<p key={i}>{row.text}</p>)}
      </div>
      {downloading&&<progress max={updateTransfer?.total||1} value={updateTransfer?.total?updateTransfer.received:undefined}/>}
    </Prompt>
  </>
}

// NSH owns the caption, including snap, double-click and the native resize
// border. Send geometry only on layout changes and leave every button a
// client hit, even when its menu is open or the locale changes.
function useTitleBar(left:number,right:number){
  useLayoutEffect(()=>{
    const logo=document.querySelector<HTMLElement>(".brand")!;
    const space=document.querySelector<HTMLElement>(".window-grip")!;
    let previous="";
    function update(){
      const start=logo.getBoundingClientRect(),free=space.getBoundingClientRect();
      const bound=innerWidth-right;
      const overlay=!!document.querySelector(".overlay,[role=dialog],[role=alertdialog]");
      const bounds=overlay?[0,0,0,0]:[left,Math.max(0,Math.min(start.right,bound)-left),
        free.left,Math.max(0,Math.min(free.right,bound)-free.left)];
      if(bounds.join()!==previous){
        previous=bounds.join();
        titleRegions(bounds);
      }
    }
    const sizes=new ResizeObserver(update);
    sizes.observe(space);sizes.observe(logo);
    const overlay=new MutationObserver(update);
    overlay.observe(document.body,{childList:true});
    update();
    return ()=>{sizes.disconnect();overlay.disconnect()};
  },[left,right]);
}

export function Shell(){
  const route=useHost("route"),prefs=useHost("prefs"),theme=useHost("theme"),library=useHost("library");
  const {key,month,collection,media}=route;
  const hidden=useHost("hidden");
  const labels=useHost("labels"), tr=useText();
  const {source,available,downloading}=useHost("updates");
  const local=key==="favorites"||key==="local";
  const videos=key==="motion"||local&&media==="videos";
  const canSearch=key!=="downloads"&&key!=="settings";
  const [searching,searchToggle]=useState(snapshot.searching);
  const [both,setBoth]=useState(snapshot.scope);
  const [draft,setDraft]=useState(snapshot.search);
  const [debounced,debounce]=useState(snapshot.search);
  const query=useDeferredValue(debounced);
  const [details,setDetails]=useState(false);
  const [collapsed,collapse]=useState(snapshot.collapsed);
  const [narrow,setNarrow]=useState(innerWidth<790);
  const [drawer,setDrawer]=useState(false);
  const [catalog,setCatalog]=useState<Photo[]>([]);
  const [failed,failedToRead]=useState(false);
  const pages=useRef("");
  const focus=useRef<HTMLDivElement>(null);
  const font=prefs.ui_font_size||12;
  const photos=useMemo(()=>catalog.filter(p=>!!p.id===(collection==="spotlight")),[catalog,collection]);
  const closeSearch=useCallback(()=>{
    searchToggle(false);setDraft("");debounce("");setBoth(false);
    save({search:"",scope:false,searching:false});
  },[]);
  useLayoutEffect(()=>{
    const el=document.documentElement;
    el.lang=labels.locale||"en";
    el.classList.toggle("dark",theme.dark);
    el.classList.toggle("opaque",theme.solid);
    el.classList.toggle("no-photo-motion",prefs.photo_motion==="off"||prefs.photo_motion!=="full"&&theme.reduced);
    el.dataset.theme=theme.dark?"dark":"light";
    el.style.colorScheme=el.dataset.theme;
    const {height,left,right}=theme.bar;
    el.style.setProperty("--bar",Math.max(32,height)+"px");
    el.style.setProperty("--system-left",left+"px");
    el.style.setProperty("--system-right",right+"px");
    el.style.setProperty("--size",font+"px");
    const long=/^(fr|ru|ko)/.test(labels.locale);
    el.style.setProperty("--rail",Math.min(292,Math.max(172,font*(long?17:14.5)))+"px");
    function resize(){setNarrow(innerWidth<Math.max(790,font*58))}
    resize();window.addEventListener("resize",resize);
    return ()=>window.removeEventListener("resize",resize);
  },[theme,font,labels.locale,prefs.photo_motion]);
  useEffect(()=>{
    if(!library.ready)return;
    const controller=new AbortController();
    void fetch("./catalog.json",{signal:controller.signal}).then(r=>{
      if(!r.ok)throw Error("catalog");return r.json() as Promise<Photo[]>;
    }).then(rows=>{
      if(!Array.isArray(rows)||!rows.length)throw Error("catalog");
      setCatalog(rows);
    }).catch(()=>{if(!controller.signal.aborted)failedToRead(true)});
    return ()=>controller.abort();
  },[library.ready,library.revision,library.photos]);
  useEffect(()=>{
    if(failed)fatal();
    if(!catalog.length)return;
    const id=requestAnimationFrame(()=>requestAnimationFrame(painted));
    return ()=>cancelAnimationFrame(id);
  },[!!catalog.length,failed]);
  useEffect(()=>{
    if(searching)focus.current?.querySelector("input")?.focus();
    const timer=setTimeout(()=>debounce(searching?draft.trim():""),videos?280:75);
    save({search:draft,searching,scope:both});
    return ()=>clearTimeout(timer);
  },[draft,searching,both,videos]);
  const page=[key,collection,month,media].join("/");
  useEffect(()=>{
    if(pages.current&&pages.current!==page){
      closeSearch();save({view:undefined});setDrawer(false);
    }
    pages.current=page;
  },[page,closeSearch]);
  useEffect(()=>{
    function keyboard(e:KeyboardEvent){
      if(e.defaultPrevented||document.querySelector("[role=dialog],[role=alertdialog],[role=menu]"))return;
      if(canSearch&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="f"){
        e.preventDefault();searchToggle(true);focus.current?.querySelector("input")?.select();
      }
      if(e.key==="Escape"){closeSearch();setDrawer(false)}
      if(e.altKey&&e.key==="ArrowLeft"&&route.back)act("travel",-1);
      if(e.altKey&&e.key==="ArrowRight"&&route.forward)act("travel",1);
    }
    window.addEventListener("keydown",keyboard);
    return ()=>window.removeEventListener("keydown",keyboard);
  },[route,canSearch,closeSearch]);
  const slim=narrow?!drawer:collapsed;
  useTitleBar(theme.bar.left,theme.bar.right);

  return <>
    <div className={"app "+(slim?"collapsed ":"")+(drawer&&narrow?"drawer ":"")}>
      <header className="mast">
        <div className="brand" title={tr("Bing Wallpaper Library")}>
          <img src="icon.png" width={26} height={26} alt=""/>
          {!slim&&<strong>{tr("Bing Wallpaper Library")}</strong>}
        </div>
        <WindowTools>
          <Item label="Back" name="back" icon={ChevronLeft} disabled={!route.back} onClick={()=>act("travel",-1)}/>
          <Item label="Forward" name="forward" icon={ChevronRight} disabled={!route.forward} onClick={()=>act("travel",1)}/>
          <Item label="Show/hide sidebar" name="collapse" icon={PanelLeft} onClick={()=>{
            if(narrow)setDrawer(!drawer);
            else {collapse(!collapsed);save({collapsed:!collapsed})}
          }}/>
          <MenuItem label="Theme" icon={Palette} value={prefs.theme_preference} options={themes()} choose={onTheme}/>
          <MenuItem label="Language" icon={Languages} value={prefs.language} options={languages()} choose={onLanguage}/>
          {prefs.show_fps&&!hidden&&<Counter/>}
          {canSearch&&<Item name="search" label="Search wallpapers" icon={Search} active={searching} onClick={()=>searching?closeSearch():searchToggle(true)}/>}
        </WindowTools>
        <div className="window-grip" aria-hidden/>
        {(available||downloading)&&<UpdateButton staged={available?.state==="staged"} busy={downloading}
          onClick={()=>setDetails(true)}/>}
      </header>
      <div className="side">
        <Rail photos={photos} total={catalog.length} collapsed={slim} hide={()=>setDrawer(false)}/>
      </div>
      {drawer&&narrow&&<button aria-label={tr("Show/hide sidebar")} className="drawer-scrim" onClick={()=>setDrawer(false)}/>}
      <main>
        {local&&<div className="subbar media-filter">
          <GlassTabs size="sm" aria-label={tr("Media type")} value={media}
            options={[{value:"images",label:tr("Images"),icon:<Images/>},{value:"videos",label:tr("Videos"),icon:<Film/>}]}
            onValueChange={v=>act("page",{key,media:v==="videos"?"videos":"images"})}/>
        </div>}
        {searching&&canSearch&&<div className="subbar find" ref={focus}>
          <Field size="sm" aria-label={tr("Search wallpapers")} className="min-w-0 flex-1"
            value={draft} onValueChange={setDraft} maxLength={videos?150:200} placeholder={tr(videos?"Live wallpapers":key==="local"?"File name":"Title, place or date")}
            start={<Search/>} clearLabel={tr("Clear search")}/>
          {key==="home"&&<IconButton text icon={both?Check:Images} label="Bing and Spotlight" active={both} onClick={()=>setBoth(!both)}/>}
          <IconButton icon={X} label="Close search" onClick={closeSearch}/>
        </div>}
        {key==="month"&&<strong className="month-label">{month}</strong>}
        {!source&&key!=="settings"&&<div className="subbar">
          <span>{tr("Region")}</span>
          <Tools label="Region">
            <Item icon={Monitor} label="GitCode · CN" text onClick={()=>act("region","cn")}/>
            <Item icon={Monitor} label="GitHub" text onClick={()=>act("region","international")}/>
          </Tools>
        </div>}
        {!catalog.length?<div className="waiting"><Busy label="Loading wallpaper list..."/></div>:
          key==="settings"?<Settings sample={photos[0]} showUpdate={()=>setDetails(true)}/>:
          key==="downloads"?<Downloads catalog={catalog}/>:
          videos?<Videos key={key} query={query} clearSearch={closeSearch}/>:
          photos.length||local?<Photos key={page} catalog={catalog} query={query} both={both}/>:
          <Empty text="Empty"/>}
      </main>
    </div>
    <Notices details={details} close={()=>setDetails(false)}/>
  </>
}
