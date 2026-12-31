import { expect, open, test } from "nsh/test";
import { appendList } from "./src/appendList";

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
    "Motion.inventory":()=>JSON.stringify({local:downloads.length,saved:favorite ? 1 : 0,directory:10001}),
    "Motion.directorySize":10005,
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
    "Motion.reveal":null, "Motion.poster":()=>"", "Motion.cancelPoster":(n:number)=>closed.push(n),
    "Motion.preview":(_ticket:number,name:string)=>{ opens.push(name); if ((missing==="preview"&&!installed)||missing==="unsupported") throw new Error("motion.media"); return ""; },
    "Motion.previewProgress":[],
    "Motion.focus":(n:number)=>{ if (!n) closed.push(0); },
    "Motion.favorite":(_name:string,_local:string,value:boolean)=>{ favorite=value; return favorite; },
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

test("append-only motion snapshots deduplicate each new page and isolate search and refresh", async () => {
  let keys = 0;
  const start = appendList((id: number) => { keys++; return String(id); });
  const old = start.append([0, 1, 2]);
  let current = old;
  for (let first=3; first<10000; first+=50) {
    current = current.append(Array.from({length:51},(_,i)=>first+i-1));
  }
  expect(keys).toBe(3 + 200*51);
  expect(old.length).toBe(3);
  expect(old.indexOf("77")).toBe(-1);
  expect(current.indexOf("77")).toBe(77);
  expect(current.at(77)).toBe(77);
  expect(current.spliceFrom!(old)).toEqual([3,0,10000]);
  expect(current.append([1,2])===current).toBe(true);
  const unrelated = old.append([20000]);
  expect(unrelated.at(3)).toBe(20000);
  expect(unrelated.spliceFrom!(old)).toBe(undefined);
  expect(current.spliceFrom!(unrelated)).toBe(undefined);
  expect(current.spliceFrom!([1,2,3])).toBe(undefined);
});

test("Live covers follow the viewport instead of fetching every mounted cell", async()=>{
  const f=fixture(), requests:string[]=[];
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Motion.poster":(_id:number, name:string)=>{requests.push(name);return "";}
  }};
  const app=await open("./App.tsx",{width:960,height:700,platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitUntil(()=>requests.includes("home-0"));
  await app.wait(180);
  expect(requests.includes("home-8")).toBe(true);
  // Three columns at this size. Give the first two rows the first batch.
  expect(requests.slice(0,6).sort()).toEqual(items("home").slice(0,6).map(v=>v.slug));
  expect(requests.length<=24).toBe(true);
  expect(requests.includes("home-47")).toBe(false);
  await app.scroll("motion-grid",12000);
  await app.waitUntil(()=>requests.includes("home-47"));
  requests.length=0;
  await app.press("motion-back-top");
  await app.waitUntil(()=>requests.includes("home-0"));
  expect(requests.includes("home-47")).toBe(false);
});

test("the second live page overlaps the first without duplicating or moving its last card", async()=>{
  const f=fixture();
  f.modules["wallpaper-native"]["Motion.list"]=(key:string,_term:string,page:number)=>{
    f.lists.push(key+":"+page);
    const rows=page===1?items("home"):[items("home")[47],...items("more")];
    return JSON.stringify({items:rows,more:page===1,groups:topics,total:96,stale:false});
  };
  const app=await open("./App.tsx",{width:960,height:700,platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.scroll("motion-grid",12000);
  await app.waitUntil(()=>f.lists.includes("home:2"));
  await app.waitFor("motion-card-more-0");
  await app.press("motion-card-more-0");
  await app.waitUntil(()=>f.opens.includes("more-0"));
  await app.press("motion-prev");
  await app.waitUntil(()=>f.opens.includes("home-47"));
  expect(f.lists.filter(key=>key==="home:2").length).toBe(1);
});

test("MotionBGS enters from Home, uses website category then subcategory and searches the desktop catalogue",async()=>{
  const f=fixture();
  const app=await open("./App.tsx",{width:1200,height:755,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  expect(f.lists).toEqual([]);
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  expect(f.opens).toEqual([]);
  expect(app.layout("motion-source")).toBe(null);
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
  await app.waitFor("preview-notice");
  await app.waitFor("applied");
  expect(!!app.layout("window-notice")).toBe(false);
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
  await app.press("tasks-Images");
  await app.waitFor("id:details-"+id,{state:"gone"});
  await app.press("tasks-Videos");
  await app.waitFor("id:folder-"+id);
  await app.press("id:folder-"+id);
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
  await restored.press("tasks-Videos");
  await restored.waitFor("resume-videos");
  expect(restored.layout("start-batch")).toBe(null);
  await restored.press("resume-videos");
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
  await app.press("nav-back");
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
  const f=fixture();
  let attempts=0;
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Motion.apply":(key:string)=>{
      if (++attempts===1) throw new Error("MotionBGS: motion.media: motion.surface: 0x80070057");
      return f.modules["wallpaper-native"]["Motion.apply"](key);
    },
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
  await app.waitFor("preview-notice");
  await app.waitFor("retry-status");
  expect(app.texts().filter(t=>t.includes("The selected desktop is unavailable")).length).toBe(1);
  expect(!!app.layout("window-notice")).toBe(false);
  const retry=app.layout("retry-status")!, close=app.layout("motion-close")!;
  expect(retry.x + retry.width <= close.x).toBe(true);
  await app.press("retry-status");
  await app.waitFor("applied");
  await app.waitFor("retry-status",{state:"gone"});
  expect(f.applied).toEqual([id]);
  expect(f.downloads).toEqual([id]);
  expect(attempts).toBe(2);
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

test("Import via file drop shares the local and favorite shelves, never queues a transfer and works offline",async()=>{
  const f=fixture();
  const key="video:"+"b".repeat(64);
  const card={slug:key,localKey:key,title:"山谷 · Dawn",badge:"4K",cover:""};
  let exists=false, present=false;
  const shown:string[]=[], imported:string[]=[];
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Library.source":"GitHub","Library.localFiles":JSON.stringify({folder:"C:/Movies",names:[]}),"Library.favorites":JSON.stringify([photo.date]),
    "Motion.importVideo":(path:string)=>{imported.push(path);exists=true;present=true;return JSON.stringify(card);},
    "Motion.inventory":()=>JSON.stringify({local:present?1:0,saved:f.favorite()?1:0,directory:10001}),
    "Motion.list":(scope:string)=>{
      const entries=(scope==="saved"?f.favorite():scope==="local"&&present)?[card]:[];
      return JSON.stringify({items:entries,more:false,groups:[],total:entries.length,stale:false});
    },
    "Motion.reveal":(file:string)=>{shown.push(file);},
    "Motion.detail":(name:string,local:string)=>{
      if (!exists || name!==key || local!==key) throw Error("motion.missingLocal");
      return JSON.stringify({clip:{id:0,card,tracks:[{format:"original",width:3840,height:2160,size:"8 MB"}],topics:[]},saved:f.favorite()});
    },
    "Motion.preview":()=>{if(!exists)throw Error("motion.missingLocal");return "";},
  }};
  const app=await open("./App.tsx",{width:1180,height:720,locale:"en-US",platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.waitFor("collection-motion-count");
  expect(app.texts("collection-motion-count")).toContain("10001");
  await app.press("nav-local");
  await app.waitFor("import-video");
  const path="file:///C:/Movies/My%20Movie.mp4";
  await app.dropFiles("media-pane",[path]);
  await app.waitFor("motion-folder");
  expect(imported).toEqual([path]);
  expect(app.layout("motion-source")).toBe(null);
  expect(app.layout("motion-download")).toBe(null);
  expect(f.applied).toEqual([]);
  await app.press("motion-folder");
  await app.waitUntil(()=>shown.length===1);
  expect(shown).toEqual([key]);
  await app.press("motion-favorite");
  await app.waitUntil(()=>f.favorite());
  await app.press("motion-apply");
  await app.waitUntil(()=>f.applied.length===1);
  expect(f.applied).toEqual([key]);
  await app.press("motion-close");
  await app.waitFor("id:motion-card-"+key);
  await app.waitUntil(()=>app.texts("nav-local-count").includes("1"));
  await app.waitUntil(()=>app.texts("nav-favorites-count").includes("2"));
  await app.press("library-images");
  await app.waitFor("motion-gallery",{state:"gone"});
  await app.press("library-videos");
  await app.waitFor("id:motion-card-"+key);
  exists=false;present=false;
  await app.press("nav-favorites");
  await app.waitFor("id:motion-card-"+key);
  await app.press("id:motion-card-"+key);
  await app.waitFor("motion-preview-error");
  await app.press("motion-favorite");
  await app.waitUntil(()=>!f.favorite());
  await app.press("motion-close");
  await app.waitFor("motion-empty");
  await app.press("library-images");
  await app.waitFor("motion-gallery",{state:"gone"});
  expect(f.downloads).toEqual([]);
  expect(f.installs()).toBe(0);
  expect(JSON.parse(f.history())).toEqual([]);
});

test("Live navigation shows an offline inventory, refreshes the full count and keeps the glass top button in view",async()=>{
  const f=fixture();
  const app=await open("./App.tsx",{width:1200,height:760,locale:"en-US",platform:"windows",modules:f.modules});
  await app.waitFor("latest-photo");
  await app.waitFor("collection-motion-count");
  expect(app.texts("collection-motion-count")).toContain("10001");
  await app.press("collection-motion");
  await app.waitFor("motion-grid");
  await app.waitUntil(()=>app.texts("collection-motion-count").includes("10005"));
  for(const [w,h] of [[1200,760],[640,430],[420,320]]) {
    await app.setViewport(w,h);
    await app.scroll("motion-grid",930);
    await app.waitFor("motion-back-top");
    const bounds=app.layout("motion-back-top")!;
    expect(bounds.width>=30&&bounds.x>=0&&bounds.x+bounds.width<=w+1).toBe(true);
    expect(bounds.y>=0&&bounds.y+bounds.height<=h+1).toBe(true);
    await app.press("motion-back-top");
    await app.waitFor("motion-back-top",{state:"gone"});
    await app.waitFor("motion-card-home-0");
  }
});

test("A completed video has separate task and file actions and deleting HD keeps 4K",async()=>{
  const f=fixture();
  const reviews:string[][]=[], removed:(string|boolean)[][]=[];
  const hd="motion:217:hd:home-0";
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Motion.reviewRemoval":(key:string,expected:string)=>{
      reviews.push([key,expected]);
      return JSON.stringify({name:"Moon HD.mp4",token:"receipt",managed:true,playing:false});
    },
    "Motion.removeVideo":(key:string,token:string,stop:boolean)=>{removed.push([key,token,stop]);},
  }};
  const app=await open("./App.tsx",{width:960,height:620,locale:"en-US",platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-download");
  await app.press("motion-download");
  await app.waitFor("motion-delete");
  await app.press("motion-quality");
  await app.press("label:1920×1080 · 4 MiB");
  await app.waitFor("motion-download");
  expect(app.layout("motion-delete")).toBe(null);
  await app.press("motion-download");
  await app.waitFor("motion-delete");
  await app.press("motion-close");
  await app.press("nav-downloads");
  await app.waitFor("id:delete-video-file-"+hd);
  await app.press("id:delete-video-file-"+hd);
  await app.waitFor("cancel-video-delete");
  await app.press("cancel-video-delete");
  await app.waitFor("confirm-video-delete",{state:"gone"});
  expect(removed).toEqual([]);
  expect(reviews).toEqual([[hd,"fixture/video.mp4"]]);
  await app.press("id:delete-video-file-"+hd);
  await app.waitFor("confirm-video-delete");
  await app.press("confirm-video-delete");
  await app.waitFor("id:delete-video-file-"+hd,{state:"gone"});
  expect(removed).toEqual([[hd,"receipt",false]]);
  await app.waitFor("id:folder-"+id);
  await app.waitUntil(()=>f.history().includes(id) && !f.history().includes(hd));
  await app.press("id:remove-"+id);
  await app.waitUntil(()=>JSON.parse(f.history()).length===0);
  expect(removed.length).toBe(1);
});

test("Local card and preview share one safe dialog, guard the active video and show stale-file errors",async()=>{
  const f=fixture();
  const card={slug:"home-0",localKey:id,title:"Moon",badge:"3840×2160",cover:""};
  let present=true, changed=true, attempts=0;
  const removed:(string|boolean)[][]=[];
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Library.source":"GitHub","Library.localFiles":JSON.stringify({folder:"C:/Movies",names:[]}),
    "Motion.inventory":()=>JSON.stringify({local:present?1:0,keys:present?[id]:[],saved:0}),
    "Motion.list":()=>JSON.stringify({items:present?[card]:[],more:false,groups:[],total:present?1:0,stale:false}),
    "Motion.reviewRemoval":()=>JSON.stringify({name:"Moon 4K.mp4",token:"file-1",managed:true,playing:true}),
    "Motion.removeVideo":(key:string,token:string,stop:boolean)=>{
      attempts++;
      if (changed) throw new Error("motion.changed");
      removed.push([key,token,stop]);present=false;
    },
  }};
  const app=await open("./App.tsx",{width:880,height:580,locale:"en-US",platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.press("nav-local");
  await app.waitFor("library-videos");
  await app.press("library-videos");
  await app.waitFor("id:delete-video-"+id);
  await app.press("id:delete-video-"+id);
  await app.waitFor("confirm-video-delete");
  expect(app.layout("motion-close")).toBe(null);
  expect(app.texts("confirm-video-delete")).toContain("Stop and delete");
  await app.keyboard.press("escape");
  await app.waitFor("cancel-video-delete",{state:"gone"});
  expect(attempts).toBe(0);
  await app.press("id:motion-card-"+id);
  await app.waitFor("motion-delete");
  await app.press("motion-delete");
  await app.waitFor("confirm-video-delete");
  await app.press("confirm-video-delete");
  await app.waitFor("cancel-video-delete",{state:"gone"});
  expect(removed).toEqual([]);
  expect(attempts).toBe(1);
  await app.waitFor("motion-delete");
  changed=false;
  await app.press("motion-delete");
  await app.waitFor("confirm-video-delete");
  await app.press("confirm-video-delete");
  await app.waitFor("motion-close",{state:"gone"});
  await app.waitFor("id:motion-card-"+id,{state:"gone"});
  expect(removed).toEqual([[id,"file-1",true]]);
  expect(f.downloads).toEqual([]);
});

test("a late static download must not replace a newer live desktop", async () => {
  const f = fixture();
  const applied: string[] = [];
  const completed: string[] = [];
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  let started = false;
  const modules = {"wallpaper-native":{
    ...f.modules["wallpaper-native"],
    "Library.canApplyWallpaper":true,
    "Library.download":async (date:string, apply:boolean) => {
      started = true;
      await blocked;
      if (apply) applied.push(date);
      return JSON.stringify({ path:"fixture/bing.jpg", name:"bing.jpg", folder:"fixture", reused:false });
    },
    "Library.applyLocal":(name:string) => { applied.push(name); },
    "Library.applyLocalToMonitor":(name:string) => { applied.push(name); },
    "Library.finishDownload":(key:string) => { completed.push(key); },
  }};
  const app = await open("./App.tsx",{width:1100,height:740,platform:"windows",locale:"en-US",modules});
  await app.waitFor("latest-photo");
  await app.press("hero-apply-" + photo.date);
  await app.waitUntil(() => started);
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-apply");
  await app.press("motion-apply");
  await app.waitUntil(() => completed.includes(id));
  finish();
  await app.waitUntil(() => completed.includes(photo.date));
  expect(f.applied).toEqual([id]);
  expect(applied).toEqual([]);
  await app.waitUntil(() => JSON.parse(f.history()).length === 2 &&
    JSON.parse(f.history()).every((row:{path?:string}) => !!row.path));
});

for (const stop of [false,true]) {
  test("a late video download respects the newer " + (stop ? "stop command" : "desktop selection"), async () => {
    const f = fixture();
    const second = "motion:217:4k:home-1";
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => {finish = resolve;});
    const native = f.modules["wallpaper-native"];
    const completed: string[] = [];
    const modules = {"wallpaper-native":{
      ...native,
      "Motion.download":async (key: string) => {
        const result = native["Motion.download"](key);
        if (key === id) await blocked;
        return result;
      },
      "Library.finishDownload":(key: string) => { completed.push(key); },
    }};
    const app = await open("./App.tsx",{width:1100,height:740,platform:"windows",locale:"en-US",modules});
    await app.waitFor("latest-photo");
    await app.press("collection-motion");
    await app.waitFor("motion-card-home-0");
    await app.press("motion-card-home-0");
    await app.waitFor("motion-apply");
    await app.press("motion-apply");
    await app.waitUntil(() => f.downloads.length === 1);
    await app.press("motion-next");
    await app.waitUntil(() => f.opens.includes("home-1"));
    await app.waitFor("motion-apply");
    await app.press("motion-apply");
    await app.waitUntil(() => completed.includes(second));
    await app.press("motion-close");
    await app.waitFor("motion-desktop-stop");
    if (stop) {
      await app.press("motion-desktop-stop");
      await app.waitFor("motion-desktop-stop",{state:"gone"});
    }
    finish();
    await app.waitUntil(() => completed.includes(id));
    expect(f.downloads).toEqual([id,second]);
    expect(f.applied).toEqual([second]);
    expect(!!app.layout("motion-desktop-stop")).toBe(!stop);
    await app.waitUntil(() => JSON.parse(f.history()).length === 2 &&
      JSON.parse(f.history()).every((row:{path?:string}) => !!row.path));
  });
}

for (const command of ["stop","pause"]) {
  test("a user " + command + " cancels a still pending replacement", async () => {
    const f=fixture();
    const original = "motion:217:4k:home-0", second = "motion:217:4k:home-1";
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => {finish=resolve;});
    const native = f.modules["wallpaper-native"];
    const completed:string[]=[];
    const modules = {"wallpaper-native":{
      ...native,
      "Motion.download":async (key:string) => {
        const result = native["Motion.download"](key);
        if (key === second) await blocked;
        return result;
      },
      "Library.finishDownload":(key:string) => {completed.push(key);},
    }};
    const app=await open("./App.tsx",{width:1100,height:740,platform:"windows",locale:"en-US",modules});
    await app.waitFor("latest-photo");
    await app.press("collection-motion");
    await app.waitFor("motion-card-home-0");
    await app.press("motion-card-home-0");
    await app.waitFor("motion-apply");
    await app.press("motion-apply");
    await app.waitUntil(()=>completed.includes(original));
    await app.press("motion-next");
    await app.waitUntil(()=>f.opens.includes("home-1"));
    await app.waitFor("motion-apply");
    await app.press("motion-apply");
    await app.waitUntil(()=>f.downloads.includes(second));
    await app.press("motion-close");
    await app.waitFor("motion-desktop-stop");
    if (command === "stop") {
      await app.press("motion-desktop-stop");
      await app.waitFor("motion-desktop-stop",{state:"gone"});
    } else {
      await app.press("motion-desktop-toggle");
      await app.waitUntil(()=>f.pause());
    }
    finish();
    await app.waitUntil(()=>completed.includes(second));
    expect(f.applied).toEqual([original]);
    expect(f.downloads).toEqual([original,second]);
    expect(!!app.layout("motion-desktop-stop")).toBe(command !== "stop");
    await app.waitUntil(()=>JSON.parse(f.history()).length===2 &&
      JSON.parse(f.history()).every((row:{path?:string})=>!!row.path));
  });
}

test("a second click cannot requeue the committed video while the player is opening",async()=>{
  const f = fixture();
  let started = false;
  let release!: () => void;
  const opening = new Promise<void>(resolve=>{release=resolve;});
  const modules = {"wallpaper-native":{...f.modules["wallpaper-native"],
    "Motion.apply":()=>{ started = true; return opening; },
  }};
  const app = await open("./App.tsx",{width:1024,height:700,locale:"en-US",platform:"windows",modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-apply");
  await app.press("motion-apply");
  await app.waitUntil(()=>started);
  await app.waitFor("motion-delete");
  expect(!!app.layout("motion-download")).toBe(false);
  expect(app.accessibility("motion-delete")?.disabled).toBe(true);
  release();
  await app.waitUntil(()=>app.accessibility("motion-delete")?.disabled === false);
  expect(f.downloads).toEqual([id]);
});

test("Video pending bytes drive the centered photo loading ring until close",async()=>{
  const f=fixture();
  let resolve!:(value:string)=>void;
  const preview=new Promise<string>(done=>{resolve=done;});
  const modules={"wallpaper-native":{...f.modules["wallpaper-native"],
    "Motion.preview":()=>preview,
    // A value stands in for a synchronous export. Function mocks are promises.
    "Motion.previewProgress":[2500,4000],
  }};
  const app=await open("./App.tsx",{width:1024,height:700,locale:"en-US",platform:"windows",clock:{},modules});
  await app.waitFor("latest-photo");
  await app.press("collection-motion");
  await app.waitFor("motion-card-home-0");
  await app.press("motion-card-home-0");
  await app.waitFor("motion-loading-value");
  expect(app.texts("motion-loading-value")).toContain("0%");
  await app.clock!.runFor(300);
  await app.waitUntil(()=>app.texts("motion-loading-value").includes("62%"));
  expect(app.texts("motion-loading-value")).toContain("62%");
  const ring=app.layout("motion-loading")!, number=app.layout("motion-loading-value")!;
  expect(ring.width).toBe(54);
  expect(ring.height).toBe(54);
  expect(Math.abs(number.x+number.width/2-ring.x-ring.width/2)).toBeLessThan(1.1);
  expect(Math.abs(number.y+number.height/2-ring.y-ring.height/2)).toBeLessThan(1.1);
  await app.press("motion-close");
  await app.waitFor("motion-loading",{state:"gone"});
  resolve("");
  await app.clock!.runFor(500);
  expect(app.layout("motion-loading-value")).toBe(null);
});
