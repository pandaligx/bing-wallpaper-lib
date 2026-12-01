import { effect, Image, keymap, List, signal, View, windowSize } from "nsh";
import { Text } from "./Text";
import { GlassDialog, GlassToolbar, dialogClass, glass } from "./Glass";
import type { ViewRef } from "nsh";
import { Button } from "nsh/base";
import { Library } from "wallpaper-native";
import { canApply, run, notify, reportError, smoothWheel, t } from "../preferences";
import { WallpaperAction } from "./WallpaperAction";
import { PhotoViewer } from "./PhotoViewer";
import { localFiles as files, scanLocalFiles } from "../library";
import { columns } from "./Gallery";
import { Action } from "./Action";

function LocalImage(props: {
  name: string;
  preview?: boolean;
  revision?: number;
  loadImage: (name: string, preview: boolean, revision: number) => Promise<string>;
}) {
  const src = signal(""),
    failed = signal(false),
    decoded = signal(false);
  let onImageError = () => {};

  effect(() => {
    const name = props.name,
      preview = !!props.preview,
      revision = props.revision ?? 0;
    let visible = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    src.set("");
    decoded.set(false);
    failed.set(false);
    function load(attempt: number) {
      const retry = (error: unknown) => {
        if (!visible) return;
        src.set("");
        if (attempt < 2) timer = setTimeout(() => load(attempt + 1), 150 * (attempt + 1));
        else {
          failed.set(true);
          reportError(error, () => {
            if (visible) {
              failed.set(false);
              load(0);
            }
          });
        }
      };
      onImageError = () => retry(t("Preview unavailable") + " · " + name);
      void props
        .loadImage(name, preview, revision)
        .then((data) => {
          if (visible) src.set(data);
        })
        .catch(retry);
    }
    load(0);
    return () => {
      visible = false;
      clearTimeout(timer);
      if (preview) setTimeout(() => Library.trimImages(), 0);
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
  const details = signal("");
  effect(() => {
    void props.revision;
    let visible = true;
    details.set("");
    void Library.localDetails(props.name)
      .then((raw) => {
        if (!visible) return;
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
export function LocalGallery(props: { sidebarWidth: number }) {
  let previewOpener: ViewRef | undefined;
  const closePreview = () => {
    preview.set("");
    const opener = previewOpener;
    previewOpener = undefined;
    if (opener) setTimeout(() => opener.focus(), 0);
  };
  const selection = signal<string[]>([]),
    preview = signal(""),
    confirm = signal<string[]>([]);
  const revision = signal(0);
  effect(() => {
    if (!preview() || confirm().length) return;
    return keymap.bind({ left: () => step(-1), right: () => step(1) });
  });
  const cache = new Map<string, string>();
  const pending = new Map<string, Promise<string>>();
  function loadImage(name: string, preview: boolean, generation: number): Promise<string> {
    if (preview) return Library.localImage(name, true);
    const key = generation + ":" + name;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return Promise.resolve(hit);
    }
    const shared = pending.get(key);
    if (shared) return shared;
    const request = Library.localImage(name, false)
      .then((data) => {
        if (generation === revision()) {
          cache.set(key, data);
          if (cache.size > 120) cache.delete(cache.keys().next().value!);
        }
        return data;
      })
      .finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  }
  async function scan() {
    cache.clear();
    await scanLocalFiles();
    const names = files();
    revision.update((v) => v + 1);
    selection.update((s) => s.filter((name) => names.includes(name)));
  }
  run(scanLocalFiles);
  const previewAspect = signal(16 / 9);
  effect(() => {
    const name = preview();
    if (!name) return;
    let current = true;
    previewAspect.set(16 / 9);
    void Library.localDetails(name)
      .then((raw) => {
        const { width, height } = JSON.parse(raw);
        if (current && width > 0 && height > 0) previewAspect.set(width / height);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  });
  function toggle(name: string) {
    selection.update((s) => (s.includes(name) ? s.filter((n) => n !== name) : [...s, name]));
  }
  function applyLocal(name: string, monitor?: string) {
    run(async () => {
      if (monitor === undefined) await Library.applyLocal(name);
      else await Library.applyLocalToMonitor(name, monitor);
      notify(t("Applied"));
    });
  }
  async function remove() {
    const names = confirm();
    confirm.set([]);
    const result: { deleted: string[]; failed: { name: string; error: string }[] } = JSON.parse(
      await Library.deleteLocal(JSON.stringify(names)),
    );
    if (result.deleted.includes(preview())) preview.set("");
    const feedback = result.failed.length ? reportError : notify;
    feedback(
      t("Delete") +
        " · " +
        result.deleted.length +
        (result.failed.length ? " · " + result.failed.map((f) => f.name + " " + f.error).join(", ") : ""),
    );
    await scan();
  }
  const step = (delta: number) => {
    const name = files()[files().indexOf(preview()) + delta];
    if (name) preview.set(name);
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
          label={t("Select all")}
          disabled={!files().length}
          press={() => selection.set([...files()])}
        />
        <Action
          icon="list-x"
          label={t("Clear selection")}
          disabled={!selection().length}
          press={() => selection.set([])}
        />
        <Action
          icon="trash-2"
          id="delete-selected"
          label={t("Delete selected") + " · " + selection().length}
          disabled={!selection().length}
          press={() => confirm.set([...selection()])}
        />
      </GlassToolbar>
      <If when={!files().length}>
        <Text class="text-xs text-muted-foreground">{t("No downloaded wallpapers yet")}</Text>
      </If>
      <List
        smoothWheel={smoothWheel()}
        testID="local-grid"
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
            <View class="w-full min-w-0 gap-1 overflow-hidden rounded-xl border border-border bg-card" style={glass("cell")}>
              <Button
                ref={(node) => {
                  button = node;
                }}
                onPress={() => {
                  previewOpener = button;
                  preview.set(name());
                }}
                accessibilityLabel={t("Preview") + " " + name()}
                class="w-full min-w-0 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <LocalImage name={name()} revision={revision()} loadImage={loadImage} />
                <Text class="text-xs px-2 py-1 text-foreground line-clamp-1 text-center">{name()}</Text>
                <FileDetails name={name()} revision={revision()} />
              </Button>
              <View class="flex-row flex-wrap gap-1 px-2 pb-2">
                <WallpaperAction
                  id={"apply-local-" + name()}
                  disabled={!canApply()}
                  apply={(id) => applyLocal(name(), id)}
                />
                <Action
                  icon="square-check"
                  id={"select-" + name()}
                  selected={selection().includes(name())}
                  label={t("Select")}
                  press={() => toggle(name())}
                />
                <Action
                  icon="trash-2"
                  id={"delete-local-" + name()}
                  label={t("Delete")}
                  press={() => confirm.set([name()])}
                />
              </View>
            </View>
          );
        }}
      </List>
      <If when={preview()}>
        {(name) => (
          <PhotoViewer
            identity={name()}
            title={name()}
            aspect={previewAspect()}
            closeId="close-local"
            close={closePreview}
            anchor={previewOpener}
            photo={() => <View class="absolute inset-0">
              <Image src={cache.get(revision() + ":" + name())} class="absolute inset-0" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
              <LocalImage name={name()} preview loadImage={loadImage} />
            </View>}
            details={() => <FileDetails name={name()} revision={revision()} overlay />}
            actions={() => (
              <View class="flex-row items-center">
                <Action icon="chevron-left" label={t("Previous")} press={() => step(-1)} />
                <Action icon="chevron-right" label={t("Next")} press={() => step(1)} />
                <WallpaperAction disabled={!canApply()} apply={(id) => applyLocal(name(), id)} />
                <Action icon="trash-2" label={t("Delete")} press={() => confirm.set([name()])} />
              </View>
            )}
          />
        )}
      </If>
      <If when={confirm().length > 0}>
        <GlassDialog
          open
          role="alertdialog"
          accessibilityLabel={t("Delete selected") + " (" + confirm().length + ")?"}
          class={dialogClass}
          backdropStyle={glass("scrim")}
          onOpenChange={({ open }) => {
            if (!open) confirm.set([]);
          }}
        >
          <View class="gap-3 p-5">
            <Text class="text-sm font-semibold text-foreground">
              {t("Delete selected")} ({confirm().length})?
            </Text>
            <View class="flex-row gap-2">
              <Action id="cancel-delete" label={t("Cancel")} press={() => confirm.set([])} />
              <Action id="confirm-delete" primary destructive label={t("Delete")} press={() => run(remove)} />
            </View>
          </View>
        </GlassDialog>
      </If>
    </View>
  );
}
