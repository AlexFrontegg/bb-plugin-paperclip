import type { RoutineEntry, RoutineTrigger } from "./paperclip";

export type RoutineHealth = "failing" | "running" | "healthy" | "never_run" | "paused";

export const ROUTINE_HEALTHS: RoutineHealth[] = ["failing", "running", "healthy", "never_run", "paused"];
export const ROUTINE_HEALTH_LABELS: Record<RoutineHealth, string> = {
  failing: "Failing",
  running: "Running",
  healthy: "Healthy",
  never_run: "Never run",
  paused: "Paused",
};

const TRIGGER_KIND_LABELS: Record<string, string> = { webhook: "Webhook", api: "On demand", heartbeat: "Heartbeat" };

export function routineHealth(routine: RoutineEntry): RoutineHealth {
  if (routine.status === "paused") return "paused";
  if (routine.lastRun?.status === "failed") return "failing";
  if (routine.activeIssue !== null) return "running";
  return routine.lastRun === null ? "never_run" : "healthy";
}

/** The earliest upcoming run among the enabled triggers, or null when nothing is scheduled. */
export function nextRunAt(routine: RoutineEntry): string | null {
  const upcoming = routine.triggers.flatMap((trigger) => (trigger.enabled && trigger.nextRunAt !== null ? [trigger.nextRunAt] : []));
  return upcoming.length === 0 ? null : upcoming.reduce((earliest, candidate) => (Date.parse(candidate) < Date.parse(earliest) ? candidate : earliest));
}

function triggerText(trigger: RoutineTrigger): string {
  if (trigger.label !== null && trigger.label.trim() !== "") return trigger.label;
  if (trigger.kind === "schedule" && trigger.cronExpression !== null) {
    return trigger.timezone === null ? trigger.cronExpression : `${trigger.cronExpression} (${trigger.timezone})`;
  }
  return TRIGGER_KIND_LABELS[trigger.kind] ?? trigger.kind;
}

export function scheduleText(routine: RoutineEntry): string {
  const enabled = routine.triggers.filter((trigger) => trigger.enabled);
  return enabled.length === 0 ? "No enabled triggers" : enabled.map(triggerText).join(", ");
}

export function sortRoutines(routines: RoutineEntry[]): RoutineEntry[] {
  const rank = (routine: RoutineEntry) => ROUTINE_HEALTHS.indexOf(routineHealth(routine));
  return [...routines].sort((left, right) => rank(left) - rank(right) || left.title.localeCompare(right.title));
}
