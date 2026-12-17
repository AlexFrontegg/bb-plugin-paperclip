import { describe, expect, it } from "vitest";
import type { RoutineEntry, RoutineTrigger } from "./src/paperclip";
import { nextRunAt, routineHealth, scheduleText, sortRoutines } from "./src/routines";

function trigger(overrides: Partial<RoutineTrigger>): RoutineTrigger {
  return { kind: "schedule", label: null, enabled: true, cronExpression: "0 9 * * *", timezone: "UTC", nextRunAt: null, ...overrides };
}

function routine(overrides: Partial<RoutineEntry>): RoutineEntry {
  return {
    id: "routine",
    title: "Routine",
    status: "active",
    assigneeAgentId: null,
    lastTriggeredAt: null,
    triggers: [],
    lastRun: { id: "run", status: "completed", triggeredAt: "2026-12-14T09:00:00.000Z", completedAt: null, failureReason: null, issue: null },
    activeIssue: null,
    ...overrides,
  };
}

const failedRun = { id: "run", status: "failed", triggeredAt: "2026-12-14T09:00:00.000Z", completedAt: null, failureReason: "Crashed", issue: null };
const activeIssue = { identifier: "FRO-1", title: "Running", status: "in_progress" };

describe("routine status", () => {
  it("puts a pause first, then a failed last run, then a run in progress", () => {
    expect(routineHealth(routine({ status: "paused", lastRun: failedRun }))).toBe("paused");
    expect(routineHealth(routine({ lastRun: failedRun, activeIssue }))).toBe("failing");
    expect(routineHealth(routine({ activeIssue }))).toBe("running");
    expect(routineHealth(routine({}))).toBe("healthy");
    expect(routineHealth(routine({ lastRun: null }))).toBe("never_run");
  });

  it("takes the earliest next run among enabled triggers", () => {
    const triggers = [
      trigger({ nextRunAt: "2026-12-16T09:00:00.000Z" }),
      trigger({ nextRunAt: "2026-12-15T09:00:00.000Z", enabled: false }),
      trigger({ nextRunAt: "2026-12-15T12:00:00.000Z" }),
      trigger({ kind: "webhook", cronExpression: null }),
    ];
    expect(nextRunAt(routine({ triggers }))).toBe("2026-12-15T12:00:00.000Z");
    expect(nextRunAt(routine({ triggers: [trigger({ kind: "api" })] }))).toBeNull();
  });

  it("describes enabled triggers by label, cron or kind", () => {
    const triggers = [trigger({}), trigger({ kind: "webhook", cronExpression: null }), trigger({ label: "Mondays" }), trigger({ kind: "api", enabled: false })];
    expect(scheduleText(routine({ triggers }))).toBe("0 9 * * * (UTC), Webhook, Mondays");
    expect(scheduleText(routine({ triggers: [] }))).toBe("No enabled triggers");
  });

  it("sorts failing routines first and paused ones last, then by title", () => {
    const sorted = sortRoutines([
      routine({ id: "paused", status: "paused" }),
      routine({ id: "b-healthy", title: "B" }),
      routine({ id: "a-healthy", title: "A" }),
      routine({ id: "failing", lastRun: failedRun }),
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual(["failing", "a-healthy", "b-healthy", "paused"]);
  });
});
