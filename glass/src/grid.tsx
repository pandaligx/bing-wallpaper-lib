import { useCallback, useLayoutEffect, useRef, useState, type Key, type ReactNode } from "react";
import { ArrowUp } from "lucide-react";
import { installWheel } from "./wheel";
import { IconButton } from "./widgets";
import { save, snapshot, useHost } from "./client";

const gap=10;
export function geometry(width:number, font:number, listHeight?:number) {
  const count=listHeight?1:Math.max(1,Math.floor((width+gap)/(Math.max(206,font*18)+gap)));
  const column=(width-(count-1)*gap)/count;
  const height=listHeight??Math.round(column*9/16);
  return {count,column,height,stride:height+gap};
}
export function Grid<T>({items,id,render,track,header,footer,empty,listHeight,more,focusIndex}:{
  items:readonly T[];id:string;render:(item:T,i:number)=>ReactNode;track:(item:T)=>Key;
  header?:ReactNode;footer?:ReactNode;empty?:ReactNode;listHeight?:number;more?:()=>void;focusIndex?:number
}){
  const prefs=useHost("prefs");
  const font=prefs.ui_font_size||12;
  const scroll=useRef<HTMLDivElement>(null);
  const canvas=useRef<HTMLDivElement>(null);
  const [slice,setSlice]=useState({width:0,first:0,end:0,show:false});
  const {count,column,height,stride}=geometry(slice.width,font,listHeight);
  const moreRef=useRef(more);
  moreRef.current=more;
  const heightTotal=Math.ceil(items.length/count)*stride;
  const restore=useRef<string>("");
  const restoreAt=useRef<number|undefined>(undefined);
  const handle=useCallback((n:number)=>{
    const el=scroll.current,c=canvas.current;
    if(!el||!c||n<0||n>=items.length)return;
    const y=c.offsetTop+Math.floor(n/count)*stride;
    if(y<el.scrollTop || y+height>el.scrollTop+el.clientHeight)
      el.scrollTop=Math.max(0,y-(el.clientHeight-height)/2);
  },[count,height,stride,items.length]);
  useLayoutEffect(()=>installWheel(scroll.current!,prefs.smooth_wheel!==false,font),
    [id,font,prefs.smooth_wheel]);
  useLayoutEffect(()=>{
    const el=scroll.current!, c=canvas.current!;
    let raf=0;
    const calculate=()=>{
      raf=0;
      const width=c.clientWidth;
      if(!width||!el.clientHeight)return;
      const next=geometry(width,font,listHeight);
      if(restore.current!==id){
        restore.current=id;
        restoreAt.current=snapshot.scroll[id]||0;
      }else if(width!==slice.width && slice.width && el.scrollTop>c.offsetTop && restoreAt.current===undefined) {
        const index=Math.floor((el.scrollTop-c.offsetTop)/stride)*count;
        restoreAt.current=c.offsetTop+Math.floor(index/next.count)*next.stride;
      }
      const pending=restoreAt.current;
      if(pending!==undefined && width===slice.width && (items.length || !pending)){
        el.scrollTop=pending;
        restoreAt.current=undefined;
      }
      const top=el.scrollTop, relative=top-c.offsetTop;
      const first=Math.max(0,Math.floor(relative/next.stride)-2)*next.count;
      const end=Math.min(items.length,Math.max(0,Math.ceil((relative+el.clientHeight)/next.stride)+2)*next.count);
      const show=top>Math.min(140,el.clientHeight/3);
      setSlice(s=>s.width===width&&s.first===first&&s.end===end&&s.show===show?s:{width,first,end,show});
      if(restoreAt.current===undefined){
        snapshot.scroll[id]=top;
        save({});
        if(items.length && end>=items.length && el.scrollHeight-top-el.clientHeight<480)moreRef.current?.();
      }
    };
    const update=()=>{if(!raf)raf=requestAnimationFrame(calculate)};
    const ro=new ResizeObserver(update);
    ro.observe(el);ro.observe(c);
    if(c.previousElementSibling)ro.observe(c.previousElementSibling);
    el.addEventListener("scroll",update,{passive:true});
    calculate();
    return ()=>{
      cancelAnimationFrame(raf);ro.disconnect();
      el.removeEventListener("scroll",update);
    };
  },[id,font,listHeight,items.length,slice.width,stride,count]);
  useLayoutEffect(()=>{
    if(focusIndex!==undefined&&slice.width)handle(focusIndex);
  },[handle,focusIndex,slice.width]);
  return <div className="grid-frame">
    <div ref={scroll} className="scroller tile-scroll" data-scroller={id} tabIndex={-1}>
      {header}
      <div ref={canvas} role="list" style={{height:heightTotal}} className="tile-canvas" onKeyDown={e=>{
        const cell=(e.target as Element).closest<HTMLElement>("[data-index]");
        if(!cell || e.target!==cell.querySelector("button"))return;
        const i=Number(cell.dataset.index);
        const delta=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-count,ArrowDown:count} as Record<string,number>)[e.key];
        if(!delta||e.altKey||e.ctrlKey)return;
        const target=i+delta;
        e.preventDefault();handle(target);
        const focus=()=>canvas.current?.querySelector<HTMLElement>('div[data-index="'+target+'"] button')?.focus({preventScroll:true});
        requestAnimationFrame(()=>requestAnimationFrame(focus));
      }}>
        {slice.width>0 && items.slice(slice.first,slice.end).map((item,j)=>{
          const i=j+slice.first;
          return <div key={track(item)} role="listitem" data-index={i} aria-setsize={items.length} aria-posinset={i+1}
            style={{position:"absolute",top:Math.floor(i/count)*stride,left:(i%count)*(column+gap),height,width:column}}>
            {render(item,i)}
          </div>
        })}
      </div>
      {!items.length&&empty}
      {footer}
    </div>
    <div className="back-top" inert={!slice.show}>
      <IconButton name="top" material="tinted" icon={ArrowUp} label="Back to top" onClick={()=>{
        scroll.current?.scrollTo({top:0,behavior:"instant"});
      }}/>
    </div>
  </div>
}
