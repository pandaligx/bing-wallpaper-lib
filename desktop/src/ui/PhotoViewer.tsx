import { computed, createMotion, effect, signal, View, windowSize } from "nsh";
import { Text } from "./Text";
import type { ViewRef } from "nsh";
import { Dialog } from "nsh/base";
import { photoMotion, t } from "../preferences";
import { GlassAction } from "./Action";
import { captionShade, glass, GlassFace, useDialogBackdrop } from "./Glass";

interface ViewerProps {
  identity: string;
  aspect?: number;
  title: string;
  closeId: string;
  close: () => void;
  anchor?: ViewRef;
  photo: () => ReturnType<typeof View>;
  badge?: () => ReturnType<typeof View>;
  overlay?: () => ReturnType<typeof View>;
  details: () => ReturnType<typeof View>;
  actions: () => ReturnType<typeof View>;
}

export function PhotoViewer(props: ViewerProps) {
  useDialogBackdrop(18);
  const overPhoto = signal(false);
  let close: ViewRef | undefined;
  const zoomMotion = createMotion();
  let zoom = 1, offset = { x: 0, y: 0 };
  let drag: { x: number; y: number } | undefined;
  const widthLimit = () => Math.max(1, Math.min(1400, (windowSize().height - 108) * (props.aspect ?? 16 / 9)));
  const width = () => Math.max(1, Math.min(widthLimit(), windowSize().width - 32));
  const height = () => width() / (props.aspect ?? 16 / 9);
  const progress = createMotion({initial: {opacity: 0}}).opacity;
  const fallback = { x: 0, y: 0, scale: 0.88 };
  const origin = signal(fallback);
  const blend = (from: number, to: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  const pictureTransform = computed(() => [
    { translateX: blend(origin().x, 0) }, { translateY: blend(origin().y, 0) }, { scale: blend(origin().scale, 1) },
  ]);
  // Keep the full-size photograph opaque through most of its travel so that
  // Direct2D does not allocate an opacity layer at every intermediate size.
  const pictureOpacity = progress.interpolate({inputRange: [0, .16, 1], outputRange: [0, 1, 1]});
  const controlsOpacity = progress.interpolate({inputRange: [0, .65, 1], outputRange: [0, 0, 1]});
  const backdropOpacity = progress.interpolate({inputRange: [0, .65, 1], outputRange: [0, 1, 1]});
  const openedPhoto = props.identity;
  let frame: ViewRef | undefined;
  let closing = false, mounted = true, opening = false;
  let openingSize = windowSize();
  function measure(node?: ViewRef) {
    return node?.measure().catch(() => null);
  }
  async function endpoint() {
    if (openedPhoto !== props.identity) return fallback;
    const [from, to] = await Promise.all([measure(props.anchor), measure(frame)]);
    if (!from || !to || !to.bounds.size.width || !to.bounds.size.height) return fallback;
    const w = from.bounds.size.width, h = Math.min(from.bounds.size.height, w * 9 / 16);
    const x = from.pagePosition.x + w / 2, y = from.pagePosition.y + h / 2;
    const screen = windowSize();
    if (w <= 0 || h <= 0 || x < 0 || y < 0 || x > screen.width || y > screen.height) return fallback;
    return {
      x: x - (to.pagePosition.x + to.bounds.size.width / 2),
      y: y - (to.pagePosition.y + to.bounds.size.height / 2),
      scale: Math.min(1, w / to.bounds.size.width, h / to.bounds.size.height),
    };
  }
  async function appear() {
    close?.focus();
    if (photoMotion() !== "full") {
      progress.set(1);
      return;
    }
    opening = true;
    openingSize = windowSize();
    const start = await endpoint();
    if (!mounted || closing) return;
    origin.set(start);
    await progress.timing(1, {duration: 320, easing: "easeOut"});
    opening = false;
  }
  async function dismiss() {
    if (!mounted || closing) return;
    closing = true;
    if (photoMotion() === "full") {
      const size = windowSize();
      if (!opening && (openedPhoto !== props.identity || openingSize.width !== size.width || openingSize.height !== size.height)) {
        const end = await endpoint();
        if (!mounted) return;
        origin.set(end);
      }
      // Retarget the one native clock at its live position, also on early Escape.
      await progress.timing(0, {duration: 230, easing: "easeInOut"});
    }
    if (mounted) props.close();
  }
  effect(() => () => {
    mounted = false;
    void progress.stop();
    zoomMotion.stop();
  });
  function position(x: number, y: number, scale: number, animate: boolean) {
    const clamp = (v: number, size: number) => Math.max(-size, Math.min(size, v));
    offset = { x: clamp(x, (width() * (scale - 1)) / 2), y: clamp(y, (height() * (scale - 1)) / 2) };
    zoom = scale;
    for (const [channel, value] of [[zoomMotion.translateX, offset.x], [zoomMotion.translateY, offset.y], [zoomMotion.scale, zoom]] as const) {
      if (animate) void channel.timing(value, {duration: 120, easing: "easeOut"});
      else channel.set(value);
    }
  }
  function magnify(value: number, x: number, y: number, animate: boolean) {
    const next = Math.min(4, Math.max(1, value)),
      ratio = next / zoom;
    if (ratio === 1) return;
    position(
      offset.x * ratio + (x - width() / 2) * (1 - ratio),
      offset.y * ratio + (y - height() / 2) * (1 - ratio),
      next, animate,
    );
  }
  effect(() => {
    void props.identity;
    position(0, 0, 1, false);
    drag = undefined;
  });
  return (
    <Dialog
      open
      animation="none"
      class="m-auto"
      style={{ width: "100%", maxWidth: widthLimit() + 32, alignSelf: "center" }}
      accessibilityLabel={props.title}
      closeOnEscape={false}
      closeOnBackdropPress={false}
      backdropTestID="preview-backdrop"
      backdropStyle={[glass("photoScrim"), { opacity: backdropOpacity }]}
      onOpen={() => void appear()}
      onCancel={() => void dismiss()}
    >
      <View class="items-center px-4">
        <View testID="preview-empty-space" class="absolute inset-0" onPress={() => void dismiss()} />
        <View testID="preview-image" ref={(node) => { frame = node; }} style={{ width: "100%", aspectRatio: props.aspect ?? 16 / 9 }}>
          <View
            testID="preview-picture-motion"
            class="overflow-hidden rounded-xl"
            style={{ width: "100%", height: "100%", transform: pictureTransform(), opacity: pictureOpacity }}
            onWheel={(e) =>
              magnify(
                zoom * Math.exp(-e.delta.y * (e.deltaMode === "lines" ? 0.12 : 0.009)),
                e.position.x,
                e.position.y,
                e.deltaMode === "lines" && photoMotion() === "full",
              )
            }
            onMouseMove={(e) => {
              if (e.pressedButton !== "left" || zoom === 1) {
                drag = undefined;
                return;
              }
              if (drag) position(offset.x + e.position.x - drag.x, offset.y + e.position.y - drag.y, zoom, false);
              drag = e.position;
            }}
            onMouseUp={() => {
              drag = undefined;
            }}
            onMouseEnter={() => overPhoto.set(true)}
            onMouseLeave={() => {
              overPhoto.set(false);
              drag = undefined;
            }}
          >
            <View
              style={{
                width: "100%",
                height: "100%",
                transform: [{ translateX: zoomMotion.translateX }, { translateY: zoomMotion.translateY }, { scale: zoomMotion.scale }],
              }}
            >
              {props.photo()}
            </View>
            <View
              class="absolute bottom-0 inset-x-0 items-center px-4 pt-5 pb-3"
              style={captionShade}
            >
              <Text class="text-sm text-white font-semibold text-center line-clamp-1">{props.title}</Text>
              {props.details()}
            </View>
            {props.overlay?.()}
            <If when={overPhoto() ? props.badge : undefined}>{(badge) => badge()()}</If>
            <View class="absolute top-2 right-2">
              <GlassAction
                id={props.closeId}
                icon="x"
                label={t("Close")}
                press={() => void dismiss()}
                buttonRef={(node) => {
                  close = node;
                }}
              />
            </View>
          </View>
        </View>
        <View class="mt-2 flex-row items-center justify-center rounded-full px-2 py-1" style={{ opacity: controlsOpacity }}>
          <GlassFace finish="field" radius={20} refraction={false} />
          {props.actions()}
        </View>
      </View>
    </Dialog>
  );
}
