import { signal, View } from "nsh";
import { Motion } from "wallpaper-native";
import { active, forgetVideoDownload } from "../library";
import { localVersion, localVideoKeys, motionError, refreshPlayer, savedVersion, viewer } from "../motion";
import { notify, t } from "../preferences";
import { AlertActions } from "./Action";
import { dialogClass, glass, GlassDialog } from "./Glass";
import { Text } from "./Text";

interface Removal {
  key: string;
  token: string;
  name: string;
  managed: boolean;
  playing: boolean;
}

const pending = signal<Removal | null>(null);
const busy = signal(false);
export const removingVideo = () => !!pending() || busy();

// Resolve a specific local rendition, never a URL, title or a path from the UI.
export async function requestVideoRemoval(key: string, expectedPath = "") {
  if (!key || removingVideo() || active().includes(key)) return;
  busy.set(true);
  try {
    const item = JSON.parse(await Motion.reviewRemoval(key, expectedPath));
    pending.set({ ...item, key });
  } catch (error) { motionError(error); }
  finally { busy.set(false); }
}

function cancel() {
  if (!busy()) pending.set(null);
}
async function confirm() {
  const item = pending();
  if (!item || busy()) return;
  busy.set(true);
  try {
    await Motion.removeVideo(item.key, item.token, item.playing);
    if (viewer()?.localKey === item.key) viewer.set(null);
    await forgetVideoDownload(item.key);
    localVersion.update(n => n + 1);
    localVideoKeys.update(known => {
      const next = new Set(known);
      next.delete(item.key);
      return next;
    });
    // A saved remote card may be linked to the just-removed local rendition.
    savedVersion.update(n => n + 1);
    notify(t(item.managed ? "Video deleted" : "Video removed from library"));
  } catch (error) {
    motionError(error);
    localVersion.update(n => n + 1);
  } finally {
    pending.set(null);
    busy.set(false);
    void refreshPlayer().catch(motionError);
  }
}

export function VideoRemovalDialog() {
  const title = () => t(pending()?.managed ? "Delete local video?" : "Remove video from library?");
  const button = () => pending()?.playing
    ? t(pending()?.managed ? "Stop and delete" : "Stop and remove")
    : t(pending()?.managed ? "Delete" : "Remove from library");
  return <If when={pending()}>
    <GlassDialog open role="alertdialog" accessibilityLabel={title()} class={dialogClass}
      backdropStyle={glass("scrim")} onOpenChange={({ open }) => { if (!open) cancel(); }}>
      <View class="gap-3 p-5">
        <Text class="text-sm font-semibold text-foreground">{title()}</Text>
        <Text class="text-xs text-foreground line-clamp-3">{pending()?.name}</Text>
        <If when={!pending()?.managed}>
          <Text class="text-xs text-muted-foreground">{t("The original file will be kept.")}</Text>
        </If>
        <If when={pending()?.playing}>
          <Text class="text-xs text-muted-foreground">{t("This will stop your live wallpaper.")}</Text>
        </If>
        <AlertActions actions={[
          { id:"cancel-video-delete", label:t("Cancel"), disabled:busy(), press:cancel },
          { id:"confirm-video-delete", label:button(), primary:true, destructive:true, disabled:busy(), press:() => void confirm() },
        ]} />
      </View>
    </GlassDialog>
  </If>;
}
