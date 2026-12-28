import { DesktopGlass } from "./src/web/DesktopGlass";
import { ReleaseNotes } from "./src/ui/ReleaseNotes";
import { MotionInstall } from "./src/ui/MotionInstall";
import { MotionGallery } from "./src/ui/MotionGallery";
import { GlassSegments } from "./src/ui/GlassSegments";
import { directorySize, repair, initPlayer, motionHidden, imagesSuspended, player, viewer, controlPlayer, watchPlayer,
  refreshPlayer, refreshInventory, inventory, savedVersion, localVersion, importing, importVideos } from "./src/motion";
import { TransferProgress } from "./src/ui/TransferProgress";
import { computed, effect, Image, keymap, mount, perfStats, Scroll, setFpsEnabled, setFpsMode, signal, View, windowSize } from "nsh";
import { Text } from "./src/ui/Text";
import { closeSearch, searchDraft, searchOpen, watchSearch } from "./src/search";
import { SearchBox } from "./src/ui/SearchBox";
import { Application, currentWindow, displays, Tray, Window } from "nsh/desktop";
import { Library } from "wallpaper-native";
import {
  active,
  checking,
  collection,
  checkUpdate,
  downloadingUpdate,
  flushHistory,
  jobs,
  saved,
  localFiles,
  localFolder,
  catalog,
  mediaKind,
  videoPage,
  type MediaKind,
  scanLocalFiles,
  installUpdate,
  load,
  month,
  page,
  photos,
  pollTransfers,
  refresh,
  restoreHistory,
  selected,
  source,
  transfers,
  update,
} from "./src/library";
import {
  smoothWheel,
  uiFontSize,
  applied,
  canApply,
  canSetLockScreen,
  configure,
  dailyEnabled,
  loadPreferences,
  monthNames,
  preferences,
  run,
  startup,
  status,
  isError,
  notify,
  reportError,
  retryNotice,
  t,
} from "./src/preferences";
import { Icon } from "./src/ui/Icon";
import { Action, AlertActions } from "./src/ui/Action";
import { desktopBackdrop, GlassDialog, GlassGroup, GlassToolbar, dialogClass, glass, opaqueMaterials, windowBlurRadius } from "./src/ui/Glass";
import { ToolbarChoice } from "./src/ui/WallpaperOptions";
import { Gallery, Preview } from "./src/ui/Gallery";
import { LocalGallery, localDialog } from "./src/ui/LocalGallery";
import { DownloadCenter } from "./src/ui/DownloadCenter";
import { languages, Region, Settings } from "./src/ui/Settings";

function FrameCounter() {
  const nativeReading = signal<number | null>(null);
  const useProfiler = Library.windowFrameRate(true) === -1;
  effect(() => {
    if (!useProfiler) {
      const timer = setInterval(() => nativeReading.set(Library.windowFrameRate(false)), 1000);
      return () => clearInterval(timer);
    }
    setFpsMode("hidden");
    setFpsEnabled(true);
    return () => setFpsEnabled(false);
  });
  const reading = computed(() => {
    const fps = useProfiler ? perfStats()?.fps : nativeReading();
    return fps != null && fps >= 0 ? String(Math.round(fps)) : "";
  });
  return <View testID="toolbar-fps" class="h-7 w-10 shrink-0 items-center justify-center"
    desktop={{ windowDrag: true }}>
    <If when={reading() !== ""}>
      <Text testID="toolbar-fps-value" accessibilityLabel={reading() + " FPS"}
        class="text-xs text-muted-foreground">{reading()}</Text>
    </If>
  </View>;
}

const destinations = [
  { key: "home", icon: "house", label: "Home" },
  { key: "favorites", icon: "heart", label: "Favorites" },
  { key: "local", icon: "images", label: "Local library" },
  { key: "downloads", icon: "arrow-down-to-line", label: "Download center" },
  { key: "settings", icon: "settings-2", label: "Settings" },
] as const;
const confirmingExit = signal(false);
let requestWindowClose = () => confirmingExit.set(true);
function UpdateAction(props: { open: () => void; wrapLabel?: boolean }) {
  const staged = () => update()?.state === "staged";
  return <Action small id="toolbar-update" icon={staged() ? "rotate-ccw" : "arrow-down-to-line"}
    row={staged()} wrapLabel={props.wrapLabel}
    label={t(staged() ? "Restart to finish updating" : downloadingUpdate() ? "Download progress" : "Update available")}
    press={props.open} />;
}
function UpdateProgress(props: { bytes?: number }) {
  const row = computed(() => transfers().find((tr) => tr.update && tr.state === "active"));
  const total = () => row()?.total || props.bytes || 0;
  const received = () => row()?.received || 0;
  const speed = () => row()?.speed || 0;
  const remaining = () =>
    speed() && total() ? Math.ceil(Math.max(0, total() - received()) / speed()) + " s" : "…";
  return (
    <View class="gap-1">
      <TransferProgress label={t("Download progress")} received={received()} total={row() ? total() : undefined} />
      <Text class="text-xs text-muted-foreground">
        {(received() / 1048576).toFixed(1)} / {(total() / 1048576).toFixed(1)} MiB
        {" · "}
        {t("Speed")} {Math.round(speed() / 1024)} KiB/s
        {" · "}
        {t("Remaining")} {remaining()}
      </Text>
    </View>
  );
}

type Route = { media?: MediaKind; key: ReturnType<typeof page>; month: string; collection: ReturnType<typeof collection> };
const history: Route[] = [{ key: "home", month: "", collection: "bing" }];
const cursor = signal(0),
  latest = signal(0);

function App() {
  const win = currentWindow();
  const browser = signal(Library.surfaceAvailable());
  const documentReady = signal(false);
  const activated = signal(false);
  function nativeFallback(reason:string) {
    if(!browser())return;
    browser.set(false);
    void Library.logError("WebView · "+reason).catch(()=>{});
  }
  const galleryArea = computed(() => {
    const { width, height } = windowSize();
    return Math.max(1, Math.ceil((width * height) / 1_000_000));
  });
  let appliedArea = 0;
  effect(() => {
    const area = galleryArea();
    if (area === appliedArea) return;
    const apply = () => {
      Library.galleryViewport(area);
      appliedArea = area;
    };
    // Grow before new rows appear. Shrink only when the resize has settled.
    if (area > appliedArea) return apply();
    const timer = setTimeout(apply, 250);
    return () => clearTimeout(timer);
  });
  let cancelExit: import("nsh").ViewRef | undefined;
  const showUpdate = signal(false);
  const installed = signal<{ version: string; cn: boolean; text: string } | null>(null);
  effect(() => {
    let revision = 0;
    async function readAppearance() {
      const request = ++revision;
      try {
        const value = await Library.opaqueMaterials();
        if (request === revision) opaqueMaterials.set(value);
      } catch (error) { reportError(error); }
    }
    readAppearance();
    const stop = win.on("focusChange", ({ focused }) => { if (focused) readAppearance(); });
    return () => { ++revision; stop(); };
  });

  const inGallery = () => page() === "home" || page() === "month" || page() === "favorites";
  const isLibrary = () => page() === "favorites" || page() === "local";
  const saveTray = signal(false);
  // Reading reactive state here would remount App at every window resize.
  let minimized = false;
  let hidden = false;
  function visibility() {
    const away = hidden || minimized;
    if (away === motionHidden()) return;
    motionHidden.set(away);
    if (!away) {
      if (preferences()) activated.set(true);
      imagesSuspended.set(false);
      if (player().key) void refreshPlayer().catch(reportError);
    }
  }
  effect(() => win.on("modeChange", event => {
    minimized = event.minimized;
    visibility();
  }));
  effect(() => {
    if (!motionHidden()) return;
    // Avoid decoder churn for a quick task switch. Drop hidden leases before
    // evicting decoded pixels. The desktop player has its own lifetime.
    const grace = setTimeout(() => imagesSuspended.set(true), 420);
    const trim = setTimeout(() => Library.trimImages(), 600);
    return () => { clearTimeout(grace); clearTimeout(trim); };
  });
  const show = () => {
    hidden = minimized = false;
    visibility();
    win.show();
    win.focus();
  };
  const canHide = () => !!preferences()?.background_resident_enabled && Library.trayAvailable();
  const hide = () => {
    hidden = true;
    visibility();
    win.hide();
  };
  async function rememberTray() {
    if (saveTray() || !Library.trayAvailable()) return;
    saveTray.set(true);
    try {
      await configure({background_resident_enabled:true});
      if (canHide() && confirmingExit()) {
        confirmingExit.set(false);
        hide();
      }
    } catch (error) {
      confirmingExit.set(false);
      reportError(error);
    } finally { saveTray.set(false); }
  }
  requestWindowClose = () => {
    if (canHide()) hide();
    else confirmingExit.set(true);
  };
  const drawer = signal(false),
    sidebarCollapsed = signal(false),
    homeExpanded = signal(true),
    expanded = signal<string[]>([]),
    ready = signal(false);
  const index = computed(() => {
    const byYear = new Map<string, string[]>();
    for (const p of photos()) {
      const year = p.date.slice(0, 4),
        ym = p.date.slice(0, 7);
      let months = byYear.get(year);
      if (!months) {
        months = [];
        byYear.set(year, months);
      }
      if (months[months.length - 1] !== ym) months.push(ym);
    }
    return [...byYear.entries()];
  });
  function visit(route: Route) {
    closeSearch();
    collection.set(route.collection);
    month.set(route.month);
    mediaKind.set(route.media ?? "images");
    page.set(route.key);
    drawer.set(false);
  }
  const stillCount = (key: Route["key"]) => key === "local" ? localFiles().length : saved().length;
  const videoTotal = (key: Route["key"]) => key === "local" ? inventory().local : inventory().saved;
  function go(key: Route["key"], ym = month(), kind = collection(), media?: MediaKind) {
    if (key === "favorites" || key === "local") {
      media ??= key === page() ? mediaKind() :
        videoTotal(key) && (!stillCount(key) || videoPage()) ? "videos" : "images";
    }
    if (key === page() && (!media || media === mediaKind()) && kind === collection() && (key !== "month" || ym === month())) {
      drawer.set(false);
      return;
    }
    history.splice(cursor() + 1, history.length, { key, month: ym, collection: kind, media });
    cursor.set(history.length - 1);
    latest.set(cursor());
    visit(history[cursor()]);
  }
  const goVideos = (key:"local"|"favorites") => {
    closeSearch();
    go(key,month(),collection(),"videos");
  };
  const importLocal = (dropped?:string[]) => {
    const route = history[cursor()];
    void importVideos(() => {
      if (history[cursor()]!==route || viewer() || selected() || localDialog() || confirmingExit()) return false;
      goVideos("local");
      return true;
    },dropped);
  };
  const selectMedia = (kind:MediaKind) => {
    closeSearch();
    mediaKind.set(kind);
    history[cursor()].media=kind;
  };
  function travel(delta: number) {
    const next = cursor() + delta;
    if (next < 0 || next >= history.length) return;
    cursor.set(next);
    visit(history[next]);
  }
  watchSearch();
  watchPlayer();
  const composingSearch = signal(false);
  let searchField: import("nsh").InputRef | undefined;
  let searchOpener: import("nsh").ViewRef | undefined;
  function startSearch() {
    if (!inGallery() && page() !== "local" && page() !== "motion") go("home");
    drawer.set(false);
    if (!searchOpen()) searchOpen.set(true);
    else {
      searchField?.focus();
      searchField?.setSelection(0, searchDraft().length);
    }
  }
  function endSearch() {
    closeSearch();
    searchOpener?.focus();
  }
  effect(() => {
    if (browser() || selected() || viewer() || localDialog() || repair() || confirmingExit() || installed() || showUpdate()) return;
    return keymap.bind("mod+f", startSearch);
  });
  effect(() => {
    if (!searchOpen() || composingSearch() || selected() || viewer() || localDialog() || repair() || confirmingExit() || installed() || showUpdate()) return;
    return keymap.bind("escape", endSearch, { when: "always", forFocus: true });
  });
  Application.on("reopen", show);
  run(scanLocalFiles);
  effect(() => {
    void localFolder(); void localVersion(); void savedVersion();
    const timer = setTimeout(() => run(refreshInventory), 30);
    return () => clearTimeout(timer);
  });
  run(async () => canApply.set(await Library.canApplyWallpaper()));
  run(async () => canSetLockScreen.set(await Library.canApplyLockScreen()));
  Application.on("quit", flushHistory);
  effect(() => {
    const settings = preferences();
    if (
      !settings ||
      !settings.background_resident_enabled ||
      !Library.trayAvailable()
    ) {
      Tray.set(null);
      return;
    }
    Tray.set({
      tooltip: t("Wallpaper library"),
      onClick: show,
      menu: [
        { label: t("Open main window"), onSelect: show },
        ...(player().key ? [
          { label: t(player().paused ? "Resume live wallpaper" : "Pause live wallpaper"), onSelect: () => void controlPlayer(false) },
          { label: t("Stop live wallpaper"), onSelect: () => void controlPlayer(true) },
        ] : []),
        {
          label: t("Startup"),
          checked: settings.startup_enabled,
          disabled: settings.periodic_task_enabled,
          onSelect: () => run(() => startup(!settings.startup_enabled)),
        },
        {
          label: t("Run in background / show tray icon"),
          checked: settings.background_resident_enabled,
          onSelect: () => {
            show();
            run(() => configure({ background_resident_enabled: !settings.background_resident_enabled }));
          },
        },
        {
          label: t("Change wallpaper daily"),
          checked: settings.auto_wallpaper_enabled,
          onSelect: () =>
            run(() => configure({ auto_wallpaper_enabled: !settings.auto_wallpaper_enabled }, true)),
        },
        { label: t("Change once now"), onSelect: () => run(() => Library.changeNow()) },
        { type: "separator" },
        { label: t("Exit"), onSelect: () => Application.quit() },
      ],
    });
  });
  effect(() => {
    if (!active().length && !downloadingUpdate()) return;
    const start = setTimeout(pollTransfers, 0);
    const timer = setInterval(pollTransfers, 250);
    return () => { clearTimeout(start); clearInterval(timer); };
  });
  run(async () => {
    await load();
    ready.set(true);
    run(restoreHistory);
    run(initPlayer);
    if (photos()[0]) expanded.set([photos()[0].date.slice(0, 4)]);
    if (photos().length)
      setTimeout(() => {
        run(() => Library.repairTasks());
        run(async () => {
          const error = await Library.lastUpdateError();
          if (error) reportError(error);
          const notes = await Library.installedNotes();
          if (notes) installed.set(JSON.parse(notes));
        });
      }, 0);
    if (source()) {
      void refresh();
    }
  });
  run(async () => {
    try {
      await loadPreferences();
    } catch (error) {
      nativeFallback("Unable to read the desktop preferences");
      throw error;
    }
    if (Library.backgroundLaunch() && canHide()) hide();
    else activated.set(true);
  });
  const automaticUpdates = computed(() => preferences()?.auto_update_enabled ?? !!preferences());
  effect(() => {
    const enabled = automaticUpdates();
    const provider = source();
    if (!ready() || !provider || !enabled) return;
    let current = true;
    const check = async () => {
      await checkUpdate(false, true);
      if (current && source() === provider && update()?.state === "available") await checkUpdate(true, true);
    };
    void Promise.resolve().then(() => {
      if (current) void check();
    });
    const timer = setInterval(() => void check(), 6 * 60 * 60 * 1000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  });
  let dailyBusy = false;
  let lastDaily: string | undefined;
  const dailySchedule = computed(() => {
    const s = preferences();
    return s?.auto_wallpaper_enabled && dailyEnabled() ? s.auto_wallpaper_hour + ":" + s.auto_wallpaper_minute : "";
  });
  effect(() => {
    if (!dailySchedule()) return;
    lastDaily ??= preferences()?.last_daily_wallpaper_completion ?? "";
    let watching = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        if (!dailyBusy) {
          dailyBusy = true;
          try {
            const marker = await Library.tickDaily();
            if (marker && marker !== lastDaily && preferences()?.auto_wallpaper_enabled && dailyEnabled()) {
              lastDaily = marker;
              notify(t("Applied"));
              if (preferences()?.auto_wallpaper_exit_after_done) Application.quit();
            }
          } finally {
            dailyBusy = false;
          }
        }
      } finally {
        if (watching) timer = setTimeout(() => run(tick), 60000 - Date.now() % 60000);
      }
    };
    run(tick);
    return () => { watching = false; clearTimeout(timer); };
  });
  effect(() => {
    if (!ready() || !source()) return;
    const timer = setInterval(() => void refresh(), 30 * 60 * 1000);
    return () => clearInterval(timer);
  });
  // A portable upgrade is healthy only once its actual foreground has
  // rendered or a valid background launch has finished loading the library.
  let acknowledged=false;
  effect(()=>{
    if(acknowledged || !ready() || !photos().length)return;
    if(browser() && !documentReady() && !motionHidden())return;
    acknowledged=true;
    setTimeout(()=>Library.windowReady(),0);
  });
  const narrow = () => windowSize().width < 800;
  const expandedRail = () => (narrow() ? drawer() : !sidebarCollapsed());
  const sidebarWidth = () =>
    expandedRail()
      ? Math.min(
          windowSize().width * 0.42,
          Math.max(166, Math.min(260, t("Bing Wallpaper Library").length * uiFontSize() * 0.58 + 56)),
        )
      : 46;
  const brand = Library.brandIcon();
  // Let a long translation occupy the full content width under the title bar
  // when navigation, the FPS counter and the OS caption buttons share a narrow window.
  const separateSearch = () => windowSize().width - sidebarWidth() - win.titleBar().right < 536;
  const searchBox = () => <SearchBox composing={state => composingSearch.set(state)} input={node => { searchField = node; }} close={endSearch} />;
  const wrapUpdate = () => update()?.state === "staged" &&
    windowSize().width - sidebarWidth() - win.titleBar().right < 264 + (searchOpen() && !separateSearch() ? 300 : 0) + t("Restart to finish updating").length * uiFontSize() * 0.8;
  const bingTotal = computed(() => catalog().reduce((n,p)=> n + (p.id ? 0 : 1),0));
  const badgeCount = (id: string) =>
    ({
      home: photos().length,
      favorites: saved().length + inventory().saved,
      local: localFiles().length + inventory().local,
      downloads: jobs().length,
    })[id];
  const title = () =>
    page() === "month"
      ? month()
      : t(
          page() === "home"
            ? "Wallpaper library"
            : destinations.find((d) => d.key === page())?.label || "Home",
        );
  const native = () => (
    <View
      testID="window-surface"
      class="flex-1 text-xs text-foreground"
      style={{ ...glass("canvas"), filter: windowBlurRadius() ? `blur(${windowBlurRadius()}px)` : undefined }}
    >
      <View class="flex-1 flex-row">
        <If when={sidebarWidth() > 0}>
          <View
            testID="navigation-rail"
            class="shrink-0"
            style={{ width: sidebarWidth(), paddingTop: win.titleBar().left > 0 ? win.titleBar().height : 0 }}
          >
            <View
              testID="sidebar-brand"
              class={(windowSize().height < 260 ? "min-h-7" : "min-h-10") + " shrink-0 flex-row items-center gap-2 px-2"}
              desktop={{ windowDrag: true }}
            >
              <Image
                src={brand}
                accessibilityLabel={t("Bing Wallpaper Library")}
                style={{ width: 28, height: 28, objectFit: "contain" }}
              />
              <If when={expandedRail()}>
                <Text class="min-w-0 flex-1 text-xs font-bold text-foreground">
                  {t("Bing Wallpaper Library")}
                </Text>
              </If>
            </View>
            <Scroll smoothWheel={smoothWheel()} testID={expandedRail() ? "sidebar" : "sidebar-icons"} class="flex-1">
            <View class={windowSize().height < 260 ? "px-2" : "gap-1 px-2 py-1"}>
              <Action navigation row={expandedRail()} id="nav-home" icon="house" label={t("Home")}
                count={expandedRail() ? badgeCount("home") : undefined}
                disclosure={expandedRail() ? homeExpanded() : undefined}
                selected={page() === "home" && !(expandedRail() && homeExpanded())}
                press={() => {
                  if (!expandedRail()) {
                    go("home");
                    if (narrow()) drawer.set(true); else sidebarCollapsed.set(false);
                    homeExpanded.set(true);
                  } else if (page() === "home") homeExpanded.set(!homeExpanded());
                  else { go("home"); homeExpanded.set(true); }
                }} />
              <If when={expandedRail() && homeExpanded()}>
                <View class="ml-4 border-l border-sidebar-border pl-1">
                  <Each of={["bing", "spotlight"] as const}>{(kind) =>
                    <Action navigation row id={"collection-" + kind()} wrapLabel count={kind() === "bing" ? bingTotal() : catalog().length - bingTotal()}
                      label={t(kind() === "bing" ? "Bing wallpapers" : "Spotlight wallpapers")}
                      selected={page() === "home" && collection() === kind()}
                      press={() => go("home", "", kind())} />
                  }</Each>
                  <Action navigation row id="collection-motion" count={directorySize()} wrapLabel label={t("Live wallpapers")} selected={page() === "motion"}
                    press={() => go("motion")} />
                </View>
              </If>
              <If when={!expandedRail() || !homeExpanded()}>
                <Action navigation row={expandedRail()} id="nav-motion" count={expandedRail() ? directorySize() : undefined} icon="video-frame" label={t("Live wallpapers")}
                  selected={page() === "motion"} press={() => go("motion")} />
              </If>
              <Each of={destinations.slice(1, 4)}>
                {(entry) => (
                  <Action navigation
                    count={expandedRail() ? badgeCount(entry().key) : undefined}
                    row={expandedRail()}
                    icon={entry().icon}
                    id={"nav-" + entry().key}
                    selected={page() === entry().key}
                    label={t(entry().label)}
                    press={() => go(entry().key)}
                  />
                )}
              </Each>
            </View>
            <If when={expandedRail()}>
              <Text class="border-t border-sidebar-border px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground">
                {t("Archive")}
              </Text>
              <View class="px-2">
                <Each of={index()}>
                  {(group) => (
                    <View>
                      <Action navigation
                        row
                        icon={expanded().includes(group()[0]) ? "chevron-down" : "chevron-right"}
                        id={"year-" + group()[0]}
                        label={group()[0]}
                        press={() => {
                          const y = group()[0];
                          expanded.update((years) =>
                            years.includes(y) ? years.filter((v) => v !== y) : [...years, y],
                          );
                        }}
                      />
                      <If when={expanded().includes(group()[0])}>
                        <View class="ml-4 border-l border-sidebar-border pl-1">
                          <Each of={group()[1]}>
                            {(ym) => (
                              <Action navigation
                                row
                                id={"month-" + ym()}
                                label={ym()}
                                shortLabel={t(monthNames[Number(ym().slice(5)) - 1])}
                                selected={page() === "month" && month() === ym()}
                                press={() => {
                                  go("month", ym());
                                }}
                              />
                            )}
                          </Each>
                        </View>
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            </If>
            </Scroll>
            <View class={"border-t border-sidebar-border " + (windowSize().height < 260 ? "px-2" : "p-2")}>
              <Action navigation
                row={expandedRail()}
                icon="settings-2"
                id="nav-settings"
                selected={page() === "settings"}
                label={t("Settings")}
                press={() => go("settings")}
              />
            </View>
          </View>
        </If>
        <View class="flex-1 min-w-0">
          <View
            testID="window-toolbar"
            class="shrink-0 flex-row items-center gap-1"
            style={{
              height: Math.max(32, win.titleBar().height),
              paddingRight: win.titleBar().right,
              paddingLeft: Math.max(12, win.titleBar().left - sidebarWidth() + 8),
            }}
          >
            <GlassToolbar id="navigation-glass" titlebar label={t("Navigation")}>
              <Action navigation
                icon="chevron-left"
                id="nav-back"
                small
                label={t("Back")}
                disabled={cursor() === 0}
                press={() => travel(-1)}
              />
              <Action navigation
                icon="chevron-right"
                id="nav-forward"
                small
                label={t("Forward")}
                disabled={cursor() >= latest()}
                press={() => travel(1)}
              />
              <Action navigation
                icon="panel-left"
                id="navigation"
                small
                label={t("Show/hide sidebar")}
                press={() => (narrow() ? drawer.set(!drawer()) : sidebarCollapsed.set(!sidebarCollapsed()))}
              />
              <ToolbarChoice id="theme" icon="palette" label={t("Theme")}
                value={preferences()?.theme_preference ?? "system"}
                items={(["system", "light", "dark"] as const).map((id) => ({
                  value: id, title: t(id === "system" ? "Follow system" : id === "light" ? "Light" : "Dark"),
                }))}
                choose={(id) =>
                  run(() => configure({ theme_preference: id as "system" | "light" | "dark" }))
                }
              />
              <ToolbarChoice id="language" icon="languages" label={t("Language")}
                items={languages.map(([value, label]) => ({ value, title: t(label) }))}
                value={preferences()?.language ?? "system"}
                choose={(id) => run(() => configure({ language: id }))} />
              <If when={preferences()?.show_fps === true && !motionHidden()}><FrameCounter /></If>
              <Action navigation id="toolbar-search" small icon="search" selected={searchOpen()}
              buttonRef={node => { searchOpener = node; }}
              label={t("Search wallpapers") + " (Ctrl+F)"}
              press={() => searchOpen() ? endSearch() : startSearch()} />
            </GlassToolbar>
            <If when={searchOpen() && !separateSearch()}>
              <View class="min-w-0 shrink flex-row" style={{ width: 304 }}>{searchBox()}</View>
            </If>
            <View class="flex-1 h-full" desktop={{ windowDrag: true }} />
            <If when={!!update() && !wrapUpdate()}>
              <UpdateAction open={() => showUpdate.set(true)} />
            </If>
          </View>
          <If when={searchOpen() && separateSearch()}>
            <View class="shrink-0 flex-row px-3 py-1">{searchBox()}</View>
          </If>
          <If when={wrapUpdate()}>
            <View class="shrink-0 flex-row justify-end px-2">
              <UpdateAction wrapLabel open={() => showUpdate.set(true)} />
            </View>
          </If>
          <View class="flex-1 gap-2 p-3" testID="media-pane"
            onFileDrop={({uris}) => {
              if ((page()==="local" || page()==="motion") && uris.length && !viewer() && !localDialog()) importLocal(uris);
            }}>
            <If when={page() !== "home" && page() !== "motion" && page() !== "settings"}>
              <View class="shrink-0 flex-row flex-wrap items-center gap-2">
                <Text testID="page-title" class="min-w-0 py-1 text-base font-semibold text-foreground">{title()}</Text>
                <If when={isLibrary()}>
                  <GlassSegments label={t("Media type")} options={["images","videos"] as const} value={mediaKind()}
                    title={kind => t(kind==="videos" ? "Videos" : "Images") + " · " + (kind==="videos" ? videoTotal(page()) : stillCount(page()))}
                    itemId={kind => "library-"+kind} select={selectMedia} />
                  <If when={page()==="local"}>
                    <View class="flex-1" />
                    <GlassToolbar label={t("Local library")}>
                      <If when={videoPage()}>
                        <Action icon="refresh-cw" id="scan-videos" label={t("Refresh")}
                          press={() => localVersion.update(v => v+1)} />
                        <Action icon="folder-open" id="open-video-folder" label={t("Open folder")}
                          press={() => run(() => Library.openLocation("folder"))} />
                      </If>
                      <Action id="import-video" icon="plus" withLabel={windowSize().width - sidebarWidth() > 640 * uiFontSize()/12}
                        disabled={importing()} label={t(importing() ? "Importing videos" : "Import videos")}
                        press={() => importLocal()} />
                    </GlassToolbar>
                  </If>
                </If>
              </View>
            </If>
            <If when={!ready()}>
              <Text class="text-xs">{t("Loading wallpaper list...")}</Text>
            </If>
            <If when={ready() && !source() && page() !== "motion" && page() !== "settings"}>
              <Region />
            </If>
            <If when={inGallery() && !videoPage()}>
              <Gallery sidebarWidth={sidebarWidth()} covered={motionHidden() || confirmingExit() || !!installed() || (showUpdate() && !!update())} />
            </If>
            <If when={videoPage()}>
              <MotionGallery sidebarWidth={sidebarWidth()} navigate={goVideos} importLocal={() => importLocal()} />
            </If>
            <If when={page() === "local" && !videoPage()}>
              <LocalGallery sidebarWidth={sidebarWidth()} />
            </If>
            <If when={page() === "downloads"}>
              <DownloadCenter />
            </If>
            <If when={page() === "settings" && !!preferences()}>
              <Settings />
            </If>
            <If when={!!status()}>
              <View
                testID="glass-status" class="flex-row items-center gap-2 rounded-2xl px-2 py-1"
                style={glass("floating")}
                accessibilityLiveRegion={isError() ? "assertive" : "polite"}
              >
                <Icon
                  name={isError() ? "circle-alert" : "circle-check"}
                  ink={isError() ? "destructive" : "muted-foreground"}
                />
                <Text
                  testID={applied() && status() === t("Applied") ? "applied" : "status"}
                  class="flex-1 text-xs text-foreground"
                >
                  {status()}
                </Text>
                <GlassGroup.Provider value={true}>
                <If when={retryNotice()}>
                  {(retry) => (
                    <Action
                      icon="rotate-ccw"
                      id="retry-status"
                      label={t("Retry")}
                      press={() => {
                        const action = retry();
                        notify("");
                        action();
                      }}
                    />
                  )}
                </If>
                <Action id="dismiss-status" icon="x" label={t("Close")} press={() => notify("")} />
                </GlassGroup.Provider>
              </View>
            </If>
          </View>
        </View>
      </View>
      <If when={!imagesSuspended() ? selected() : null}>{(photo) => <Preview photo={photo()} />}</If>
      <If when={showUpdate() ? update() : null}>
        {(item) => (
          <GlassDialog
            open
            class={dialogClass}
            backdropStyle={glass("scrim")}
            style={{width:Math.min(490,windowSize().width-32),alignSelf:"center"}}
            accessibilityLabel={t("Update available") + " · " + item().version}
            onOpenChange={({ open }) => {
              if (!open) showUpdate.set(false);
            }}
          >
            <View class="gap-3 p-4">
              <Text class="text-sm font-semibold text-foreground">
                {t("Update available")} · {item().version}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {[source(),item().minimum,item().bytes ? (item().bytes!/1048576).toFixed(1)+" MiB" : ""].filter(Boolean).join(" · ")}
              </Text>
              <If when={item().notes}>
                {(text) => <ReleaseNotes text={text()} reserve={downloadingUpdate()?252:198} />}
              </If>
              <If when={downloadingUpdate()}>
                <UpdateProgress bytes={item().bytes} />
              </If>
              <View class="flex-row flex-wrap gap-2">
                <Action label={t("Later")} press={() => showUpdate.set(false)} />
                <Action
                  icon="external-link"
                  label={t("View release notes")}
                  press={() => run(() => Library.openLocation("releases"))}
                />
                <Action
                  primary
                  disabled={checking()}
                  label={t(item().state === "staged" ? "Restart to update" : "Download")}
                  press={() => {
                    if (item().state === "staged") void installUpdate();
                    else void checkUpdate(true);
                  }}
                />
              </View>
            </View>
          </GlassDialog>
        )}
      </If>
      <If when={installed()}>
        {(item) => (
          <GlassDialog
            open
            class={dialogClass}
            accessibilityLabel={(item().cn ? "更新内容" : "What’s new") + " · " + item().version}
            style={{ width: Math.min(490, windowSize().width - 32), alignSelf: "center" }}
            backdropStyle={glass("scrim")}
            onOpenChange={({ open }) => {
              if (!open) installed.set(null);
            }}
          >
            <View class="gap-3 p-5">
              <View class="flex-row items-center gap-3">
                <Image src={brand} style={{width:36,height:36}} />
                <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">
                  {item().cn ? "更新内容" : "What’s new"} · {item().version}
                </Text>
              </View>
              <ReleaseNotes text={item().text || (item().cn ? "已更新到此版本。" : "Updated to this version.")} reserve={164} />
              <View class="flex-row justify-end">
                <Action id="close-notes" primary label={item().cn ? "完成" : "Done"} press={() => installed.set(null)} />
              </View>
            </View>
          </GlassDialog>
        )}
      </If>
      <MotionInstall />
      <If when={confirmingExit()}>
        <GlassDialog
          open
          class={dialogClass}
          role="alertdialog"
          accessibilityLabel={t("Exit application")}
          onOpen={() => cancelExit?.focus()}
          backdropStyle={glass("scrim")}
          onOpenChange={({ open }) => {
            if (!open) confirmingExit.set(false);
          }}
        >
          <Scroll smoothWheel={smoothWheel()} style={{ maxHeight: Math.max(48, windowSize().height - 32) }}>
            <View testID="exit-prompt" class="gap-4 p-4">
              <View class="flex-row items-center gap-3">
                <Image src={brand} style={{ width: 36, height: 36 }} />
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="text-sm font-semibold text-foreground">{t("Quit wallpaper library?")}</Text>
                  <If when={active().length > 0}>
                    <Text class="text-xs text-muted-foreground">{t("Active")} · {active().length}</Text>
                  </If>
                </View>
              </View>
              <AlertActions actions={[
                { id: "cancel-exit", buttonRef: node => { cancelExit = node; },
                  label: t("Cancel"), press: () => confirmingExit.set(false) },
                ...(Library.trayAvailable() ? [{
                  id: "minimize-to-tray", label: t("Minimize to tray"), disabled: saveTray(), press: () => void rememberTray(),
                }] : []),
                { id: "confirm-exit", primary: true, label: t("Exit application"), press: () => Application.quit() },
              ]} />
            </View>
          </Scroll>
        </GlassDialog>
      </If>
    </View>
  );
  // A single WebView occupies the client area. No native dialog or menu
  // is drawn on top of it. The caption remains an OS drag/resize surface.
  const actions = {
    go: (route: import("./src/contracts").Calls["page"][0]) => go(route.key,route.month,route.collection,route.media),
    travel,
    importFiles: importLocal,
    closeNotes: () => installed.set(null),
    exit: (answer: import("./src/contracts").Calls["exit"][0]) => {
      if(answer==="ask") requestWindowClose();
      else if(confirmingExit() && !saveTray()){
        if(answer==="cancel")confirmingExit.set(false);
        if(answer==="tray")void rememberTray();
        if(answer==="quit")Application.quit();
      }
    },
  };
  return <If when={browser() && !viewer()} else={native()}>
    <If when={activated()}>
      <DesktopGlass ready={ready()} fail={nativeFallback} actions={actions} useNative={()=>browser.set(false)}
        back={cursor()>0} forward={cursor()<latest()} installed={installed()}
        exit={{confirm:confirmingExit(),saving:saveTray()}} painted={()=>documentReady.set(true)}/>
    </If>
  </If>;
}
function initialSize() {
  const work = displays().find((display) => display.primary)?.visibleBounds.size;
  const fit = (wanted: number, available?: number) =>
    available && available > 16 ? Math.min(wanted, Math.floor(available) - 16) : wanted;
  return { width: fit(1160, work?.width), height: fit(780, work?.height) };
}

mount(() => (
  <Window
    id="main"
    backdrop={desktopBackdrop}
    title="必应每日壁纸库"
    defaultSize={initialSize()}
    defaultPosition="center"
    restoreBounds={false}
    titleBar={{ style: "hidden", height: 32 }}
    closeOnPress={false}
    onClosePress={() => requestWindowClose()}
  >
    {App}
  </Window>
));
