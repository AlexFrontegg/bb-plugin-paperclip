import { useState } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import type { Dashboard } from "../../server";
import type { RoutineEntry, RoutineIssue } from "../paperclip";
import { ROUTINE_HEALTHS, ROUTINE_HEALTH_LABELS, nextRunAt, routineHealth, scheduleText, sortRoutines, type RoutineHealth } from "../routines";
import { EmptyState, FilterChip, Glyph, TONES, issueUrl, paperclipUrl, shortAge, shortUntil } from "./shared";

const ALL = "all";
const RUN_STATUS_LABELS: Record<string, string> = {
  received: "received",
  issue_created: "started",
  completed: "completed",
  failed: "failed",
  skipped: "skipped, a run was active",
  coalesced: "merged into the active run",
};

function IssueLink({ baseUrl, issue }: { baseUrl: string; issue: RoutineIssue }) {
  const href = issueUrl(baseUrl, issue.identifier);
  const text = issue.identifier ?? issue.title;
  return href === null ? <span>{text}</span> : <UrlLink href={href} className="font-mono hover:underline">{text}</UrlLink>;
}

function LastRunLine({ routine, baseUrl }: { routine: RoutineEntry; baseUrl: string }) {
  if (routine.activeIssue !== null) {
    return (
      <span className={TONES.working}>
        Running now: <IssueLink baseUrl={baseUrl} issue={routine.activeIssue} /> {routine.activeIssue.title}
      </span>
    );
  }
  const run = routine.lastRun;
  if (run === null) return <span>Has not run yet</span>;
  const failed = run.status === "failed";
  return (
    <span className={failed ? TONES.stuck : undefined}>
      Last run {RUN_STATUS_LABELS[run.status] ?? run.status.replaceAll("_", " ")} {shortAge(run.triggeredAt)} ago
      {run.issue === null ? null : <> · <IssueLink baseUrl={baseUrl} issue={run.issue} /></>}
      {failed && run.failureReason !== null ? `: ${run.failureReason}` : null}
    </span>
  );
}

function RoutineRow({ routine, dashboard }: { routine: RoutineEntry; dashboard: Dashboard }) {
  const health = routineHealth(routine);
  const routineUrl = paperclipUrl(dashboard.baseUrl, `/routines/${encodeURIComponent(routine.id)}`);
  const agentName = routine.assigneeAgentId === null ? "No agent" : (dashboard.tasks?.agentNames[routine.assigneeAgentId] ?? "Unknown agent");
  const upcoming = health === "paused" ? null : nextRunAt(routine);
  return (
    <li className="flex items-start rounded-lg hover:bg-state-hover">
      <span className="p-2.5 pr-2">
        <Glyph name={health} />
      </span>
      <div className="min-w-0 flex-1 py-2 pr-3">
        {routineUrl === null ? (
          <span className="line-clamp-2 text-sm font-medium">{routine.title}</span>
        ) : (
          <UrlLink href={routineUrl} className="line-clamp-2 text-sm font-medium hover:underline">
            {routine.title}
          </UrlLink>
        )}
        <span className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{[agentName, scheduleText(routine)].join(" · ")}</span>
          {upcoming === null ? null : <span className="ml-auto shrink-0">next in {shortUntil(upcoming)}</span>}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          <LastRunLine routine={routine} baseUrl={dashboard.baseUrl} />
        </span>
      </div>
    </li>
  );
}

export function RoutineList({ dashboard }: { dashboard: Dashboard }) {
  const [filter, setFilter] = useState<RoutineHealth | typeof ALL>(ALL);
  const routines = sortRoutines(dashboard.routines?.routines ?? []);
  const countOf = (health: RoutineHealth) => routines.filter((routine) => routineHealth(routine) === health).length;
  const shown = filter === ALL ? routines : routines.filter((routine) => routineHealth(routine) === filter);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="Routine status" className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border px-3 py-2 [scrollbar-width:none]">
        <FilterChip pressed={filter === ALL} onClick={() => setFilter(ALL)}>
          All {routines.length}
        </FilterChip>
        {ROUTINE_HEALTHS.map((health) =>
          countOf(health) === 0 && health !== filter ? null : (
            <FilterChip key={health} pressed={filter === health} onClick={() => setFilter(health)}>
              {ROUTINE_HEALTH_LABELS[health]} {countOf(health)}
            </FilterChip>
          ),
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        {dashboard.routines === null ? <EmptyState>Loading your routines…</EmptyState> : null}
        {dashboard.routines !== null && routines.length === 0 ? <EmptyState>You have no routines in Paperclip.</EmptyState> : null}
        <ul className="px-1.5 py-2">
          {shown.map((routine) => (
            <RoutineRow key={routine.id} routine={routine} dashboard={dashboard} />
          ))}
        </ul>
      </div>
    </div>
  );
}
