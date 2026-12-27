import { expect, open, test } from "nsh/test";

const photo = { date:"2026-12-12", headline:"Bing landscape", description:"", thumbnail:"", preview:"" };
const topics = [
  {key:"tag:nature", title:"Nature", children:[{key:"tag:forest",title:"Forest",children:[]}]},
  {key:"tag:space", title:"Space", children:[]},
];
const items = (prefix:string) => Array.from({length:48},(_,i) => ({
  slug:prefix+"-"+i, title:prefix+" "+i, cover:"", badge:"4K", localKey:"",
}));
const id = "motion:217:4k:home-0";
function fixture(missing: "preview" | "desktop" | "unsupported" | "" = "") {
  let installs=0, installed=false, block=false;
  const opens:string[]=[], closed:number[]=[], downloads:string[]=[], applied:string[]=[], lists:string[]=[];
  let history="[]", favorite=false, paused=false, active="", fail=false, down=false;
  const modules = { "wallpaper-native": {
    "Library.source":missing ? "GitHub" : "", "Library.refresh":"[]", "Library.catalog":JSON.stringify([photo]), "Library.favorites":"[]",
    "Library.downloadHistory":()=>history, "Library.saveDownloadHistory":(value:string) => {history=value;},
    "Library.beginDownload":null,"Library.finishDownload":null,"Library.progress":"[]",
    "Library.monitors":"[]","Library.logError":null,
    "Motion.state":()=>JSON.stringify({available:true,individual:true,key:active,title:"Moon",paused,
      system:missing!=="preview",installable:true,installed,packageBytes:14362671}),
    "Motion.installPlayer":()=>{installs++;if(block) throw new Error("motion.runtimeDigest"); installed=true;},
    "Motion.installProgress":()=>80,
    "Motion.restore":null,"Motion.tags":["night","rain","forest","torii","stars"],
    "Motion.list":(scope:string,query:string,page:number)=>{
      lists.push([scope,query,page].join("/"));
      if (fail) throw new Error("motion.network");
      const prefix = query || scope.replace("tag:","");
      const rows = scope==="saved" && !favorite ? [] : items(prefix);
      return JSON.stringify({items:rows,more:false,groups:topics,total:rows.length,stale:false});
    },
    "Motion.detail":(slug:string)=>JSON.stringify({
      clip:{id:217,card:{slug,title:slug}, tracks:[
        {format:"4k",width:3840,height:2160,size:"22 MB"},
        {format:"hd",width:1920,height:1080,size:"4 MB"},
      ],topics:["Nature"]},saved:favorite,
    }),
    "Motion.poster":()=>"", "Motion.cancelPoster":(n:number)=>closed.push(n),
    "Motion.preview":(_ticket:number,name:string)=>{ opens.push(name); if ((missing==="preview"&&!installed)||missing==="unsupported") throw new Error("motion.media"); return ""; },
    "Motion.focus":(n:number)=>{ if (!n) closed.push(0); },
    "Motion.favorite":()=>{ favorite=!favorite; return favorite; },
    "Motion.download":(key:string)=>{
      downloads.push(key);
      if (down) throw new Error("queue:paused");
      return JSON.stringify({path:"fixture/video.mp4",reused:downloads.length>1});
    },
    "Motion.apply":(key:string)=>{applied.push(key);if(missing==="desktop"&&!installed)throw new Error("motion.decode");active=key;},
    "Motion.pause":(state:boolean)=>{paused=state;},
    "Motion.stop":()=>{active="";},
  }};
  return {modules,opens,closed,downloads,applied,lists,history:()=>history,favorite:()=>favorite,
    installs:()=>installs, block:(on:boolean)=>{block=on;}, pause:()=>paused, network:(value:boolean)=>{fail=value;}, interrupt:(value:boolean)=>{down=value;}};
}

test("MotionBGS enters from Home, uses website category then subcategory and searches the desktop catalogue",async()=>{
  const f=fixture();
  const app=await open("./App.tsx",{width:1200,height:755,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  expect(f.lists).toEqual([]);
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  expect(f.opens).toEqual([]);
  await app.press("motion-category");
  await app.press("label:Nature");
  await app.waitFor("motion-card-nature-0");
  await app.press("motion-topic");
  await app.press("label:Forest");
  await app.waitFor("motion-card-forest-0");
  await app.press("toolbar-search");
  await app.type("search-input","lake");
  await app.waitFor("motion-card-lake-0");
  expect(app.texts("search-count")).toContain("48");
  await app.press("search-clear");
  await app.waitFor("motion-card-forest-0");
  await app.press("nav-back");
  await app.waitFor("latest-photo");
  await app.press("nav-forward");
  await app.waitFor("motion-card-forest-0");
  expect(f.opens.length).toBe(0);
});

test("MotionBGS loads only the selected preview, saves exact quality and combines downloads with static tasks",async()=>{
  const f=fixture();
  const app=await open("./App.tsx",{width:1000,height:660,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-close");
  await app.waitUntil(()=>f.opens.length===1);
  expect(f.downloads).toEqual([]);
  await app.press("motion-next");
  await app.waitUntil(()=>f.opens.length===2);
  await app.press("motion-prev");
  await app.waitUntil(()=>f.opens.length===3);
  expect(f.opens).toEqual(["home-0","home-1","home-0"]);
  await app.press("motion-favorite");
  await app.waitUntil(()=>f.favorite());
  await app.press("motion-quality");
  await app.press("label:1920×1080 · 4 MiB");
  await app.press("motion-download");
  await app.waitUntil(()=>f.downloads.length===1);
  expect(f.downloads[0]).toBe("motion:217:hd:home-0");
  await app.press("motion-quality");
  await app.press("label:3840×2160 · 22 MiB");
  await app.press("motion-apply");
  await app.waitUntil(()=>f.applied.length===1);
  expect(f.applied[0]).toBe(id);
  await app.keyboard.press("escape");
  await app.waitFor("motion-close",{state:"gone"});
  expect(f.closed.includes(0)).toBe(true);
  await app.waitFor("motion-desktop-toggle");
  await app.press("motion-desktop-toggle");
  await app.waitUntil(()=>f.pause());
  await app.press("motion-desktop-stop");
  await app.waitFor("motion-desktop-stop",{state:"gone"});
  await app.press("nav-downloads");
  await app.waitFor("id:details-"+id);
  await app.waitFor("id:details-motion:217:hd:home-0");
  await app.waitUntil(()=>f.history().includes(id));
  expect(JSON.parse(f.history()).length).toBe(2);
});

test("MotionBGS restores paused work by exact key after navigation or restart",async()=>{
  const f=fixture();
  const app=await open("./App.tsx",{width:930,height:650,locale:"en-US",platform:"windows",modules:f.modules});
  f.interrupt(true);
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-download");
  await app.press("motion-download");
  await app.waitUntil(()=>f.downloads.length===1);
  await app.press("motion-close");
  await app.press("nav-downloads");
  await app.waitFor("id:retry-"+id);
  await app.waitUntil(()=>f.history().includes('"Pause"'));
  f.interrupt(false);
  const restored=await open("./App.tsx",{width:990,height:720,locale:"en-US",platform:"windows",modules:f.modules});
  await restored.waitFor("latest-photo");
  await restored.press("nav-downloads");
  await restored.waitFor("id:retry-"+id);
  expect(f.downloads.length).toBe(1);
  await restored.press("id:retry-"+id);
  await restored.waitFor("id:details-"+id);
  expect(f.downloads).toEqual([id,id]);
});

test("MotionBGS retry and compact gallery do not require a running decoder",async()=>{
  const f=fixture();
  f.network(true);
  const app=await open("./App.tsx",{width:960,height:632,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-retry");
  f.network(false);
  await app.press("motion-retry");
  await app.waitFor("motion-card-home-0");
  for (const [width,height] of [[640,430],[1100,530],[1740,900],[360,320]]) {
    await app.setViewport(width,height);
    await app.waitFor("motion-card-home-0");
    const bounds = app.layout("motion-card-home-0")!;
    expect(Math.abs(bounds.width/bounds.height-16/9)).toBeLessThan(0.07);
    for (const key of ["motion-topic-button","motion-saved","motion-local","motion-refresh"]) {
      const button = app.layout(key)!;
      expect(button.x>=0 && button.x+button.width<=width+1).toBe(true);
    }
  }
  await app.press("motion-saved");
  await app.waitFor("motion-empty");
  await app.press("motion-saved");
  await app.waitFor("motion-card-home-0");
});

test("A missing player needs one explicit click, retries the preview and skips unrelated downloads",async()=>{
  const f=fixture("preview");
  const app=await open("./App.tsx",{width:840,height:590,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-install");
  expect(f.installs()).toBe(0);
  await app.press("motion-install-cancel");
  await app.waitFor("motion-player-prompt",{state:"gone"});
  expect(f.installs()).toBe(0);
  await app.press("motion-retry-preview");
  await app.waitFor("motion-install");
  f.block(true);
  await app.press("motion-install");
  await app.waitUntil(()=>app.texts().includes("Component verification failed"));
  expect(f.opens.length).toBe(2);
  f.block(false);
  await app.press("motion-install");
  await app.waitFor("motion-player-prompt",{state:"gone"});
  await app.waitUntil(()=>f.opens.length===3);
  expect(f.installs()).toBe(2);
  expect(f.downloads).toEqual([]);
});

test("Installing on apply retries the committed desktop video once without a second transfer",async()=>{
  const f=fixture("desktop");
  const app=await open("./App.tsx",{width:960,height:620,locale:"zh-CN",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-apply");
  await app.press("motion-apply");
  await app.waitFor("motion-install");
  expect(f.installs()).toBe(0);
  expect(f.downloads).toEqual([id]);
  await app.press("motion-install");
  await app.waitFor("motion-player-prompt",{state:"gone"});
  await app.waitUntil(()=>f.applied.length===2);
  expect(f.installs()).toBe(1);
  expect(f.downloads).toEqual([id]);
  expect(f.applied).toEqual([id,id]);
});

test("An Explorer surface failure keeps the video and never asks to install a decoder",async()=>{
  const f=fixture("desktop");
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Motion.apply":()=>{throw new Error("MotionBGS: motion.media: motion.surface: 0x80070057");},
  }};
  const app=await open("./App.tsx",{width:960,height:620,locale:"en-US",platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-apply");
  await app.press("motion-apply");
  await app.waitUntil(()=>app.texts().join(" ").includes("The selected desktop is unavailable"));
  await app.waitFor("motion-player-prompt",{state:"gone"});
  expect(f.installs()).toBe(0);
  expect(f.downloads).toEqual([id]);
  await app.waitUntil(()=>f.history().includes("fixture/video.mp4"));
});

test("A tag outside the current category is searchable without going back to Home",async()=>{
  const f=fixture();
  const app=await open("./App.tsx",{width:1060,height:640,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-category");
  await app.press("label:Nature");
  await app.waitFor("motion-card-nature-0");
  await app.press("motion-topic");
  await app.waitFor("motion-topic-search");
  await app.type("motion-topic-search","torii");
  await app.waitFor("label:Torii");
  await app.press("label:Torii");
  await app.waitFor("motion-card-torii-0");
  expect(f.lists.filter(item => item==="home//1").length).toBe(1);
});

test("An unsupported video never asks to reinstall the same verified component",async()=>{
  const f=fixture("unsupported");
  const app=await open("./App.tsx",{width:860,height:600,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-install");
  await app.press("motion-install");
  await app.waitUntil(()=>f.opens.length===2);
  await app.waitFor("motion-preview-error");
  await app.waitFor("motion-player-prompt",{state:"gone"});
  await app.press("motion-retry-preview");
  await app.waitUntil(()=>f.opens.length===3);
  await app.waitFor("motion-preview-error");
  await app.waitFor("motion-install",{state:"gone"});
  expect(f.installs()).toBe(1);
  await app.press("motion-download");
  await app.waitUntil(()=>f.downloads.length===1);
});

test("The Chinese menu and search box use localized tags with stable site keys",async()=>{
  const f=fixture();
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Library.labels":JSON.stringify({locale:"zh-CN",labels:{}}),
  }};
  const app=await open("./App.tsx",{width:1020,height:660,locale:"zh-CN",platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-category");
  await app.press("label:自然");
  await app.waitFor("motion-card-nature-0");
  await app.press("motion-topic");
  await app.waitFor("motion-topic-search");
  await app.type("motion-topic-search","Forest");
  await app.press("label:森林");
  await app.waitFor("motion-card-forest-0");
  await app.press("toolbar-search");
  await app.type("search-input","夜景");
  await app.waitFor("motion-card-night-0");
  expect(f.lists.some(key => key.endsWith("/night/1"))).toBe(true);
  expect(f.opens).toEqual([]);
});

test("A disconnected drive can be forgotten without downloading or starting a player",async()=>{
  const f=fixture();
  let pending=true, probes=0;
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Motion.restore":()=>{if(pending) throw new Error("motion.missing");return false;},
    "Motion.state":()=>{probes++;return JSON.stringify({available:true,individual:false,restorePending:pending});},
    "Motion.stop":()=>{pending=false;},
  }};
  const app=await open("./App.tsx",{width:1000,height:620,locale:"en-US",platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-desktop-stop");
  await app.press("motion-desktop-stop");
  await app.waitUntil(()=>!pending);
  await app.waitFor("motion-desktop-stop",{state:"gone"});
  expect(f.installs()).toBe(0);
  expect(f.downloads).toEqual([]);
  probes=0;
  const next=await open("./App.tsx",{width:1000,height:620,locale:"en-US",platform:"windows",modules});
  await next.waitFor("latest-photo");
  await next.wait(150);
  expect(probes).toBe(0);
});
