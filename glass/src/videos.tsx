import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Film, FolderOpen, HardDrive, Heart, Pause, Play, Plus, RefreshCw, RotateCw, Square, Download } from "lucide-react";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
import { act, call, control, report, save, snapshot, t, useHost, useImports, useText,
  type Clip, type Topic, type Track, type VideoCard } from "./client";
import { Busy, DisplayAction, Empty, IconButton, Item, MenuItem, Overlay, Tools } from "./widgets";
import { Grid } from "./grid";

let serial=Math.floor(Math.random()*0x3fffffff);
function ticket(){serial=(serial+1)%0x7fffffff||1;return serial}
const identity=(card:VideoCard)=>({slug:card.slug,localKey:card.localKey||""});
const videoKey=(clip:Clip,track:Track)=>clip.id===0 ? clip.card.localKey : ["motion",clip.id,track.format,clip.card.slug].join(":");
const cardKey=(card:VideoCard)=>card.localKey||card.slug;
const label=(key:string)=>key.replace(/^tag:/,"").replace(/-/g," ").replace(/\b\w/g,x=>x.toUpperCase());
const tagsCache=new Map<string,string>();
const empty:VideoCard[]=[];
function Poster({item,open}:{item:VideoCard;open:()=>void}){
  const key=cardKey(item);
  const [src,setSrc]=useState<string>();
  const [missing,setMissing]=useState(false);
  useEffect(()=>{
    let active=true, pending=false;
    const id=ticket();
    const timer=setTimeout(()=>{
      pending=true;
      void call("poster",{id,name:key,cover:item.cover||""}).then(value=>{
        if(active&&value)setSrc(value);
      }).catch(()=>{if(active)setMissing(true)}).finally(()=>{pending=false});
    },65);
    return ()=>{active=false;clearTimeout(timer);if(pending)act("cancelPoster",id)};
  },[key,item.cover]);
  return <div className="tile dark video-tile">
    <button className="tile-open" onClick={open} aria-label={t("Preview")+" · "+item.title}>
      {src&&!missing?<img src={src} alt="" draggable={false} decoding="async" onError={()=>setMissing(true)}/>:<Film className="placeholder-icon"/>}
      <span className="caption always"><span>{item.title}</span></span>
      <span className="play-indicator"><Play size={13} fill="currentColor"/></span>
      {item.badge&&<small className="tag-quality">{item.badge}</small>}
    </button>
  </div>
}

function Playback(){
  const {player,busy}=useHost("live");
  const tr=useText();
  if(!player.key&&!player.restorePending)return null;
  const pause=!player.paused&&!player.restorePending;
  const status=player.restorePending?"Saved video unavailable":player.recovering?"Restoring playback":player.paused?"Paused":player.idle?"Paused automatically":"Playing on desktop";
  return <div className="playing" role="status">
    <span className={"indicator "+(pause&&!player.idle&&!player.recovering?"running":"")}/>
    <span>{tr(status)}</span><span className="truncate">{player.title}</span>
    <Tools label="Live wallpapers">
      <Item label={pause?"Pause live wallpaper":"Resume live wallpaper"} icon={pause?Pause:Play}
        disabled={busy} onClick={()=>control("resumePlayer")}/>
      <Item label="Stop live wallpaper" icon={Square} disabled={busy} onClick={()=>control("stopPlayer")}/>
    </Tools>
  </div>
}

export function Videos({query,clearSearch}:{query:string;clearSearch:()=>void}){
  const route=useHost("route"), live=useHost("live"), locale=useHost("labels").locale;
  const tr=useText();
  const shelf=route.key==="local"?"local":route.key==="favorites"?"saved":"";
  const [category,setCategory]=useState(snapshot.topic);
  const [sub,setSub]=useState(snapshot.subtopic||"");
  const [groups,setGroups]=useState<Topic[]>([]);
  const [tags,setTags]=useState<string[]>([]);
  const [rows,setRows]=useState<VideoCard[]>(empty);
  const [stale,setStale]=useState(false);
  const [busy,setBusy]=useState(true);
  const [hasMore,setMore]=useState(false);
  const [failure,setFailure]=useState("");
  const [view,setView]=useState<VideoCard|undefined>(()=>{
    const v=snapshot.view;
    if(v?.kind==="video")return {slug:v.slug,localKey:v.key,cover:"",title:"",badge:""};
  });
  const serial=useRef(0), requesting=useRef(false), page=useRef(0);
  const current=shelf||sub||category;
  const section="video:"+current+":"+query;
  const select=useCallback((item?:VideoCard)=>{
    setView(item);
    save({view:item?{kind:"video",key:item.localKey||"",slug:item.slug}:undefined});
  },[]);
  useImports(select);
  const load=useCallback(async(append=false,refresh=false)=>{
    if(append&&requesting.current)return;
    requesting.current=true;
    const id=++serial.current;
    setBusy(true);setFailure("");
    const n=append?page.current+1:1;
    try{
      const result=await call("videos",{category:current,query,page:n,refresh});
      if(id!==serial.current)return;
      if(result.groups.length)setGroups(result.groups);
      setRows(prev=>{
        const base=append?prev:empty,seen=new Set(base.map(cardKey));
        return base.concat(result.items.filter(c=>{
          const key=cardKey(c);if(seen.has(key))return false;
          seen.add(key);return true;
        }));
      });
      page.current=n;
      setMore(result.more);setStale(result.stale);
    }catch(e){
      if(id===serial.current)setFailure((e as Error).message);
    }finally{
      if(id===serial.current){requesting.current=false;setBusy(false)}
    }
  },[current,query,locale]);
  const version=shelf==="local"?live.localChange:shelf==="saved"?live.savedChange:0;
  useEffect(()=>{
    if(shelf==="saved"&&view)return;
    setRows(empty);setMore(false);page.current=0;
    void load();
    return ()=>{serial.current++;requesting.current=false};
  },[load,version,shelf,shelf==="saved"&&!!view]);
  useEffect(()=>{
    if(shelf)return;
    let live=true;
    void call("tags",null).then(values=>{if(live)setTags(values)}).catch(()=>{});
    return ()=>{live=false};
  },[shelf]);
  const categories=useMemo(()=>[
    {label:tr("Featured"),value:"home"},{label:"4K",value:"4k"},{label:tr("All videos"),value:"index"},
    ...groups.map(g=>({label:g.title,value:g.key}))
  ],[groups,locale]);
  const choices=useMemo(()=>{
    const group=groups.find(g=>g.key===category);
    const opts=new Map<string,{value:string;label:string;group?:string}>();
    opts.set("*",{value:"*",label:tr(group?"All in category":"All tags")});
    for(const tag of group?.children??[])opts.set(tag.key,{label:tag.title,value:tag.key});
    for(const raw of tags){
      const key=raw.startsWith("tag:")?raw:"tag:"+raw;
      if(opts.has(key)||key===category)continue;
      if(!tagsCache.has(key))tagsCache.set(key,label(key));
      opts.set(key,{label:tagsCache.get(key)!,value:key,group:group?tr("More tags"):undefined});
    }
    if(sub&&!opts.has(sub))opts.set(sub,{value:sub,label:label(sub)});
    return Array.from(opts.values());
  },[category,groups,sub,tags,locale]);
  function choose(topic:string,subtopic:string) {
    setCategory(topic);setSub(subtopic);clearSearch();save({topic,subtopic});
  }
  const index=view?rows.findIndex(row=>cardKey(row)===cardKey(view)):-1;
  const advance=(i:number)=>{
    if(rows[i])select(rows[i]);
    if(i+2>=rows.length&&hasMore&&!failure)void load(true);
  };
  const refresh=()=>{
    void load(false,true);
    if(!shelf)control("refreshDirectory");
    if(shelf==="local")control("rescan");
  };
  return <>
    <div className="subbar video-filters">
      {!shelf&&<>
        <GlassSelect label={tr("Categories")} value={category} className="compact-select"
          options={categories} onValueChange={v=>{if(v)choose(v,"")}}/>
        <GlassSelect label={tr("All tags")} value={sub||"*"} className="compact-select"
          search={tr("All tags")} options={choices} empty={tr("No videos found")}
          onValueChange={v=>{if(v)choose(category,v==="*"?"":v)}}/>
      </>}
      {stale&&<small>{tr("Cached results")}</small>}
      <Tools label="Live wallpapers" className="push-right">
        <Item icon={Plus} name="import" disabled={live.importing} label={live.importing?"Importing videos":"Import videos"} onClick={()=>control("import")}/>
        {!shelf&&<Item icon={Heart} label="Favorites" onClick={()=>act("page",{key:"favorites",media:"videos"})}/>}
        {!shelf&&<Item icon={HardDrive} label="Local library" onClick={()=>act("page",{key:"local",media:"videos"})}/>}
        {shelf==="local"&&<Item icon={FolderOpen} label="Open folder" onClick={()=>act("open","folder")}/>}
        <Item icon={RefreshCw} label="Refresh" disabled={busy} onClick={refresh}/>
      </Tools>
    </div>
    <Playback/>
    <Grid items={rows} id={section} track={cardKey}
      render={item=><Poster item={item} open={()=>select(item)}/>}
      more={hasMore&&!busy&&!failure&&!view?()=>void load(true):undefined}
      empty={busy?<Busy label="Loading wallpaper list..."/>:failure?undefined:
        <Empty text={query||!shelf?"No videos found":shelf==="local"?"No downloaded videos":"No saved videos"}>
          {shelf==="local"&&<IconButton text icon={Plus} label="Import videos" onClick={()=>control("import")}/>}
        </Empty>}
      footer={failure?<Empty text={failure}><IconButton text label="Retry" icon={RotateCw} onClick={()=>void load(!!rows.length,true)}/></Empty>:
        hasMore?<div className="load-more"><IconButton text label="Load more" icon={Plus} disabled={busy} onClick={()=>void load(true)}/></div>:null}/>
    {view&&<Overlay close={()=>select()} label={view.title||tr("Preview")} prev={index>0?()=>advance(index-1):undefined}
      next={index>=0&&index+1<rows.length?()=>advance(index+1):undefined}>
      <Video key={cardKey(view)} card={view} favorite={shelf==="saved"}/>
    </Overlay>}
  </>
}

function Video({card,favorite}:{card:VideoCard;favorite:boolean}){
  const [clip,setClip]=useState<Clip>();
  const [format,setFormat]=useState("");
  const [saved,setSaved]=useState(favorite);
  const [saving,setSaving]=useState(false);
  const [attempt,retry]=useState(0);
  const [url,setUrl]=useState("");
  const [failure,setFailure]=useState("");
  const [ready,setReady]=useState(false);
  const [paused,setPaused]=useState(false);
  const element=useRef<HTMLVideoElement>(null);
  const request=useRef(0), favoriteTurn=useRef(0);
  const tr=useText();
  const pref=useHost("prefs").download_resolution;
  const live=useHost("live");
  const hidden=useHost("hidden");
  const option=clip?.tracks.find(row=>row.format===format);
  const key=clip&&option?videoKey(clip,option):"";
  const local=!!key && card.localKey===key;
  const transfer=useHost("transfers").find(t=>!t.update&&t.date===key);
  useEffect(()=>{
    let active=true;
    const id=ticket();request.current=id;
    const ref=identity(card);
    const turn=favoriteTurn.current;
    setFailure("");setUrl("");setReady(false);setPaused(false);
    void call("clip",{...ref,refresh:attempt>0}).then(({clip,saved})=>{
      if(!active)return;
      const max=pref==="one_k"?1080:pref==="two_k"?1440:pref==="four_k"?2160:Infinity;
      const track=clip.tracks.find(row=>videoKey(clip,row)===card.localKey)
        ??clip.tracks.find(row=>row.height<=max)??clip.tracks.at(-1);
      setClip(clip);setFormat(track?.format||"");
      if(turn===favoriteTurn.current)setSaved(saved);
    }).catch(err=>{if(active)setFailure(err.message)});
    void call("video",{...ref,id}).then(value=>{
      if(active)setUrl(value)
    }).catch(err=>{if(active)setFailure(err.message)});
    return ()=>{active=false;act("stopPreview",id)};
  },[card,pref,attempt]);
  useEffect(()=>{
    const player=element.current;if(!player||!url)return;
    if(hidden||paused)player.pause();
    else void player.play().catch(()=>{if(!hidden)setPaused(true)});
  },[hidden,paused,url]);
  function unsupported(){
    // Preserve a native decoding path when a browser lacks the source codec.
    if(!request.current)return;
    save({view:undefined});
    void call("nativePreview",request.current).catch(e=>setFailure(e.message));
  }
  function favoriteVideo(){
    if(saving)return;
    favoriteTurn.current++;setSaving(true);
    void call("saveVideo",{...identity(card),save:!saved}).then(setSaved).catch(report).finally(()=>setSaving(false));
  }
  const title=clip?.card.title||card.title;
  return <>
    {url&&<video className={"view-image "+(ready?"ready":"")} ref={element} src={url} loop muted playsInline
      disablePictureInPicture disableRemotePlayback onLoadedData={()=>setReady(true)} onError={unsupported}
      onClick={()=>setPaused(!paused)} onContextMenu={e=>e.preventDefault()}/>}
    {!ready&&!failure&&<Busy label="Loading wallpaper list..."/>}
    {failure&&<div className="media-retry">
      <span>{failure}</span><IconButton icon={RotateCw} text label="Retry" onClick={()=>retry(a=>a+1)}/>
    </div>}
    <div className="preview-footer">
      <div className="preview-caption"><p>{title}</p>
        {option&&<span>{[option.width+" × "+option.height,option.size].filter(Boolean).join(" · ")}</span>}
      </div>
      {transfer&&<progress aria-label={tr("Download progress")} max={transfer.total||1} value={transfer.total?transfer.received:undefined}/>}
      <Tools label="Live wallpapers">
        <Item icon={paused?Play:Pause} disabled={!ready} label={paused?"Play video":"Pause"} onClick={()=>setPaused(!paused)}/>
        {clip&&clip.tracks.length>1&&<MenuItem label="Video quality" icon={Film} value={format} choose={setFormat}
          options={clip.tracks.map(row=>({value:row.format,label:row.width+" × "+row.height+(row.size?" · "+row.size:"")}))}/>}
        <Item name="save" label={saved?"Cancel favorite":"Favorite"} disabled={saving||(!clip&&!saved)} active={saved}
          icon={Heart} onClick={favoriteVideo}/>
        {local?<Item icon={FolderOpen} label="Show in folder" onClick={()=>act("reveal",key)}/>:
          <Item icon={Download} label="Download" disabled={!key||!!transfer} onClick={()=>act("downloadVideo",{key,apply:false})}/>}
        <DisplayAction video disabled={!key||!!transfer||live.busy||!live.player.available}
          onApply={monitor=>act("downloadVideo",{key,apply:true,monitor})}/>
      </Tools>
    </div>
  </>
}
