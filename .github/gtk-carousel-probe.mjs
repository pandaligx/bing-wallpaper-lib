import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'gtk-carousel-'));
const read = file => readFileSync(file, 'utf8');
const write = (name, value) => writeFileSync(join(dir, name), value);
cpSync('desktop/src', join(dir, 'src'), {recursive: true});
cpSync('desktop/App.tsx', join(dir, 'App.tsx'));
cpSync('desktop/icon.png', join(dir, 'icon.png'));
const manifest = JSON.parse(read('desktop/nsh.json'));
delete manifest.dependencies;
write('nsh.json', JSON.stringify(manifest));
for (const file of ['App.tsx', ...readdirSync('desktop/src', {recursive: true}).map(f => 'src/' + f)].filter(f => /\.tsx?$/.test(f))) {
  const native = './' + relative(dirname(file), 'probe-library').replaceAll('\\', '/');
  write(file, read(join(dir, file)).replaceAll('"wallpaper-native"', JSON.stringify(native)));
}
const mode = process.env.PROBE_MODE;
const photos = ['snow.jpg','squirrel.jpg'].map(name => mode === 'http' ? 'http://127.0.0.1:8765/'+name : 'data:image/jpeg;base64,'+readFileSync('scripts/fixtures/appearance/'+name).toString('base64'));
if(mode==='http') {manifest.capabilities.network.hosts.push("127.0.0.1"); write('nsh.json',JSON.stringify(manifest));}
write('probe-library.ts', `const images = ${JSON.stringify(photos)};
  const catalog = Array.from({length: 14}, (_, i) => ({ date: new Date(Date.UTC(2026,11,15-i)).toISOString().slice(0,10), headline: i % 2 ? "Autumn canopy":"Winter landscape", description:"", thumbnail:images[i%2], preview:images[i%2] }));
  const methods = { catalogRevision:() => 1, catalog:() => JSON.stringify(catalog), windowFrameRate:()=>60, labels:()=> "{}", opaqueMaterials:async()=>false, favorites:()=> "[]", localFiles:async()=>"[]", downloadHistory:async()=>"[]", trayAvailable:()=>false, backgroundLaunch:()=>false, regionPreference:()=>"auto", canApplyWallpaper:async()=>true, preferences:async()=>JSON.stringify({language:"english",theme_preference:"system",show_fps:true,wallpaper_target:{type:"all"}}) };
  Object.assign(methods,{repairTasks:async()=>"",logError:async()=>{},labels:()=>JSON.stringify({locale:"en",labels:{}})});
  export const Library = new Proxy(methods,{get:(obj,key)=>obj[key] ?? (()=>"")});`);
const item = 'src/ui/CarouselImage.tsx';
let source = read(join(dir, item))
  .replace('export function CarouselImage', 'export const trace = signal(""); const messages: string[] = []; function log(s:string) { messages.push(s); if(messages.length>35)messages.shift(); trace.set(messages.join(" | ")); }\nexport function CarouselImage')
  .replace('function advance() {','function advance() { if(!props.side)log("advance "+wanted?.date+" f"+front+" l"+loading+" busy"+busy+" live"+mounted);')
  .replace('function ready(slot: number) {','function ready(slot: number) { if(!props.side)log("ready "+slot+" pending"+loading+" wanted"+wanted?.date);')
  .replace('function failed(slot: number) {','function failed(slot: number) { if(!props.side)log("fail "+slot);')
  .replace('mounted = false;', 'if(!props.side)log("dispose"); mounted = false;')
  .replace('decoded[slot] = sources[slot](); ready(slot);', 'if(!props.side)log("load "+slot); decoded[slot] = sources[slot](); ready(slot);');
// Keep the incoming photo drawable, underneath the displayed one.
source=source.replace('else sources[next].set(url);', 'else { if(!props.side)log("set "+next+" length"+url.length); sources[next].set(url); }')
  .replace('onLoad={() =>','onLoadStart={() => {if(!props.side)log("start "+slot)}} onLoad={() =>');
if(mode==='retry') {
  source=source.replace('const active =', 'const retry=[signal(0),signal(0)]; const active =')
    .replace('sources[next].set(url); }','sources[next].set(url); setTimeout(()=>{if(mounted && loading===next && sources[next]()===url){ if(!props.side)log("retry "+next); retry[next].set(retry[next]()+1); }},900); }')
    .replace('<Image src={sources[slot]() || undefined}', '<Each of={sources[slot]() ? [retry[slot]()] : []}>{() => <Image src={sources[slot]()}')
    .replace('objectFit: "cover" }} />','objectFit: "cover" }} />}</Each>');
}
if(mode==='size') {
  source=source.replace('sources[next].set(url); }','sources[next].set(url); Image.getSize(url).then(()=>{if(loading===next && sources[next]()===url) {if(!props.side)log("size "+next); ready(next);}}); }');
}
write(item,source);
write('App.tsx', 'import {trace} from "./src/ui/CarouselImage";\n' + read(join(dir,'App.tsx')).replace('<FrameCounter />','<Text testID="probe" accessibilityLabel={trace()}>FPS</Text>'));
write('probe.test.tsx',`import {open,test} from "nsh/test";
  test("GTK reuses the next photograph", async () => {
    const app=await open("./App.tsx"); await app.setViewport(1100,740); await app.waitFor("hero-date");
    ${['exit','foreground'].includes(mode) ? 'await app.window("main").pressClose(); await app.waitFor("cancel-exit"); await app.press("cancel-exit"); await app.waitFor("exit-prompt",{state:"gone"});' : ''}
    ${['language','foreground'].includes(mode) ? 'await app.press("toolbar-language"); await app.waitFor("English"); await app.keyboard.press("escape");' : ''}
    await app.hover("photo-2026-12-15");
    const date=()=>app.accessibility("latest-photo")?.name;
    const first=date(); await app.press("hero-next");
    try {await app.waitUntil(()=>date()!==first,{timeout:7000});
      await new Promise(r=>setTimeout(r,650));
      await app.screenshot(${JSON.stringify(resolve('target','probe-'+mode+'.png'))});
      console.log("screenshot date",date(),JSON.stringify(app.layout("latest-photo")));
      for(const id of ["hero-next","hero-prev","hero-prev","hero-next"]) {
        await new Promise(r=>setTimeout(r,650)); const before=date(); await app.press(id);
        await app.waitUntil(()=>date()!==before,{timeout:3500});
      }
    } catch(e) { throw Error("Carousel trace: "+app.accessibility("probe")?.label+" // "+e); }
  },45000);`);
const r=spawnSync('nsh',['test','probe.test.tsx','--target','linux',...(mode==='foreground'?['--foreground']:[])],{cwd:dir,stdio:'inherit'});
if(r.error) throw r.error;
process.exitCode=r.status??1;
