import { createMotion, effect, platform, signal, View, windowSize } from "nsh";
import { Text } from "./Text";
import type { ViewRef } from "nsh";
import { Dialog } from "nsh/base";
import { photoMotion, t } from "../preferences";
import { GlassAction } from "./Action";
import { captionShade, glass, opaqueMaterials, GlassFace } from "./Glass";

// GTK can blur a widget subtree, while the native dialog is drawn in a separate overlay.
export const blurWindowContent = signal(false);

interface ViewerProps {
  identity: string;
  aspect?: number;
  title: string;
  closeId: string;
  close: () => void;
  anchor?: ViewRef;
  photo: () => ReturnType<typeof View>;
  details: () => ReturnType<typeof View>;
  actions: () => ReturnType<typeof View>;
}

export function PhotoViewer(props: ViewerProps) {
  effect(() => {
    if (platform.os !== "linux" || opaqueMaterials()) return;
    blurWindowContent.set(true);
    return () => blurWindowContent.set(false);
  });
  let close: ViewRef | undefined;
  const zoom = signal(1),
    offset = signal({ x: 0, y: 0 });
  let drag: { x: number; y: number } | undefined;
  const width = () =>
    Math.max(
      1,
      Math.min(1400, windowSize().width - 32, (windowSize().height - 108) * (props.aspect ?? 16 / 9)),
    );
  const height = () => width() / (props.aspect ?? 16 / 9);
  const picture = createMotion({ initial: { opacity: 0 } });
  const controls = createMotion({ initial: { opacity: 0 } });
  const backdrop = createMotion({ initial: { opacity: 0 } });
  const openedPhoto = props.identity;
  let frame: ViewRef | undefined;
  let closing = false, mounted = true;
  function measure(node?: ViewRef) {
    return node?.measure().catch(() => null);
  }
  async function endpoint() {
    const fallback = { x: 0, y: 0, scale: 0.88 };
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
      picture.opacity.set(1);
      controls.opacity.set(1);
      backdrop.opacity.set(1);
      return;
    }
    void backdrop.play({ keyframes: { opacity: [0, 1] }, duration: 180, ignoreReduceMotion: true });
    const start = await endpoint();
    if (!mounted || closing) return;
    void picture.play({
      keyframes: [{ opacity: 0, translateX: start.x, translateY: start.y, scale: start.scale },
        { opacity: 1, translateX: 0, translateY: 0, scale: 1 }],
      duration: 320, easing: "easeOut", ignoreReduceMotion: true,
    });
    void controls.play({ keyframes: { opacity: [0, 1] }, duration: 180, delay: 80, ignoreReduceMotion: true });
  }
  async function dismiss() {
    if (!mounted || closing) return;
    closing = true;
    if (photoMotion() === "full") {
      const end = await endpoint();
      if (!mounted) return;
      // A quick second click reverses from the current pose, even mid-opening.
      const [opacity, translateX, translateY, scale, toolsOpacity, shadeOpacity] = await Promise.all(
        [picture.opacity, picture.translateX, picture.translateY, picture.scale, controls.opacity, backdrop.opacity].map(channel => channel.getValue()));
      if (!mounted) return;
      void backdrop.play({ keyframes: { opacity: [shadeOpacity, 0] }, duration: 230, ignoreReduceMotion: true });
      void controls.play({ keyframes: { opacity: [toolsOpacity, 0] }, duration: 100, ignoreReduceMotion: true });
      await picture.play({
        keyframes: [{ opacity, translateX, translateY, scale },
          { opacity: 0, translateX: end.x, translateY: end.y, scale: end.scale }],
        duration: 230, easing: "easeInOut", ignoreReduceMotion: true,
      });
    }
    if (mounted) props.close();
  }
  effect(() => () => {
    mounted = false;
    picture.stop();
    controls.stop();
    backdrop.stop();
  });
  function pan(x: number, y: number, scale: number) {
    const clamp = (v: number, size: number) => Math.max(-size, Math.min(size, v));
    offset.set({ x: clamp(x, (width() * (scale - 1)) / 2), y: clamp(y, (height() * (scale - 1)) / 2) });
  }
  function magnify(value: number, x = width() / 2, y = height() / 2) {
    const next = Math.min(4, Math.max(1, value)),
      ratio = next / zoom();
    pan(
      offset().x * ratio + (x - width() / 2) * (1 - ratio),
      offset().y * ratio + (y - height() / 2) * (1 - ratio),
      next,
    );
    zoom.set(next);
  }
  effect(() => {
    void props.identity;
    zoom.set(1);
    offset.set({ x: 0, y: 0 });
    drag = undefined;
  });
  return (
    <Dialog
      open
      animation="none"
      class="m-auto"
      style={{ width: width(), alignSelf: "center" }}
      accessibilityLabel={props.title}
      closeOnEscape={false}
      closeOnBackdropPress={false}
      backdropTestID="preview-backdrop"
      backdropStyle={[glass("photoScrim"), { opacity: backdrop.opacity }]}
      onOpen={() => void appear()}
      onCancel={() => void dismiss()}
    >
      <View class="items-center">
        <View testID="preview-empty-space" class="absolute inset-0" onPress={() => void dismiss()} />
        <View testID="preview-image" ref={(node) => { frame = node; }} style={{ width: width(), height: height() }}>
          <View
            testID="preview-picture-motion"
            class="overflow-hidden rounded-xl"
            style={[{ width: "100%", height: "100%" }, picture.style]}
            onWheel={(e) =>
              magnify(
                zoom() * Math.exp(-e.delta.y * (e.deltaMode === "lines" ? 0.12 : 0.009)),
                e.position.x,
                e.position.y,
              )
            }
            onMouseMove={(e) => {
              if (e.pressedButton !== "left" || zoom() === 1) {
                drag = undefined;
                return;
              }
              if (drag) pan(offset().x + e.position.x - drag.x, offset().y + e.position.y - drag.y, zoom());
              drag = e.position;
            }}
            onMouseUp={() => {
              drag = undefined;
            }}
            onMouseLeave={() => {
              drag = undefined;
            }}
          >
            <View
              style={{
                width: "100%",
                height: "100%",
                transform: [{ translateX: offset().x }, { translateY: offset().y }, { scale: zoom() }],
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
        <View class="mt-2 flex-row items-center justify-center rounded-full px-2 py-1" style={{ opacity: controls.opacity }}>
          <GlassFace finish="field" radius={20} />
          {props.actions()}
        </View>
      </View>
    </Dialog>
  );
}
