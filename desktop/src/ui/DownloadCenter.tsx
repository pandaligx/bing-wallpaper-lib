import { requestVideoRemoval } from "./VideoRemoval";
import { TransferProgress } from "./TransferProgress";
import { computed, List, signal, View, windowSize } from "nsh";
import { Text } from "./Text";
import { GlassDialog, GlassGroup, dialogClass, glass } from "./Glass";
import { Library } from "wallpaper-native";
import { revealVideo } from "../motion";
import { Icon } from "./Icon";
import type { ListRef, ViewRef } from "nsh";
import { catalog, photoKey, enqueue, resumeVideos, jobs, removeJobs, pauseJobs, month, stopJob, photos, saved, transfers } from "../library";
import type { Job, Photo } from "../library";
import { run, smoothWheel, t } from "../preferences";
import { Action, AlertActions, BackToTop } from "./Action";
import { RangeCalendar, type DateRange } from "./RangeCalendar";
import { GlassSegments } from "./GlassSegments";

const range = signal<DateRange>([null, null]);
function Task(props: { job: Job }) {
  const job = () => props.job;
  const details = signal(false);
  const transfer = () =>
    job().state === "Active"
      ? transfers().find((tr) => tr.date === photoKey(job().photo) && tr.state === "active")
      : undefined;
  return (
    <View class="min-h-10 gap-1 rounded-lg border-b border-border px-2 py-1" style={glass("cell")}>
      <View class="flex-row items-center gap-2">
        <Icon name={job().photo.video ? "video-frame" : "images"} size={16} ink="muted-foreground" />
        <View class="min-w-0 flex-1 gap-1">
          <Text class="text-xs text-foreground line-clamp-1">{job().photo.headline || job().photo.date}</Text>
          <Text class="text-xs text-muted-foreground line-clamp-1">
            {job().photo.date} · {t(job().photo.video && job().path && job().state === "Skipped" ? "Already downloaded" : job().state)}
          </Text>
        </View>
        <View class="flex-row items-center gap-1 rounded-full" style={glass("strip")}>
          <GlassGroup.Provider value={true}>
            <If when={job().path}>
              <Action id={"folder-" + photoKey(job().photo)} icon="folder-open" label={t("Show in folder")}
                press={() => job().photo.video ? revealVideo(photoKey(job().photo)) : void run(() => Library.openLocation("folder"))} />
              <Action
                id={"details-" + photoKey(job().photo)}
                icon="info"
                label={t("File location")}
                press={() => details.set(!details())}
              />
            </If>
            <If when={job().photo.video && !!job().path && (job().state === "Done" || job().state === "Skipped")}>
              <Action id={"delete-video-file-" + photoKey(job().photo)} icon="trash-2"
                label={t("Delete local video")} press={() => void requestVideoRemoval(photoKey(job().photo), job().path)} />
            </If>
            <If when={job().state === "Waiting" || job().state === "Active"}>
              <Action
                icon="pause"
                id={"pause-" + photoKey(job().photo)}
                label={t("Pause")}
                press={() => void stopJob(job(), false)}
              />
            </If>
            <If when={job().state === "Waiting" || job().state === "Active" || job().state === "Pause"}>
              <Action
                icon="x"
                id={"cancel-" + photoKey(job().photo)}
                label={t("Cancel")}
                press={() => void stopJob(job(), true)}
              />
            </If>
            <If when={job().state === "Failed" || job().state === "Pause" || job().state === "Cancelled"}>
              <Action
                icon={job().state === "Pause" ? "play" : "rotate-ccw"}
                id={"retry-" + photoKey(job().photo)}
                label={t(job().state === "Pause" ? "Resume" : "Retry")}
                press={() => enqueue([job().photo], job().apply, job().monitor)}
              />
            </If>
            <If when={!["Active", "Waiting"].includes(job().state)}>
              <Action
                id={"remove-" + photoKey(job().photo)}
                icon={job().photo.video && job().path ? "x" : "trash-2"}
                label={t(job().photo.video && job().path ? "Remove record only" : "Remove task")}
                press={() => removeJobs([photoKey(job().photo)])}
              />
            </If>
          </GlassGroup.Provider>
        </View>
      </View>
      <If when={job().error || (details() && job().path)}>
        <Text class={job().error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {job().error || job().path}
        </Text>
      </If>
      <If when={transfer()}>
        {(tr) => (
          <View class="flex-row items-center gap-2">
            <TransferProgress class="flex-1" label={t("Download progress")} received={tr().received} total={tr().total} />
            <Text class="text-xs">
              {(tr().received / 1048576).toFixed(1)} / {tr().total ? (tr().total! / 1048576).toFixed(1) : "?"}{" "}
              MiB · {Math.round(tr().speed / 1024)} KiB/s
            </Text>
          </View>
        )}
      </If>
    </View>
  );
}
export function DownloadCenter() {
  const calendarOpen = signal(false);
  const scrolled = signal(false);
  let grid:ListRef | undefined;
  const kinds=["All media","Images","Videos"] as const;
  const media=signal<typeof kinds[number]>("All media");
  const videoCount=computed(() => jobs().filter(j => j.photo.video).length);
  const listing=computed(() => media()==="All media" ? jobs() : jobs().filter(j => !!j.photo.video === (media()==="Videos")));
  const top=()=> { scrolled.set(false); grid?.scrollToOffset({offset:0,animated:false}); };
  let rangeButton: ViewRef | undefined;
  function closeCalendar() {
    calendarOpen.set(false);
    rangeButton?.focus();
  }
  const scope = signal<"all" | "month" | "favorites" | "range" | null>(null);
  const removing = signal<string[]>([]);
  const min = () => photos()[photos().length - 1]?.date ?? "";
  const max = () => photos()[0]?.date ?? "";
  const currentMonth = () => month() || max().slice(0, 7);
  const span = () => range();
  const valid = () =>
    !!(span()[0] && span()[1] && span()[0]! >= min() && span()[1]! <= max() && span()[0]! <= span()[1]!);
  const selection = computed<Photo[]>(() => {
    switch (scope()) {
      case "all":
        return photos();
      case "month":
        return photos().filter((p) => p.date.startsWith(currentMonth()));
      case "favorites": {
        const dates = new Set(saved());
        return catalog().filter((p) => dates.has(photoKey(p)));
      }
      case "range":
        return valid() ? photos().filter((p) => p.date >= span()[0]! && p.date <= span()[1]!) : [];
      default:
        return [];
    }
  });
  const selectedTasks = computed(() => {
    const dates = new Set(selection().map(photoKey));
    return jobs().filter((j) => dates.has(photoKey(j.photo)));
  });
  const removable = computed(() =>
    selectedTasks()
      .filter((j) => j.state !== "Active" && j.state !== "Waiting")
      .map((j) => photoKey(j.photo)),
  );
  const groups = ["All tasks", "Queued", "Pause", "Finished", "Failed"] as const;
  type Group = (typeof groups)[number];
  const group = signal<Group>("All tasks");
  function category(state: Job["state"]): Group {
    if (state === "Waiting" || state === "Active") return "Queued";
    if (state === "Pause" || state === "Failed") return state;
    return "Finished";
  }
  const counts = computed(() => {
    const result = { "All tasks": listing().length, Queued: 0, Pause: 0, Finished: 0, Failed: 0 };
    for (const job of listing()) result[category(job.state)]++;
    return result;
  });
  const filtered = computed(() =>
    group() === "All tasks" ? listing() : listing().filter((j) => category(j.state) === group()),
  );
  const clearable = computed(() =>
    filtered()
      .filter((j) => category(j.state) !== "Queued")
      .map((j) => photoKey(j.photo)),
  );
  const short = () => windowSize().height < 520;
  const controls = () => (
    <View class="gap-2">
      <If when={media() !== "Videos"}>
      <View class="shrink-0 gap-2 rounded-xl p-2" style={glass("panel")}>
        <Text class="text-xs font-semibold text-foreground">{t("Download scope")}{videoCount() ? " · " + t("Images") : ""}</Text>
        <View class="flex-row flex-wrap gap-2">
          <Action
            icon="archive"
            id="batch-all"
            label={t("All history")}
            disabled={!max()}
            selected={scope() === "all"}
            row
            press={() => scope.set("all")}
          />
          <Action
            icon="calendar-days"
            id="batch-month"
            label={t("Current month") + " · " + currentMonth()}
            disabled={!max()}
            selected={scope() === "month"}
            row
            press={() => scope.set("month")}
          />
          <Action
            icon="heart"
            id="batch-favorites"
            label={t("Favorites") + " · " + saved().length}
            disabled={!saved().length}
            row
            selected={scope() === "favorites"}
            press={() => scope.set("favorites")}
          />
        </View>
        <View class="flex-row flex-wrap items-center gap-2">
          <View
            onKeyDown={({ key }) => {
              if (["delete", "backspace"].includes(key.toLowerCase())) {
                range.set([null, null]);
                scope.set("range");
              }
            }}
          >
            <Action id="range-picker" buttonRef={node => { rangeButton = node; }}
              disabled={!max()} selected={scope() === "range"} label={t("Select a date range")}
              shortLabel={span()[0] ? span()[0] + " — " + span()[1] : t("Select a date range")}
              press={() => calendarOpen.set(true)} />
          </View>
          <Action
            row
            primary
            icon="play"
            id="start-batch"
            disabled={!selection().length}
            label={t("Start download") + (selection().length ? " · " + selection().length : "")}
            press={() => enqueue(selection())}
          />
          <Action
            icon="pause"
            id="pause-batch"
            label={t("Pause")}
            disabled={!selectedTasks().some((j) => j.state === "Waiting" || j.state === "Active")}
            press={() => pauseJobs(selectedTasks())}
          />
          <Action
            icon="trash-2"
            id="remove-batch"
            label={t("Remove task")}
            disabled={!removable().length}
            press={() => removing.set(removable())}
          />
        </View>
      </View>
      </If>
      <View class="flex-row flex-wrap items-center gap-2">
        <If when={videoCount() > 0 || media() !== "All media"} else={
          <Text class="text-sm font-semibold text-foreground">{t("Tasks")}</Text>
        }>
          <GlassSegments options={kinds} label={t("Media type")} value={media()}
            title={kind => t(kind) + " · " + (kind==="Videos" ? videoCount() : kind==="Images" ? jobs().length-videoCount() : jobs().length)}
            itemId={kind=>"tasks-"+kind} select={kind=>{ media.set(kind); group.set("All tasks"); top(); }} />
        </If>
        <View class="flex-1" />
        <If when={media()==="Videos"}>
          <Action id="pause-videos" icon="pause" label={t("Pause")}
            disabled={!filtered().some(job => category(job.state)==="Queued")} press={()=>pauseJobs(filtered())} />
          <Action id="resume-videos" icon="play" label={t("Resume")}
            disabled={!filtered().some(job => job.state==="Pause")}
            press={() => resumeVideos(filtered())} />
        </If>
        <Action id="open-download-folder" icon="folder-open" label={t("Open folder")} press={() => run(() => Library.openLocation("folder"))}/>
        <Action
          id="clear-task-view"
          row
          icon="trash-2"
          label={t("Clear list") + " · " + clearable().length}
          disabled={!clearable().length}
          press={() => removing.set(clearable())}
        />
      </View>
      <GlassSegments options={groups} value={group()} label={t("Tasks")}
        title={(item) => t(item) + " · " + counts()[item]}
        itemId={(item) => "filter-" + item} select={(item) => { group.set(item); top(); }} />
      <If when={!filtered().length}>
        <Text class="p-3 text-xs text-muted-foreground">{t("Empty")}</Text>
      </If>
    </View>
  );
  return (
    <View class="flex-1 gap-2">
      <If when={!short()}>{controls()}</If>
      <List
        smoothWheel={smoothWheel()}
        testID="task-list" ref={node=>{grid=node;}} scrollEventThrottle={48}
        onScroll={({offset})=>scrolled.set(offset.y>12)} onScrollEnd={({offset})=>scrolled.set(offset.y>12)}
        header={<If when={short()}>{controls()}</If>}
        each={filtered()}
        keyExtractor={(j) => photoKey(j.photo)}
        estimatedItemSize={48}
        class="flex-1"
        contentStyle={{ gap: 0 }}
      >
        {(j) => <Task job={j()} />}
      </List>
      <If when={scrolled()}><BackToTop id="tasks-top" press={top} /></If>
      <If when={calendarOpen()}>
        <RangeCalendar
          min={min()}
          max={max()}
          value={range()}
          close={closeCalendar}
          choose={(value) => {
            range.set(value);
            scope.set("range");
            closeCalendar();
          }}
        />
      </If>
      <If when={removing().length > 0}>
        <GlassDialog
          open
          role="alertdialog"
          accessibilityLabel={t("Remove task") + " · " + removing().length}
          accessibilityDescription={t("Keep downloaded files")}
          class={dialogClass + " p-4"}
          backdropStyle={glass("scrim")}
          onOpenChange={({ open }) => {
            if (!open) removing.set([]);
          }}
        >
          <View class="gap-3">
            <Text class="text-sm font-semibold">
              {t("Remove task")} · {removing().length}
            </Text>
            <Text class="text-xs text-muted-foreground">{t("Keep downloaded files")}</Text>
            <AlertActions actions={[
              { label: t("Cancel"), press: () => removing.set([]) },
              { id: "confirm-remove-tasks", primary: true, destructive: true, label: t("Delete"),
                press: () => {
                  removeJobs(removing());
                  removing.set([]);
                } },
            ]} />
          </View>
        </GlassDialog>
      </If>
    </View>
  );
}
