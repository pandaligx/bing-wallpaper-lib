import { View } from "nsh";
import { Toast, ToastStack } from "nsh/base";
import { applied, isError, notify, retryNotice, status, t } from "../preferences";
import { Action } from "./Action";
import { GlassGroup, glass } from "./Glass";
import { Icon } from "./Icon";
import { Text } from "./Text";

// Dialogs own their accessible tree. Keep feedback and the retry action on
// the visible surface, without changing the image bounds or zoom transform.
export function StatusNotice(props: { preview?: boolean }) {
  const body = () => (
    <View
      testID="glass-status"
      class="max-w-full flex-row items-center gap-2 rounded-2xl px-2 py-1"
      style={glass(props.preview ? "previewBar" : "floating")}
      accessibilityLiveRegion={isError() ? "assertive" : props.preview ? "polite" : undefined}
    >
      <Icon name={isError() ? "circle-alert" : "circle-check"}
        ink={isError() ? "destructive" : "muted-foreground"} />
      <Text
        testID={applied() && status() === t("Applied") ? "applied" : "status"}
        class={props.preview
          ? "min-w-0 shrink text-xs text-foreground line-clamp-2"
          : "flex-1 text-xs text-foreground"}
      >
        {status()}
      </Text>
      <GlassGroup.Provider value={true}>
        <If when={retryNotice()}>
          {(retry) => (
            <Action id="retry-status" icon="rotate-ccw" label={t("Retry")}
              press={() => {
                const action = retry();
                notify("");
                action();
              }} />
          )}
        </If>
        <If when={!props.preview || isError()}>
          <Action id="dismiss-status" icon="x" label={t("Close")} press={() => notify("")} />
        </If>
      </GlassGroup.Provider>
    </View>
  );
  return (
    <If when={!!status()}>
      <View
        testID={props.preview ? "preview-notice" : "window-notice"}
        class={props.preview ? "absolute left-10 right-10 top-2 items-center" : "w-full"}
      >
        <If when={!props.preview && !isError()} else={body()}>
          <ToastStack placement="bottomCenter" closeOnEscape={false} class="w-full">
            <Toast role="status" transitionStatus="present" accessibilityLabel={status()}
              class="w-full" onDismissRequest={() => notify("")}>
              {body()}
            </Toast>
          </ToastStack>
        </If>
      </View>
    </If>
  );
}
