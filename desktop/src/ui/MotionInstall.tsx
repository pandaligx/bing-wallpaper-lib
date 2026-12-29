import { View, windowSize } from "nsh";
import { setSource, source } from "../library";
import { dismissRepair, installFailure, installing, installPercent, installPlayer, player, repair } from "../motion";
import { t } from "../preferences";
import { Action } from "./Action";
import { dialogClass, glass, GlassDialog } from "./Glass";
import { Icon } from "./Icon";
import { Text } from "./Text";
import { TransferProgress } from "./TransferProgress";

export function MotionInstall() {
  const title = () => t("Video playback component");
  const info = () => t(repair()?.reason === "desktop"
    ? "Install once to play this wallpaper on your desktop."
    : "Install once to preview this video.");
  const install = (value?: string) => {
    if (value) setSource(value);
    if (source()) void installPlayer();
  };
  return <If when={!!repair()}>
    <GlassDialog open class={dialogClass} accessibilityLabel={title()} role="alertdialog"
      style={{ width: Math.min(324, windowSize().width-26), alignSelf:"center" }}
      backdropStyle={glass("scrim")} onOpenChange={e=>{ if (!e.open) dismissRepair(); }}>
      <View testID="motion-player-prompt" class="px-5 py-4 gap-3">
        <View class="flex-row items-center gap-2">
          <Icon name="video-frame" size={17} />
          <Text class="text-sm font-semibold text-foreground flex-1">{title()}</Text>
        </View>
        <View class="gap-1">
          <Text class="text-xs text-foreground">{installFailure() || info()}</Text>
          <Text class="text-xs text-muted-foreground">
            {"FFmpeg 9.1 · LGPL 2.1+ · " + ((player().packageBytes || 0) / 1048576).toFixed(1) + " MiB" + (source() ? " · " + source() : "")}
          </Text>
        </View>
        <If when={installing()} else={
          <View class="flex-row flex-wrap items-center justify-end gap-2">
            <Action id="motion-install-cancel" label={t("Cancel")} press={dismissRepair} />
            <If when={!!source()} else={
              <View class="flex-row gap-2">
                <Action id="motion-install-cn" label="GitCode" press={()=>install("cn")} />
                <Action id="motion-install-global" label="GitHub" press={()=>install("international")} />
              </View>
            }>
              <Action primary id="motion-install" label={t(installFailure() ? "Retry" : "Install and play")} press={()=>install()} />
            </If>
          </View>
        }>
          <View class="gap-1" testID="motion-install-progress">
            <TransferProgress label={title()} received={installPercent()} total={100} />
            <Text class="text-xs text-right text-muted-foreground" accessibilityLiveRegion="polite">
              {installPercent()+"%"}
            </Text>
          </View>
        </If>
      </View>
    </GlassDialog>
  </If>;
}
