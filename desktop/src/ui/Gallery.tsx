import { TransferProgress } from "./TransferProgress";
import { computed, createMotion, effect, Image, keymap, linkedSignal, List, signal, Text as NativeText, View, windowSize } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Text } from "./Text";
import type { ListRef, ReadonlyListSource, ViewRef } from "nsh";
import { Icon } from "./Icon";
import { CarouselImage } from "./CarouselImage";
import { QualityBadge } from "./QualityBadge";
import { LockScreenAction, WallpaperAction } from "./WallpaperAction";
import { PhotoViewer } from "./PhotoViewer";
import { Button } from "nsh/base";
import {
  active,
  collection,
  photoKey,
  download,
  favorite,
  month,
  page,
  photos,
  saved,
  selected,
  transfers,
} from "../library";
import type { Photo } from "../library";
import { galleryResults as entries, matchedCaption, searching, searchSection } from "../search";
import { EmptySearch } from "./SearchBox";
import { canApply, photoMotion, run, smoothWheel, t } from "../preferences";
import { Library } from "wallpaper-native";
import { imagesSuspended } from "../motion";
import { Action, BackToTop, GlassAction } from "./Action";
import { captionShade, GlassToolbar, glass, glassPress, PhotoLens } from "./Glass";
import { requestTile, releasePreview, Thumbnail } from "./Thumbnail";

const positions = new Map<string, number>();
const slideDurationMs = 4000;
let previewOpener: ViewRef | undefined;
let previewAnchor: ViewRef | undefined;
function openPreview(photo: Photo, opener?: ViewRef, anchor = opener) {
  previewOpener = opener;
  previewAnchor = anchor;
  selected.set(photo);
}
function closePreview() {
  selected.set(null);
  const opener = previewOpener;
  previewOpener = undefined;
  previewAnchor = undefined;
  if (opener) setTimeout(() => opener.focus(), 0);
}
export function columns(sidebarWidth: number) {
  return Math.max(1, Math.floor((windowSize().width - sidebarWidth - 40) / 230));
}
const section = () => collection() + "/" + (page() === "month" ? month() : page());
function CardActions(props: { photo: Photo; featured?: boolean; anchor?: () => ViewRef | undefined }) {
  let previewButton: ViewRef | undefined;
  const busy = () => active().includes(photoKey(props.photo));
  const progress = () => transfers().find((tr) => tr.date === photoKey(props.photo) && tr.state === "active");
  return (
    <View class="gap-1">
      <GlassToolbar plain={!props.featured} label={props.photo.headline || props.photo.date}>
        <If when={props.featured}>
          <Action
            icon="eye"
            label={t("Preview")}
            buttonRef={(node) => {
              previewButton = node;
            }}
            press={() => openPreview(props.photo, previewButton, props.anchor?.())}
          />
        </If>
        <WallpaperAction
          id={(props.featured ? "hero-" : "card-") + "apply-" + photoKey(props.photo)}
          disabled={busy() || !canApply()}
          apply={(id) => download(props.photo, true, id)}
        />
        <LockScreenAction id={(props.featured ? "hero-" : "card-") + "lock-" + photoKey(props.photo)}
          disabled={busy()} press={() => download(props.photo, "lockScreen")} />
        <Action
          icon="download"
          id={(props.featured ? "hero-" : "card-") + "download-" + photoKey(props.photo)}
          label={t("Download")}
          disabled={busy()}
          press={() => download(props.photo, false)}
        />
        <Action
          icon="heart"
          id={(props.featured ? "hero-" : "card-") + "favorite-" + photoKey(props.photo)}
          filled={saved().includes(photoKey(props.photo))}
          label={t(saved().includes(photoKey(props.photo)) ? "Cancel favorite" : "Favorite")}
          press={() => favorite(props.photo)}
        />
      </GlassToolbar>
      <If when={progress()}>
        {(tr) => (
          <TransferProgress label={t("Download progress")} received={tr().received} total={tr().total} />
        )}
      </If>
    </View>
  );
}
function Featured(props: { available: number; viewportHeight: number; visible: boolean; measured: (height: number) => void }) {
  const win = currentWindow();
  const slides = computed(() => {
    const recent = photos();
    if (!recent.length) return recent;
    const firstDay = new Date(recent[0].date + "T00:00:00Z");
    firstDay.setUTCDate(firstDay.getUTCDate() - 13);
    const cutoff = firstDay.toISOString().slice(0, 10);
    // The catalog is newest first. One Spotlight day can contain over 100
    // distinct photos. Bound the carousel by calendar days, not photo count.
    let end = 1;
    while (end < recent.length && recent[end].date >= cutoff) end++;
    return recent.slice(0, end);
  });
  const index = signal(0);
  const overHero = signal(false);
  const presented = signal<Photo | null>(null);
  const countdown = createMotion({ initial: { scaleX: 0, opacity: 1 } });
  const at = (delta = 0) => slides()[(index() + delta + slides().length) % slides().length];
  const step = (delta: number) => index.set((index() + delta + slides().length) % slides().length);
  const centerShare = () => (slides().length === 1 ? 1 : 0.62);
  const height = () =>
    Math.max(1, Math.round(Math.min((props.available * centerShare() * 9) / 16, windowSize().height * 0.48, props.viewportHeight ? props.viewportHeight - 36 : Infinity)));
  let opener: ViewRef | undefined;
  const playing = computed(() => props.visible && !selected() && slides().length > 1 &&
    win.state()?.visible !== false);
  effect(() => {
    // Track the slide identity so manual navigation always starts a fresh four seconds.
    const slide = at();
    const date = slide && photoKey(slide);
    countdown.scaleX.set(0);
    if (!date || !playing()) return;
    // Only this two-pixel progress indicator moves, even with reduced system motion.
    // The native compositor fills it linearly and fades its tip out at the handoff.
    void countdown.play({
      keyframes: [
        { offset: 0, scaleX: 0, opacity: 1 },
        { offset: 0.96, scaleX: 0.96, opacity: 1 },
        { offset: 1, scaleX: 1, opacity: 0 },
      ],
      duration: slideDurationMs,
      easing: "linear",
      iterations: "infinite",
      ignoreReduceMotion: true,
    });
    const timer = setTimeout(() => step(1), slideDurationMs);
    return () => {
      clearTimeout(timer);
      countdown.stop();
    };
  });
  const hoverable = computed(() => props.visible && !selected());
  const hoveredSide = linkedSignal<number>(() => { void hoverable(); return 0; });
  function side(delta: number) {
    const shown = signal<Photo | null>(null);
    const lens = glassPress();
    const reveal = createMotion({ initial: { opacity: 0 } });
    function enterSide() {
      hoveredSide.set(delta);
      if (photoMotion() === "full") void reveal.opacity.timing(1, { duration: 125, easing: "easeOut" });
      else reveal.opacity.set(1);
    }
    function leaveSide() {
      if (hoveredSide() === delta) hoveredSide.set(0);
      reveal.opacity.set(0);
    }
    let arrowX = 0, arrowY = 0;
    lens.size(32, 32);
    return (
      <Button
        testID={delta < 0 ? "hero-prev" : "hero-next"}
        accessibilityLabel={t(delta < 0 ? "Previous" : "Next")}
        onMouseEnter={enterSide}
        onMouseLeave={leaveSide}
        onLayout={({bounds}) => {
          arrowX = (bounds.size.width - 32) / 2;
          arrowY = (bounds.size.height - 32) / 2;
        }}
        onMouseMove={(e) => lens.move(e.pagePosition, { x: e.position.x - arrowX, y: e.position.y - arrowY })}
        onPressDown={lens.down}
        onPressUp={lens.up}
        onPress={() => step(delta)}
        class="flex-1 overflow-hidden rounded-lg bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        style={{ height: Math.round(height() * 0.76) }}
      >
        <If when={!imagesSuspended()}><CarouselImage side photo={at(delta)} shown={p => shown.set(p)} /></If>
        <If when={hoveredSide() === delta}>
          <If when={shown()}>{(p) => <QualityBadge photo={p()} id={"side-quality-" + delta} />}</If>
          <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "none", opacity: reveal.opacity }}>
            <View testID={delta < 0 ? "hero-prev-arrow" : "hero-next-arrow"}
              class="size-8 items-center justify-center rounded-full" style={lens.style}>
              <PhotoLens pressed={lens.held()} pointer={lens.pointer()} />
              <View class="absolute inset-0 rounded-full bg-black/5" />
              <Icon name={delta < 0 ? "chevron-left" : "chevron-right"} ink="white" size={18} />
            </View>
          </View>
        </If>
      </Button>
    );
  }
  return (
    <View class="gap-1">
      <View class="flex-row items-center justify-center gap-2 overflow-hidden" style={{ height: height() }} onLayout={({bounds}) => props.measured(bounds.size.height)}>
        <If when={slides().length > 1}>{side(-1)}</If>
        <Button
          testID="latest-photo"
          onMouseEnter={() => overHero.set(true)} onMouseLeave={() => overHero.set(false)}
          ref={(node) => {
            opener = node;
          }}
          accessibilityLabel={t("Preview") + " · " + (presented() ?? at()).date}
          onPress={() => openPreview(presented() ?? at(), opener)}
          class="overflow-hidden rounded-xl bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          style={{ width: `${centerShare() * 100}%`, height: "100%" }}
        >
          <If when={!imagesSuspended()}><CarouselImage photo={at()} shown={(photo) => presented.set(photo)} /></If>
          <If when={overHero() ? presented() : null}>{(p) => <QualityBadge photo={p()} id="hero-quality" />}</If>
          <If when={slides().length > 1}>
            <View testID="hero-countdown" class="absolute bottom-0 inset-x-0 overflow-hidden bg-white/25"
              style={{ height: 2, pointerEvents: "none" }}>
              <View class="absolute inset-0 bg-white/90" style={{ transformOrigin: "left center", opacity: countdown.opacity, transform: [{ scaleX: countdown.scaleX }] }} />
            </View>
          </If>
        </Button>
        <If when={slides().length > 1}>{side(1)}</If>
      </View>
      <View class="flex-row items-center justify-center">
        <CardActions featured photo={presented() ?? at()} anchor={() => opener} />
      </View>
    </View>
  );
}
export function Gallery(props: { sidebarWidth: number; covered?: boolean }) {
  const scrolled = signal(false), heroVisible = signal(true), viewportHeight = signal(0);
  let offsetY = 0, heroHeight = 0;
  function updateScroll(y: number) {
    offsetY = y;
    scrolled.set(y > 12);
    heroVisible.set(!heroHeight || y < heroHeight);
  }
  // NSH reads only mounted rows. Do not build keys for the entire archive
  // when the periodic refresh replaces a snapshot or the user changes gallery.
  const rows = computed<ReadonlyListSource<Photo>>(() => {
    const snapshot = entries();
    return { length: snapshot.length, at: (index: number) => snapshot[index] };
  });
  let grid: ListRef | undefined;
  let previousSection: string | undefined;
  let previousColumns = 0;
  let version = 0;
  let beforeSearch: { section: string; offset: number } | undefined;
  effect(() => {
    const normal = section();
    const key = searching() ? normal + "/search/" + searchSection() : normal,
      count = columns(props.sidebarWidth);
    if (!grid || (previousSection === key && previousColumns === count)) return;
    const sameSection = previousSection === key;
    previousSection = key;
    previousColumns = count;
    if (searching() && !beforeSearch) beforeSearch = { section: normal, offset: offsetY };
    const restore = !searching() && beforeSearch?.section === normal ? beforeSearch.offset : undefined;
    if (!searching()) beforeSearch = undefined;
    const index = positions.get(key) ?? 0;
    const turn = ++version;
    // The native list retains its pixel offset across layout. An index of
    // zero also covers a partially scrolled hero or first row.
    if (sameSection && !index) return;
    const timer = setTimeout(() => {
      if (turn !== version || previousSection !== key || !grid) return;
      scrolled.set(restore !== undefined ? restore > 12 : index > 0);
      if (restore !== undefined) grid.scrollToOffset({ offset: restore, animated: false });
      else if (index && entries().length) grid.scrollToIndex({ index: Math.min(index, entries().length - 1), animated: false });
      else grid.scrollToOffset({ offset: 0, animated: false });
    }, 0);
    return () => clearTimeout(timer);
  });
  return (
    <View class="flex-1 gap-2">
      <EmptySearch />
      <If when={!searching() && page() === "favorites" && !entries().length}>
        <Text class="text-xs text-muted-foreground">{t("No favorite wallpapers yet")}</Text>
      </If>
      <List
        smoothWheel={smoothWheel()}
        testID="wallpaper-grid"
        onLayout={({ bounds }) => viewportHeight.set(bounds.size.height)}
        ref={(node) => {
          grid = node;
        }}
        each={rows()}
        keyExtractor={photoKey}
        class="flex-1"
        header={
          <If when={!searching() && page() === "home" && photos().length > 0}>
            <Each of={[collection()]} key={(kind) => kind}>
              {() => <Featured available={windowSize().width - props.sidebarWidth - 24} viewportHeight={viewportHeight()} visible={heroVisible() && !props.covered}
                measured={(height) => { heroHeight = height; updateScroll(offsetY); }} />}
            </Each>
          </If>
        }
        numColumns={columns(props.sidebarWidth)}
        estimatedItemSize={
          Math.round(
            (((windowSize().width - props.sidebarWidth - 24) / columns(props.sidebarWidth)) * 9) / 16,
          ) + 32
        }
        initialScrollIndex={positions.get(section()) || undefined}
        scrollEventThrottle={80}
        onScroll={({offset}) => updateScroll(offset.y)}
        onScrollEnd={({offset}) => updateScroll(offset.y)}
        onViewableItemsChange={({ viewableItems }) => {
          if (!searching() && viewableItems.length) {
            if (viewableItems[0].index > 0) scrolled.set(true);
            positions.set(section(), viewableItems[0].index);
          }
        }}
        contentStyle={{ gap: 6 }}
      >
        {(photo) => {
          let opener: ViewRef | undefined;
          const hovered = signal(false), overImage = signal(false),
            missing = signal(false);
          return (
            <View
              class="overflow-hidden rounded-xl border border-border bg-card"
              style={glass("cell")}
              onMouseEnter={() => hovered.set(true)}
              onMouseLeave={() => hovered.set(false)}
            >
              <Button
                ref={(node) => {
                  opener = node;
                }}
                testID={"photo-" + photoKey(photo())}
                onMouseEnter={() => overImage.set(true)} onMouseLeave={() => overImage.set(false)}
                onPress={() => openPreview(photo(), opener)}
                accessibilityLabel={t("Preview") + " · " + photo().date + " · " + (photo().headline ?? "")}
                class="focus-visible:ring-2 focus-visible:ring-ring active:opacity-90"
              >
                <Thumbnail src={photo().thumbnail} spotlightId={photo().id} failed={() => missing.set(true)} />
                <If when={overImage()}><QualityBadge photo={photo()} id={"quality-" + photoKey(photo())} /></If>
                <If when={searching() || hovered() || missing() || (!photo().id && !photo().thumbnail)}>
                  <View class="absolute bottom-0 inset-x-0 items-center px-2 pt-4 pb-1" style={captionShade}>
                    <Text class="text-xs text-white text-center line-clamp-1">
                      {searching() ? matchedCaption(photo()) : photo().headline || photo().date}
                    </Text>
                  </View>
                </If>
              </Button>
              <View class="flex-row items-center justify-between gap-1 px-2 pb-1">
                <Text class="text-xs text-muted-foreground">{photo().date}</Text>
                <CardActions photo={photo()} />
              </View>
            </View>
          );
        }}
      </List>
      <If when={scrolled()}>
          <BackToTop id="gallery-top"
            press={() => {
              grid?.scrollToOffset({ offset: 0, animated: false });
              updateScroll(0);
            }}
          />
      </If>
    </View>
  );
}
// The image zooms underneath this status layer. The ring stays small and
// centered, and its native clock exists only while the request is pending.
function LoadingRing(props: { label: string }) {
  const spin = createMotion();
  effect(() => {
    // The small activity indicator conveys progress even with Windows
    // client-area effects off. Leave photo and dialog motion preferences alone.
    void spin.play({
      keyframes: [{ rotate: 0 }, { rotate: 360 }],
      duration: 900, iterations: "infinite", easing: "linear", ignoreReduceMotion: true,
    });
    return () => spin.stop();
  });
  return (
    <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "none" }}>
      <View testID="preview-loading" role="progressbar" accessibilityLabel={t("Loading full image")}
        accessibilityValue={{ text: props.label }}
        class="items-center justify-center rounded-full" style={{ width: 54, height: 54, backgroundColor: "#080F1F99" }}>
        <View class="absolute inset-0 items-center justify-center" style={{ transform: [{ rotate: spin.rotate }] }}>
          <Icon name="loading-ring" ink="white" size={52} />
        </View>
        <NativeText testID="preview-loading-value" class="text-white font-medium text-center"
          style={{ fontSize: 11 }}>{props.label}</NativeText>
      </View>
    </View>
  );
}

// Reserve completion for the image's onLoad. No clock-based percentages.
function loadingLabel(received: number, total: number) {
  if (!(received > 0)) return "0%";
  if (total > 0) return Math.min(99, Math.floor(100 * received / total)) + "%";
  if (received < 1024) return received + "B";
  if (received < 1048576) return Math.floor(received / 1024) + "K";
  return (received / 1048576).toFixed(1) + "M";
}

type PreviewAsset = {
  url: string;
  progress: (received: number, total: number) => void;
  loaded: () => void;
  failed: (message: string) => void;
};

export function Preview(props: { photo: Photo }) {
  const attempt = signal(0);
  const request = computed(() => ({ photo: props.photo, attempt: attempt() }));
  const assets = linkedSignal<PreviewAsset[]>(() => { void request(); return []; });
  const placeholder = linkedSignal(() => {
    const { id, preview, thumbnail } = request().photo;
    return id ? Library.spotlightPoster(id) : thumbnail === preview ? "" : thumbnail;
  });
  const state = linkedSignal<"pending" | "loading" | "ready" | "error">(() => {
    void request();
    return "pending";
  });
  const label = linkedSignal<string>(() => { void request(); return "0%"; });
  effect(() => {
    const { id, preview: url } = request().photo;
    let current = true, settled = false, displayed = "";
    const progress = (received: number, total: number) => {
      if (current && !settled) label.set(loadingLabel(received, total));
    };
    // NSH reports Bing bytes directly. Spotlight loads through Rust, so
    // sample only the visible request until it hands a local file to NSH.
    let timer = setTimeout(function showProgress() {
      if (!current || settled) return;
      state.set("loading");
      if (id && !displayed.startsWith("file:")) {
        const bytes = Library.spotlightPreviewProgress(id);
        if (bytes.length === 2) progress(bytes[0], bytes[1]);
        timer = setTimeout(showProgress, 80);
      }
    }, 120);
    function finish(success: boolean, error?: unknown) {
      if (!current || settled) return;
      settled = true;
      clearTimeout(timer);
      state.set(success ? "ready" : "error");
      if (success) placeholder.set("");
      else if (error) void Promise.resolve(Library.logError(String(error))).catch(() => {});
    }
    function display(src: string) {
      if (!current || settled) return;
      if (!src) { finish(false); return; }
      displayed = src;
      // Key the image by this operation, even when retrying the same URL.
      // A late onLoad from a previous photo cannot dismiss the next ring.
      if (id && src.startsWith("file:")) label.set("99%");
      assets.set([{ url: src, progress, loaded: () => finish(true), failed: (message) => finish(false, message) }]);
    }
    if (id) {
      Library.focusSpotlight(id);
      void requestTile(id).then((value) => {
        if (current && !settled && !displayed && value) placeholder.set(value);
      }).catch(() => {});
      void Library.spotlightPreview(id).then(display).catch((error) => finish(false, error));
    } else void Promise.resolve(url).then(display);
    return () => {
      current = false;
      clearTimeout(timer);
      if (id) Library.focusSpotlight("");
      if (displayed) setTimeout(() => releasePreview(displayed), 0);
    };
  });
  const item = () => props.photo;
  const list = () => entries();
  const index = () => list().findIndex((p) => photoKey(p) === photoKey(item()));
  function step(delta: number) {
    const next = list()[index() + delta];
    if (next) selected.set(next);
  }
  keymap.bind({ left: () => step(-1), right: () => step(1) });
  const transfer = () => transfers().find((tr) => tr.date === photoKey(item()) && tr.state === "active");
  return (
    <PhotoViewer
      identity={photoKey(item())}
      title={item().headline || item().date}
      closeId="close-preview"
      overlay={() => (
        <View class="absolute inset-0" style={{ pointerEvents: "box-none" }}>
          <If when={state() === "loading"}><LoadingRing label={label()} /></If>
          <If when={state() === "error"}>
            <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "box-none" }}>
              <Button testID="retry-preview" accessibilityLabel={t("Retry")}
                class="flex-row items-center gap-2 rounded-full px-3 h-9 bg-black/65 hover:bg-black/75 focus-visible:ring-2 focus-visible:ring-white"
                onPress={() => attempt.set(attempt() + 1)}>
                <Icon name="rotate-ccw" ink="white" size={15} />
                <Text class="text-xs text-white">{t("Retry full image")}</Text>
              </Button>
            </View>
          </If>
        </View>
      )}
      close={closePreview}
      anchor={previewAnchor}
      photo={() => (
        <View class="absolute inset-0">
          <If when={!!placeholder()}>
            <Image src={placeholder()} class="absolute inset-0" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
          </If>
          <Each of={assets()}>
            {(asset) => <Image testID="preview-original" src={asset().url} fadeDuration={0}
              onProgress={(e) => asset().progress(e.loaded, e.total)}
              onLoad={() => asset().loaded()} onError={(e) => asset().failed(e.message)}
              class="absolute inset-0" style={{ width: "100%", height: "100%", objectFit: "contain" }} />}
          </Each>
        </View>
      )}
      details={() => (
        <View>
          <Text class="text-xs text-white text-center line-clamp-2">
            {item().id ? t(item().dateKind === "file" ? "Archive file date" : item().dateKind === "collection" ? "Collection date" : item().dateKind === "observed" ? "Archive date" : "First seen") + " " : ""}{item().date}{item().description ? " · " + item().description : ""}
          </Text>
          <If when={state() === "ready" && item().width && item().height}>
            <Text testID="preview-dimensions" class="text-xs text-white text-center">{item().width} × {item().height}</Text>
          </If>
          <If when={item().credit}><Text class="text-xs text-white text-center">{item().credit}</Text></If>
          <If when={transfer()}>
            {(tr) => (
              <TransferProgress label={t("Download progress")} received={tr().received} total={tr().total} />
            )}
          </If>
        </View>
      )}
      actions={() => (
        <View class="flex-row items-center">
          <Action
            icon="chevron-left"
            id="previous-photo"
            label={t("Previous")}
            disabled={index() <= 0}
            press={() => step(-1)}
          />
          <Action
            icon="chevron-right"
            id="next-photo"
            label={t("Next")}
            disabled={index() + 1 >= list().length}
            press={() => step(1)}
          />
          <Action
            icon="heart"
            id="toggle-favorite"
            filled={saved().includes(photoKey(item()))}
            label={t(saved().includes(photoKey(item())) ? "Cancel favorite" : "Favorite")}
            press={() => favorite(item())}
          />
          <Action
            icon="download"
            id="download-photo"
            label={t("Download")}
            disabled={active().includes(photoKey(item()))}
            press={() => download(item(), false)}
          />
          <If when={item().capture}>
            <Action icon="external-link" id="photo-source" label={t("Archive source")}
              press={() => void run(() => Library.openLocation("spotlight-source:" + photoKey(item())))} />
          </If>
          <WallpaperAction
            id="apply-photo"
            disabled={!canApply() || active().includes(photoKey(item()))}
            apply={(id) => download(item(), true, id)}
          />
          <LockScreenAction id="lock-photo" disabled={active().includes(photoKey(item()))}
            press={() => download(item(), "lockScreen")} />
        </View>
      )}
    />
  );
}
