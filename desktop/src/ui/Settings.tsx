import { appInfo, Clipboard, computed, linkedSignal, Scroll, signal, View, windowSize } from "nsh";
import { forgetTiles } from "./Thumbnail";
import { screens as displays } from "./WallpaperAction";
import { FileDialog } from "nsh/desktop";
import { NumberInput } from "nsh/base";
import type { JSX } from "nsh";
import { Text } from "./Text";
import { Library } from "wallpaper-native";
import { checking, checkUpdate, load, photoKey, photos, refresh, setSource, source, sourcePreference } from "../library";
import {
  configure,
  preferences,
  uiFontSize,
  run,
  startup,
  dailyEnabled,
  setDailyEnabled,
  setPeriodicEnabled,
  notify,
  reportError,
  smoothWheel,
  t,
} from "../preferences";
import type { Preferences } from "../preferences";
import { Icon, type IconName } from "./Icon";
import { Action } from "./Action";
import { GlassDialog, GlassToolbar, dialogClass, glass } from "./Glass";
import { ChoiceField, FieldLabel, FontSizeSlider, GlassInput, Toggle, ToolbarChoice } from "./WallpaperOptions";
import { TimePicker } from "./TimePicker";

export function Region() {
  return (
    <View class="gap-2">
      <Text class="text-xs font-semibold text-foreground">
        {t("Region")}
        {source() ? " · " + source() : ""}
      </Text>
      <View class="flex-row flex-wrap gap-2">
        <Action
          label={t("Follow system")}
          selected={sourcePreference() === "auto"}
          press={() => setSource("auto")}
        />
        <Action
          id="region-cn"
          label="GitCode · CN"
          selected={sourcePreference() === "cn"}
          press={() => setSource("cn")}
        />
        <Action
          id="region-other"
          label="GitHub"
          selected={sourcePreference() === "international"}
          press={() => setSource("international")}
        />
      </View>
    </View>
  );
}
export const languages = [
  ["system", "Follow system"],
  ["english", "English"],
  ["simplified_chinese", "简体中文"],
  ["japanese", "日本語"],
  ["korean", "한국어"],
  ["russian", "Русский"],
  ["french", "Français"],
];
const sources = [
  ["latest", "Latest daily wallpaper"],
  ["random_all", "Random from all history"],
  ["random_favorites", "Random from favorites"],
];
function choices(pairs: string[][]) {
  return pairs.map(([value, title]) => ({ value, title: t(title) }));
}
function SettingsGroup(props: { id: string; label: string; icon: IconName; children?: JSX.Element }) {
  return (
    <View
      testID={props.id}
      role="group"
      accessibilityLabel={props.label}
      class="min-w-0 rounded-2xl" style={glass("panel")}
    >
      <View class="min-h-9 flex-row items-center gap-2 border-b border-border px-3 py-1">
        <Icon name={props.icon} ink="muted-foreground" />
        <Text class="text-sm font-semibold text-foreground">{props.label}</Text>
      </View>
      <View class="gap-1 px-3 py-2">{props.children}</View>
    </View>
  );
}

function FilenameField() {
  // Scope the editable signal to the stored pattern. Theme or resolution
  // changes should refresh the example without losing a half-written draft.
  const stored = computed(() => preferences()?.download_filename ?? "");
  const draft = linkedSignal(() => stored());
  const ready = signal(true);
  const sample = computed(() => {
    const first = photos()[0];
    return first ? photoKey(first) : "";
  });
  const preview = computed(() => sample()
    ? Library.filenameExample(sample(), draft(), preferences()?.download_resolution ?? "original")
    : "");
  const invalid = () => !!sample() && !preview();
  const canSave = () => ready() && !invalid() && draft() !== stored();
  const commit = (value: string) => run(async () => {
    ready.set(false);
    try {
      if (value !== stored()) await configure({ download_filename: value });
      draft.set(value);
    } finally {
      ready.set(true);
    }
  });
  function submit() {
    if (canSave()) commit(draft());
  }
  return (
    <View class="min-w-0 gap-1">
      <View class="min-h-8 flex-row items-center gap-2">
        <Text class="shrink text-xs text-foreground">{t("File name")}</Text>
        <GlassInput grow testID="filename-template" accessibilityLabel={t("File name")}
          value={draft()} maxLength={120} placeholder={t("Default")}
          onChange={({ value }) => draft.set(value)} onSubmit={submit} />
        <GlassToolbar label={t("File name")}>
          <ToolbarChoice id="filename-fields" icon="plus" label={t("Insert field")} value=""
            items={choices([
              ["{date}-{title}", t("Date and title") + "  {date}-{title}"],
              ["{date}", t("Image date") + "  {date}"],
              ["{title}", t("Image title") + "  {title}"],
              ["{source}", t("Image source") + "  {source}"],
              ["{resolution}", t("Resolution") + "  {resolution}"],
            ])}
            choose={(value) => draft.update((previous) => previous.length + value.length > 120 ? previous : previous + value)} />
          <Action id="save-filename" icon="save" label={t("Save")} disabled={!canSave()} press={submit} />
          <Action id="default-filename" icon="rotate-ccw" label={t("Default")}
            disabled={!ready() || (!draft() && !stored())} press={() => commit("")} />
        </GlassToolbar>
      </View>
      <Text testID="filename-example" class={invalid()
        ? "text-xs text-destructive line-clamp-1"
        : "text-xs text-muted-foreground line-clamp-1"}>
        {invalid() ? t("Invalid file name or field") : preview()}
      </Text>
    </View>
  );
}

export function Settings() {
  const s = () => preferences()!;
  const diagnostic = signal<string | null>(null);
  const path = signal("");
  const interval = signal<number | null | undefined>(undefined);
  const savingInterval = signal(false);
  const validInterval = (v: number | null | undefined): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 1439;
  function saveInterval() {
    const draft = interval();
    if (savingInterval() || !validInterval(draft)) return;
    savingInterval.set(true);
    void run(async () => {
      try {
        await configure({ periodic_interval_minutes: draft }, true);
        if (interval() === draft) interval.set(undefined);
      } finally { savingInterval.set(false); }
    });
  }
  // Disk reads can finish after the user has already typed the next folder.
  let pathRevision = 0;
  async function refreshPath(revision: number) {
    const value = await Library.downloadFolder();
    if (revision === pathRevision) path.set(value);
  }
  function savePath(folder: string | null) {
    const revision = ++pathRevision;
    return run(async () => {
      await configure({ download_dir: folder });
      if (revision === pathRevision) await refreshPath(revision);
    });
  }
  run(() => refreshPath(pathRevision));
  const save = (patch: Partial<Preferences>, scheduled = false) => run(() => configure(patch, scheduled));
  const monitorOptions = () => {
    const options = [
      { value: "", title: t("Sync all displays"), disabled: false },
      ...displays().map((m, index) => ({
        value: m.id,
        title:
          m.width && m.height ? t("Display") + " " + (index + 1) + " · " + m.width + "×" + m.height : m.label,
        disabled: false,
      })),
    ];
    const current = s().wallpaper_target.monitor_id;
    if (current && !options.some((m) => m.value === current))
      options.push({ value: current, title: t("Disconnected"), disabled: true });
    return options;
  };
  return (
    <View class="min-h-0 flex-1 self-center gap-2" style={{ width: "100%", maxWidth: 820 }}>
      <Text testID="page-title" class="self-start py-1 text-base font-semibold text-foreground">{t("Settings")}</Text>
      <Scroll smoothWheel={smoothWheel()} testID="settings-content" class="flex-1">
        <View testID="settings-groups" class="gap-3 pb-3">
          <SettingsGroup id="group-appearance" icon="palette" label={t("Appearance")}>
            <View class="gap-1">
              <ChoiceField
                id="theme"
                label={t("Theme")}
                value={s().theme_preference}
                items={choices([
                  ["system", "System"],
                  ["light", "Light"],
                  ["dark", "Dark"],
                ])}
                choose={(v) => save({ theme_preference: v as Preferences["theme_preference"] })}
              />
              <ChoiceField
                id="language"
                label={t("Language")}
                value={s().language}
                items={choices(languages)}
                choose={(v) => save({ language: v })}
              />
            </View>
            <Toggle
              id="smooth-wheel"
              label={t("Smooth mouse wheel")}
              value={smoothWheel()}
              change={(smooth_wheel) => save({ smooth_wheel })}
            />
            <Toggle id="show-fps" label={t("Show FPS")} value={s().show_fps ?? false}
              change={(show_fps) => save({ show_fps })} />
            <ChoiceField id="photo-motion" label={t("Photo transitions")} value={s().photo_motion ?? "system"}
              items={choices([["system", "Follow system"], ["full", "Enabled"], ["off", "Disabled"]])}
              choose={(v) => save({ photo_motion: v as Preferences["photo_motion"] })} />
            <View class="flex-row items-center gap-2">
              <FieldLabel label={t("Font size")} />
              <FontSizeSlider label={t("Font size")} save={(size) => save({ ui_font_size: size })} />
              <Text testID="font-size-value" class="text-xs text-muted-foreground">{uiFontSize()}</Text>
            </View>
          </SettingsGroup>
          <SettingsGroup id="group-storage" icon="hard-drive" label={t("Storage")}>
            <View class="min-h-8 flex-row items-center gap-2">
              <Text class="shrink text-xs text-foreground">{t("Wallpaper download folder")}</Text>
              <GlassInput grow
                testID="folder-path"
                accessibilityLabel={t("Wallpaper download folder")}
                value={path()}
                onChange={({ value }) => { ++pathRevision; path.set(value); }}
              />
              <GlassToolbar label={t("Wallpaper download folder")}>
                <Action
                  icon="folder-search"
                  id="choose-folder"
                  label={t("Choose and save")}
                  press={() =>
                    run(async () => {
                      const revision = pathRevision;
                      const result = await FileDialog.openFolder({ title: t("Wallpaper download folder") });
                      if (result && revision === pathRevision) await savePath(result);
                    })
                  }
                />
                <Action
                  icon="save"
                  id="save-folder"
                  label={t("Save")}
                  press={() => savePath(path().trim() || null)}
                />
                <Action
                  icon="rotate-ccw"
                  id="default-folder"
                  label={t("Default")}
                  press={() => savePath(null)}
                />
                <Action
                  icon="folder-open"
                  label={t("Open folder")}
                  press={() => run(() => Library.openLocation("folder"))}
                />
              </GlassToolbar>
            </View>
            <ChoiceField
              id="resolution"
              label={t("Global resolution")}
              value={s().download_resolution}
              items={choices([
                ["original", t("Original") + " UHD"],
                ["four_k", "4K · 3840×2160"],
                ["two_k", "2K · 2560×1440"],
                ["one_k", "1K · 1920×1080"],
              ])}
              choose={(v) => save({ download_resolution: v })}
            />
            <FilenameField />
          </SettingsGroup>
          <SettingsGroup id="group-desktop" icon="monitor" label={t("Desktop and startup")}>
            <View class="min-h-8 flex-row items-center gap-2">
              <FieldLabel label={t("Display")} />
              <ChoiceField
                id="monitor-target"
                hideLabel
                label={t("Multi-monitor wallpaper")}
                items={monitorOptions()}
                value={s().wallpaper_target.monitor_id ?? ""}
                choose={(v) =>
                  save({ wallpaper_target: v ? { type: "monitor", monitor_id: v } : { type: "all" } })
                }
              />
              <Action icon="refresh-cw" label={t("Refresh")} press={() => displays.refetch()} />
            </View>
            <If when={displays.error()}>{(error) =>
              <Text class="text-xs text-destructive line-clamp-2">{String(error())}</Text>}
            </If>
            <Toggle
              id="background-resident"
              label={t("Run in background / show tray icon")}
              value={s().background_resident_enabled}
              change={(v) => save({ background_resident_enabled: v })}
            />
            <Toggle
              id="startup"
              label={t("Startup")}
              value={s().startup_enabled}
              disabled={s().periodic_task_enabled}
              change={(v) => run(() => startup(v))}
            />
          </SettingsGroup>
          <SettingsGroup id="group-daily" icon="calendar-days" label={t("Daily wallpaper")}>
            <Toggle
              id="daily-enabled"
              label={t("Change wallpaper daily")}
              value={dailyEnabled()}
              change={setDailyEnabled}
            />
            <ChoiceField
              id="daily-source"
              label={t("Wallpaper source")}
              items={choices(sources)}
              value={s().auto_wallpaper_source}
              choose={(v) => save({ auto_wallpaper_source: v }, true)}
            />
            <View class="flex-row flex-wrap items-center gap-2">
              <FieldLabel label={t("Execution time")} />
              <TimePicker hour={s().auto_wallpaper_hour} minute={s().auto_wallpaper_minute}
                save={(hour, minute) => configure({ auto_wallpaper_hour: hour, auto_wallpaper_minute: minute }, true)} />
              <Action
                icon="play"
                id="change-now"
                label={t("Change once now")}
                press={() =>
                  run(async () => {
                    await Library.changeNow();
                    notify(t("Applied"));
                  })
                }
              />
            </View>
            <Toggle
              id="exit-after-daily"
              label={t("Exit after automatic wallpaper")}
              value={s().auto_wallpaper_exit_after_done}
              change={(v) => save({ auto_wallpaper_exit_after_done: v })}
            />
          </SettingsGroup>
          <SettingsGroup id="group-periodic" icon="clock-3" label={t("Periodic wallpaper")}>
            <Toggle
              id="periodic-enabled"
              label={t("Enable periodic task scheduler")}
              value={s().periodic_task_enabled}
              change={setPeriodicEnabled}
            />
            <Toggle
              id="periodic-first-latest"
              label={t("Use latest Bing wallpaper for the first run each day")}
              value={s().periodic_daily_first_latest}
              change={(v) => save({ periodic_daily_first_latest: v }, true)}
            />
            <ChoiceField
              id="periodic-source"
              label={t("Later wallpaper source")}
              value={s().periodic_wallpaper_source}
              items={choices(sources.slice(1))}
              choose={(v) => save({ periodic_wallpaper_source: v }, true)}
            />
            <View class="flex-row flex-wrap items-center gap-2">
              <FieldLabel label={t("Repeat interval") + " (min)"} />
              <NumberInput testID="periodic-interval" step={1}
                accessibilityLabel={t("Repeat interval")}
                value={interval() === undefined ? s().periodic_interval_minutes : interval()}
                class="h-7 shrink-0 flex-row rounded-full items-center"
                style={{ ...glass("well"), width: 82 + uiFontSize()*3 }}
                inputClass="h-full min-w-0 flex-1 rounded-full bg-transparent text-center text-xs text-foreground focus-visible:ring-1 focus-visible:ring-muted-foreground/60"
                inputStyle={{fontSize:uiFontSize()}}
                decrementButtonClass="size-7 items-center justify-center rounded-full hover:bg-foreground/10 active:bg-foreground/15"
                incrementButtonClass="size-7 items-center justify-center rounded-full hover:bg-foreground/10 active:bg-foreground/15"
                decrementButton={<Text class="text-xs text-foreground">−</Text>}
                incrementButton={<Icon name="plus" size={13} ink="foreground" />}
                onChange={({value}) => interval.set(value)} onSubmit={saveInterval}
              />
              <Action
                icon="save"
                id="save-interval"
                label={t("Save")}
                disabled={savingInterval() || !validInterval(interval())}
                press={saveInterval}
              />
            </View>
            <If when={interval() !== undefined && !validInterval(interval())}>
              <Text class="text-xs text-destructive">{t("Enter 1–1439 minutes")}</Text>
            </If>
          </SettingsGroup>
          <SettingsGroup id="group-maintenance" icon="globe" label={t("Updates and archive")}>
            <ChoiceField
              id="settings-region"
              label={t("Region")}
              value={sourcePreference()}
              items={[
                {
                  value: "auto",
                  title:
                    t("Follow system") + (sourcePreference() === "auto" && source() ? " · " + source() : ""),
                },
                { value: "cn", title: "GitCode · CN" },
                { value: "international", title: "GitHub" },
              ]}
              choose={setSource}
            />
            <View class="min-h-8 flex-row items-center gap-2">
              <FieldLabel label={t("Archive")} />
              <GlassToolbar label={t("Archive")}>
                <Action
                  icon="refresh-cw"
                  label={t("Refresh wallpaper list")}
                  disabled={!source()}
                  press={() => void refresh()}
                />
                <Action
                  icon="trash-2"
                  label={t("Clear wallpaper cache")}
                  press={() =>
                    run(async () => {
                      await Library.clearThumbnailCache();
                      forgetTiles();
                      await load();
                      if (source()) await refresh();
                    })
                  }
                />
              </GlassToolbar>
            </View>
            <Toggle
              id="automatic-updates"
              label={t("Automatic updates")}
              value={s().auto_update_enabled ?? true}
              change={(auto_update_enabled) => save({ auto_update_enabled })}
            />
            <View class="min-h-8 flex-row items-center gap-2">
              <FieldLabel label={t("Updates")} />
              <GlassToolbar label={t("Updates")}>
                <Action
                  icon="arrow-down-to-line"
                  id="check-update"
                  label={t("Check for updates")}
                  disabled={!source() || checking()}
                  press={() => void checkUpdate()}
                />
                <Action
                  icon="external-link"
                  label={t("View release notes")}
                  disabled={!source()}
                  press={() => run(() => Library.openLocation("releases"))}
                />
              </GlassToolbar>
            </View>
          </SettingsGroup>
          <SettingsGroup id="group-about" label={t("About")} icon="info">
            <Text class="text-sm text-foreground">{t("Bing Wallpaper Library")}</Text>
            <View class="min-h-8 flex-row flex-wrap items-center gap-2">
              <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
                {t("Version")} {Library.appVersion()} ({appInfo().build}) · © 2023-2026 小南瓜
              </Text>
              <Action
                row
                icon="circle-alert"
                id="diagnostics"
                label={t("Diagnostics")}
                press={() => run(async () => diagnostic.set(await Library.diagnosticReport()))}
              />
              <If when={diagnostic() !== null}>
                <GlassDialog
                  open
                  accessibilityLabel={t("Diagnostics")}
                  class={dialogClass}
                  style={{ width: Math.min(530, windowSize().width - 32), alignSelf: "center" }}
                  backdropStyle={glass("scrim")}
                  onOpenChange={({ open }) => {
                    if (!open) diagnostic.set(null);
                  }}
                >
                  <View class="gap-2 p-4">
                    <View class="flex-row items-center">
                      <Text class="flex-1 text-xs font-bold text-foreground">{t("Diagnostics")}</Text>
                      <Action
                        id="close-diagnostics"
                        icon="x"
                        label={t("Close")}
                        press={() => diagnostic.set(null)}
                      />
                    </View>
                    <Scroll
                      class="rounded-xl p-2"
                      style={{ ...glass("well"), height: Math.min(210, windowSize().height / 3) }}
                    >
                      <Text class="text-xs text-foreground">{diagnostic()}</Text>
                    </Scroll>
                    <View class="flex-row gap-1">
                      <Action
                        icon="list-checks"
                        label={t("Copy log")}
                        press={() =>
                          run(async () => {
                            if ((await Clipboard.writeText(diagnostic() || "")) === "failed")
                              throw Error(t("Failed"));
                            notify(t("Copied"));
                          })
                        }
                      />
                      <Action
                        icon="folder-open"
                        label={t("Open log")}
                        press={() => run(() => Library.openLocation("log"))}
                      />
                      <Action
                        row
                        icon="external-link"
                        label={t("Create issue")}
                        press={() => run(() => Library.openLocation("issue"))}
                      />
                    </View>
                  </View>
                </GlassDialog>
              </If>
              <Action
                icon="external-link"
                label={t("Project home")}
                disabled={!source()}
                press={() => run(() => Library.openLocation("project"))}
              />
            </View>
          </SettingsGroup>
        </View>
      </Scroll>
    </View>
  );
}
