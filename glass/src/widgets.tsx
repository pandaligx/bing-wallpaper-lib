import { GlassInput, type GlassInputProps } from "@/components/liquid-glass/glass-input";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, LoaderCircle, Monitor, X } from "lucide-react";
import { GlassButton, GlassButtonGroupItem, GlassButtonGroup } from "@/components/liquid-glass";
import { GlassDialog, GlassDialogContent, GlassDialogTitle, GlassDialogDescription, GlassDialogFooter, GlassDialogClose } from "@/components/liquid-glass/glass-dialog";
import { GlassMenu, GlassMenuTrigger, GlassMenuItem, GlassMenuContent } from "@/components/liquid-glass/glass-menu";
import { useHost, useText, control, t } from "./client";
import type { LucideIcon } from "lucide-react";

// The title strip shares the window's backdrop. Keep the same keyboard
// behavior and glass popups without allocating a second background lens.
const FlatTools = createContext(false);
// A populated field must not synchronously compile the optional droplet
// program when opening Settings or typing the first search character.
type FieldProps=Omit<GlassInputProps,"value"|"onValueChange"|"end"|"clearable">&{
  value:string; onValueChange:(next:string)=>void
};
export function Field({value,onValueChange,clearLabel,...props}:FieldProps){
  const label=clearLabel||t("Clear");
  return <GlassInput {...props} value={value} onValueChange={onValueChange} clearable={false}
    end={value?<button type="button" className="clear-query" aria-label={label} title={label}
      disabled={props.disabled} onPointerDown={e=>e.preventDefault()} onClick={e=>{
        e.currentTarget.closest("[data-glass-host]")?.querySelector("input")?.focus();
        onValueChange("");
      }}><X size={15}/></button>:undefined}/>;
}
export function WindowTools({children}:{children:ReactNode}){
  return <FlatTools.Provider value={true}>
    <Toolbar orientation="horizontal" aria-label={t("Navigation")} className="tools nav-actions">{children}</Toolbar>
  </FlatTools.Provider>
}
export type ActionProps = { label:string; icon:LucideIcon; onClick:()=>void;
  disabled?:boolean; active?:boolean; text?:boolean; className?:string; name?:string; material?:"clear"|"tinted" };
export function IconButton({label,icon:Icon,onClick,disabled,active,text,className="",name,material}:ActionProps){
  const title=t(label);
  return <GlassButton material={material} size="sm" className={"action "+(text?"":"icon-only ")+className}
    data-action={name} disabled={disabled} aria-label={title} aria-pressed={active} title={title}
    onClick={onClick}><Icon/>{text&&title}</GlassButton>
}
export function Item({label,icon:Icon,onClick,disabled,active,text,className="",name}:ActionProps){
  const title=t(label);
  const Button=useContext(FlatTools)?ToolbarButton:GlassButtonGroupItem;
  return <Button className={"tool "+className} disabled={disabled}
    aria-label={title} aria-pressed={active} title={title} data-action={name} onClick={onClick}>
    <Icon fill={active&&name==="save"?"currentColor":"none"}/>{text&&title}
  </Button>
}
export function Tools({children,label,size="sm",className="",material}:{
  children:ReactNode;label:string;size?:"sm"|"md"|"lg";className?:string;material?:"clear"|"tinted";
}){
  return <GlassButtonGroup material={material} size={size} className={"tools "+className} aria-label={t(label)}>
    {children}
  </GlassButtonGroup>
}
export type Option = {value:string;label:string;disabled?:boolean;icon?:LucideIcon};
export function MenuItem({label,icon:Icon,value,options,choose,group=true,withText=false}:{
  label:string;icon:LucideIcon;value:string;options:Option[];choose:(v:string)=>void;group?:boolean;withText?:boolean
}){
  const title=t(label);
  const Button=useContext(FlatTools)?ToolbarButton:group?GlassButtonGroupItem:GlassButton;
  return <GlassMenu>
    <GlassMenuTrigger asChild>
      <Button aria-label={title} title={title} className={"tool "+(!group&&!withText?"icon-only":"")} size={group?undefined:"sm"}>
        <Icon/>{withText&&options.find(o=>o.value===value)?.label}
      </Button>
    </GlassMenuTrigger>
    <GlassMenuContent align="end" className="menu-content">
      {options.map(({value:v,label,icon:Glyph,disabled})=>
        <GlassMenuItem key={v} disabled={disabled} onSelect={()=>choose(v)}>
          {Glyph&&<Glyph/>}<span className="flex-1">{label}</span>{v===value&&<Check/>}
        </GlassMenuItem>)}
    </GlassMenuContent>
  </GlassMenu>
}
export function DisplayAction({onApply,disabled=false,video=false}:{
  onApply:(monitor?:string)=>void;disabled?:boolean;video?:boolean;
}){
  const screens=useHost("capacity").screens;
  const multi=useHost("live").player.individual || !video;
  const tr=useText();
  const [open,setOpen]=useState(false);
  const timer=useRef<number>(0);
  function schedule(show:boolean) {
    clearTimeout(timer.current);
    timer.current=window.setTimeout(()=>setOpen(show),show?220:360);
  }
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  if(!multi || screens.length<2 || disabled)return <Item icon={Monitor} disabled={disabled} label="Set as wallpaper" onClick={()=>onApply()}/>;
  const label=tr("Set as wallpaper");
  return <GlassMenu open={open} onOpenChange={v=>{clearTimeout(timer.current);setOpen(v)}}>
    <GlassMenuTrigger asChild>
      <GlassButtonGroupItem aria-label={label} title={label} className="tool" onPointerEnter={()=>{
        control("reloadDisplays");schedule(true);
      }} onPointerLeave={()=>schedule(false)}><Monitor/></GlassButtonGroupItem>
    </GlassMenuTrigger>
    <GlassMenuContent align="end" className="menu-content" onPointerEnter={()=>clearTimeout(timer.current)} onPointerLeave={()=>schedule(false)}>
      <GlassMenuItem onSelect={()=>onApply("")}><Monitor/>{tr("Sync all displays")}</GlassMenuItem>
      {screens.map(d=><GlassMenuItem key={d.id} onSelect={()=>onApply(d.id)}>{d.label}</GlassMenuItem>)}
    </GlassMenuContent>
  </GlassMenu>
}

type Answer={label:string;run:()=>void;danger?:boolean;disabled?:boolean;quiet?:boolean};
export function Prompt({title,description,cancel,actions,alert=true,children,open=true}:{
  title:string;description?:string;cancel:()=>void;actions:Answer[];alert?:boolean;children?:ReactNode;open?:boolean
}){
  const pressed=useRef(false);
  const tr=useText();
  useEffect(()=>{if(open)pressed.current=false},[open]);
  return <GlassDialog alert={alert} open={open} onOpenChange={(v:boolean)=>{if(!v&&!pressed.current)cancel()}}>
    <GlassDialogContent className="message-pane">
      <GlassDialogTitle>{title}</GlassDialogTitle>
      {description&&<GlassDialogDescription>{description}</GlassDialogDescription>}
      {children}
      <GlassDialogFooter>
        {actions.map(({label,run,danger,quiet,disabled})=><GlassDialogClose key={label} disabled={disabled}
          variant={danger?"destructive":quiet?"quiet":"solid"}
          onClick={()=>{pressed.current=true;run()}}>{tr(label)}</GlassDialogClose>)}
      </GlassDialogFooter>
    </GlassDialogContent>
  </GlassDialog>
}

export function Busy({progress,label="Loading full image"}:{progress?:number;label?:string}){
  const known=progress!=null && Number.isFinite(progress);
  return <div className="spinner" role="progressbar" aria-valuenow={known?progress:undefined} aria-label={t(label)}>
    <LoaderCircle size={known?58:44} strokeWidth={1.2} />
    {known&&<span>{Math.min(100,Math.max(0,Math.floor(progress)))}%</span>}
  </div>
}
export function Empty({text,children}:{text:string;children?:ReactNode}){
  return <section role="status" className="empty"><p>{t(text)}</p>{children}</section>
}
export function Overlay({close,prev,next,label,children}:{
  close:()=>void;prev?:()=>void;next?:()=>void;label:string;children:ReactNode
}){
  const pane=useRef<HTMLDivElement>(null);
  const pending=useRef(false);
  const tr=useText();
  const prefs=useHost("prefs");
  const reduced=useHost("theme").reduced;
  const instant=prefs.photo_motion==="off"||(prefs.photo_motion!=="full"&&reduced);
  function finish(){
    if(pending.current)return;
    pending.current=true;
    if(instant){close();return}
    pane.current?.classList.add("leaving");
    window.setTimeout(close,170);
  }
  useEffect(()=>{
    const previous=document.activeElement;
    const app=document.querySelector<HTMLElement>(".app");
    if(app)app.inert=true;
    pane.current?.querySelector<HTMLElement>("[data-action=close]")?.focus({preventScroll:true});
    return ()=>{
      if(app)app.inert=false;
      if(previous instanceof HTMLElement && previous.isConnected)previous.focus({preventScroll:true});
    }
  },[]);
  return createPortal(<div ref={pane} role="dialog" aria-modal="true" aria-label={label}
    className={"overlay dark "+(instant?"instant":"")} tabIndex={-1}
    onKeyDown={e=>{
      if(e.defaultPrevented || !(e.target instanceof Node) || !pane.current?.contains(e.target))return;
      if(e.key==="Escape") {e.stopPropagation();finish()}
      if(e.key==="ArrowLeft" && !e.altKey && !(e.target as HTMLElement).closest("[role=toolbar]"))prev?.();
      if(e.key==="ArrowRight" && !e.altKey && !(e.target as HTMLElement).closest("[role=toolbar]"))next?.();
    }} onClick={e=>{if(e.target===e.currentTarget)finish()}}>
    {children}
    <div className="close-preview"><IconButton name="close" icon={X} label={tr("Close")} onClick={finish}/></div>
    {prev&&<div className="prev-preview"><IconButton icon={ChevronLeft} label="Previous" onClick={prev}/></div>}
    {next&&<div className="next-preview"><IconButton icon={ChevronRight} label="Next" onClick={next}/></div>}
  </div>,document.body)
}
