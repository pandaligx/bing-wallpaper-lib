import test,{beforeEach,afterEach} from "node:test";
import assert from "node:assert/strict";
import { launch, openWindow, profile } from "./window.mjs";

let browser;
beforeEach(async()=>{browser=await launch()});
afterEach(async()=>{await browser?.close()});
const nextFrame=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
const at=(p,key)=>p.locator(`[data-page="${key}"]`);
const action=(p,key)=>p.locator(`[data-action="${key}"]`);

test("title, navigation and settings stay flat across themes and DPI",async()=>{
  const cases=[
    [1920,1080,1],[1920,1080,1.25],[1920,1080,1.5],[1920,1080,1.75],
    [1920,1080,2],[1920,1080,2.5],[2560,1440,1.5],[2560,1440,2],
    [3840,2160,1],[3840,2160,1.75],[3840,2160,2.5],[3440,1440,1.25],
    [1366,768,1.5],[1280,720,2],[1024,768,2]
  ];
  for(const [w,h,dpr] of cases){
    const width=Math.floor(w/dpr),height=Math.floor(h/dpr)-48;
    const large=dpr>=2;
    const page=await openWindow(browser,{viewport:{width,height},deviceScaleFactor:dpr},{
      labels:large?{locale:"ru",labels:{"Bing Wallpaper Library":"Библиотека обоев Bing",
        "Download center":"Центр загрузок","Live wallpapers":"Динамические обои",
        "Spotlight wallpapers":"Обои Windows Spotlight","Settings":"Настройки"}}:profile.labels,
      prefs:{...profile.prefs,ui_font_size:large?18:12,show_fps:true},
      theme:{...profile.theme,dark:!large},
      route:{...profile.route,back:true,forward:true},
      updates:{...profile.updates,available:{state:"staged",version:"9.1.0"}}
    });
    try{
      await page.locator(".tile").first().waitFor();
      await nextFrame(page);
      const check=()=>page.evaluate(()=>{
        const errors=[];
        for (const el of document.querySelectorAll(".mast,.nav-actions,.nav-actions button,.mast .update-action,.side,.sidebar,.rail-tabs,.rail-tabs [role=radio],.rail-settings,.home-link,.nav-label small,.month,.year")){
          const cs=getComputedStyle(el),r=el.getBoundingClientRect();
          if(cs.backgroundColor!=="rgba(0, 0, 0, 0)"||cs.backgroundImage!=="none")
            errors.push("background "+el.className+" "+cs.backgroundColor);
          if(r.left< -1||r.right>innerWidth+1||el.clientWidth+1<el.scrollWidth)
            errors.push("overflow "+el.className+" "+[r.left,r.right,el.clientWidth,el.scrollWidth]);
        }
        const cut=innerWidth-138;
        for(const el of document.querySelectorAll(".mast button")){
          const r=el.getBoundingClientRect();
          if(r.right>cut+.5||r.top<-.5||r.bottom>42)errors.push("caption collision "+el.title+" "+[r.right,cut]);
        }
        const grip=document.querySelector(".window-grip").getBoundingClientRect();
        const prev=window.testUI.calls.filter(c=>c.system==="title").at(-1)?.value;
        if(!prev || Math.abs(grip.left-prev[2])>1)errors.push("drag geometry");
        return errors.slice(0,6);
      });
      assert.deepEqual(await check(),[],[w,h,dpr].join("/"));
      if(await page.locator(".collapsed").count()){
        await action(page,"collapse").click();
        await page.locator(".drawer").waitFor();
        await nextFrame(page);
        assert.deepEqual(await check(),[],"drawer "+[w,h,dpr]);
      }
      await at(page,"settings").click();
      await page.locator(".settings").waitFor();
      await nextFrame(page);
      // The unmodified glass shader draws into an oversized canvas. Check
      // actual controls and label boxes rather than the decorative bleed.
      const bad=await page.evaluate(()=>Array.from(document.querySelectorAll(".settings-block :is(button,label,input:not([type=hidden]),[role=switch]),.settings-row>span"))
        .filter(el=>{
          const r=el.getBoundingClientRect(),box=el.closest(".settings-block").getBoundingClientRect();
          return r.width>1&&(r.left<box.left-1||r.right>box.right+1);
        }).map(x=>[x.className,x.innerText.slice(0,30),x.title]).slice(0,5));
      assert.deepEqual(bad,[],"settings "+[w,h,dpr]);
      console.log(`checked ${w}x${h} ${dpr*100}% · ${width}x${height} CSS pixels`);
    }finally{await page.finish()}
  }
});

test("ten thousand photos, scroll restoration, same-day IDs, search, preview and dialogs",async()=>{
  const p=await openWindow(browser);
  try{
    const count=()=>p.locator("[data-index]").first().getAttribute("aria-setsize");
    await p.locator(".tile").first().waitFor();
    assert.equal(await count(),"10000");
    assert.ok(await p.locator(".tile").count()<100);
    await p.locator(".tile-scroll").evaluate(el=>el.scrollTop=75000);
    await action(p,"top").waitFor();
    await p.waitForFunction(()=>+document.querySelector("[data-index]")?.dataset.index>1000);
    await at(p,"spotlight").click();
    await p.waitForSelector('[aria-setsize="2"]');
    assert.equal(await count(),"2");
    await at(p,"bing").click();
    await p.waitForFunction(()=>document.querySelector(".tile-scroll")?.scrollTop>73000);
    await action(p,"top").click();
    await p.waitForSelector(".hero");
    await action(p,"search").click();
    await p.locator(".find input").pressSequentially("2026-10-12",{delay:40});
    await p.waitForSelector('[aria-setsize="1"]').catch(async e=>{
      console.error(await p.evaluate(()=>[document.querySelector(".find input")?.value,document.querySelector("main")?.innerText.slice(0,140),window.testUI.calls.slice(-3),document.visibilityState]));
      throw e;
    });
    const tile=p.locator(".tile-open").first();
    await tile.click();
    await p.locator(".view-image.ready").waitFor();
    await p.waitForFunction(()=>window.testUI.calls.filter(x=>x.system==="title").at(-1).value.every(x=>!x));
    await p.keyboard.press("Escape");
    await p.locator(".overlay").waitFor({state:"detached"});
    assert.equal(await tile.evaluate(el=>document.activeElement===el),true);
    await action(p,"search").click();
    await at(p,"settings").click();
    await p.locator("[data-name=show_fps] [role=switch]").click();
    await p.locator(".mast .fps").waitFor();
    const folder=p.getByRole("textbox",{name:"Wallpaper download folder"});
    await p.waitForFunction(()=>document.querySelector('input[aria-label="Wallpaper download folder"]')?.value==="Wallpapers");
    await p.locator(".settings-fields").first().getByRole("button",{name:"Clear",exact:true}).click();
    assert.equal(await folder.inputValue(),"");
    assert.equal(await folder.evaluate(el=>el===document.activeElement),true);
    assert.ok(!await p.evaluate(()=>window.testUI.calls.some(c=>c.method==="pickFolder")));
    await p.evaluate(()=>window.testUI.apply({exit:{confirm:true,saving:false}}));
    await p.getByRole("button",{name:"Minimize to tray"}).click();
    assert.deepEqual(await p.evaluate(()=>window.testUI.calls.filter(c=>c.method==="exit").map(c=>c.arg)),["tray"]);
  }finally{await p.finish()}
});

test("ignore other windows and restore the last bounded session",async()=>{
  const restore=JSON.stringify({collapsed:true,scroll:{"home--bing":1400},years:["2026"]});
  const p=await openWindow(browser,{}, {},restore);
  try{
    await p.waitForFunction(()=>document.querySelector(".tile-scroll")?.scrollTop===1400);
    await p.locator(".collapsed").waitFor();
    await p.evaluate(()=>{
      for(const fields of [{source:window},{origin:"https://example.org"}])
        dispatchEvent(new MessageEvent("message",{...fields,data:JSON.stringify({patch:{exit:{confirm:true}}})}));
    });
    await nextFrame(p);
    assert.equal(await p.locator('[role=alertdialog]').count(),0);
    await p.evaluate(()=>window.testUI.apply({hidden:true}));
    const snapshot=await p.evaluate(()=>JSON.parse(window.testUI.calls.filter(c=>c.system==="save").at(-1).value));
    assert.equal(snapshot.collapsed,true);
    assert.equal(snapshot.scroll["home--bing"],1400);
  }finally{await p.finish()}
});

test("retry a missing local thumbnail without navigating away and keep filenames accessible",async()=>{
  const p=await openWindow(browser,{}, {route:{...profile.route,key:"local"}});
  try{
    const first=p.getByRole("button",{name:"Preview a.jpg",exact:true});
    const second=p.getByRole("button",{name:"Preview b.jpg",exact:true});
    await first.waitFor();
    await second.waitFor();
    await p.waitForFunction(()=>Array.from(document.querySelectorAll(".tile-open img")).filter(i=>i.naturalWidth>0).length===2);
    const attempts=await p.evaluate(()=>window.testUI.calls.filter(c=>c.method==="localImage").map(c=>c.arg.name));
    assert.deepEqual(attempts.sort(),["a.jpg","b.jpg","b.jpg"]);
    await second.click();
    await p.locator(".view-image.ready").waitFor();
    await p.keyboard.press("Escape");
    await p.locator(".overlay").waitFor({state:"detached"});
    assert.equal(await second.evaluate(el=>el===document.activeElement),true);
  }finally{await p.finish()}
});

test("Spotlight date range counts distinct photos and never queues on selection",async()=>{
  const p=await openWindow(browser,{}, {route:{...profile.route,key:"downloads",collection:"spotlight"}});
  try{
    const start=action(p,"batch-start");
    await start.waitFor();
    assert.equal(await start.isDisabled(),true);
    await p.locator('button[aria-label="Download scope"]').press("Enter");
    await p.getByRole("menuitem",{name:"Select a date range"}).click();
    await p.locator(".dates").waitFor();
    assert.equal(await p.locator(".scope-number").textContent(),"2");
    const queued=()=>p.evaluate(()=>window.testUI.calls.filter(c=>c.method==="batch").map(c=>c.arg));
    assert.deepEqual(await queued(),[]);
    await start.click();
    assert.deepEqual(await queued(),[["spotlight:example1","spotlight:example2"]]);
  }finally{await p.finish()}
});

test("wheel updates between notches, yields to other input and can be disabled",async()=>{
  for(const smooth of [true,false]){
    const p=await openWindow(browser,{deviceScaleFactor:1.5},{prefs:{...profile.prefs,smooth_wheel:smooth}});
    try{
      await p.locator(".tile").first().waitFor();
      const result=await p.locator(".tile-scroll").evaluate(el=>{
        // Only control the clock of the wheel callbacks dispatched synchronously
        // below. Do not wait for real compositor frames on a busy CI machine.
        const schedule=window.requestAnimationFrame,cancel=window.cancelAnimationFrame;
        let time=performance.now(),seq=0;
        const pending=new Map();
        window.requestAnimationFrame=fn=>{pending.set(++seq,fn);return seq};
        window.cancelAnimationFrame=id=>pending.delete(id);
        const tick=ms=>{
          time+=ms;
          const batch=[...pending.values()];pending.clear();
          for(const update of batch)update(time);
          return el.scrollTop;
        };
        const wheel=(deltaY,props={})=>el.dispatchEvent(new WheelEvent("wheel",{deltaY,cancelable:true,...props}));
        try{
          const modified=wheel(120,{ctrlKey:true})&&wheel(120,{shiftKey:true});
          const handled=!wheel(120);
          const first=el.scrollTop;
          const samples=Array.from({length:12},()=>tick(1000/170));
          const end=tick(350);
          time=performance.now();
          wheel(-60);
          const back=tick(23);
          wheel(120);
          const reversed=tick(23);
          el.scrollTop=0;
          const top=tick(40);
          wheel(300);
          el.dispatchEvent(new PointerEvent("pointerdown"));
          const stopped=el.scrollTop;
          return {modified,handled,first,samples,end,back,reversed,top,stopped,after:tick(400),left:pending.size};
        }finally{
          window.requestAnimationFrame=schedule;
          window.cancelAnimationFrame=cancel;
        }
      });
      assert.ok(result.modified&&result.handled);
      assert.equal(result.first,smooth?0:120);
      if(smooth)assert.ok(new Set(result.samples).size>=8);
      assert.ok(Math.abs(result.end-120)<1);
      assert.ok(result.back<result.end && result.reversed>result.back);
      assert.deepEqual([result.top,result.after,result.left],[0,result.stopped,0]);
    }finally{await p.finish()}
  }
});
