// In-memory NSH boundary. No HTTP requests leave the browser, even if an
// external media URL accidentally enters the fixture. All data is synthetic.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

export const profile = {
  app:{version:"0.3.6",build:"67",host:"Windows",tray:true},
  labels:{locale:"en",labels:{}},
  prefs:{language:"english", theme_preference:"system", ui_font_size:12, smooth_wheel:true,
    download_dir:null,download_resolution:"original",wallpaper_target:{type:"all"},
    startup_enabled:false,background_resident_enabled:false,auto_wallpaper_enabled:false,
    auto_wallpaper_hour:10,auto_wallpaper_minute:45,auto_wallpaper_exit_after_done:false,
    auto_wallpaper_source:"latest",periodic_task_enabled:false,periodic_interval_minutes:30,
    periodic_daily_first_latest:true,periodic_wallpaper_source:"random_all"},
  theme:{bar:{height:32,left:0,right:138},dark:true,reduced:false,solid:false},
  route:{key:"home",month:"",collection:"bing",media:"images",back:false,forward:false},
  library:{revision:1,photos:10002,ready:true},local:{folder:"Wallpapers",files:["a.jpg","b.jpg"]},
  saved:[],capacity:{apply:true,lock:true,screens:[{id:"a",label:"Display 1"},{id:"b",label:"Display 2"}]},
  live:{inventory:{saved:2,local:1},directory:10228,localChange:0,savedChange:0,
    player:{available:true,system:true,individual:true},busy:false,importing:false},
  summary:{count:0,active:0},tasks:[],transfers:[],
  updates:{available:null,checking:false,downloading:false,source:"GitHub",region:"auto"},
  installed:null,exit:{confirm:false,saving:false},codec:{reason:"",progress:0,installing:false,error:""},
  status:{message:"",error:false,retry:false},hidden:false
};
const rows=Array.from({length:10000},(_,i)=>({
  date:new Date(Date.UTC(2026,11,28-i)).toISOString().slice(0,10),
  headline:"Landscape "+i,description:"A mountain lake",preview:"photo.png",thumbnail:"photo.png",
  width:3840,height:2160
}));
rows.push(...[1,2].map(i=>({...rows[0],id:"spotlight:example"+i,headline:"Spotlight "+i})));
const catalog=JSON.stringify(rows);
const origin="http://127.0.0.1:61933/";
const dir=new URL("../../desktop/ext/wallpaper-native/.glass/",import.meta.url);
const assets=new Map(await Promise.all(["index.html","surface.css","surface.js"].map(async name=>
  [name,await readFile(new URL(name,dir))])));
const icon=await readFile(new URL("../../desktop/icon.png",import.meta.url));
export const launch=()=>chromium.launch({
  headless:true,
  args:["--enable-gpu"],
  ...process.env.BWL_BROWSER_PATH?{executablePath:process.env.BWL_BROWSER_PATH}:
    {channel:process.platform==="win32"?"msedge":"chrome"}
});
export async function openWindow(browser,options={},patch={},restore=null) {
  const page=await browser.newPage({viewport:{width:1160,height:780},...options});
  page.setDefaultTimeout(15000);
  const failures=[];
  page.on("pageerror",e=>failures.push(e.message));
  await page.route("**/*",async route=>{
    const path=route.request().url().slice(origin.length);
    if(route.request().url().startsWith(origin)){
      if(path==="catalog.json")return route.fulfill({contentType:"application/json",body:catalog});
      if(assets.has(path))return route.fulfill({body:assets.get(path),
        contentType:path==="index.html"?"text/html":path.endsWith("css")?"text/css":"application/javascript"});
      if(["photo.png","icon.png","favicon.ico"].includes(path)||path.startsWith("bing/"))
        return route.fulfill({contentType:"image/png",body:icon});
    }
    failures.push("unhandled resource "+route.request().url());
    return route.abort();
  });
  await page.addInitScript(({initial,restore})=>{
    const deliver=(data)=>dispatchEvent(new MessageEvent("message",{data:JSON.stringify(data)}));
    const state=initial;
    const apply=patch=>{Object.assign(state,patch);deliver({patch})};
    const calls=[];
    let localReadFailed=false;
    window.testUI={calls,state,apply,deliver};
    window.nsh={postMessage(text){
      const packet=JSON.parse(text);
      calls.push(packet);
      const {method,arg,id,system}=packet;
      if(system==="ready")return deliver({patch:state,restore});
      if(system)return;
      let result;
      if(method==="page")apply({route:{...state.route,...arg}});
      if(method==="settings"){
        const prefs={...state.prefs,...arg};
        apply({prefs,theme:{...state.theme,dark:prefs.theme_preference==="dark"}});
      }
      if(method==="exit")apply({exit:{confirm:false,saving:false}});
      if(method==="favorite")apply({saved:state.saved.includes(arg)?state.saved.filter(k=>k!==arg):[...state.saved,arg]});
      if(method==="filename")result="example.jpg";
      if(method==="folder")result="Wallpapers";
      if(method==="localImage"){
        if(arg.name==="b.jpg"&&!localReadFailed){localReadFailed=true;result=null}
        else result="photo.png";
      }
      if(method==="spotlight")result="photo.png";
      if(method==="localDetails")result={width:3840,height:2160};
      if(method==="videos")result={items:[],groups:[],more:false,total:0,stale:false};
      if(method==="tags")result=[];
      if(method==="dimensions")result=[3840,2160];
      if(method==="progress")result=[0,0];
      deliver({id,result});
    }};
  },{initial:{...profile,...patch},restore});
  await page.goto(origin+"index.html");
  try {
    await page.waitForFunction(()=>window.testUI.calls.some(p=>p.system==="painted"||p.system==="fatal"));
  } catch(e) {
    console.error(failures,await page.evaluate(()=>[document.body.innerText.slice(0,160),window.testUI?.calls?.slice(-3)]));
    await page.close();
    throw e;
  }
  assert.equal(await page.evaluate(()=>window.testUI.calls.some(p=>p.system==="fatal")),false);
  return Object.assign(page,{finish:async()=>{
    await page.close();
    assert.deepEqual(failures,[]);
  }});
}
