import type { Dashboard, InboxView } from "../server";
import type { InboxEntry } from "./paperclip";
import type { TaskView } from "./sync";

const FINISHED_STATUSES = new Set(["done", "cancelled"]);

export type ItemKind = "question" | "review" | "stuck" | "access";
export type Item = {
  key: string;
  kind: ItemKind;
  title: string;
  details: string | null;
  issueId: string | null;
  identifier: string | null;
  rootId: string | null;
  activityAt: string;
  entries: InboxView[];
  task: TaskView | null;
  liveThreadId: string | null;
};
export type ColumnId = "yours" | "stuck" | "agents" | "idle";
export type StatusMix = { working: number; review: number; blocked: number; idle: number };
export type RequestView = {
  id: string;
  identifier: string;
  title: string;
  originalTitle: string;
  slackUrl: string | null;
  addedByYou: boolean;
  lastActivityAt: string;
  tasks: TaskView[];
  items: Item[];
  column: ColumnId;
  mix: StatusMix;
  liveThreadId: string | null;
};
export type TaskState = keyof StatusMix | "stuck";
export type Owner = { key: string; label: string };
export type TaskEntry = { task: TaskView; request: RequestView; owner: Owner; state: TaskState };
export type GroupBy = "agent" | "status" | "request";
export type TaskGroup = { key: string; label: string; entries: TaskEntry[]; mix: StatusMix; stuck: number };
export type PageView = { items: Item[]; requests: RequestView[]; tasks: TaskEntry[] };

export const TASK_STATES: TaskState[] = ["stuck", "working", "review", "blocked", "idle"];
export const TASK_STATE_LABELS: Record<TaskState, string> = { stuck: "Stuck", working: "In progress", review: "In review", blocked: "Blocked", idle: "Not started" };
const MIX_KEY_OF_STATUS: Record<string, keyof StatusMix> = { in_progress: "working", in_review: "review", blocked: "blocked", backlog: "idle", todo: "idle" };
const UNASSIGNED: Owner = { key: "unassigned", label: "Unassigned" };
const PERSON: Owner = { key: "person", label: "Assigned to a person" };

const COLUMN_ORDER: ColumnId[] = ["yours", "stuck", "agents", "idle"];
const STUCK_SOURCES = new Set(["blocker_attention", "failed_run", "recovery_action"]);
const MIN_TITLE_LENGTH = 5;
const LEADING_FILLER =
  /^(?:(?:can|could|will) you|plz|pls|please|let'?s do it!?|start(?: working| work)? on|work on|fix this(?=\s*\[)|this|it|new super mission for you)(?=[\s[:!]|$)[\s:!]*/i;
const TRAILING_FILLER = /(?:,?\s+(?:let'?s\s|when ready\s|create (?:a )?pr\b).*|\s*\|+\s*)$/is;
const JIRA_LINK = /(?:https?:\/\/)?[\w.-]+\.atlassian\.net\/(?:jira\/)?browse\/([A-Z][A-Z0-9]*-\d+)\S*/gi;
const MARKDOWN_LINK = /\[([^\]]+)\]\([^)\s]+\)/g;
const CLOSING_LINK = /([.?!])\s*\[[^\]]+\]\([^)\s]+\)\s*$/;
const GREETING = /^[A-Z][a-z]+,\s+(?=(?:please|can|could|will|would|should|do|is|are)\b)/;
const FIRST_SENTENCE = /^(.{15,}?[.?!])\s+(?=[A-Z0-9#"“])/s;
const LINKED_TASK = /\]\(\/[^/)]+\/issues\/([A-Z][A-Z0-9]*-\d+)\)/;

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function withoutFinalDot(text: string): string {
  return text.replace(/(?<!\.)\.$/, "");
}

function plainText(markdown: string): string {
  return markdown.replace(CLOSING_LINK, "$1").replace(MARKDOWN_LINK, "$1").trim();
}

/** Turns a raw Slack prompt into a short name; a title with nothing left stays as it is. */
export function tidyRequestTitle(rawTitle: string): string {
  let title = rawTitle.replace(JIRA_LINK, "$1").replace(TRAILING_FILLER, "").trim();
  for (let shorter = title.replace(LEADING_FILLER, ""); shorter !== title; shorter = title.replace(LEADING_FILLER, "")) title = shorter;
  return capitalize(title.length >= MIN_TITLE_LENGTH ? title : rawTitle.trim());
}

export function entryText(entry: InboxView): { title: string; details: string | null } {
  if (entry.excerpt === null || entry.excerpt === entry.title) return { title: entry.title, details: null };
  const text = capitalize(plainText(entry.excerpt).replace(GREETING, ""));
  if (entry.cardKind !== "ask_user_questions") return { title: entry.title, details: text };
  const firstSentence = FIRST_SENTENCE.exec(text);
  return firstSentence === null ? { title: withoutFinalDot(text), details: null } : { title: withoutFinalDot(firstSentence[1]), details: text.slice(firstSentence[0].length) };
}

export function entryIdentifier(entry: InboxView): string | null {
  return entry.issueIdentifier ?? /\/issues\/([A-Z][A-Z0-9]*-\d+)/.exec(entry.href ?? "")?.[1] ?? null;
}

function entryKind(entry: InboxView): ItemKind {
  if (entry.cardKind === "connection_intent") return "access";
  if (STUCK_SOURCES.has(entry.sourceKind)) return "stuck";
  return entry.sourceKind === "review" ? "review" : "question";
}

/** Repeated access requests and questions about the same linked task share one row. */
function mergeKey(entry: InboxView, kind: ItemKind): string {
  if (kind === "access") return `access:${entry.title.toLowerCase()}`;
  const linkedTask = kind === "question" ? (entry.about?.identifier ?? LINKED_TASK.exec(entry.excerpt ?? "")?.[1]) : undefined;
  return linkedTask === undefined ? `entry:${entry.id}` : `about:${entry.rootId ?? ""}:${linkedTask}`;
}

function buildItems(dashboard: Dashboard): Item[] {
  const items = new Map<string, Item>();
  const entries = [...(dashboard.inbox?.entries ?? [])].sort((left, right) => right.activityAt.localeCompare(left.activityAt));
  for (const entry of entries) {
    const kind = entryKind(entry);
    const key = kind === "stuck" && entry.issueId !== null ? `stuck:${entry.issueId}` : mergeKey(entry, kind);
    const existing = items.get(key);
    if (existing !== undefined) {
      existing.entries.push(entry);
      continue;
    }
    const { title, details } = entryText(entry);
    items.set(key, {
      key,
      kind,
      title,
      details: details ?? (kind === "stuck" ? entry.whyNow : null),
      issueId: entry.issueId,
      identifier: entryIdentifier(entry),
      rootId: entry.rootId,
      activityAt: entry.activityAt,
      entries: [entry],
      task: null,
      liveThreadId: entry.threadId !== null && dashboard.threads[entry.threadId]?.active === true ? entry.threadId : null,
    });
  }
  for (const tracked of dashboard.tasks?.roots ?? []) {
    for (const task of [tracked.root, ...tracked.descendants]) {
      if (task.stuck === null) continue;
      const key = `stuck:${task.id}`;
      const blocks = task.blocksCount > 0 ? `. Blocks ${task.blocksCount} of your tasks` : "";
      items.set(key, {
        key,
        kind: "stuck",
        title: task.id === tracked.root.id ? requestTitle(dashboard, task) : task.title,
        details: `${task.stuck.text}${blocks}`,
        issueId: task.id,
        identifier: task.identifier,
        rootId: tracked.root.id,
        activityAt: task.lastActivityAt,
        entries: items.get(key)?.entries ?? [],
        task,
        liveThreadId: liveThreadOf(dashboard, task.id),
      });
    }
  }
  return [...items.values()].sort((left, right) => right.activityAt.localeCompare(left.activityAt));
}

function requestTitle(dashboard: Dashboard, root: TaskView): string {
  return dashboard.names[root.id] ?? tidyRequestTitle(root.title);
}

function statusMix(tasks: TaskView[]): StatusMix {
  const mix: StatusMix = { working: 0, review: 0, blocked: 0, idle: 0 };
  for (const task of tasks) {
    const mixKey = MIX_KEY_OF_STATUS[task.status];
    if (mixKey !== undefined) mix[mixKey] += 1;
  }
  return mix;
}

function ownerOf(task: TaskView, agentNames: Record<string, string>): Owner {
  const agentId = task.assigneeAgentId ?? null;
  if (agentId !== null) return { key: `agent:${agentId}`, label: agentNames[agentId] ?? "Unknown agent" };
  return (task.assigneeUserId ?? null) === null ? UNASSIGNED : PERSON;
}

function stateOf(task: TaskView): TaskState {
  return task.stuck === null ? (MIX_KEY_OF_STATUS[task.status] ?? "idle") : "stuck";
}

function groupKeyOf(entry: TaskEntry, groupBy: GroupBy): Pick<TaskGroup, "key" | "label"> {
  if (groupBy === "agent") return entry.owner;
  if (groupBy === "status") return { key: entry.state, label: TASK_STATE_LABELS[entry.state] };
  return { key: entry.request.id, label: entry.request.title };
}

function groupOrder(groupBy: GroupBy): (left: TaskGroup, right: TaskGroup) => number {
  if (groupBy === "status") return (left, right) => TASK_STATES.indexOf(left.key as TaskState) - TASK_STATES.indexOf(right.key as TaskState);
  if (groupBy === "request") return () => 0;
  const isAgent = (group: TaskGroup) => group.key.startsWith("agent:");
  return (left, right) => Number(isAgent(right)) - Number(isAgent(left)) || right.entries.length - left.entries.length || left.label.localeCompare(right.label);
}

/** Groups tasks by agent, status or request, each group with its own status counts. */
export function groupTasks(entries: TaskEntry[], groupBy: GroupBy): TaskGroup[] {
  const buckets = new Map<string, { label: string; entries: TaskEntry[] }>();
  for (const entry of entries) {
    const { key, label } = groupKeyOf(entry, groupBy);
    const bucket = buckets.get(key) ?? { label, entries: [] };
    bucket.entries.push(entry);
    buckets.set(key, bucket);
  }
  const groups = [...buckets].map(([key, { label, entries: grouped }]): TaskGroup => ({
    key,
    label,
    entries: grouped,
    mix: statusMix(grouped.map((entry) => entry.task)),
    stuck: grouped.filter((entry) => entry.state === "stuck").length,
  }));
  return groups.sort(groupOrder(groupBy));
}

export function isWaitingOnYou(item: Item): boolean {
  return item.kind === "question" || item.kind === "review";
}

function columnFor(items: Item[], mix: StatusMix): ColumnId {
  if (items.some(isWaitingOnYou)) return "yours";
  if (items.some((item) => item.kind === "stuck")) return "stuck";
  return mix.working + mix.review + mix.blocked > 0 ? "agents" : "idle";
}

export function isAboutFinishedTask(entry: InboxEntry): boolean {
  return entry.about !== undefined && FINISHED_STATUSES.has(entry.about.status);
}

/** Every question in the row is about a task that has finished since. */
export function mayBeOutdated(item: Item): boolean {
  return item.entries.length > 0 && item.entries.every(isAboutFinishedTask);
}

export function liveThreadOf(dashboard: Dashboard, issueId: string): string | null {
  const threadId = dashboard.routes[issueId]?.threadId ?? null;
  return threadId !== null && dashboard.threads[threadId]?.active === true ? threadId : null;
}

export function buildPageView(dashboard: Dashboard): PageView {
  const items = buildItems(dashboard);
  const requests = (dashboard.tasks?.roots ?? []).map((tracked): RequestView => {
    const tasks = [tracked.root, ...tracked.descendants];
    const linkedItems = items.filter((item) => item.rootId === tracked.root.id);
    const ownItems = [...linkedItems.filter(isWaitingOnYou), ...linkedItems.filter((item) => !isWaitingOnYou(item))];
    const mix = statusMix(tasks);
    return {
      id: tracked.root.id,
      identifier: tracked.root.identifier,
      title: requestTitle(dashboard, tracked.root),
      originalTitle: tracked.root.title,
      slackUrl: tracked.slackUrl,
      addedByYou: tracked.external === true,
      lastActivityAt: tracked.root.lastActivityAt,
      tasks,
      items: ownItems,
      column: columnFor(ownItems, mix),
      mix,
      liveThreadId: liveThreadOf(dashboard, tracked.root.id),
    };
  });
  requests.sort((left, right) => COLUMN_ORDER.indexOf(left.column) - COLUMN_ORDER.indexOf(right.column));
  const agentNames = dashboard.tasks?.agentNames ?? {};
  const tasks = requests.flatMap((request) => request.tasks.map((task): TaskEntry => ({ task, request, owner: ownerOf(task, agentNames), state: stateOf(task) })));
  return { items, requests, tasks };
}

export function inboxIdsOf(items: Item[]): string[] {
  return items.flatMap((item) => item.entries.map((entry) => entry.id));
}
