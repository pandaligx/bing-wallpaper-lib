import { computed, effect, Image, keymap, linkedSignal, List, signal, View } from "nsh";
import { Text } from "./Text";
import { GlassDialog, GlassGroup, GlassToolbar, dialogClass, glass } from "./Glass";
import type { ListRef, ViewRef } from "nsh";
import { fileResults as files, searching, searchSection } from "../search";
import { EmptySearch } from "./SearchBox";
import { Button } from "nsh/base";
import { Library } from "wallpaper-native";
import { canApply, run, notify, reportError, smoothWheel, t } from "../preferences";
import { LockScreenAction, WallpaperAction } from "./WallpaperAction";
import { PhotoViewer } from "./PhotoViewer";
import { imageQueue, cancelPreviewTrim, releasePreview } from "./Thumbnail";
import { deleteLocalFiles, localDeletion, localFolder, page, scanLocalFiles, type LocalDeletion } from "../library";
import { columns } from "./Gallery";
import { imagesSuspended, motionHidden } from "../motion";
import { selectDesktop } from "../desktopSelection";
import { Action, AlertActions, BackToTop } from "./Action";

function LocalImage(props: {
  name: string;
  preview?: boolean;
  revision?: number;
  loadImage: (name: string, preview: boolean, revision: number, folder: string) => Promise<string | null | undefined>;
  schedule?: ReturnType<typeof imageQueue>;
  missing: () => void;
}) {
  const request = computed(() => ({
    name: props.name, preview: !!props.preview, revision: props.revision ?? 0, folder: localFolder(),
  }));
  const src = linkedSignal<string>(() => { void request(); void imagesSuspended(); return ""; });
  const failed = linkedSignal<boolean>(() => { void request(); return false; });
  const decoded = linkedSignal<boolean>(() => { void src(); return false; });
  let onImageError = () => {};

  effect(() => {
    const { name, preview, revision, folder } = request();
    let visible = true,
      original = "",
      timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    if (imagesSuspended() || !name || !folder || (!preview && motionHidden())) return;
    if (preview) cancelPreviewTrim();
    const stillListed = () => visible && localFolder() === folder && files().includes(name);
    function load(attempt: number) {
      const retry = (error: unknown) => {
        if (!stillListed()) return;
        src.set("");
        clearTimeout(timer);
        if (attempt < 2) timer = setTimeout(() => { if (stillListed()) load(attempt + 1); }, 150 * (attempt + 1));
        else {
          failed.set(true);
          reportError(error, () => {
            if (stillListed()) {
              failed.set(false);
              load(0);
            }
          });
        }
      };
      onImageError = () => retry(t("Preview unavailable") + " · " + name);
      const read = async () => {
        try {
          const data = await props.loadImage(name, preview, revision, folder);
          if (!visible) return;
          if (data == null) props.missing();
          else {
            if (preview) original = data;
            failed.set(false);
            src.set(data);
          }
        } catch (error) { retry(error); }
      };
      if (props.schedule) cancel = props.schedule(read, name);
      else void read();
    }
    load(0);
    return () => {
      visible = false;
      clearTimeout(timer);
      cancel?.();
      if (original) releasePreview(original);
    };
  });
  return (
    <View
      testID={props.preview ? "local-preview-image" : "local-thumbnail-" + props.name}
      class={props.preview ? "" : "bg-muted overflow-hidden shrink-0"}
      style={props.preview ? { width: "100%", height: "100%" } : { width: "100%", aspectRatio: 16 / 9 }}
    >
      <If when={failed()}>
        <Text class="m-auto text-xs text-muted-foreground">{t("Preview unavailable")}</Text>
      </If>
      <If when={src()}>
        {(url) => (
          <Image
            testID={(props.preview ? "local-full-" : "local-image-") + props.name}
            src={url()}
            onLoad={() => decoded.set(true)}
            accessibilityState={{ busy: !decoded() }}
            onError={() => onImageError()}
            style={{ width: "100%", height: "100%", objectFit: props.preview ? "contain" : "cover" }}
          />
        )}
      </If>
    </View>
  );
}
function FileDetails(props: { name: string; revision: number; overlay?: boolean }) {
  const file = computed(() => ({ name: props.name, revision: props.revision, folder: localFolder() }));
  const details = linkedSignal<string>(() => { void file(); return ""; });
  effect(() => {
    let visible = true;
    const { name, folder } = file();
    if (!name || !folder) return;
    void Library.localDetails(name, folder)
      .then((raw) => {
        if (!visible || !raw) return;
        const info = JSON.parse(raw);
        details.set(info.width + " × " + info.height + " · " + (info.bytes / 1048576).toFixed(2) + " MiB");
      })
      .catch((error) => {
        if (visible) details.set(String(error));
      });
    return () => {
      visible = false;
    };
  });
  return (
    <Text
      class={
        props.overlay
          ? "text-xs text-white text-center line-clamp-1"
          : "text-xs text-muted-foreground text-center line-clamp-1"
      }
    >
      {details()}
    </Text>
  );
}
// Invalidating the view clears its keyboard context and its pending dialog.
const requested = linkedSignal<string>(() => { void page(); return ""; });
const confirm = linkedSignal<LocalDeletion | null>(() => {
  void page();
  return null;
});
export const localPreview = computed(() => requested() && files().includes(requested()) ? requested() : "");
export const localDialog = computed(() => !!localPreview() || !!confirm());

export function LocalGallery(props: { sidebarWidth: number }) {
  let previewOpener: ViewRef | undefined;
  const closePreview = () => {
    requested.set("");
    const opener = previewOpener;
    previewOpener = undefined;
    if (opener) setTimeout(() => opener.focus(), 0);
  };
  const chosen = linkedSignal<string[]>(() => { void searchSection(); return []; });
  const visible = computed(() => new Set(files()));
  const selection = computed(() => chosen().filter(name => visible().has(name)));
  const selectedNames = computed(() => new Set(selection()));
  const revision = signal(0);
  let grid: ListRef | undefined;
  const scrolled = signal(false);
  function scroll(y:number) { lastOffset=y; scrolled.set(y>12); }
  let lastOffset = 0, restoreOffset: number | undefined;
  effect(() => {
    const key = searchSection();
    if (!grid || (!key && restoreOffset === undefined)) return;
    if (key && restoreOffset === undefined) restoreOffset = lastOffset;
    const offset = key ? 0 : restoreOffset ?? 0;
    if (!key) restoreOffset = undefined;
    const timer = setTimeout(() => grid?.scrollToOffset({ offset, animated: false }), 0);
    return () => clearTimeout(timer);
  });
  effect(() => {
    if (!localPreview() || confirm()) return;
    return keymap.bind({ left: () => step(-1), right: () => step(1) });
  });
  const cache = new Map<string, string>();
  const pending = new Map<string, Promise<string | null | undefined>>();
  effect(() => { if (imagesSuspended()) { cache.clear(); pending.clear(); } });
  const cacheKey = (folder: string, generation: number, name: string) => folder + "\0" + generation + ":" + name;
  // Keep at most two thumbnail requests inside Rust, matching its disk
  // semaphore. A recycled row can leave the queue without starting any IO.
  const viewport = new Set<string>();
  const schedule = imageQueue(2, name => viewport.has(name));
  async function loadImage(name: string, preview: boolean, generation: number, folder: string) {
    if (preview) return Library.localImage(name, true, folder);
    const key = cacheKey(folder, generation, name);
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const shared = pending.get(key);
    if (shared) return shared;
    const request = Library.localImage(name, false, folder);
    pending.set(key, request);
    try {
      const data = await request;
      if (data && pending.get(key) === request && generation === revision() && folder === localFolder()) {
        cache.set(key, data);
        if (cache.size > 120) cache.delete(cache.keys().next().value!);
      }
      return data;
    } finally {
      if (pending.get(key) === request) pending.delete(key);
    }
  }
  async function scan() {
    cache.clear();
    await scanLocalFiles();
    revision.update((v) => v + 1);
  }
  let missingScan: Promise<void> | undefined;
  function missing() {
    missingScan ??= scanLocalFiles().catch(reportError).finally(() => { missingScan = undefined; });
  }
  run(scanLocalFiles);
  const previewAspect = linkedSignal<number>(() => { void localPreview(); void localFolder(); return 16 / 9; });
  effect(() => {
    const name = localPreview();
    if (!name) return;
    let current = true;
    void Library.localDetails(name, localFolder())
      .then((raw) => {
        if (!raw || !current) return;
        const { width, height } = JSON.parse(raw);
        if (width > 0 && height > 0) previewAspect.set(width / height);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  });
  function toggle(name: string) {
    const s = selection();
    chosen.set(selectedNames().has(name) ? s.filter(n => n !== name) : [...s, name]);
  }
  function applyLocal(name: string, monitor?: string) {
    run(async () => {
      if (await selectDesktop(monitor).photo(name, localFolder())) notify(t("Applied"));
    });
  }
  const lockBusy = signal(false);
  function applyLockScreen(name: string) {
    if (lockBusy()) return;
    lockBusy.set(true);
    run(async () => {
      try {
        await Library.applyLocalLockScreen(name, localFolder());
        notify(t("Lock screen updated"));
      } finally { lockBusy.set(false); }
    });
  }
  async function remove() {
    const choice = confirm();
    if (!choice) return;
    confirm.set(null);
    for (const name of choice.names) {
      const key = cacheKey(choice.folder, revision(), name);
      pending.delete(key);
      cache.delete(key);
    }
    const result = await deleteLocalFiles(choice);
    const deleted = new Set(result.deleted);
    chosen.update(names => names.filter(name => !deleted.has(name)));
    if (deleted.has(requested())) requested.set("");
    const feedback = result.failed.length ? reportError : notify;
    feedback(
      t("Delete") +
        " · " +
        result.deleted.length +
        (result.failed.length ? " · " + result.failed.map((f) => f.name + " " + f.error).join(", ") : ""),
    );
  }
  const step = (delta: number) => {
    const name = files()[files().indexOf(localPreview()) + delta];
    if (name) requested.set(name);
  };
  return (
    <View class="flex-1 gap-2">
      <GlassToolbar label={t("Local photos")}>
        <Action icon="refresh-cw" id="scan-local" label={t("Refresh")} press={() => run(scan)} />
        <Action
          icon="folder-open"
          label={t("Open folder")}
          press={() => run(() => Library.openLocation("folder"))}
        />
        <Action
          icon="list-checks"
          id="select-all-local"
          label={t("Select all")}
          disabled={!files().length}
          press={() => chosen.set([...files()])}
        />
        <Action
          icon="list-x"
          label={t("Clear selection")}
          disabled={!selection().length}
          press={() => chosen.set([])}
        />
        <Action
          icon="trash-2"
          id="delete-selected"
          label={t("Delete selected") + " · " + selection().length}
          disabled={!selection().length}
          press={() => confirm.set(localDeletion([...selection()]))}
        />
      </GlassToolbar>
      <EmptySearch />
      <If when={!searching() && !files().length}>
        <Text class="text-xs text-muted-foreground">{t("No downloaded wallpapers yet")}</Text>
      </If>
      <List
        smoothWheel={smoothWheel()}
        testID="local-grid"
        ref={node => { grid = node; }}
        onViewableItemsChange={({ viewableItems }) => {
          viewport.clear();
          for (const row of viewableItems) viewport.add(row.item);
        }}
        onScroll={({offset}) => scroll(offset.y)}
        onScrollEnd={({offset}) => scroll(offset.y)}
        scrollEventThrottle={80}
        each={files()}
        keyExtractor={(name) => name}
        numColumns={columns(props.sidebarWidth)}
        estimatedItemSize={210}
        class="flex-1"
        contentStyle={{ gap: 6 }}
      >
        {(name) => {
          let button: ViewRef | undefined;
          return (
            <View class="w-full min-w-0 gap-1 overflow-hidden rounded-xl border border-border" style={glass("cell")}>
              <Button
                ref={(node) => {
                  button = node;
                }}
                onPress={() => {
                  previewOpener = button;
                  requested.set(name());
                }}
                accessibilityLabel={t("Preview") + " " + name()}
                class="w-full min-w-0 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <LocalImage name={name()} revision={revision()} loadImage={loadImage} schedule={schedule} missing={missing} />
                <Text class="text-xs px-2 py-1 text-foreground line-clamp-1 text-center">{name()}</Text>
                <FileDetails name={name()} revision={revision()} />
              </Button>
              <View class="mx-2 mb-2 self-start flex-row flex-wrap gap-1 rounded-full" style={glass("strip")}>
                <GlassGroup.Provider value={true}>
                  <WallpaperAction
                    id={"apply-local-" + name()}
                    disabled={!canApply()}
                    apply={(id) => applyLocal(name(), id)}
                  />
                  <LockScreenAction id={"lock-local-" + name()} disabled={lockBusy()} press={() => applyLockScreen(name())} />
                  <Action
                    icon="square-check"
                    id={"select-" + name()}
                    selected={selectedNames().has(name())}
                    label={t("Select")}
                    press={() => toggle(name())}
                  />
                  <Action
                    icon="trash-2"
                    id={"delete-local-" + name()}
                    label={t("Delete")}
                    press={() => confirm.set(localDeletion([name()]))}
                  />
                </GlassGroup.Provider>
              </View>
            </View>
          );
        }}
      </List>
      <If when={scrolled()}>
        <BackToTop id="local-top" press={() => { scroll(0); grid?.scrollToOffset({offset:0,animated:false}); }}/>
      </If>
      <If when={localPreview()}>
        {(name) => (
          <PhotoViewer
            identity={name()}
            title={name()}
            aspect={previewAspect()}
            closeId="close-local"
            close={closePreview}
            anchor={previewOpener}
            photo={() => <View class="absolute inset-0">
              <If when={!imagesSuspended()}>
                <Image src={cache.get(cacheKey(localFolder(), revision(), name()))} class="absolute inset-0" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
              </If>
              <LocalImage name={name()} preview loadImage={loadImage} missing={missing} />
            </View>}
            details={() => <FileDetails name={name()} revision={revision()} overlay />}
            actions={() => (
              <View class="flex-row items-center">
                <Action icon="chevron-left" label={t("Previous")} press={() => step(-1)} />
                <Action icon="chevron-right" label={t("Next")} press={() => step(1)} />
                <WallpaperAction disabled={!canApply()} apply={(id) => applyLocal(name(), id)} />
                <LockScreenAction id="lock-local-preview" disabled={lockBusy()} press={() => applyLockScreen(name())} />
                <Action id="delete-local-preview" icon="trash-2" label={t("Delete")} press={() => confirm.set(localDeletion([name()]))} />
              </View>
            )}
          />
        )}
      </If>
      <If when={confirm()}>
        <GlassDialog
          open
          role="alertdialog"
          accessibilityLabel={t("Delete selected") + " (" + (confirm()?.names.length ?? 0) + ")?"}
          class={dialogClass}
          backdropStyle={glass("scrim")}
          onOpenChange={({ open }) => {
            if (!open) confirm.set(null);
          }}
        >
          <View class="gap-3 p-5">
            <Text class="text-sm font-semibold text-foreground">
              {t("Delete selected")} ({confirm()?.names.length})?
            </Text>
            <AlertActions actions={[
              { id: "cancel-delete", label: t("Cancel"), press: () => confirm.set(null) },
              { id: "confirm-delete", primary: true, destructive: true, label: t("Delete"), press: () => run(remove) },
            ]} />
          </View>
        </GlassDialog>
      </If>
    </View>
  );
}
