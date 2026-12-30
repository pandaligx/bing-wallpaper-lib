import { requestVideoRemoval } from "./VideoRemoval";
import { computed, effect, linkedSignal, List, signal, View, windowSize } from "nsh";
import type { ListRef, ViewRef } from "nsh";
import { appendList, type AppendList } from "../appendList";
import { Button } from "nsh/base";
import { page as currentPage } from "../library";
import { Motion } from "wallpaper-native";
import { directorySize, friendly, localVersion, imported, importing, imagesSuspended, motionHidden, refreshDirectory, refreshInventory, motionError, nextRequest, savedVersion, videoCount,
  viewer, player, playerBusy, controlPlayer, cardId, refreshPlayer, type Topic, type VideoCard, type VideoPage } from "../motion";
import { closeSearch, query } from "../search";
import { motionSearch, motionTopic, smoothWheel, t, uiFontSize } from "../preferences";
import { Thumbnail } from "./Thumbnail";
import { Text } from "./Text";
import { Action, BackToTop } from "./Action";
import { GlassToolbar, captionShade, glass, PhotoLens } from "./Glass";
import { Icon } from "./Icon";
import { MotionPicker } from "./MotionPicker";
import { MotionViewer } from "./MotionViewer";
import { columns } from "./Gallery";

// Cached catalogue navigation is kept separate from Bing's date/month history.
const groups = signal<Topic[]>([]);
const tags = signal<string[]>([]);
const fetchingTags = signal(false);
const category = signal("home");
const subcategory = signal("");
const shelf = computed(() => currentPage() === "local" ? "local" : currentPage() === "favorites" ? "saved" : "");
const isTag = (name: string) => name.startsWith("tag:");
const label = (tag: string) => tag.replace(/^tag:/, "").split("-").map(s => s.slice(0,1).toUpperCase() + s.slice(1)).join(" ");
const group = computed(() => groups().find(item => item.key === category()));
const scope = computed(() => shelf() || subcategory() || category());
const memory = new Map<string, { items: AppendList<VideoCard>; total: number; at: number; more: boolean; page: number; stale: boolean; time: number }>();

// Also invoked when this page is no longer mounted. Keep the selected
// screen, query and scroll anchor. Obsolete topic pages can be read again.
export function trimMotionPages() {
  memory.clear();
  if (!isTag(subcategory())) tags.set([]);
}

async function fetchTags() {
  if (tags().length || fetchingTags()) return;
  fetchingTags.set(true);
  try { tags.set(await Motion.tags()); }
  catch (error) { motionError(error, () => void fetchTags()); }
  finally { fetchingTags.set(false); }
}
function select(key: string, child = "") {
  closeSearch();
  category.set(key);
  subcategory.set(child);
}
function browseTag(key: string) {
  const name = isTag(key) ? key : "tag:" + key;
  const parent = groups().find(item => item.children.some(child => child.key === name));
  if (groups().some(item => item.key === name)) select(name);
  else if (parent) select(parent.key, name);
  else select("home", name);
}
type Shortcuts = {navigate:(page:"favorites"|"local")=>void;importLocal:()=>void};
function CardsHeader(props: Shortcuts & { width:number; stale:boolean; busy:boolean; refresh:()=>void }) {
  const narrow = () => props.width < 425 * uiFontSize()/12;
  const choices = computed(() => [
    { title:t("Featured"), value:"home" },
    { title:"4K", value:"4k" },
    { title:t("All videos"), value:"index" },
    ...groups().map(item => ({ value:item.key, title:motionTopic(item.key,item.title), keywords:[item.title, item.key.slice(4)] })),
  ]);
  const children = computed(() => {
    const active = group();
    const topics = active?.children ?? [];
    const currentKeys = new Set(topics.map(row => row.key));
    if (active) currentKeys.add(active.key);
    const more = tags().map(name => {
      const text = label(name);
      return { value:isTag(name) ? name : "tag:" + name, title:motionTopic(name,text), keywords:[name, text] };
    }).filter(item => !currentKeys.has(item.value));
    if (!active && subcategory() && !more.some(row => row.value === subcategory())) {
      more.unshift({ value:subcategory(), title:motionTopic(subcategory(),label(subcategory())), keywords:[subcategory()] });
    }
    if (!active) return [{ title:t("All tags"), value:"*" }, ...more];
    const additional = t("More tags");
    return [
      { title:t("All in category"), value:"*" },
      ...topics.map(item => ({ value:item.key, title:motionTopic(item.key,item.title), keywords:[item.title, item.key.slice(4)] })),
      ...more.map(item => ({ ...item, group:additional })),
    ];
  });
  const controls = () => <GlassToolbar label={t("Live wallpapers")} id="motion-actions">
    <Action small id="motion-import" icon="plus" label={t(importing() ? "Importing videos" : "Import videos")}
      disabled={importing()} press={props.importLocal} />
    <Action small id="motion-saved" icon="heart" label={t("Favorites")} press={() => props.navigate("favorites")} />
    <Action small id="motion-local" icon="hard-drive" label={t("Local library")} press={() => props.navigate("local")} />
    <Action small id="motion-refresh" icon="refresh-cw" label={t("Refresh wallpaper list")}
      disabled={props.busy} press={props.refresh} />
  </GlassToolbar>;
  const field = () => Math.min(185 * uiFontSize()/12, Math.max(62,
    (props.width - (narrow() ? 18 : 169)) / 2));
  return <View class="gap-1">
    <If when={!shelf()}>
    <View class="flex-row items-center gap-2">
      <MotionPicker id="motion-category" label={t("Categories")} value={category()}
        items={choices()} choose={value => select(value)} width={field()} />
      <MotionPicker id="motion-topic" label={t("All tags")} value={subcategory() || "*"}
        items={children()} searchable prepare={() => void fetchTags()}
        choose={value => {
          if (value === "*") select(category());
          else if (group()?.children.some(item => item.key === value)) select(category(), value);
          else browseTag(value);
        }} width={field()} />
      <If when={!narrow()}><View class="min-w-0 flex-1"/>{controls()}</If>
    </View>
    <If when={narrow() || props.stale}>
      <View class="min-w-0 flex-row items-center gap-1">
        <If when={props.stale}><Text class="text-xs text-muted-foreground line-clamp-1">{t("Cached results")}</Text></If>
        <View class="min-w-0 flex-1" />
        <If when={narrow()}>{controls()}</If>
      </View>
    </If>
    </If>
    <If when={player().key || player().restorePending}>
      <View class="h-8 flex-row items-center gap-2 rounded-xl pl-3 pr-1" style={glass("strip")}>
        <Icon name="video-frame" size={15} />
        <Text class="min-w-0 flex-1 text-xs text-foreground line-clamp-1">{player().restorePending
          ? t("Saved video unavailable")
          : t(player().recovering ? "Restoring playback" : player().paused ? "Paused" : player().idle ? "Paused automatically" : "Playing on desktop") + " · " + player().title}</Text>
        <Action small id="motion-desktop-toggle" icon={player().restorePending ? "rotate-ccw" : player().paused ? "play" : "pause"} disabled={playerBusy()}
          label={t(player().restorePending ? "Retry" : player().paused ? "Resume live wallpaper" : "Pause live wallpaper")} press={() => void controlPlayer(false)} />
        <Action small id="motion-desktop-stop" icon="stop-video" disabled={playerBusy()} label={t("Stop live wallpaper")} press={() => void controlPlayer(true)} />
      </View>
    </If>
  </View>;
}

function MotionTile(props: { item:VideoCard; nearby:boolean; leading:()=>boolean; open:(card:VideoCard, opener?:ViewRef)=>void; revision:number }) {
  const current = computed(() => cardId(props.item));
  // A scroll can change both ends of the range without moving this card
  // out of it. Keep the same in-flight request across those notifications.
  const nearby = computed(() => props.nearby);
  const hovered = linkedSignal(() => { void current(); return false; });
  const image = linkedSignal(() => { void current(); void imagesSuspended(); return ""; });
  const missing = linkedSignal(() => { void current(); return false; });
  let opener: ViewRef | undefined;
  let loaded: VideoCard | undefined, loadedRevision = -1;
  effect(() => {
    if (imagesSuspended() || motionHidden() || !nearby()) return;
    const item = props.item, id = nextRequest(), revision = props.revision;
    let live = true;
    let started = false;
    // Ignore cells that only fly by during a fling. Cancellation stops both
    // outstanding transfers and requests still waiting for a network slot.
    const start = () => {
      if (!live || (loaded === item && loadedRevision === revision && image() && !missing())) return;
      started = true;
      void Motion.poster(id, item.localKey || item.slug, item.cover).then(src => {
        started = false;
        if (live) {
          loaded = item;
          loadedRevision = revision;
          image.set(src);
          missing.set(false);
        }
      }).catch(() => { started = false; if (live) missing.set(true); });
    };
    // Let the first two rows enter the transfer queue before overscan.
    // Read direction when the tile settles, without restarting on every row.
    let timer = setTimeout(() => {
      if (!live) return;
      if (props.leading()) start();
      else timer = setTimeout(start, 36);
    }, 45);
    return () => {
      live = false;
      clearTimeout(timer);
      if (started) Motion.cancelPoster(id);
    };
  });
  return <View class="min-w-0" style={{ aspectRatio:16/9, width:"100%" }}>
    <Button ref={node => { opener = node; }} testID={"motion-card-" + current()}
    class="min-w-0 overflow-hidden rounded-xl border border-border bg-card focus-visible:ring-2 focus-visible:ring-ring active:opacity-90"
    accessibilityLabel={t("Preview") + " · " + props.item.title + (props.item.badge ? " · " + props.item.badge : "")}
    style={[glass("cell"), { width:"100%", height:"100%" }]}
    onMouseEnter={() => hovered.set(true)} onMouseLeave={() => hovered.set(false)}
    onPress={() => props.open({...props.item, posterUri: missing() ? "" : image()},opener)}>
    <If when={!!image()}>
      <Thumbnail src={image()} fade failed={() => missing.set(true)}/>
    </If>
    <If when={!image() || missing()}>
      <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents:"none" }}>
        <Icon name={missing() && !props.item.localKey ? "circle-alert" : "video-frame"} ink="muted-foreground" size={20} />
      </View>
    </If>
    <If when={hovered() && !!image() && !missing()}>
      <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents:"none" }}>
        <View class="h-9 w-9 items-center justify-center rounded-full">
          <PhotoLens large />
          <Icon name="play" ink="white" size={17} />
        </View>
      </View>
    </If>
    <View class="absolute bottom-0 inset-x-0 flex-row items-center gap-1 px-2 pt-5 pb-2" style={captionShade}>
      <Text class="min-w-0 flex-1 text-xs text-white line-clamp-1">{props.item.title}</Text>
      <If when={!!props.item.badge}>
        <View class="rounded-full px-1.5" style={glass("photoBadge")}>
          <Text class="text-xs text-white">{props.item.badge}</Text>
        </View>
      </If>
    </View>
    </Button>
    <If when={!!props.item.localKey}>
      <View class="absolute right-2 top-2">
        <Action onGlass small id={"delete-video-" + current()} icon="trash-2" label={t("Delete local video")}
          press={() => void requestVideoRemoval(props.item.localKey)} />
      </View>
    </If>
  </View>;
}

export function MotionGallery(props: Shortcuts & {sidebarWidth:number}) {
  const rows = signal(appendList(cardId)), busy = signal(false), more = signal(false);
  const failure = signal(""), stale = signal(false), revision = signal(0), atTop = signal(true);
  const section = computed(() => query() ? (shelf() || "index") + "/" + query() : scope());
  const empty = () => query() ? "No videos found" : shelf() === "saved" ? "No saved videos"
    : shelf() === "local" ? "No downloaded videos" : "No videos found";
  let grid:ListRef | undefined;
  let opener:ViewRef | undefined;
  let epoch = 0, current = "", page = 0, visible = 0;
  let live = true, prevColumns = 0;
  const width = () => Math.max(125, windowSize().width - props.sidebarWidth - 24);
  const count = () => columns(props.sidebarWidth);
  // The native list can mount several screens of overscan. Only issue
  // requests for the visible cards and one adjacent row on either side.
  const viewport = signal<{first:number; last:number; down:boolean} | undefined>(undefined);
  const leading = (index:number) => {
    const range = viewport(), span = 2 * count();
    if (!range) return index < span;
    return range.down ? index > range.last - span && index <= range.last
      : index >= range.first && index < range.first + span;
  };
  const nearby = (index:number) => {
    const range = viewport(), cols = count();
    if (!range) return index < cols * (1 + Math.ceil(windowSize().height / (width()/cols*9/16)));
    return index >= range.first - cols && index <= range.last + cols;
  };
  const remember = () => {
    if (!current || !rows().length || current.includes("/") || current === "local" || current === "saved") return;
    memory.delete(current);
    memory.set(current, {items:rows(),total:videoCount() ?? rows().length,page,more:more(),at:visible,stale:stale(),time:Date.now()});
    if (memory.size > 3) memory.delete(memory.keys().next().value!);
  };
  function updateScroll(y:number) {
    atTop.set(y <= 12);
  }
  function restore(index:number) {
    const change = epoch;
    setTimeout(() => {
      if (!grid || change !== epoch || !live) return;
      if (index > 0 && index < rows().length) grid.scrollToIndex({index,animated:false});
      else grid.scrollToOffset({offset:0,animated:false});
    },0);
  }
  async function load(append=false, refresh=false) {
    if (!live || (append && (motionHidden() || busy() || !more() || !!failure() || current !== section()))) return;
    const turn = ++epoch, key = scope(), search = query();
    const number = append ? page + 1 : 1;
    const position = append || refresh || shelf() ? visible : 0;
    busy.set(true);
    failure.set("");
    if (!append) videoCount.set(null);
    try {
      const term = shelf() ? search : motionSearch(search);
      const result = JSON.parse(await Motion.list(key,term,number,refresh)) as VideoPage;
      if (!live || turn !== epoch || section() !== current) return;
      if (result.groups.length && !append) groups.set(result.groups);
      const previous = append ? rows() : appendList(cardId);
      rows.set(previous.append(result.items));
      stale.set(result.stale || (append && stale()));
      page = number;
      if (refresh) revision.update(version => version+1);
      more.set(result.more);
      videoCount.set(result.total ?? rows().length);
      if (result.directorySize) directorySize.set(result.directorySize);
      if (!append) restore(position);
      if (shelf() === "local" && imported()) {
        const added=imported();
        imported.set(null);
        if (added) viewer.set(added);
      }
    } catch (error) {
      if (live && turn === epoch) failure.set(friendly(error));
    } finally {
      if (live && turn === epoch) busy.set(false);
    }
  }
  function visit(refresh:boolean) {
    if (!live) return;
    const name = section();
    if (current !== name) {
      remember();
      current = name;
      visible = 0;
      page = 0;
      epoch++;
      failure.set("");
      more.set(false);
      viewport.set(undefined);
      rows.set(appendList(cardId));
      stale.set(false);
      atTop.set(true);
      const last = memory.get(name);
      if (!refresh && last && !last.stale && Date.now()-last.time < 15*60*1000) {
        page = last.page;
        visible = last.at;
        rows.set(last.items);
        videoCount.set(last.total);
        more.set(last.more);
        busy.set(false);
        restore(visible);
        return;
      }
    }
    void load(false,refresh);
  }
  effect(() => {
    const name = section();
    if (shelf()==="local") void localVersion();
    if (shelf()==="saved" && !viewer()) void savedVersion();
    const timer=setTimeout(() => {
      if (name === section() && !(shelf()==="saved" && viewer())) visit(false);
    },0);
    return () => clearTimeout(timer);
  });
  effect(() => {
    if (shelf() || motionHidden()) return;
    const timer=setTimeout(refreshDirectory, 300);
    return () => clearTimeout(timer);
  });
  effect(() => {
    const cols=count();
    if (prevColumns && prevColumns!==cols) restore(visible);
    prevColumns=cols;
  });
  effect(() => {
    void refreshPlayer().catch(motionError);
    return () => {
      live=false;
      epoch++;
      remember();
      viewer.set(null);
      videoCount.set(null);
    };
  });
  function dismiss() {
    viewer.set(null);
    const node=opener;
    opener=undefined;
    if (node) setTimeout(() => { if (live) node.focus(); },0);
  }
  function step(by:number) {
    const clip = viewer();
    if (!clip) return;
    const index = rows().indexOf(cardId(clip));
    const target = index + by;
    if (index < 0 || target < 0 || target >= rows().length) return;
    const next = rows().at(target);
    if (next) { viewer.set(next); if (index+by+2 >= rows().length) void load(true); }
  }
  const currentIndex = computed(() => {
    const clip=viewer();
    return clip ? rows().indexOf(cardId(clip)) : -1;
  });
  const retry = () => {
    const append = rows().length>0 && page>0 && more();
    failure.set("");
    void load(append,true);
  };
  return <View class="flex-1 gap-2" testID="motion-gallery">
    <CardsHeader width={width()} stale={stale()} busy={busy()} navigate={props.navigate} importLocal={props.importLocal}
      refresh={() => { visit(true); void refreshInventory().catch(motionError); if (!shelf()) refreshDirectory(); }} />
    <If when={rows().length===0}>
      <View class="flex-1 items-center justify-center gap-2" accessibilityLiveRegion="polite">
        <Icon name={failure() ? "circle-alert" : "video-frame"} ink="muted-foreground" size={25} />
        <Text testID="motion-empty" class="text-xs text-muted-foreground">{busy() ? t("Loading wallpaper list...") : failure() || t(empty())}</Text>
        <If when={!!failure()}><Action id="motion-retry" label={t("Retry")} press={retry} /></If>
      </View>
    </If>
    <If when={rows().length>0}>
      <List testID="motion-grid" ref={ref => {grid=ref;}} each={rows()} keyExtractor={cardId}
        smoothWheel={smoothWheel()} class="flex-1" numColumns={count()}
        contentStyle={{gap:7}} estimatedItemSize={Math.round(width()/count()*9/16)}
        onLoadMore={() => { if (!viewer()) void load(true); }} loadMoreThreshold={0.85}
        scrollEventThrottle={48}
        onScroll={({offset}) => updateScroll(offset.y)} onScrollEnd={({offset}) => updateScroll(offset.y)}
        onViewableItemsChange={({viewableItems}) => {
          if (viewableItems.length) {
            const first = viewableItems[0].index;
            viewport.set({first, last:viewableItems[viewableItems.length-1].index, down:first > visible});
            visible = first;
            if (visible>0) atTop.set(false);
          }
        }}
        footer={<If when={busy() || more() || !!failure()}>
          <View class="items-center gap-1 py-2">
            <If when={!!failure()}><Text class="text-xs text-muted-foreground">{failure()}</Text></If>
            <Action id="motion-next-page" disabled={busy()} label={busy() ? t("Loading wallpaper list...") : failure() ? t("Retry") : t("Load more")}
              press={() => failure() ? retry() : void load(true)} />
          </View>
        </If>}>
        {(item,index) => <MotionTile nearby={nearby(index())} leading={() => leading(index())} item={item()} revision={revision()} open={(card,ref) => { opener=ref; viewer.set(card); }} />}
      </List>
      <If when={!atTop()}>
        <BackToTop id="motion-back-top" press={() => { atTop.set(true); restore(0); }} />
      </If>
    </If>
    <If when={viewer()}>
      {(item) => <MotionViewer card={item()} fromFavorites={shelf()==="saved"} previous={currentIndex()>0} next={currentIndex()+1<rows().length}
        step={step} close={dismiss} />}
    </If>
  </View>;
}
