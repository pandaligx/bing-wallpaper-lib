import { useEffect, useRef, useState, type ReactNode } from "react";
import { Archive, CalendarDays, CircleHelp, Clock3, Copy, FileText, FolderOpen, FolderSearch, Globe2, HardDrive, Info, Images as ImagesGlyph, Languages, Laptop, Monitor, Moon, Palette, Play, Plus, RefreshCw, RotateCw, Save, Sun, Trash2, type LucideIcon } from "lucide-react";
import { GlassDateReel } from "@/components/liquid-glass/glass-date-reel";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { Switch } from "@/components/liquid-glass/controls/Switch";
import { act, call, change, control, report, t, useHost, useText, type Calls, type Photo, type Preferences } from "./client";
import { Field, IconButton, Item, MenuItem, Tools, type Option } from "./widgets";
import { photoKey } from "./photos";

const pair=(value:string,label:string,icon?:LucideIcon):Option=>({value,label:t(label),icon});
export const themes=()=>[pair("system","Follow system",Laptop),pair("light","Light",Sun),pair("dark","Dark",Moon)];
export const languages=()=>[pair("system","Follow system"),pair("english","English"),pair("simplified_chinese","简体中文"),
  pair("japanese","日本語"),pair("korean","한국어"),pair("russian","Русский"),pair("french","Français")];
const sources=()=>[pair("latest","Latest daily wallpaper"),pair("random_all","Random from all history"),pair("random_favorites","Random from favorites")];
export const onTheme=(v:string)=>change({theme_preference:v as Preferences["theme_preference"]});
export const onLanguage=(language:string)=>change({language});

function Block({name,icon:Icon,children}:{name:string;icon:LucideIcon;children:ReactNode}){
  return <section aria-label={t(name)} className="settings-block"><h2><Icon/>{t(name)}</h2>{children}</section>
}
function Row({label,children}:{label:string;children:ReactNode}){
  return <div className="settings-row"><span>{t(label)}</span>{children}</div>
}
function Toggle({label,field,disabled=false,defaultOn=false}:{
  label:string;field:keyof Preferences;disabled?:boolean;defaultOn?:boolean
}){
  const value=useHost("prefs")[field]??defaultOn;
  return <div className="toggle-row" data-name={field}>
    <Switch label={t(label)} size="sm" labelSide="left" color="#1678eb" disabled={disabled} name={field}
      checked={!!value} onChange={next=>change({[field]:next})}/>
  </div>
}
function Picker({label,icon=Monitor,options,value,choose}:{label:string;icon?:LucideIcon;options:Option[];value:string;choose:(v:string)=>void}){
  return <Row label={label}><MenuItem label={label} group={false} icon={icon} value={value} options={options} choose={choose} withText/></Row>
}
function FontSize(){
  const persisted=useHost("prefs").ui_font_size||12;
  const [size,setSize]=useState(persisted);
  const timer=useRef<number>(0);
  useEffect(()=>{setSize(persisted)},[persisted]);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  return <div className="slider-row">
    <RangeSlider size="sm" label={t("Font size")} min={10} max={20} value={size} onChange={value=>{
      setSize(value);clearTimeout(timer.current);
      timer.current=window.setTimeout(()=>change({ui_font_size:value}),180);
    }}/>
  </div>
}
function Path(){
  const folder=useHost("local").folder;
  const [draft,setDraft]=useState(folder);
  const tr=useText();
  useEffect(()=>{
    let live=true;
    setDraft(folder);
    if(!folder)void call("folder",null).then(value=>{if(live)setDraft(value)}).catch(report);
    return ()=>{live=false};
  },[folder]);
  const pick=()=>act("pickFolder",draft.trim());
  return <Row label="Wallpaper download folder">
    <div className="settings-fields">
      <Field clearLabel={tr("Clear")} className="flex-1 min-w-0" size="sm" aria-label={tr("Wallpaper download folder")} title={draft} value={draft}
        onValueChange={setDraft} onKeyDown={e=>{if(e.key==="Enter")pick()}}/>
      <Tools label="Storage">
        <Item label="Choose and save" icon={FolderSearch} onClick={pick}/>
        <Item label="Default" icon={RotateCw} onClick={()=>control("defaultFolder")}/>
        <Item label="Open folder" icon={FolderOpen} onClick={()=>act("open","folder")}/>
      </Tools>
    </div>
  </Row>
}
function Filename({photo}:{photo?:Photo}){
  const prefs=useHost("prefs"), tr=useText();
  const stored=prefs.download_filename||"";
  const [draft,setDraft]=useState(stored);
  const [example,setExample]=useState("");
  const key=photo?photoKey(photo):"";
  useEffect(()=>setDraft(stored),[stored]);
  useEffect(()=>{
    if(!key)return;
    let active=true;
    setExample("");
    const timer=setTimeout(()=>{
      void call("filename",{key,value:draft,resolution:prefs.download_resolution})
        .then(value=>{if(active)setExample(value||"")}).catch(()=>{if(active)setExample("")});
    },90);
    return ()=>{active=false;clearTimeout(timer)};
  },[key,draft,prefs.download_resolution]);
  const submit=()=>{if(example)change({download_filename:draft})};
  return <div>
    <Row label="File name">
      <div className="settings-fields">
        <Field clearLabel={tr("Clear")} value={draft} placeholder={tr("Default")} className="flex-1 min-w-0" aria-label={tr("File name")} size="sm"
          maxLength={120} onValueChange={setDraft} onKeyDown={e=>{if(e.key==="Enter")submit()}}/>
        <Tools label="File name">
          <MenuItem icon={Plus} label="Insert field" value="" options={[
            ["{date}-{title}","Date and title"],["{date}","Image date"],["{title}","Image title"],
            ["{source}","Image source"],["{resolution}","Resolution"]
          ].map(([value,label])=>({value,label:tr(label)+"  "+value}))} choose={text=>{if((draft+text).length<=120)setDraft(draft+text)}}/>
          <Item icon={Save} label="Save" onClick={submit} disabled={draft===stored||!example}/>
          <Item icon={RotateCw} label="Default" onClick={()=>{setDraft("");change({download_filename:""})}}/>
        </Tools>
      </div>
    </Row>
    <small className="path-sample">{example||((draft&&draft!==stored)?tr("Invalid file name or field"):"")}</small>
  </div>
}

function Time(){
  const prefs=useHost("prefs"),locale=useHost("labels").locale;
  const stored=[prefs.auto_wallpaper_hour,prefs.auto_wallpaper_minute].map(n=>String(n).padStart(2,"0")).join(":");
  const [value,set]=useState(stored);
  useEffect(()=>set(stored),[stored]);
  const tr=useText();
  return <Row label="Execution time">
    <div className="time-row">
      <GlassDateReel intro={false} mode="time" locale={locale} hourCycle={24} aria-label={tr("Execution time")}
        value={value} onValueChange={v=>{if(v)set(v.slice(0,5))}}/>
      <Tools label="Daily wallpaper">
        <Item icon={Save} label="Save" disabled={stored===value} onClick={()=>{
          const [hour,minute]=value.split(":").map(Number);
          change({auto_wallpaper_hour:hour,auto_wallpaper_minute:minute});
        }}/>
        <Item label="Change once now" icon={Play} onClick={()=>control("daily")}/>
      </Tools>
    </div>
  </Row>
}
function Repeat(){
  const stored=String(useHost("prefs").periodic_interval_minutes);
  const [draft,setDraft]=useState(stored);
  useEffect(()=>setDraft(stored),[stored]);
  const valid=/^\d{1,4}$/.test(draft)&&Number(draft)>=1&&Number(draft)<=1439;
  const tr=useText();
  function send(){if(valid)change({periodic_interval_minutes:Number(draft)})}
  return <>
    <Row label={tr("Repeat interval")+" (min)"}>
      <div className="time-row">
        <Field clearLabel={tr("Clear")} size="sm" inputMode="numeric" maxLength={4} className="interval" aria-label={tr("Repeat interval")}
          value={draft} onValueChange={setDraft} onKeyDown={e=>{if(e.key==="Enter")send()}}/>
        <IconButton label="Save" disabled={!valid||stored===draft} icon={Save} onClick={send}/>
      </div>
    </Row>
    {!valid&&<small role="alert">{tr("Enter 1–1439 minutes")}</small>}
  </>
}

export function Settings({sample,showUpdate}:{sample?:Photo;showUpdate:()=>void}){
  const pref=useHost("prefs"),app=useHost("app");
  const {source,region,checking,available}=useHost("updates");
  const {screens}=useHost("capacity");
  const tr=useText();
  const [log,setLog]=useState("");
  const selected=pref.wallpaper_target?.monitor_id||"";
  const options=[pair("","Sync all displays"),...screens.map(d=>pair(d.id,d.label))];
  if(selected&&!screens.some(d=>d.id===selected))options.push({...pair(selected,"Disconnected"),disabled:true});
  return <div className="scroller settings" data-scroller="settings">
    <div className="settings-main">
      <Block name="Appearance" icon={Palette}>
        <Picker label="Theme" icon={Sun} value={pref.theme_preference} options={themes()} choose={onTheme}/>
        <Picker label="Language" icon={Languages} value={pref.language} options={languages()} choose={onLanguage}/>
        <Toggle label="Smooth mouse wheel" field="smooth_wheel" defaultOn/>
        <Toggle label="Show FPS" field="show_fps"/>
        <Picker label="Photo transitions" icon={ImagesGlyph} value={pref.photo_motion||"system"}
          options={[pair("system","Follow system"),pair("full","Enabled"),pair("off","Disabled")]}
          choose={v=>change({photo_motion:v as Preferences["photo_motion"]})}/>
        <FontSize/>
      </Block>
      <Block name="Storage" icon={HardDrive}>
        <Path/>
        <Picker label="Global resolution" value={pref.download_resolution} options={[
          pair("original",tr("Original")+" UHD"),pair("four_k","4K · 3840×2160"),pair("two_k","2K · 2560×1440"),pair("one_k","1K · 1920×1080")
        ]} choose={v=>change({download_resolution:v})}/>
        <Filename photo={sample}/>
      </Block>
      <Block name="Desktop and startup" icon={Monitor}>
        <Row label="Display">
          <Tools label="Display">
            <MenuItem label="Multi-monitor wallpaper" icon={Monitor} options={options} value={selected}
              choose={id=>change({wallpaper_target:id?{type:"monitor",monitor_id:id}:{type:"all"}})} withText/>
            <Item label="Refresh" icon={RefreshCw} onClick={()=>control("reloadDisplays")}/>
          </Tools>
        </Row>
        {app.tray&&<Toggle field="background_resident_enabled" label="Run in background / show tray icon"/>}
        <Toggle field="startup_enabled" label="Startup" disabled={pref.periodic_task_enabled}/>
      </Block>
      <Block name="Daily wallpaper" icon={CalendarDays}>
        <Toggle field="auto_wallpaper_enabled" label="Change wallpaper daily"/>
        <Picker label="Wallpaper source" value={pref.auto_wallpaper_source} options={sources()} choose={v=>change({auto_wallpaper_source:v})}/>
        <Time/>
        <Toggle field="auto_wallpaper_exit_after_done" label="Exit after automatic wallpaper"/>
      </Block>
      <Block name="Periodic wallpaper" icon={Clock3}>
        <Toggle field="periodic_task_enabled" label="Enable periodic task scheduler"/>
        <Toggle field="periodic_daily_first_latest" label="Use latest Bing wallpaper for the first run each day"/>
        <Picker label="Later wallpaper source" value={pref.periodic_wallpaper_source} options={sources()} choose={v=>change({periodic_wallpaper_source:v})}/>
        <Repeat/>
      </Block>
      <Block name="Updates and archive" icon={Archive}>
        <Picker label="Region" icon={Globe2} value={region} options={[
          pair("auto",tr("Follow system")+(region==="auto"&&source?" · "+source:"")),pair("cn","GitCode · CN"),pair("international","GitHub")
        ]} choose={v=>act("region",v as Calls["region"][0])}/>
        <Toggle field="auto_update_enabled" label="Automatic updates" defaultOn/>
        <Row label="Updates">
          <Tools label="Updates">
            <Item label="Check for updates" icon={RefreshCw} text disabled={checking||!source} onClick={()=>control("check")}/>
            <Item label="View release notes" icon={FileText} disabled={!source}
              onClick={()=>available&&available.state!=="current"?showUpdate():act("open","releases")}/>
          </Tools>
        </Row>
        <Row label="Archive">
          <Tools label="Archive">
            <Item label="Refresh wallpaper list" icon={RefreshCw} disabled={!source} onClick={()=>control("refresh")}/>
            <Item label="Clear wallpaper cache" icon={Trash2} onClick={()=>control("clearCache")}/>
          </Tools>
        </Row>
      </Block>
      <Block name="About" icon={Info}>
        <div className="about-app">
          <img src="icon.png" width={56} height={56} alt=""/>
          <div><strong>{tr("Bing Wallpaper Library")}</strong>
            <p>{tr("Version")} {app.version+"."+app.build} · {app.host} · Rust + NSH</p>
            <p>© 2023–2026 小南瓜</p>
          </div>
          <IconButton className="push-right" label="Project home" icon={Globe2} onClick={()=>act("open","project")}/>
        </div>
        <Row label="Diagnostics">
          <Tools label="Diagnostics">
            <Item icon={FileText} label={log?"Close":"Diagnostics"} active={!!log}
              onClick={()=>{if(log)setLog("");else void call("diagnostics",null).then(setLog).catch(report)}}/>
            <Item icon={Copy} label="Copy log" onClick={()=>control("copyReport")}/>
            <Item icon={FolderOpen} label="Open log" onClick={()=>act("open","log")}/>
            <Item icon={CircleHelp} label="Create issue" onClick={()=>act("open","issue")}/>
          </Tools>
        </Row>
        {log&&<pre className="log-lines">{log}</pre>}
      </Block>
    </div>
  </div>
}
