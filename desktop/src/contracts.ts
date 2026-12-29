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
