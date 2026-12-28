import { requestVideoRemoval, removingVideo } from "./VideoRemoval";
import { LoadingRing, loadingLabel } from "./LoadingRing";
import { computed, effect, keymap, linkedSignal, Video, View, windowSize } from "nsh";
import { Button, Dialog } from "nsh/base";
import { Motion } from "wallpaper-native";
import { active, download, jobs, transfers, videoPhoto } from "../library";
import { localVideoKeys, friendly, motionError, motionHidden, imagesSuspended, offerPlayer, repair, nextRequest, revealVideo, setLocalVideo, pixels, player, playerBusy,
  savedVersion, videoKey, type Clip, type VideoCard } from "../motion";
import { photoMotion, preferences, status, t, uiFontSize } from "../preferences";
import { Action, GlassAction } from "./Action";
import { captionShade, glass, GlassGroup, useDialogBackdrop } from "./Glass";
import { Icon } from "./Icon";
import { MotionPicker } from "./MotionPicker";
import { StatusNotice } from "./StatusNotice";
import { Text } from "./Text";
import { Thumbnail } from "./Thumbnail";
import { TransferProgress } from "./TransferProgress";
import { WallpaperAction } from "./WallpaperAction";

function chooseTrack(clip:Clip,local:string) {
  const own = clip.tracks.find(track => videoKey(clip,track) === local);
  if (own) return own;
  const limit = preferences()?.download_resolution;
  const height = limit === "one_k" ? 1080 : limit === "two_k" ? 1440 : limit === "four_k" ? 2160 : Infinity;
  return clip.tracks.find(row => row.height <= height) ?? clip.tracks[clip.tracks.length-1];
}

export function MotionViewer(props: {
  card:VideoCard; fromFavorites:boolean; previous:boolean; next:boolean; step:(by:number)=>void; close:()=>void;
}) {
  const fallback = linkedSignal(() => { void props.card; return false; });
  const retry = linkedSignal(() => { void props.card; return 0; });
  const reset = <T,>(initial:T) => linkedSignal<T>(() => { void props.card; void retry(); return initial; });
  const clip = reset<Clip | null>(null);
  const uri = linkedSignal(() => { void props.card; void retry(); void imagesSuspended(); return ""; });
  const loaded = linkedSignal(() => { void props.card; void retry(); void imagesSuspended(); return false; });
  const error = reset(""), quality = reset("");
  const previewTicket = computed(() => {
    void props.card; void retry(); void fallback();
    return imagesSuspended() ? 0 : nextRequest();
  });
  const loadingText = linkedSignal(() => { void previewTicket(); return "0%"; });
  effect(() => {
    const ticket = previewTicket();
    if (!ticket || motionHidden() || error() || loaded() || uri()) return;
    let timer = setTimeout(function sampleBytes() {
      if (ticket !== previewTicket() || motionHidden() || error() || loaded() || uri()) return;
      const sample = Motion.previewProgress(ticket);
      if (sample?.length === 2) loadingText.set(loadingLabel(sample[0], sample[1]));
      timer = setTimeout(sampleBytes, 120);
    }, 120);
    return () => clearTimeout(timer);
  });
  const poster = linkedSignal(() => props.card.posterUri || "");
  effect(() => {
    const card = props.card;
    if (card.posterUri || imagesSuspended()) return;
    const id = nextRequest();
    let cancelled = false;
    void Motion.poster(id, card.localKey || card.slug, card.cover).then(src => {
      if (!cancelled) poster.set(src);
    }).catch(() => {});
    return () => { cancelled=true; Motion.cancelPoster(id); };
  });
  const saved = linkedSignal(() => { void props.card; return props.fromFavorites; });
  const saving = linkedSignal(() => { void props.card; return false; }), paused = reset(false);
  let mutation = 0;
  const choice = computed(() => clip()?.tracks.find(track => track.format === quality()));
  const selected = computed(() => {
    const data = clip(), option = choice();
    return data && option ? videoKey(data, option) : "";
  });
  const job = computed(() => jobs().find(item => item.photo.id===selected()));
  const fileKey = computed(() => {
    const key = selected() || props.card.localKey;
    return key && (key === props.card.localKey || localVideoKeys().has(key)) ? key : "";
  });
  const transfer = computed(() => transfers().find(row => row.date===selected()));
  const running = () => active().includes(selected()) || job()?.state==="Waiting";
  const narrow = () => windowSize().width < 540 * uiFontSize()/12;
  const tiny = () => windowSize().width < 360;
  const size = () => Math.max(100, Math.min(windowSize().width-24,
    (windowSize().height - (narrow() ? 142 : 104)) * 16/9));
  const choices = computed(() => (clip()?.tracks ?? []).map(track => ({
    title:pixels(track) + (track.size ? " · " + track.size.replace(/\s*mb$/i," MiB") : ""), value:track.format,
  })));
  let attempt = 0;
  let live = true;
  let closeButton:import("nsh").ViewRef | undefined;
  useDialogBackdrop(18);
  effect(() => () => { live=false; attempt++; Motion.focus(0); });
  effect(() => {
    if (imagesSuspended()) return;
    const item=props.card, name=item.slug, local=item.localKey || "";
    const force=fallback(), turn=++attempt, ticket=previewTicket(), refresh=retry()>0 && !force;
    const current=() => live && turn===attempt;
    const atStart = mutation;
    Motion.focus(ticket);
    // Details and playback are independent: a missing codec doesn't hide the MP4.
    void Motion.detail(name,local,refresh).then(raw => {
      if (!current()) return;
      const result=JSON.parse(raw) as { clip:Clip; saved:boolean };
      const format=chooseTrack(result.clip,local);
      clip.set(result.clip);
      if (atStart===mutation) saved.set(result.saved);
      quality.set(format?.format || "");
    }).catch(reason => { if (current()) error.set(friendly(reason)); });
    async function load() {
      if (!current()) return;
      uri.set("");
      loaded.set(false);
      error.set("");
      try {
        const src = await Motion.preview(ticket,name,local,force);
        if (current()) uri.set(src);
      } catch (reason) {
        if (!current()) return;
        error.set(friendly(reason));
        offerPlayer(reason,{reason:"preview",resume:load});
      }
    }
    void Promise.resolve().then(load);
    return () => { if (current()) { attempt++; Motion.focus(0); } };
  });
  effect(() => {
    if (!uri() || loaded() || error() || motionHidden()) return;
    const timer = setTimeout(fail,14000);
    return () => clearTimeout(timer);
  });
  function toggle() { if (!repair() && loaded() && !error()) paused.set(!paused()); }
  keymap.bind({ left:()=>{ if (!repair() && !removingVideo()) props.step(-1); }, right:()=>{ if (!repair() && !removingVideo()) props.step(1); } });
  function fail() {
    if (!live || !uri()) return;
    if (!fallback() && player().installable && player().system!==false) {
      uri.set("");
      loaded.set(false);
      fallback.set(true);
      return;
    }
    error.set(t("Cannot play this video. Try another resolution."));
  }
  async function favorite() {
    if ((!clip() && !saved()) || saving()) return;
    const card=props.card;
    ++mutation;
    saving.set(true);
    try {
      const value=await Motion.favorite(card.slug, card.localKey || "", !saved());
      if (live && props.card===card) saved.set(value);
      savedVersion.update(n => n+1);
    } catch (e) { motionError(e); }
    finally {
      ++mutation;
      if (live && props.card===card) saving.set(false);
    }
  }
  function save(apply:boolean, display?:string) {
    const data=clip(), track=choice();
    if (!data || !track || running()) return;
    if (fileKey()) {
      if (apply) void setLocalVideo(selected(),display);
      return;
    }
    download(videoPhoto(selected(), data.card.title,track.width,track.height),apply,display);
  }
  const qualityField = () => <MotionPicker id="motion-quality" label={t("Video quality")} value={quality()} items={choices()}
    disabled={choices().length<2} choose={value => quality.set(value)} width={Math.min(180,windowSize().width-56)} />;
  const playLabel = () => t(paused() ? "Play video" : "Pause");
  return <Dialog open class="m-auto" accessibilityLabel={props.card.title} animation={photoMotion()==="full" ? "fade" : "none"}
    style={{width:"100%", alignSelf:"center"}} backdropStyle={glass("photoScrim")}
    backdropTestID="motion-backdrop" onCancel={() => { if (!removingVideo()) props.close(); }} onOpen={() => closeButton?.focus()}>
    <View class="items-center">
      <View testID="motion-empty-space" class="absolute inset-0" onPress={props.close} />
      <View class="overflow-hidden rounded-xl bg-black" style={{width:size(),aspectRatio:16/9}}>
        <If when={!!uri() && !error() && !imagesSuspended()}>
          <Each of={[uri()]} key={src => src}>{(src) =>
            <Video testID="motion-video" src={src()} paused={paused() || motionHidden() || removingVideo()} muted volume={0}
              repeat controls={false} accessibilityLabel={props.card.title}
              onLoad={() => { if (uri()===src()) loaded.set(true); }}
              onError={() => { if (uri()===src()) fail(); }}
              style={{width:"100%",height:"100%",objectFit:"contain"}} />
          }</Each>
        </If>
        <If when={!imagesSuspended() && (!loaded() || error()) && !!poster()}>
          <View testID="motion-preview-poster" class="absolute inset-0" style={{pointerEvents:"none"}}>
            <Thumbnail src={poster()} />
            <View class="absolute inset-0 bg-black/50" />
          </View>
        </If>
        <If when={!motionHidden() && !error() && !loaded()}><LoadingRing id="motion-loading"
          description={t("Loading video")} label={uri() ? "99%" : loadingText()} /></If>
        <If when={!!error()}>
          <View class="absolute inset-0 items-center justify-center gap-2 px-5">
            <Text testID="motion-preview-error" class="text-xs text-white text-center line-clamp-2" accessibilityLiveRegion="polite">{error()}</Text>
            <Action onGlass id="motion-retry-preview" icon="rotate-ccw" label={t("Retry")} press={() => retry.update(n => n+1)} />
          </View>
        </If>
        <If when={loaded() && !error()}>
          <Button class="absolute inset-0 items-center justify-center focus-visible:ring-2 focus-visible:ring-ring" testID="motion-video-surface"
            accessibilityLabel={playLabel()} onPress={toggle}>
            <If when={paused()}><View class="items-center justify-center rounded-full h-10 w-10" style={glass("photoBadge")}><Icon name="play" size={22} ink="white" /></View></If>
          </Button>
        </If>
        <If when={size()>295 || !error()}>
          <View class="absolute inset-x-0 bottom-0 px-3 pt-6 pb-2 items-center gap-1" style={captionShade}>
            <Text class="text-xs text-white text-center line-clamp-1">{clip()?.card.title || props.card.title}</Text>
            <If when={running()}>
              <TransferProgress class="w-full" label={t("Download progress")} received={transfer()?.received ?? 0} total={transfer()?.total} />
            </If>
          </View>
        </If>
        <StatusNotice preview />
        <View class="absolute right-2 top-2">
          <GlassAction id="motion-close" icon="x" label={t("Close")} press={props.close} buttonRef={node=>{closeButton=node;}} />
        </View>
      </View>
      <If when={job()?.error && job()?.state !== "Active" && job()?.error !== status()}>
        <View class="mt-1 rounded-lg px-2 py-1" style={{...glass("photoBadge"),maxWidth:size()}}>
          <Text class="text-xs text-white text-center line-clamp-2" accessibilityLiveRegion="polite">{job()?.error}</Text>
        </View>
      </If>
      <View class="mt-2 items-center gap-1">
        <If when={narrow()}>{qualityField()}</If>
        <View class="flex-row items-center justify-center rounded-full p-1" style={glass("previewBar")}>
          <GlassGroup.Provider value={true}>
            <If when={!tiny()}><Action id="motion-prev" icon="chevron-left" label={t("Previous")} disabled={!props.previous} press={() => props.step(-1)} /></If>
            <Action id="motion-play" icon={paused() ? "play" : "pause"} label={playLabel()} press={toggle} disabled={!loaded() || !!error()} />
            <If when={!tiny()}><Action id="motion-next" icon="chevron-right" label={t("Next")} disabled={!props.next} press={() => props.step(1)} /></If>
            <If when={!narrow()}>{qualityField()}</If>
            <Action id="motion-favorite" icon="heart" filled={saved()} label={t(saved() ? "Cancel favorite" : "Favorite")}
              disabled={(!clip() && !saved()) || saving()} press={() => void favorite()} />
            <If when={!!fileKey()}>
              <Action id="motion-folder" icon="folder-open" label={t("Show in folder")}
                press={() => revealVideo(fileKey())} />
              <Action id="motion-delete" icon="trash-2" label={t("Delete local video")}
                disabled={running() || playerBusy()} press={() => void requestVideoRemoval(fileKey())} />
            </If>
            <If when={!fileKey()}>
              <Action id="motion-download" icon={job()?.path ? "circle-check" : "download"} label={t("Download")}
                disabled={!choice() || running()} press={() => save(false)} />
            </If>
            <If when={player().available && player().individual} else={
              <Action id="motion-apply-all" icon="monitor" label={t(player().available ? "Set as wallpaper" : "Desktop video unavailable")}
                disabled={!player().available || !choice() || running() || playerBusy()} press={() => save(true,"")} />
            }>
              <WallpaperAction id="motion-apply" disabled={!choice() || running() || playerBusy()} apply={id => save(true,id)} />
            </If>
          </GlassGroup.Provider>
        </View>
      </View>
    </View>
  </Dialog>;
}
