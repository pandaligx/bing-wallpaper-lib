import { useEffect, useMemo, useState } from "react";
import { Archive, CalendarDays, CalendarRange, Download, Film, FolderOpen, Heart, Image, Images, ListFilter, MapPin, Pause, Play, RotateCw, Trash2, X } from "lucide-react";
import { GlassDateReel } from "@/components/liquid-glass/glass-date-reel";
import { GlassTabs } from "@/components/liquid-glass";
import { act, save, snapshot, useHost, useText, type Calls, type Photo, type Task } from "./client";
import { Empty, IconButton, Item, MenuItem, Prompt, Tools } from "./widgets";
import { Grid } from "./grid";
import { photoKey } from "./photos";

const taskKey=(row:Task)=>row.id;
function groupOf(row:Task){
  return row.state==="Waiting"||row.state==="Active"?"Queued":
    row.state==="Pause"||row.state==="Failed"?row.state:"Finished";
}
const types=["All media","Images","Videos"] as const;
const groups=["All tasks","Queued","Pause","Finished","Failed"] as const;
const choices=[["all","All history",Archive],["month","Current month",CalendarDays],
  ["favorites","Favorites",Heart],["range","Select a date range",CalendarRange]] as const;
type Selection={kind:string;month:string;from:string;until:string};
const filter=(action:Calls["tasks"][0]["action"],items:Task[])=>act("tasks",{action,ids:items.map(taskKey)});
export function bytes(value:number){
  if(!value)return "0 B";
  const units=["B","KiB","MiB","GiB"];
  const index=Math.min(units.length-1,Math.max(0,Math.floor(Math.log(value)/Math.log(1024))));
  return (value/(1024**index)).toFixed(index?1:0)+" "+units[index];
}

function TaskRow({row,remove}:{row:Task;remove:()=>void}){
  const tr=useText();
  const active=groupOf(row)==="Queued";
  const transfer=useHost("transfers").find(x=>x.date===row.id&&x.state==="active");
  const [details,setDetails]=useState(false);
  return <div className="task-row">
    <div className="file-icon">{row.video?<Film/>:<Image/>}</div>
    <div className="task-info">
      <strong className="truncate" title={row.title}>{row.title}</strong>
      <div className="task-line">
        <span>{tr(row.state)}</span>
        {active&&transfer?<><progress max={transfer.total||1} value={transfer.total?transfer.received:undefined}/>
          <span>{bytes(transfer.speed)}/s</span></>:<span className="truncate" title={details?row.path:row.error}>
            {details?row.path:row.error||row.detail}</span>}
      </div>
    </div>
    <Tools label={tr("Tasks")}>
      {row.path&&<Item icon={MapPin} label="File location" onClick={()=>setDetails(!details)} active={details}/>}
      {row.path&&<Item icon={FolderOpen} label="Show in folder" onClick={()=>filter("reveal",[row])}/>}
      {active&&<Item icon={Pause} label="Pause" onClick={()=>filter("pause",[row])}/>}
      {(active||row.state==="Pause")&&<Item icon={X} label="Cancel" onClick={()=>filter("cancel",[row])}/>}
      {["Pause","Failed","Cancelled"].includes(row.state)&&<Item icon={row.state==="Pause"?Play:RotateCw}
        label={row.state==="Pause"?"Resume":"Retry"} onClick={()=>filter("retry",[row])}/>}
      {!active&&<Item icon={Trash2} label="Remove task" onClick={remove}/>}
    </Tools>
  </div>
}

function Batch({catalog,remove}:{catalog:Photo[];remove:(tasks:Task[])=>void}){
  const tr=useText();
  const {collection,month}=useHost("route");
  const locale=useHost("labels").locale;
  const saved=useHost("saved");
  const tasks=useHost("tasks");
  const photos=useMemo(()=>catalog.filter(p=>!!p.id===(collection==="spotlight")),[catalog,collection]);
  const min=photos.at(-1)?.date || "",max=photos[0]?.date||"";
  const months=useMemo(()=>Array.from(new Set(photos.map(p=>p.date.slice(0,7)))),[photos]);
  const [scope,setScope]=useState<Selection>(()=>snapshot.download??{
    kind:"",month:month||months[0]||"",from:max,until:max
  });
  function edit(patch:Partial<Selection>){
    const next={...scope,...patch};setScope(next);save({download:next});
  }
  const selected=useMemo(()=>{
    if(scope.kind==="favorites"){
      const keys=new Set(saved);return catalog.filter(p=>keys.has(photoKey(p)));
    }
    if(scope.kind==="month")return photos.filter(p=>p.date.startsWith(scope.month));
    if(scope.kind==="all")return photos;
    if(scope.kind==="range"&&scope.from>=min&&scope.until<=max&&scope.until>=scope.from)
      return photos.filter(p=>p.date>=scope.from&&p.date<=scope.until);
    return [];
  },[photos,catalog,saved,scope,min,max]);
  const matches=useMemo(()=>{
    const ids=new Set(selected.map(photoKey));return tasks.filter(row=>ids.has(row.id));
  },[tasks,selected]);
  const busy=matches.filter(row=>groupOf(row)==="Queued");
  const completed=matches.filter(row=>groupOf(row)!=="Queued");
  const text=choices.find(([key])=>key===scope.kind)?.[1]||"Download scope";
  return <section className="batch">
    <div className="subbar">
      <span className="subheading">{tr("Download scope")}</span>
      <Tools label="Download scope">
        <MenuItem label="Wallpaper source" icon={Images} value={collection} withText choose={v=>{
          act("page",{key:"downloads",collection:v==="spotlight"?"spotlight":"bing",month:""});
          save({download:undefined});
        }} options={[{value:"bing",label:tr("Bing wallpapers")},{value:"spotlight",label:tr("Spotlight wallpapers")}]}/>
        <MenuItem label="Download scope" icon={Archive} value={scope.kind||"*"} withText
          options={[{label:tr("Download scope"),value:"*",disabled:true},...choices.map(([value,name,icon])=>({label:tr(name),value,icon}))]}
          choose={kind=>edit({kind})}/>
        {scope.kind==="month"&&<MenuItem value={scope.month} icon={CalendarDays} label="Current month" withText
          choose={v=>edit({month:v})} options={months.map(value=>({value,label:value}))}/>}
      </Tools>
      <span className="scope-number" title={tr(text)}>{selected.length}</span>
      <IconButton className="primary push-right" icon={Download} text label="Start download" name="batch-start"
        disabled={!selected.length||busy.length===selected.length} onClick={()=>act("batch",selected.map(photoKey))}/>
      <Tools label="Tasks">
        <Item icon={Pause} label="Pause" disabled={!busy.length} onClick={()=>filter("pause",busy)}/>
        <Item icon={Trash2} label="Remove task" disabled={!completed.length} onClick={()=>remove(completed)}/>
      </Tools>
    </div>
    {scope.kind==="range"&&min&&max&&<div className="dates">
      <GlassDateReel mode="date" intro={false} aria-label={tr("Start date")} value={scope.from}
        locale={locale} min={min} max={max} onValueChange={v=>{if(v)edit({from:v,until:v>scope.until?v:scope.until})}}/>
      <span aria-hidden>—</span>
      <GlassDateReel mode="date" intro={false} aria-label={tr("End date")} value={scope.until}
        locale={locale} min={scope.from||min} max={max} onValueChange={v=>{if(v)edit({until:v})}}/>
    </div>}
  </section>
}

export function Downloads({catalog}:{catalog:Photo[]}){
  const tr=useText(),tasks=useHost("tasks"),prefs=useHost("prefs");
  const {collection}=useHost("route");
  const [removing,setRemoving]=useState<string[]>([]);
  const [type,setType]=useState<string>("All media");
  const [group,setGroup]=useState<string>("All tasks");
  useEffect(()=>{act("watch",true);return ()=>act("watch",false)},[]);
  const listing=useMemo(()=>type==="All media"?tasks:tasks.filter(row=>row.video===(type==="Videos")),[tasks,type]);
  const visible=useMemo(()=>group==="All tasks"?listing:listing.filter(row=>groupOf(row)===group),[listing,group]);
  const canDelete=visible.filter(row=>groupOf(row)!=="Queued");
  const running=visible.filter(row=>groupOf(row)==="Queued");
  const paused=visible.filter(row=>row.state==="Pause");
  const remove=(items:Task[])=>setRemoving(items.map(taskKey));
  const cancel=()=>setRemoving([]);
  return <>
    <Grid id={"tasks-"+type+group} items={visible} track={taskKey}
      listHeight={Math.max(56,3*(prefs.ui_font_size||12)+18)}
      header={<div className="task-controls">
        {type!=="Videos"&&<Batch catalog={catalog} key={collection} remove={remove}/>}
        <div className="subbar">
          <GlassTabs size="sm" aria-label={tr("Media type")} value={type} options={types.map(value=>({value,label:tr(value)+" "+(value==="All media"?tasks.length:tasks.filter(row=>row.video===(value==="Videos")).length)}))}
            onValueChange={v=>{setType(v);setGroup("All tasks")}}/>
          <MenuItem group={false} label="Tasks" withText icon={ListFilter} value={group} choose={setGroup}
            options={groups.map(value=>({value,label:tr(value)+" "+(value==="All tasks"?listing.length:listing.filter(row=>groupOf(row)===value).length)}))}/>
          <Tools className="push-right" label="All tasks">
            <Item icon={FolderOpen} label="Open folder" onClick={()=>act("open","folder")}/>
            <Item icon={Pause} label="Pause" disabled={!running.length} onClick={()=>filter("pause",running)}/>
            <Item icon={Play} label="Resume" disabled={!paused.length} onClick={()=>filter("retry",paused)}/>
            <Item icon={Trash2} label="Clear list" disabled={!canDelete.length} onClick={()=>remove(canDelete)}/>
          </Tools>
        </div>
      </div>}
      empty={<Empty text="Empty"/>} render={row=><TaskRow row={row} remove={()=>remove([row])}/>}/>
    <Prompt open={removing.length>0} cancel={cancel} title={tr("Remove task")+" · "+removing.length}
      description={tr("Keep downloaded files")}
      actions={[{label:"Cancel",quiet:true,run:cancel},{label:"Delete",danger:true,run:()=>{
        act("tasks",{action:"remove",ids:removing});cancel();
      }}]}/>
  </>
}
