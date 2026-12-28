import { recentSlides } from "../../desktop/src/slides";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, CheckCheck, ChevronLeft, ChevronRight, Download, FolderOpen, Heart, Lock, RefreshCw, RotateCw, Trash2, X } from "lucide-react";
import { TextIndex } from "../../desktop/src/textIndex";
import { act, call, control, report, save, snapshot, t, useHost, useText, type Photo } from "./client";
import { Busy, DisplayAction, Empty, IconButton, Item, Overlay, Prompt, Tools } from "./widgets";
import { Grid } from "./grid";

export const photoKey=(p:Photo)=>p.id||p.date;
export const byDate=(a:Photo,b:Photo)=>b.date.localeCompare(a.date);
const caption=(p:Photo)=>p.headline||p.description||p.date;
const localPhoto=(name:string):Photo=>({date:name,headline:name,description:"",thumbnail:"",preview:""});
const tileCache=new Map<string,string>();
function storeTile(key:string,value:string) {
  tileCache.delete(key);
  if(tileCache.size>=120)tileCache.delete(tileCache.keys().next().value!);
  tileCache.set(key,value);
}
const sizes=new Map<string,number[]>();
function Badge({photo:p}:{photo:Photo}){
  const mode=useHost("prefs").download_resolution;
  const [size,setSize]=useState(()=>p.width&&p.height?[p.width,p.height]:sizes.get(p.date));
  useEffect(()=>{
    if(size||p.id)return;
    let live=true;
    const handle=setTimeout(()=>void call("dimensions",p.date).then(v=>{
      if(v?.[0]&&v?.[1]) {sizes.set(p.date,v);if(live)setSize(v)}
    }).catch(()=>{}),140);
    return ()=>{live=false;clearTimeout(handle)};
  },[size,p.date,p.id]);
  if(!size)return null;
  const [a,b]=size,w=Math.max(a,b),h=Math.min(a,b);
  const quality=w>=3840&&h>=2160&&mode==="original"?"UHD":
    w>=3840&&h>=2160&&mode==="four_k"?"4K":w>=2560&&h>=1440&&mode!=="one_k"?"2K":
    w>=1920&&h>=1080?"1K":a+"×"+b;
  return <small className="tag-quality" aria-label={size.join("×")}>{quality}</small>
}

// The hero, its flanks and the grid often need the same pixels. Keep one
// request in flight for each rendition, independently of component lifetime.
const requests = new Map<string,Promise<string|null>>();
function requestTile(key:string,read:()=>Promise<string|null>) {
  const previous=requests.get(key);
  if(previous)return previous;
  const next=read().finally(()=>requests.delete(key));
  requests.set(key,next);
  return next;
}
function Thumb({p,folder,large=false,settled}:{
  p:Photo;folder?:string;large?:boolean;settled?:()=>void;
}){
  const key=folder?folder+"/"+p.date:p.id;
  const [src,setSrc]=useState(()=>key?tileCache.get(key):large?p.preview:p.thumbnail);
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!key)return;
    let live=true;
    let pending:ReturnType<typeof setTimeout>;
    const load=async()=>{
      let found=tileCache.get(key);
      if(found&&!retry){storeTile(key,found);setSrc(found);return}
      if(p.id&&!found&&!retry){
        const id=p.id;
        found=await requestTile("poster:"+key,()=>call("spotlight",{id,mode:"poster"})).catch(()=>null) || undefined;
        if(live&&found)setSrc(found);
      }
      if(!live)return;
      pending=setTimeout(async()=>{
        if(!live)return;
        const value=tileCache.get(key) || await requestTile(key,()=>folder
          ? call("localImage",{folder,name:p.date,large:false})
          : call("spotlight",{id:key,mode:"thumb"})).catch(()=>null);
        if(!live)return;
        if(value){storeTile(key,value);setFailed(false);setSrc(value)}
        else if(!found){
          if(!retry)setRetry(1);
          else setFailed(true);
        }
      },retry?440:folder?25:90);
    };
    void load();
    return ()=>{live=false;clearTimeout(pending)};
  },[folder,key,p.date,p.id,retry]);
  useEffect(()=>{if(failed)settled?.()},[failed,settled]);
  return <>
    {src&&!failed&&<img onLoad={settled} alt="" src={src} decoding="async" draggable={false}
      onError={()=>{
        if(large && !key && src!==p.thumbnail){setSrc(p.thumbnail);return}
        if(key&&retry<1){tileCache.delete(key);setSrc(undefined);setRetry(1);return}
        setFailed(true)
      }}/>}
    {failed&&<span className="missing">{caption(p)}</span>}
  </>
}

export function PhotoTools({photo:p,local,onDelete,hero}:{photo:Photo;hero?:boolean;local?:string;onDelete?:()=>void}){
  const key=photoKey(p), saved=useHost("saved").includes(key);
  const caps=useHost("capacity");
  const transfer=useHost("transfers").find(t=>!t.update && t.date===key);
  function apply(monitor?:string,lock=false) {
    if(local)act("localApply",{folder:local,name:p.date,monitor,lock});
    else act("photo",{key,monitor,apply:lock?"lockScreen":true});
  }
  return <>
    {transfer&&<progress aria-label={t("Download progress")} value={transfer.total?transfer.received:undefined} max={transfer.total||1}/>}
    <Tools label="Wallpaper library" className="photo-tools" material={hero?"tinted":"clear"}>
      {!local&&<Item name="save" label={saved?"Cancel favorite":"Favorite"} active={saved} icon={Heart} onClick={()=>act("favorite",key)}/>}
      {!local&&<Item label="Download" icon={Download} disabled={!!transfer} onClick={()=>act("photo",{key})}/>}
      {caps.apply&&<DisplayAction onApply={id=>apply(id)}/>}
      {caps.lock&&<Item label="Set as lock screen" icon={Lock} onClick={()=>apply(undefined,true)}/>}
      {p.capture&&<Item label="Archive source" icon={ArrowUpRight} onClick={()=>act("open",`spotlight:${key}`)}/>}
      {local&&<Item label="Open folder" icon={FolderOpen} onClick={()=>act("open","folder")}/>}
      {onDelete&&<Item label="Delete" icon={Trash2} onClick={onDelete}/>}
    </Tools>
  </>
}

function Hero({photos,open,paused}:{photos:Photo[];open:(p:Photo)=>void;paused:boolean}){
  const ref=useRef<HTMLElement>(null);
  const [seen,setSeen]=useState(true);
  const [index,setIndex]=useState(0);
  const [hover,setHover]=useState(false);
  const hidden=useHost("hidden");
  const exits=useHost("exit").confirm;
  const n=photos.length;
  const current=Math.min(index,n-1);
  const p=photos[current];
  const step=(direction:number)=>setIndex(i=>(Math.min(i,n-1)+direction+n)%n);
  useEffect(()=>{
    const observer=new IntersectionObserver(([entry])=>setSeen(entry.isIntersecting));
    observer.observe(ref.current!);
    return ()=>observer.disconnect();
  },[]);
  const running=seen&&!hidden&&!paused&&!exits&&n>1;
  return <section className="hero dark" aria-label={t("Home")} ref={ref}>
    {n>1&&[-1,1].map(direction=>{
      const title=direction<0?"Previous":"Next",other=photos[(current+n+direction)%n];
      return <div key={direction} className={"flank "+(direction<0?"before":"after")}>
        <button type="button" tabIndex={-1} aria-hidden onClick={()=>step(direction)}>
          <Thumb key={photoKey(other)} p={other}/>
        </button>
        <IconButton material="tinted" className="glass-step" icon={direction<0?ChevronLeft:ChevronRight} label={title} onClick={()=>step(direction)}/>
      </div>
    })}
    <div className="hero-photo" onPointerEnter={()=>setHover(true)} onPointerLeave={()=>setHover(false)}>
      <button className="hero-open" aria-label={t("Preview")+" · "+p.date} onClick={()=>open(p)}>
        <Crossfade p={p}/>
        <span className="caption"><span>{caption(p)}</span><time>{p.date}</time></span>
        {hover&&<Badge key={photoKey(p)} photo={p}/>}
      </button>
      <PhotoTools photo={p} hero/>
      {n>1&&<span key={photoKey(p)} className="hero-track" aria-hidden>
        <span onAnimationEnd={()=>step(1)} style={{animationPlayState:running?"running":"paused"}}/>
      </span>}
    </div>
  </section>
}
function Crossfade({p}:{p:Photo}){
  // Keep one fully loaded slide painted under the incoming slide. The
  // transition starts on image load, even on a slow connection or rapid taps.
  const [last,setLast]=useState<Photo>();
  const [ready,mark]=useState("");
  const id=photoKey(p);
  const loaded=useCallback(()=>mark(id),[id]);
  useEffect(()=>{
    if(ready!==id)return;
    const timer=setTimeout(()=>setLast(p),520);
    return ()=>clearTimeout(timer);
  },[p,id,ready]);
  const under=last&&photoKey(last)!==id?last:undefined;
  return <>
    {under&&<span className="hero-image" key={photoKey(under)}><Thumb p={under} large/></span>}
    <span className={"hero-image"+(ready===id||!under?"":" pending")} key={id}>
      <Thumb p={p} large settled={loaded}/>
    </span>
  </>
}

// Reuse already visible cards as the virtual window gains and loses rows.
// Read labels directly so a locale change also refreshes accessible names.
const Card=memo(function Card({p,local,active,toggle,open,showCaption}:{
  p:Photo;local?:string;active:boolean;toggle:(name:string)=>void;open:(p:Photo)=>void;showCaption:boolean
}){
  const t=useText();
  const [hover,setHover]=useState(false);
  const key=photoKey(p);
  const saved=useHost("saved").includes(key);
  // Passing through a card while the wheel is moving should not mount a
  // WebGL toolbar and start an image-size lookup on every row boundary.
  const delay=useRef(0);
  useEffect(()=>()=>clearTimeout(delay.current),[]);
  return <div className={"tile dark "+(active?"marked":"")} onPointerEnter={e=>{
      clearTimeout(delay.current);
      if(e.pointerType!=="touch")delay.current=window.setTimeout(()=>setHover(true),90);
    }}
    onPointerLeave={e=>{
      clearTimeout(delay.current);
      if(!e.currentTarget.querySelector(":focus-visible"))setHover(false);
    }}
    onFocus={()=>{clearTimeout(delay.current);setHover(true)}}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setHover(false)}}>
    <button className="tile-open" onClick={()=>open(p)}
      aria-label={local?t("Preview")+" "+p.date:[t("Preview"),p.date,p.headline].filter(Boolean).join(" · ")}>
      <Thumb p={p} folder={local}/>
      <span className={"caption "+(showCaption?"always":"")}><span>{caption(p)}</span>{!local&&<time>{p.date}</time>}</span>
      {hover&&!local&&<Badge photo={p}/>}
    </button>
    {(active||hover)&&<div className="corner-actions">
      {local?<IconButton material="tinted" icon={Check} label="Select" active={active} onClick={()=>toggle(p.date)}/>:
        <Tools label="Preview" material="tinted">
          <Item name="save" icon={Heart} label={saved?"Cancel favorite":"Favorite"} active={saved} onClick={()=>act("favorite",key)}/>
          <Item icon={Download} label="Download" onClick={()=>act("photo",{key})}/>
          <DisplayAction onApply={monitor=>act("photo",{key,apply:true,monitor})}/>
        </Tools>}
    </div>}
  </div>
})

export function Photos({catalog,query,both}:{
  catalog:Photo[];query:string;both:boolean
}){
  const route=useHost("route");
  const saved=useHost("saved");
  const {folder,files}=useHost("local");
  const tr=useText();
  const local=route.key==="local"?folder:undefined;
  const [selected,setSelected]=useState(new Set<string>());
  const [removing,setRemoving]=useState<string[]>([]);
  const [view,setView]=useState(()=>snapshot.view?.kind===(local?"local":"photo")?snapshot.view.key:"");
  const [erasing,setErasing]=useState(false);
  const [indexed,setIndexed]=useState<TextIndex<Photo>>();
  const scope=route.key==="home"&&both&&!!query;
  const list=useMemo(()=>{
    if(route.key==="local")return files.map(localPhoto);
    if(route.key==="favorites"){
      const keys=new Set(saved);return catalog.filter(p=>keys.has(photoKey(p))).sort(byDate);
    }
    if(scope)return [...catalog].sort(byDate);
    return catalog.filter(p=>!!p.id===(route.collection==="spotlight")&&(route.key!=="month"||p.date.startsWith(route.month)));
  },[route.key,route.collection,route.month,files,catalog,saved,scope]);
  useEffect(()=>{
    if(!query){setIndexed(undefined);return}
    let timer=0;
    const idx=new TextIndex(list);
    const build=()=>{if(idx.buildSlice())setIndexed(idx);else timer=window.setTimeout(build,0)};
    build();
    return ()=>clearTimeout(timer);
  },[list,!!query]);
  const result=useMemo(()=>query?(indexed?.items===list?indexed.find(query):[]):list,[indexed,list,query]);
  const index=view?result.findIndex(p=>photoKey(p)===view):-1;
  const open=useCallback((p?:Photo)=>{
    const key=p?photoKey(p):"";setView(key);
    save({view:p?{kind:local?"local":"photo",key}:undefined});
  },[local]);
  const favorites=route.key==="favorites";
  const hero=route.key==="home"&&!query&&result.length>0;
  const slides=useMemo(()=>hero?recentSlides(result):[],[hero,result]);
  const count=selected.size?result.filter(p=>selected.has(p.date)).length:0;
  const toggle=useCallback((name:string)=>setSelected(prev=>{
    const next=new Set(prev);
    if(!next.delete(name))next.add(name);
    return next;
  }),[]);
  const clear=()=>setSelected(new Set());
  function remove(){
    if(!local||erasing)return;
    setErasing(true);
    void call("remove",{names:removing,folder:local}).then(()=>{
      for(const name of removing)tileCache.delete(local+"/"+name);
      if(view&&removing.includes(view))open();
      clear();setRemoving([]);
    }).catch(report).finally(()=>setErasing(false));
  }
  const scopedKey=route.key+"-"+(route.key==="month"?route.month:"")+"-"+route.collection;
  return <>
    {local&&<div className="subbar">
      <Tools label="Local photos">
        <Item icon={RefreshCw} label="Refresh" onClick={()=>{tileCache.clear();control("rescan")}}/>
        <Item icon={FolderOpen} label="Open folder" onClick={()=>act("open","folder")}/>
      </Tools>
      <span className="folder-path" title={folder}>{folder}</span>
      <Tools label="Select">
        <Item icon={count?X:CheckCheck} label={count?"Clear selection":"Select all"} disabled={!result.length}
          onClick={()=>count?clear():setSelected(new Set(result.map(p=>p.date)))}/>
        <Item icon={Trash2} label="Delete selected" disabled={!count} onClick={()=>setRemoving(result.map(p=>p.date).filter(n=>selected.has(n)))}/>
      </Tools>
      {count>0&&<small>{count}</small>}
    </div>}
    <Grid id={scopedKey+(query?"-find:"+query:"")} items={result} track={photoKey}
      header={hero?<Hero key={photoKey(result[0])} photos={slides} open={open} paused={index>=0}/>:null}
      empty={query&&indexed?.items!==list?<Busy/>:<Empty text={query?"No matching wallpapers":favorites?"No favorite wallpapers yet":local?"No downloaded wallpapers yet":"Empty"}/>}
      render={p=><Card p={p} local={local} active={!!local&&selected.has(p.date)}
        toggle={toggle} open={open} showCaption={!!query}/>}/>
    {index>=0&&<Overlay close={()=>open()} label={caption(result[index])}
      prev={index>0?()=>open(result[index-1]):undefined} next={index+1<result.length?()=>open(result[index+1]):undefined}>
      <FullPhoto key={view} p={result[index]} local={local} remove={local?()=>setRemoving([view]):undefined}/>
    </Overlay>}
    <Prompt open={removing.length>0} title={tr("Delete selected")+" · "+removing.length}
      description={removing.slice(0,2).join(" · ")} cancel={()=>setRemoving([])}
      actions={[{label:"Cancel",quiet:true,run:()=>setRemoving([])},{label:"Delete",danger:true,disabled:erasing,run:remove}]}/>
  </>
}

async function bingPreview(p:Photo,signal:AbortSignal,bytes:(n:number,total:number)=>void) {
  const response=await fetch("bing/"+encodeURIComponent(p.date),{signal});
  if(!response.ok || !response.body)throw Error(t("Preview unavailable"));
  const total=Number(response.headers.get("content-length"));
  const reader=response.body.getReader();
  const parts:BlobPart[]=[];
  let loaded=0;
  while(true){
    const chunk=await reader.read();
    if(chunk.done)break;
    loaded+=chunk.value.byteLength;parts.push(chunk.value as BlobPart);
    bytes(loaded,total);
  }
  if(total && loaded!==total)throw Error(t("Retry full image"));
  return URL.createObjectURL(new Blob(parts,{type:"image/jpeg"}));
}

function FullPhoto({p,local,remove}:{p:Photo;local?:string;remove?:()=>void}){
  const [attempt,setAttempt]=useState(0);
  const [full,setFull]=useState("");
  const [failed,setFailed]=useState(false);
  const [progress,setProgress]=useState<number|undefined>();
  const [loaded,setLoaded]=useState(false);
  const [size,setSize]=useState(p.width&&p.height?p.width+" × "+p.height:"");
  const tr=useText();
  const thumb=local?tileCache.get(local+"/"+p.date):p.id?tileCache.get(p.id):p.thumbnail;
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal;
    const id=p.id;
    let blob="",timer=0;
    setFull("");setFailed(false);setLoaded(false);setProgress(undefined);
    const update=(n:number,total:number)=>{if(!signal.aborted&&total>0)setProgress(Math.min(99,n*100/total))};
    const check=async()=>{
      const value=await call("progress",id!).catch(()=>[]);
      if(signal.aborted)return;
      if(value.length===2)update(value[0],value[1]);
      timer=window.setTimeout(check,180);
    };
    async function load() {
      if(local) {
        void call("localDetails",{folder:local,name:p.date}).then(d=>{if(!signal.aborted&&d)setSize(d.width+" × "+d.height)}).catch(()=>{});
        return call("localImage",{folder:local,name:p.date,large:true});
      }
      if(id){
        await call("focus",id);
        if(signal.aborted)return;
        timer=window.setTimeout(check,100);
        return call("spotlight",{id,mode:"preview"});
      }
      try{blob=await bingPreview(p,signal,update);return blob}
      catch{if(!signal.aborted)return p.preview}
    }
    void load().then(path=>{
      if(signal.aborted){if(blob)URL.revokeObjectURL(blob);return}
      if(path)setFull(path);else setFailed(true);
    }).catch(()=>{if(!signal.aborted)setFailed(true)}).finally(()=>clearTimeout(timer));
    return ()=>{
      controller.abort();clearTimeout(timer);
      if(id)act("focus","");
      if(blob)URL.revokeObjectURL(blob);
    }
  },[local,p,attempt]);
  const prefix=!p.id?"":tr(p.dateKind==="file"?"Archive file date":p.dateKind==="collection"?"Collection date":p.dateKind==="observed"?"Archive date":"First seen")+" ";
  return <>
    {thumb&&!loaded&&<img className="view-placeholder" src={thumb} alt=""/>}
    {full&&!failed&&<img className={"view-image "+(loaded?"ready":"")} alt={caption(p)} src={full}
      draggable={false} onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)}/>}
    {!loaded&&!failed&&<Busy progress={progress}/>}
    {failed&&<IconButton className="media-retry" icon={RotateCw} label="Retry full image" text onClick={()=>setAttempt(n=>n+1)}/>}
    <div className="preview-footer">
      <div className="preview-caption">
        <p>{caption(p)}</p>
        <span>{[!local&&prefix+p.date,p.description&&p.description!==caption(p)&&p.description,p.credit,size].filter(Boolean).join(" · ")}</span>
      </div>
      <PhotoTools photo={p} local={local} onDelete={remove}/>
    </div>
  </>
}
