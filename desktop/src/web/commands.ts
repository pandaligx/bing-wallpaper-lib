import { Clipboard } from "nsh";
import { FileDialog } from "nsh/desktop";
import { Library, Motion } from "wallpaper-native";
import type { Calls, Clip, Command, Preferences, Route, Task, Track, VideoPage } from "../contracts";
import {
  applied, canApply, canSetLockScreen, configure, notify, retryNotice, setDailyEnabled,
  setPeriodicEnabled, startup, t, motionSearch, motionTopic,
} from "../preferences";
import {
  catalog, checkUpdate, deleteLocalFiles, download, enqueue, favorite, installUpdate, jobs, localFiles,
  localFolder, pauseJobs, photoKey, refresh, removeJobs, resumeJobs, scanLocalFiles, setSource, stopJob, update,
  videoPhoto, type Photo,
} from "../library";
import {
  controlPlayer, directorySize, dismissRepair, installPlayer, localVersion, player, refreshDirectory,
  revealVideo, savedVersion, setLocalVideo, videoKey, viewer,
} from "../motion";
import { forgetTiles } from "../ui/Thumbnail";
import { screens } from "../ui/WallpaperAction";

export interface Actions {
  go: (route:Calls["page"][0]) => void;
  travel: (delta:number) => void;
  exit: (answer:Calls["exit"][0]) => void;
  importFiles: (uris?:string[]) => void;
  closeNotes: () => void;
  watch: (value:boolean) => void;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error(t("Failed"));
}
const short = (v:unknown, n=256):v is string => typeof v==="string" && v.length<=n;
const sections: Route["key"][] = ["home","month","favorites","local","motion","downloads","settings"];
const actionKeys = new Set(["refresh","retry","clearCache","rescan","daily","check","fetch","update",
  "notes","import","scanVideos","installPlayer","skipPlayer","resumePlayer","stopPlayer","refreshDirectory",
  "copyReport","reloadDisplays","defaultFolder","browseFolder"]);
const ordinary = new Set(["smooth_wheel","show_fps","auto_update_enabled","background_resident_enabled"]);
const sources = ["latest","random_all","random_favorites"];

async function setting(patch:Partial<Preferences>) {
  const keys=Object.keys(patch);
  const field=keys[0] as keyof Preferences;
  check(keys.length===1 || (keys.length===2 && keys.includes("auto_wallpaper_hour") && keys.includes("auto_wallpaper_minute")));
  const value=patch[field];
  const within=(x:unknown,lo:number,hi:number)=>typeof x==="number" && Number.isInteger(x) && x>=lo && x<=hi;
  switch(field) {
    case "startup_enabled": check(typeof value==="boolean"); return startup(value);
    case "auto_wallpaper_enabled": check(typeof value==="boolean"); return setDailyEnabled(value);
    case "periodic_task_enabled": check(typeof value==="boolean"); return setPeriodicEnabled(value);
    case "auto_wallpaper_exit_after_done": case "periodic_daily_first_latest":
      check(typeof value==="boolean"); return configure(patch,true);
    case "auto_wallpaper_hour": case "auto_wallpaper_minute":
      check(within(patch.auto_wallpaper_hour,0,23) && within(patch.auto_wallpaper_minute,0,59));
      return configure(patch,true);
    case "periodic_interval_minutes":
      check(within(value,1,1439)); return configure(patch,true);
    case "auto_wallpaper_source": case "periodic_wallpaper_source":
      check(short(value) && sources.includes(value)); return configure(patch,true);
    case "language": check(short(value) && ["system","english","simplified_chinese","japanese","korean","russian","french"].includes(value)); break;
    case "theme_preference": check(short(value) && ["system","light","dark"].includes(value)); break;
    case "photo_motion": check(short(value) && ["full","system","off"].includes(value)); break;
    case "ui_font_size": check(within(value,10,20)); break;
    case "download_resolution": check(short(value) && ["original","one_k","two_k","four_k"].includes(value)); break;
    case "download_filename": check(short(value)); break;
    case "wallpaper_target": {
      const target=patch.wallpaper_target;
      check(target && (target.type==="all" || (target.type==="monitor" && screens().some(d=>d.id===target.monitor_id))));
      return configure({wallpaper_target: target.type==="all" ? {type:"all"} : {type:"monitor",monitor_id:target.monitor_id}});
    }
    default: check(ordinary.has(field) && typeof value==="boolean");
  }
  return configure(patch);
}

export function taskRows():Task[] {
  return jobs().map(job=>({id:photoKey(job.photo), title:job.photo.headline||job.photo.date,
    detail:job.photo.video ? job.photo.width+"×"+job.photo.height : job.photo.date, video:!!job.photo.video,
    state:job.state,path:job.path,error:job.error}));
}
function checkedLocal(folder:string,name:string) {
  check(folder===localFolder() && localFiles().includes(name));
}
const validKeys=(ids:string[])=>Array.isArray(ids) && ids.length<=50_000 && ids.every(id=>short(id,512));
function monitor(id:string|undefined) {
  check(id===undefined || id==="" || screens().some(d=>d.id===id));
}
async function control(action:Calls["control"][0],actions:Actions) {
  check(actionKeys.has(action));
  switch(action){
    case "browseFolder": {
      const result = await FileDialog.openFolder({title:t("Wallpaper download folder")});
      if(result) {await configure({download_dir:result}); await scanLocalFiles();}
      return;
    }
    case "defaultFolder": await configure({download_dir:null}); return scanLocalFiles();
    case "refresh": return refresh();
    case "retry": return retryNotice()?.();
    case "reloadDisplays": screens.refetch(); return;
    case "rescan": return scanLocalFiles();
    case "daily": await Library.changeNow(); notify(t("Applied")); return;
    case "clearCache": await Library.clearThumbnailCache(); forgetTiles(); notify(t("Cleared")); return;
    case "check": return checkUpdate(false);
    case "fetch": check(update()?.state==="available");return checkUpdate(true);
    case "update": check(update()?.state==="staged");return installUpdate();
    case "notes": return actions.closeNotes();
    case "import": return actions.importFiles();
    case "scanVideos": localVersion.update(n=>n+1);return;
    case "refreshDirectory": return refreshDirectory();
    case "installPlayer": return installPlayer();
    case "skipPlayer": return dismissRepair();
    case "resumePlayer": case "stopPlayer": return controlPlayer(action==="stopPlayer");
    case "copyReport":
      check((await Clipboard.writeText(await Library.diagnosticReport()))!=="failed");
      notify(t("Copied"));return;
  }
}

// This is the complete allowlist. Never dispatch by looking up an arbitrary
// method on a Rust object. File commands use a current, host-validated key.
export function commands(session:string, actions:Actions) {
  const posters = new Set<number>();
  const clips=new Map<string,{clip:Clip;track:Track}>();
  let focused=0, photoFocus="", alive=true;
  let preview: Calls["video"][0] | null = null;
  let snapshot:Photo[]|undefined, index = new Map<string,Photo>();
  function selected(key:string) {
    if(snapshot!==catalog()) {
      snapshot=catalog();
      index=new Map(snapshot.map(item=>[photoKey(item),item]));
    }
    const photo=index.get(key);
    check(photo);
    return photo;
  }
  function stop() {
    alive=false;
    for(const id of posters) Motion.cancelPoster(id);
    posters.clear();
    if(focused) Motion.focus(0);
    if(photoFocus) Library.focusSpotlight("");
    clips.clear();
    index.clear();
  }
  async function run(cmd:Command):Promise<unknown> {
    check(alive);
    const {method,arg:a}=cmd;
    switch(method) {
      case "page":
        check(sections.includes(a.key) && (!a.collection || ["bing","spotlight"].includes(a.collection)) &&
          (!a.media || ["images","videos"].includes(a.media)) && (a.month===undefined || (short(a.month,7) && (!a.month || /^\d{4}-\d\d$/.test(a.month)))));
        return actions.go(a);
      case "travel": check(a===1||a===-1); return actions.travel(a);
      case "watch": check(typeof a==="boolean");return actions.watch(a);
      case "exit": check(["ask","cancel","tray","quit"].includes(a));return actions.exit(a);
      case "control": return control(a,actions);
      case "open": {
        check(short(a));
        if(a.startsWith("spotlight:")) {
          const photo=selected(a.slice(10));
          check(photo.capture);
          return Library.openLocation("spotlight-source:"+photoKey(photo));
        }
        check(["project","folder","issue","log","releases"].includes(a));
        return Library.openLocation(a);
      }
      case "settings": return setting(a);
      case "region": check(["auto","cn","international"].includes(a));return setSource(a);
      case "folder": return Library.downloadFolder();
      case "pickFolder": {
        check(short(a,2048)&&!/[\x00-\x1F]/.test(a));
        const result=await FileDialog.openFolder({title:t("Wallpaper download folder"),buttonLabel:t("Save"),directory:a||null});
        if(result){await configure({download_dir:result});await scanLocalFiles();}
        return;
      }
      case "diagnostics": return Library.diagnosticReport();
      case "filename":
        check(short(a.value) && short(a.resolution));
        return Library.filenameExample(photoKey(selected(a.key)),a.value,a.resolution);
      case "favorite": return favorite(selected(a));
      case "photo":
        check(a.apply===undefined || typeof a.apply==="boolean" || a.apply==="lockScreen");
        if(a.apply) check(a.apply==="lockScreen"?canSetLockScreen():canApply());
        monitor(a.monitor);return download(selected(a.key),a.apply??false,a.monitor);
      case "batch": check(validKeys(a));return enqueue([...new Set(a)].map(selected));
      case "spotlight": {
        check(selected(a.id).id===a.id);
        if(a.mode==="poster") return Library.spotlightPoster(a.id);
        return Library.surfacePicture(session,a.id,a.mode==="preview");
      }
      case "focus": if(a) check(selected(a).id===a);photoFocus=a;return Library.focusSpotlight(a);
      case "progress": check(a===photoFocus);return Library.spotlightPreviewProgress(a);
      case "dimensions": return JSON.parse(await Library.bingOriginalSize(selected(a).date));
      case "localImage":
        checkedLocal(a.folder,a.name);return Library.localImage(a.name,a.large===true,a.folder);
      case "localDetails": {
        checkedLocal(a.folder,a.name);
        const value=await Library.localDetails(a.name,a.folder);
        return value?JSON.parse(value):null;
      }
      case "localApply":
        checkedLocal(a.folder,a.name);monitor(a.monitor);
        if(a.lock){check(canSetLockScreen());await Library.applyLocalLockScreen(a.name,a.folder);}
        else {
          check(canApply());
          if(a.monitor===undefined) await Library.applyLocal(a.name,a.folder);
          else await Library.applyLocalToMonitor(a.name,a.monitor,a.folder);
          applied.set(true);
        }
        notify(t(a.lock?"Lock screen updated":"Applied"));return;
      case "remove": {
        check(a.folder===localFolder() && validKeys(a.names));
        const names=new Set(localFiles());
        check(a.names.every(n=>names.has(n)));
        return deleteLocalFiles(a.folder,[...new Set(a.names)]);
      }
      case "tasks": {
        check(validKeys(a.ids));
        const ids=new Set(a.ids);
        const items=jobs().filter(job=>ids.has(photoKey(job.photo)));
        if(a.action==="pause") return pauseJobs(items);
        if(a.action==="remove") return removeJobs(items.map(j=>photoKey(j.photo)));
        if(a.action==="cancel") {
          for(const job of items) await stopJob(job,true);
          return;
        }
        if(a.action==="retry") {
          const next=items.filter(j=>["Failed","Pause","Cancelled"].includes(j.state));
          return resumeJobs(next);
        }
        check(a.action==="reveal" && items.length===1 && items[0].path);
        return items[0].photo.video ? revealVideo(photoKey(items[0].photo)) : Library.openLocation("folder");
      }
      case "videos": {
        check(short(a.query,160) && short(a.category) && Number.isInteger(a.page) && a.page>0 && a.page<=20000);
        const term=["local","saved"].includes(a.category)?a.query:motionSearch(a.query);
        const rows=JSON.parse(await Motion.list(a.category,term,a.page,a.refresh===true)) as VideoPage;
        for(const group of rows.groups) {
          group.title=motionTopic(group.key,group.title);
          for(const child of group.children) child.title=motionTopic(child.key,child.title);
        }
        if(alive && rows.directorySize)directorySize.set(rows.directorySize);
        return rows;
      }
      case "tags":return Motion.tags();
      case "clip": {
        check(short(a.slug) && short(a.localKey,512));
        const result=JSON.parse(await Motion.detail(a.slug,a.localKey,a.refresh===true)) as {clip:Clip;saved:boolean};
        if(!alive)return;
        for(const track of result.clip.tracks){
          if(clips.size>=100)clips.delete(clips.keys().next().value!);
          clips.set(videoKey(result.clip,track),{clip:result.clip,track});
        }
        return result;
      }
      case "poster":
        check(Number.isSafeInteger(a.id)&&a.id>0&&a.id<=0x7fffffff && short(a.name,512) && short(a.cover,2048));
        posters.add(a.id);
        try{return await Motion.surfacePoster(session,a.id,a.name,a.cover);}
        finally{posters.delete(a.id);}
      case "cancelPoster": if(posters.delete(a))Motion.cancelPoster(a);return;
      case "video":
        check(Number.isSafeInteger(a.id)&&a.id>0&&a.id<=0x7fffffff && short(a.slug) && short(a.localKey,512));
        preview=a;focused=a.id;Motion.focus(a.id);
        return Motion.surfacePreview(session,a.id,a.slug,a.localKey);
      case "nativePreview": {
        // Some WebView2 installations lack HEVC. A validated, current video
        // may temporarily use the native NSH player with our optional codec.
        check(preview && focused===a && preview.id===a);
        const source=preview;
        const result=JSON.parse(await Motion.detail(source.slug,source.localKey,false)) as {clip:Clip};
        if(alive && focused===a && preview===source) {
          focused=0;
          Motion.focus(0);
          viewer.set(result.clip.card);
        }
        return;
      }
      case "stopPreview": if(focused===a){preview=null;focused=0;Motion.focus(0);}return;
      case "saveVideo": {
        check(short(a.slug) && short(a.localKey,512) && typeof a.save==="boolean");
        const saved=await Motion.favorite(a.slug,a.localKey,a.save);
        savedVersion.update(n=>n+1);return saved;
      }
      case "downloadVideo": {
        const match=clips.get(a.key);check(match && typeof a.apply==="boolean");
        monitor(a.monitor);
        if(a.apply) check(player().available);
        const {clip,track}=match;
        if(clip.card.localKey===a.key) {
          if(a.apply) return setLocalVideo(a.key,a.monitor);
          return;
        }
        return download(videoPhoto(a.key,clip.card.title,track.width,track.height),a.apply,a.monitor);
      }
      case "reveal": check(short(a,512));return revealVideo(a);
      default: throw Error("Unsupported action");
    }
  }
  return {run,stop};
}
