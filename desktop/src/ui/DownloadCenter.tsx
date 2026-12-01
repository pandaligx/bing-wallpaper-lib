import { computed, List, signal, View, windowSize } from "nsh";
import { Text } from "./Text";
import { dialogClass, glass, progressFill, progressTrack } from "./Glass";
import { Button, Dialog, Progress } from "nsh/base";
import type { ViewRef } from "nsh";
import { enqueue, jobs, removeJobs, pauseJobs, month, stopJob, photos, saved, transfers } from "../library";
import type { Job, Photo } from "../library";
import { smoothWheel, t } from "../preferences";
import { Action } from "./Action";
import { RangeCalendar, type DateRange } from "./RangeCalendar";

const range = signal<DateRange>([null, null]);
function Task(props: { job: Job }) {
  const job = () => props.job;
  const details = signal(false);
  const transfer = () =>
    job().state === "Active"
      ? transfers().find((tr) => tr.date === job().photo.date && tr.state === "active")
      : undefined;
  return (
    <View class="min-h-10 gap-1 rounded-lg border-b border-border bg-card px-2 py-1" style={glass("cell")}>
      <View class="flex-row items-center gap-2">
        <View class="min-w-0 flex-1 gap-1">
          <Text class="text-xs text-foreground line-clamp-1">{job().photo.headline || job().photo.date}</Text>
          <Text class="text-xs text-muted-foreground">
            {job().photo.date} · {t(job().state)}
          </Text>
        </View>
        <View class="flex-row items-center gap-1">
          <If when={job().path}>
            <Action
              id={"details-" + job().photo.date}
              icon="info"
              label={t("File location")}
              press={() => details.set(!details())}
            />
          </If>
          <If when={job().state === "Waiting" || job().state === "Active"}>
            <Action
              icon="pause"
              id={"pause-" + job().photo.date}
              label={t("Pause")}
              press={() => void stopJob(job(), false)}
            />
          </If>
          <If when={job().state === "Waiting" || job().state === "Active" || job().state === "Pause"}>
            <Action
              icon="x"
              id={"cancel-" + job().photo.date}
              label={t("Cancel")}
              press={() => void stopJob(job(), true)}
            />
          </If>
          <If when={job().state === "Failed" || job().state === "Pause" || job().state === "Cancelled"}>
            <Action
              icon={job().state === "Pause" ? "play" : "rotate-ccw"}
              id={"retry-" + job().photo.date}
              label={t(job().state === "Pause" ? "Resume" : "Retry")}
              press={() => enqueue([job().photo], job().apply, job().monitor)}
            />
          </If>
          <If when={!["Active", "Waiting"].includes(job().state)}>
            <Action
              id={"remove-" + job().photo.date}
              icon="trash-2"
              label={t("Remove task")}
              press={() => removeJobs([job().photo.date])}
            />
          </If>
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
            <Progress
              class="flex-1"
              value={(100 * tr().received) / (tr().total || 1)}
              indeterminate={!tr().total}
              accessibilityLabel={t("Download progress")}
              trackClass={progressTrack}
              indicatorClass={progressFill}
            />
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
        return photos().filter((p) => dates.has(p.date));
      }
      case "range":
        return valid() ? photos().filter((p) => p.date >= span()[0]! && p.date <= span()[1]!) : [];
      default:
        return [];
    }
  });
  const selectedTasks = computed(() => {
    const dates = new Set(selection().map((p) => p.date));
    return jobs().filter((j) => dates.has(j.photo.date));
  });
  const removable = computed(() =>
    selectedTasks()
      .filter((j) => j.state !== "Active" && j.state !== "Waiting")
      .map((j) => j.photo.date),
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
    const result = { "All tasks": jobs().length, Queued: 0, Pause: 0, Finished: 0, Failed: 0 };
    for (const job of jobs()) result[category(job.state)]++;
    return result;
  });
  const filtered = computed(() =>
    group() === "All tasks" ? jobs() : jobs().filter((j) => category(j.state) === group()),
  );
  const clearable = computed(() =>
    filtered()
      .filter((j) => category(j.state) !== "Queued")
      .map((j) => j.photo.date),
  );
  const short = () => windowSize().height < 520;
  const controls = () => (
    <View class="gap-2">
      <View class="shrink-0 gap-2 rounded-xl p-2">
        <Text class="text-xs font-semibold text-foreground">{t("Download scope")}</Text>
        <View class="flex-row flex-wrap gap-2">
          <Action
            icon="archive"
            id="batch-all"
            label={t("All history")}
            disabled={!max()}
            primary={scope() === "all"}
            row
            press={() => scope.set("all")}
          />
          <Action
            icon="calendar-days"
            id="batch-month"
            label={t("Current month") + " · " + currentMonth()}
            disabled={!max()}
            primary={scope() === "month"}
            row
            press={() => scope.set("month")}
          />
          <Action
            icon="heart"
            id="batch-favorites"
            label={t("Favorites") + " · " + saved().length}
            disabled={!saved().length}
            row
            primary={scope() === "favorites"}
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
            <Button
              testID="range-picker"
              ref={(node) => {
                rangeButton = node;
              }}
              disabled={!max()}
              accessibilityLabel={t("Select a date range")}
              onPress={() => calendarOpen.set(true)}
              class="rounded-full border border-border bg-card px-3 py-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              style={glass("button")}
            >
              <Text class="text-xs text-foreground">
                {span()[0] ? span()[0] + " — " + span()[1] : t("Select a date range")}
              </Text>
            </Button>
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
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-sm font-semibold text-foreground">{t("Tasks")}</Text>
        <Action
          id="clear-task-view"
          row
          icon="trash-2"
          label={t("Clear list") + " · " + clearable().length}
          disabled={!clearable().length}
          press={() => removing.set(clearable())}
        />
      </View>
      <View class="flex-row flex-wrap self-start gap-1 rounded-xl bg-card p-1" style={glass("well")}>
        <Each of={groups}>
          {(item) => (
            <Action
              id={"filter-" + item()}
              label={t(item()) + " · " + counts()[item()]}
              primary={group() === item()}
              press={() => group.set(item())}
            />
          )}
        </Each>
      </View>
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
        testID="task-list"
        header={<If when={short()}>{controls()}</If>}
        each={filtered()}
        keyExtractor={(j) => j.photo.date}
        estimatedItemSize={48}
        class="flex-1"
        contentStyle={{ gap: 0 }}
      >
        {(j) => <Task job={j()} />}
      </List>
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
        <Dialog
          open
          class={dialogClass + " p-4"}
          style={glass("popup")}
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
            <View class="flex-row gap-2">
              <Action label={t("Cancel")} press={() => removing.set([])} />
              <Action
                id="confirm-remove-tasks"
                primary
                destructive
                label={t("Delete")}
                press={() => {
                  removeJobs(removing());
                  removing.set([]);
                }}
              />
            </View>
          </View>
        </Dialog>
      </If>
    </View>
  );
}
