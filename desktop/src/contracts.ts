// Shared desktop types. This module must have no runtime dependencies.
export interface Photo {
  id?: string;
  video?: boolean;
  credit?: string;
  dateKind?: "collection" | "observed" | "file" | null;
  capture?: string | null;
  width?: number;
  height?: number;
  date: string;
  headline: string | null;
  description: string;
  thumbnail: string;
  preview: string;
}
export interface Update {
  state: "current" | "available" | "staged";
  provider?: string;
  version?: string;
  minimum?: string;
  notes?: string;
  bytes?: number;
  path?: string;
}
export interface Job {
  photo: Photo;
  state: "Waiting" | "Active" | "Done" | "Skipped" | "Failed" | "Pause" | "Cancelled";
  apply: boolean | "lockScreen";
  monitor?: string;
  error?: string;
  path?: string;
}
export interface Transfer {
  id: string;
  update?: boolean;
  date: string;
  received: number;
  total: number | null;
  speed: number;
  state: string;
}
export interface VideoCard {
  slug: string;
  title: string;
  cover: string;
  badge: string;
  stamp?: string;
  posterUri?: string;
  localKey: string;
}
export interface Topic { key: string; title: string; children: Topic[] }
export interface VideoPage {
  items: VideoCard[];
  groups: Topic[];
  more: boolean;
  total: number | null;
  directorySize?: number;
  stale: boolean;
}
export interface Track { format: string; width: number; height: number; size: string }
export interface Clip {
  card: VideoCard;
  id: number;
  tracks: Track[];
  topics: string[];
}
export interface DesktopState {
  available: boolean;
  system?: boolean;
  installed?: boolean;
  restorePending?: boolean;
  installable?: boolean;
  packageBytes?: number;
  individual: boolean;
  key?: string;
  title?: string;
  display?: string;
  paused?: boolean;
  idle?: boolean;
  recovering?: boolean;
}
export interface Preferences {
  language: string;
  ui_font_size?: number;
  smooth_wheel?: boolean;
  show_fps?: boolean;
  photo_motion?: "full" | "system" | "off";
  auto_update_enabled?: boolean;
  theme_preference: "system" | "light" | "dark";
  download_dir: string | null;
  download_resolution: string;
  download_filename?: string;
  wallpaper_target: { type: string; monitor_id?: string };
  startup_enabled: boolean;
  background_resident_enabled: boolean;
  auto_wallpaper_enabled: boolean;
  auto_wallpaper_source: string;
  auto_wallpaper_hour: number;
  auto_wallpaper_minute: number;
  auto_wallpaper_exit_after_done: boolean;
  last_auto_wallpaper_date?: string | null;
  last_daily_wallpaper_completion?: string | null;
  periodic_task_enabled: boolean;
  periodic_interval_minutes: number;
  periodic_daily_first_latest: boolean;
  periodic_wallpaper_source: string;
}

// Narrow IPC. Native objects, paths and callbacks stay on the NSH side.
// In particular the browser has no general command, file or URL opener.
export type Section = "home"|"month"|"favorites"|"local"|"motion"|"downloads"|"settings";
export type Route = {key:Section; month:string; collection:"bing"|"spotlight"; media:"images"|"videos"};
export type Display = {id:string;label:string;width?:number;height?:number};
export type Task = Pick<Job,"state"|"error"|"path"> & {id:string;title:string;detail:string;video:boolean};
export type State = {
  app: {version:string; build:string; host:string; tray:boolean};
  labels:{locale:string;labels:Record<string,string>};
  prefs: Preferences;
  theme:{dark:boolean;reduced:boolean;solid:boolean;bar:{height:number;left:number;right:number}};
  route: Route & {back:boolean;forward:boolean};
  library:{revision:number;photos:number;ready:boolean};
  local:{folder:string;files:string[]};
  saved:string[];
  capacity:{apply:boolean;lock:boolean;screens:Display[]};
  live:{inventory:{saved:number;local:number};directory?:number;localChange:number;savedChange:number;player:DesktopState;busy:boolean;importing:boolean};
  summary:{count:number;active:number};
  tasks:Task[];
  transfers:Transfer[];
  updates:{available:Update|null;checking:boolean;downloading:boolean;source:string;region:string};
  installed:{version:string;cn:boolean;text:string}|null;
  exit:{confirm:boolean;saving:boolean};
  codec:{reason:string;progress:number;installing:boolean;error:string};
  status:{message:string;error:boolean;retry:boolean};
  hidden:boolean;
};
export type PhotoAction = {key:string;apply?:Job["apply"];monitor?:string};
export type VideoIdentity = Pick<VideoCard,"slug"|"localKey">;
export type Calls = {
  "page": [Partial<Route> & {key:Section},void];
  "travel": [-1|1,void];
  "exit": ["quit"|"tray"|"cancel"|"ask",void];
  "control": ["refresh"|"retry"|"clearCache"|"rescan"|"daily"|"check"|"fetch"|"update"|"notes"|"import"|"scanVideos"|"installPlayer"|"skipPlayer"|"resumePlayer"|"stopPlayer"|"refreshDirectory"|"copyReport"|"reloadDisplays"|"defaultFolder"|"browseFolder",void];
  "open": ["project"|"folder"|"log"|"releases"|"issue"| `spotlight:${string}`,void];
  "settings": [Partial<Preferences>,void];
  "region": ["auto"|"cn"|"international",void];
  "folder": [null,string];
  "pickFolder": [string,void];
  "diagnostics": [null,string];
  "filename": [{key:string;value:string;resolution:string},string];
  "favorite": [string,void];
  "photo": [PhotoAction,void];
  "batch": [string[],void];
  "spotlight": [{id:string; mode:"thumb"|"poster"|"preview"},string];
  "focus": [string,void];
  "progress": [string,number[]];
  "dimensions": [string,number[]];
  "localImage": [{name:string;large:boolean;folder:string},string|null];
  "localDetails": [{name:string;folder:string},{width:number;height:number;bytes?:number}|null];
  "localApply": [{name:string;folder:string;monitor?:string;lock?:boolean},void];
  "remove": [{names:string[];folder:string},void];
  "tasks": [{action:"cancel"|"pause"|"remove"|"retry"|"reveal"; ids:string[]},void];
  "watch": [boolean,void];
  "videos": [{category:string;query:string;page:number;refresh:boolean}, VideoPage];
  "tags": [null,string[]];
  "clip": [VideoIdentity & {refresh?:boolean},{clip:Clip;saved:boolean}];
  "poster": [{id:number;name:string;cover:string},string];
  "cancelPoster": [number,void];
  "video": [VideoIdentity & {id:number},string];
  "stopPreview": [number,void];
  "nativePreview": [number,void];
  "saveVideo": [VideoIdentity & {save:boolean},boolean];
  "downloadVideo": [{key:string;apply:boolean;monitor?:string},void];
  "reveal": [string,void];
};
export type Command = { [M in keyof Calls]:{method:M;arg:Calls[M][0];id:number} }[keyof Calls];
