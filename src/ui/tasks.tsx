import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { TASK_STATES, TASK_STATE_LABELS, groupTasks, type GroupBy, type PageView, type TaskEntry, type TaskGroup, type TaskState } from "../view";
import { Count, EmptyState, FilterChip, MixBar, PickGlyph, Segmented, TONES, shortAge } from "./shared";
import { useStoredChoice, type Selection, type Target } from "./state";

const ALL = "all";
const GROUP_BYS = ["agent", "status", "request"] as const satisfies readonly GroupBy[];
const GROUP_BY_LABELS: Record<GroupBy, string> = { agent: "Agent", status: "Status", request: "Request" };

type StateFilter = TaskState | typeof ALL;

function TaskRow({ entry, groupBy, selection, onOpen }: { entry: TaskEntry; groupBy: GroupBy; selection: Selection; onOpen: (target: Target) => void }) {
  const { task, request, owner, state } = entry;
  const checked = selection.has(task.id);
  const context = [groupBy === "request" ? null : request.title, groupBy === "agent" ? null : owner.label, task.stuck?.text ?? null];
  return (
    <li className={cn("flex items-start rounded-lg hover:bg-state-hover", checked && "bg-foreground/10")}>
      <PickGlyph
        name={state === "stuck" ? "stuck" : task.status}
        label={task.title}
        checked={checked}
        picking={selection.active}
        onToggle={() => selection.toggle({ issueId: task.id, label: task.identifier, inboxIds: [] })}
      />
      <button type="button" className="min-w-0 flex-1 cursor-pointer rounded-lg py-2 pr-3 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={() => onOpen({ kind: "request", id: request.id })}>
        <span className="line-clamp-2 text-sm font-medium">{task.title}</span>
        <span className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0 font-mono">{task.identifier}</span>
          <span className="truncate">{context.filter(Boolean).join(" · ")}</span>
          <span className="ml-auto shrink-0">{shortAge(task.lastActivityAt)}</span>
        </span>
      </button>
    </li>
  );
}

function GroupSection({ group, groupBy, selection, onOpen }: { group: TaskGroup; groupBy: GroupBy; selection: Selection; onOpen: (target: Target) => void }) {
  const [closed, setClosed] = useState(false);
  return (
    <section className="border-b border-border px-1.5 py-2 last:border-b-0">
      <button type="button" aria-expanded={!closed} className="flex w-full cursor-pointer items-center gap-1.5 rounded px-1 text-left text-sm font-medium" onClick={() => setClosed(!closed)}>
        <Icon name={closed ? "ChevronRight" : "ChevronDown"} className="size-3 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{group.label}</span>
        <Count>{group.entries.length}</Count>
        {group.stuck > 0 ? <span className={cn("text-xs", TONES.stuck)}>{group.stuck} stuck</span> : null}
      </button>
      {groupBy === "status" ? null : (
        <div className="px-1 pt-1.5">
          <MixBar mix={group.mix} legend />
        </div>
      )}
      {closed ? null : (
        <ul className="pt-1">
          {group.entries.map((entry) => (
            <TaskRow key={entry.task.id} entry={entry} groupBy={groupBy} selection={selection} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function TaskGroups({ view, selection, onOpen }: { view: PageView; selection: Selection; onOpen: (target: Target) => void }) {
  const [groupBy, setGroupBy] = useStoredChoice("tasksGroupBy", GROUP_BYS, "agent");
  const [agent, setAgent] = useState<string>(ALL);
  const [stateFilter, setStateFilter] = useState<StateFilter>(ALL);
  const agents = groupTasks(view.tasks, "agent");
  const activeAgent = agents.some((group) => group.key === agent) ? agent : ALL;
  const ofAgent = activeAgent === ALL ? view.tasks : view.tasks.filter((entry) => entry.owner.key === activeAgent);
  const shown = stateFilter === ALL ? ofAgent : ofAgent.filter((entry) => entry.state === stateFilter);
  const groups = groupTasks(shown, groupBy);
  const countOf = (state: TaskState) => ofAgent.filter((entry) => entry.state === state).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-2">
        <Segmented label="Group by" value={groupBy} options={GROUP_BYS.map((id) => ({ value: id, label: GROUP_BY_LABELS[id] }))} onChange={setGroupBy} />
        <select aria-label="Agent" value={activeAgent} className="h-7 min-w-0 max-w-56 cursor-pointer rounded-md border border-border bg-background px-2 text-xs" onChange={(event) => setAgent(event.target.value)}>
          <option value={ALL}>All agents ({view.tasks.length})</option>
          {agents.map((group) => (
            <option key={group.key} value={group.key}>
              {group.label} ({group.entries.length})
            </option>
          ))}
        </select>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={selection.active ? selection.stop : selection.start}>
          {selection.active ? "Done" : "Select"}
        </Button>
      </div>
      <div role="group" aria-label="Status" className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border px-3 py-2 [scrollbar-width:none]">
        <FilterChip pressed={stateFilter === ALL} onClick={() => setStateFilter(ALL)}>
          All {ofAgent.length}
        </FilterChip>
        {TASK_STATES.map((state) =>
          countOf(state) === 0 && state !== stateFilter ? null : (
            <FilterChip key={state} pressed={stateFilter === state} onClick={() => setStateFilter(state)}>
              {TASK_STATE_LABELS[state]} {countOf(state)}
            </FilterChip>
          ),
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-24">
        {view.tasks.length === 0 ? <EmptyState>No open tasks.</EmptyState> : null}
        {view.tasks.length > 0 && shown.length === 0 ? <EmptyState>No tasks match these filters.</EmptyState> : null}
        {groups.map((group) => (
          <GroupSection key={group.key} group={group} groupBy={groupBy} selection={selection} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}
