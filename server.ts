import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createPaperclipClient, type InboxEntry, type PaperclipClient, type RoutineEntry } from "./src/paperclip";
import { createLinkResolver } from "./src/links";
import { createAncestry, type Route } from "./src/routing";
import { openStore, type Assignment, type SourceStatus } from "./src/store";
import { DASHBOARD_CHANGED } from "./src/events";
import { createSync, type InboxSnapshot, type RoutinesSnapshot, type TaskView, type TasksSnapshot, type TrackedRoot } from "./src/sync";
import { createThreadDesk, OPERATING_RULES, type ThreadDeskConfig, type ThreadScope, type ThreadState } from "./src/threads";

const THREAD_CANDIDATE_LIMIT = 50;
const PROJECT_DEFAULT = "default";

function chosen(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === "" || trimmed === PROJECT_DEFAULT ? undefined : trimmed;
}

export type InboxView = InboxEntry & { rootId: string | null; rootIdentifier: string | null; rootTitle: string | null; threadId: string | null };
export type RouteView = Route & { anchorIdentifier: string | null };

export type Dashboard = {
  configured: boolean;
  baseUrl: string;
  inbox: { savedAt: string; entries: InboxView[] } | null;
  tasks: { savedAt: string; roots: TrackedRoot[]; agentNames: Record<string, string> } | null;
  routines: { savedAt: string; routines: RoutineEntry[] } | null;
  statuses: SourceStatus[];
  routes: Record<string, RouteView | null>;
  assignments: Assignment[];
  threads: Record<string, ThreadState>;
  names: Record<string, string>;
};

export type ThreadSummary = {
  following: Array<{ issueId: string; identifier: string | null; title: string | null; status: string | null; includeSubtasks: boolean }>;
  taskCount: number;
  waitingCount: number;
  stuckCount: number;
};

export type SearchResult = { id: string; identifier: string; title: string; status: string; parentIdentifier: string | null };

const issueIdSchema = z.string().min(1).max(100);
const issueIdsSchema = z.array(issueIdSchema).min(1).max(100);
const inboxIdsSchema = z.array(z.string()).max(100);
const releaseModeSchema = z.enum(["follow_parent", "stop_updates"]);

export const rpcContract = defineRpcContract({
  dashboard_get: { input: z.null(), output: z.custom<Dashboard>() },
  refresh_now: { input: z.null(), output: z.object({ ok: z.literal(true) }) },
  discuss: {
    input: z.object({ issueId: issueIdSchema, inboxIds: inboxIdsSchema.optional(), investigate: z.boolean().optional() }),
    output: z.object({ threadId: z.string(), created: z.boolean() }),
  },
  thread_candidates: { input: z.null(), output: z.array(z.object({ id: z.string(), title: z.string() })) },
  move_tasks: {
    input: z.object({ issueIds: issueIdsSchema, includeSubtasks: z.boolean(), threadId: z.string().nullish(), newTitle: z.string().max(120).nullish(), inboxIds: inboxIdsSchema.optional() }),
    output: z.object({ threadId: z.string(), created: z.boolean() }),
  },
  release_tasks: { input: z.object({ issueIds: issueIdsSchema, mode: releaseModeSchema }), output: z.object({ ok: z.literal(true) }) },
  rename_request: { input: z.object({ issueId: issueIdSchema, name: z.string().trim().max(120) }), output: z.object({ ok: z.literal(true) }) },
  search_tasks: { input: z.object({ query: z.string().trim().min(2).max(100) }), output: z.custom<SearchResult[]>() },
  thread_summary: { input: z.object({ threadId: z.string().min(1) }), output: z.custom<ThreadSummary | null>() },
});

const httpsUrlSchema = z
  .string()
  .url()
  .refine((value) => new URL(value).protocol === "https:", "Use an https:// address");

function describeScope(scope: ThreadScope): ThreadSummary {
  const tasksById = new Map(scope.tasks.map((task) => [task.id, task]));
  return {
    following: scope.assignments.map((assignment) => {
      const task: TaskView | undefined = tasksById.get(assignment.issueId);
      return {
        issueId: assignment.issueId,
        identifier: task?.identifier ?? null,
        title: task?.title ?? null,
        status: task?.status ?? null,
        includeSubtasks: assignment.includeSubtasks,
      };
    }),
    taskCount: scope.tasks.length,
    waitingCount: scope.inbox.length,
    stuckCount: scope.stuck.length,
  };
}

function scopeText(scope: ThreadScope): string {
  if (scope.tasks.length === 0 && scope.assignments.length === 0) return "This thread follows no Paperclip tasks.";
  const lines = scope.tasks.map((task) => `- ${task.identifier} (${task.id}) "${task.title}": ${task.stuck?.text ?? task.status.replaceAll("_", " ")}`);
  return [
    `This thread follows ${scope.tasks.length} open tasks; ${scope.inbox.length} items wait on me and ${scope.stuck.length} tasks are stuck.`,
    ...lines,
  ].join("\n");
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    baseUrl: {
      type: "string",
      label: "Paperclip address",
      default: "https://agent.common.backegg.io",
      experimental_schema: httpsUrlSchema,
    },
    companyId: {
      type: "string",
      label: "Company id",
      default: "6e58282f-40b6-4f8d-b572-3e1881bedb9c",
      experimental_schema: z.string().uuid(),
    },
    apiKey: { type: "string", label: "Paperclip board API key", secret: true },
    threadProjectId: { type: "project", label: "bb project for Paperclip threads", default: "proj_personal" },
    threadAgent: {
      type: "select",
      label: "Agent for new Paperclip threads",
      options: [PROJECT_DEFAULT, "claude-code", "codex"],
      experimental_optionLabels: { [PROJECT_DEFAULT]: "Project default", "claude-code": "Claude Code", codex: "Codex" },
      default: PROJECT_DEFAULT,
    },
    threadModel: {
      type: "string",
      label: "Model for new Paperclip threads",
      description: "Leave empty for the agent's default. Examples: claude-opus-5-5, claude-sonnet-5-5 (Claude Code); gpt-6.3-astra (Codex). Set the agent too.",
      default: "",
    },
    threadReasoning: {
      type: "select",
      label: "Reasoning level for new Paperclip threads",
      options: [PROJECT_DEFAULT, "low", "medium", "high", "xhigh"],
      experimental_optionLabels: { [PROJECT_DEFAULT]: "Project default" },
      default: PROJECT_DEFAULT,
    },
    autoForward: { type: "boolean", label: "Post new questions and stuck tasks to the thread that follows the task", default: true },
  });

  const store = openStore(bb);
  let client: PaperclipClient | null = null;
  let baseUrl = "";
  let deskConfig: ThreadDeskConfig | null = null;

  async function configure(): Promise<void> {
    const values = await settings.get();
    baseUrl = new URL(values.baseUrl).origin;
    const apiKey = typeof values.apiKey === "string" ? values.apiKey.trim() : "";
    client = apiKey === "" ? null : createPaperclipClient({ baseUrl, companyId: values.companyId, apiKey });
    deskConfig =
      client === null
        ? null
        : {
            projectId: values.threadProjectId,
            baseUrl,
            companyId: values.companyId,
            autoForward: values.autoForward,
            agent: { providerId: chosen(values.threadAgent), model: chosen(values.threadModel), reasoningLevel: chosen(values.threadReasoning) },
          };
    if (client === null) {
      bb.status.needsConfiguration("Set your Paperclip board API key: bb plugin config paperclip set apiKey <key>");
    }
  }

  function requireClient(): PaperclipClient {
    if (client === null) throw new Error("Set the Paperclip API key first");
    return client;
  }

  await configure();
  const chainsFor = createAncestry(() => client);
  const desk = createThreadDesk(bb, store, () => deskConfig, chainsFor);
  const sync = createSync(bb, store, () => client, {
    queueDeliveries: () => deskConfig?.autoForward === true,
    assignedIssueIds: () => desk.assignments().flatMap((assignment) => (assignment.threadId === null ? [] : [assignment.issueId])),
    linkEntries: createLinkResolver(() => client, chainsFor),
    onCommitted: () => desk.scheduleDrain(),
  });

  settings.onChange(async () => {
    await configure();
    sync.resetIdentity();
    void sync.refreshInbox(true);
    void sync.refreshTasks(true, true);
    void sync.refreshRoutines(true);
  });

  async function readDashboard(): Promise<Dashboard> {
    const inbox = store.readSnapshot<InboxSnapshot>("inbox");
    const tasks = store.readSnapshot<TasksSnapshot>("tasks");
    const routines = store.readSnapshot<RoutinesSnapshot>("routines");
    const rootByIssueId = new Map<string, TaskView>();
    const identifiers = new Map<string, string>();
    for (const tracked of tasks?.payload.roots ?? []) {
      for (const task of [tracked.root, ...tracked.descendants]) {
        rootByIssueId.set(task.id, tracked.root);
        identifiers.set(task.id, task.identifier);
      }
    }
    const entryThreads = desk.entryThreads();
    const entries = (inbox?.payload.entries ?? []).map((entry): InboxView => {
      const requestChain = [...(entry.issueId === null ? [] : [entry.issueId]), ...(entry.about?.chain ?? [])];
      const root = requestChain.map((issueId) => rootByIssueId.get(issueId)).find((found) => found !== undefined);
      return { ...entry, threadId: entryThreads.get(entry.id) ?? null, rootId: root?.id ?? null, rootIdentifier: root?.identifier ?? null, rootTitle: root?.title ?? null };
    });
    const routes: Record<string, RouteView | null> = {};
    for (const [issueId, route] of desk.routes()) {
      routes[issueId] = route === null ? null : { ...route, anchorIdentifier: identifiers.get(route.anchorId) ?? null };
    }
    const assignments = desk.assignments();
    const threadIds = assignments.flatMap((assignment) => (assignment.threadId === null ? [] : [assignment.threadId]));
    const threads = await desk.threadStates(threadIds).then(
      (found) => new Map(threadIds.map((threadId) => [threadId, found.get(threadId) ?? { title: "Deleted thread", active: false }])),
      (error: unknown) => {
        bb.log.warn(`reading thread titles failed: ${error instanceof Error ? error.message : String(error)}`);
        return new Map<string, ThreadState>();
      },
    );
    return {
      configured: client !== null,
      baseUrl,
      inbox: inbox === null ? null : { savedAt: inbox.savedAt, entries },
      tasks: tasks === null ? null : { savedAt: tasks.savedAt, roots: tasks.payload.roots, agentNames: tasks.payload.agentNames ?? {} },
      routines: routines === null ? null : { savedAt: routines.savedAt, routines: routines.payload.routines },
      statuses: store.statuses(),
      routes,
      assignments,
      threads: Object.fromEntries(threads),
      names: store.requestNames(),
    };
  }

  async function searchTasks(query: string): Promise<SearchResult[]> {
    const paperclip = requireClient();
    const found = await paperclip.searchIssues(query);
    const needle = query.toLowerCase();
    const exact = found.filter((row) => `${row.identifier} ${row.title}`.toLowerCase().includes(needle));
    const rows = exact.length > 0 ? exact : found;
    const parentIds = [...new Set(rows.flatMap((row) => (row.parentId === null ? [] : [row.parentId])))];
    const parents = parentIds.length === 0 ? [] : await paperclip.issuesByIds(parentIds);
    const parentIdentifiers = new Map(parents.map((parent) => [parent.id, parent.identifier]));
    return rows.map((row) => ({
      id: row.id,
      identifier: row.identifier,
      title: row.title,
      status: row.status,
      parentIdentifier: row.parentId === null ? null : (parentIdentifiers.get(row.parentId) ?? null),
    }));
  }

  bb.rpc.register(rpcContract, {
    dashboard_get: () => readDashboard(),
    refresh_now: async () => {
      await Promise.all([sync.refreshInbox(true), sync.refreshTasks(true, true), sync.refreshRoutines(true)]);
      await desk.drain();
      return { ok: true as const };
    },
    discuss: (target) => desk.discuss(target),
    thread_candidates: async () => {
      if (deskConfig === null) return [];
      const rows = await bb.sdk.threads.list({ projectId: deskConfig.projectId, archived: false, limit: THREAD_CANDIDATE_LIMIT });
      return [...rows]
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map((row) => ({ id: row.id, title: row.title ?? row.titleFallback ?? row.id }));
    },
    move_tasks: async (request) => {
      const { threadId, created } = await desk.move(request);
      return { threadId, created };
    },
    release_tasks: async ({ issueIds, mode }) => {
      await desk.release(issueIds, mode);
      return { ok: true as const };
    },
    rename_request: ({ issueId, name }) => {
      store.renameRequest(issueId, name);
      bb.realtime.publish(DASHBOARD_CHANGED, { source: "names" });
      return { ok: true as const };
    },
    search_tasks: ({ query }) => searchTasks(query),
    thread_summary: ({ threadId }) => {
      const scope = desk.scope(threadId);
      return scope.assignments.length === 0 && scope.tasks.length === 0 ? null : describeScope(scope);
    },
  });

  bb.agents.registerTool({
    name: "paperclip_find_tasks",
    description:
      "Find Paperclip tasks by Jira key (FR-123), Paperclip id (FRO-45) or words. One Jira can match several Paperclip tasks; show them to the user and ask which ones they mean.",
    parameters: z.object({ query: z.string().trim().min(2).max(100) }),
    async execute({ query }) {
      const results = await searchTasks(query);
      if (results.length === 0) return "No Paperclip tasks match.";
      return results
        .map((result) => {
          const place = result.parentIdentifier === null ? "top level" : `under ${result.parentIdentifier}`;
          return `- ${result.identifier} (${result.id}) "${result.title}": ${result.status}, ${place}`;
        })
        .join("\n");
    },
  });

  bb.agents.registerTool({
    name: "paperclip_thread_tasks",
    description: "List the Paperclip tasks this thread follows, with what waits on the user and what is stuck.",
    parameters: z.object({}),
    execute: (_params, { threadId }) => scopeText(desk.scope(threadId)),
  });

  bb.agents.registerTool({
    name: "paperclip_follow_tasks",
    description:
      "Make this thread, or a new thread, follow Paperclip tasks so their new questions and stuck states are posted there. A task belongs to one thread at a time, so this moves it away from any thread that followed it. Changes only bb routing, nothing in Paperclip. Use ids from paperclip_find_tasks, and only when the user asked.",
    parameters: z.object({
      issueIds: issueIdsSchema,
      includeSubtasks: z.boolean().default(true),
      destination: z.enum(["this_thread", "new_thread"]).default("this_thread"),
      newThreadTitle: z.string().max(120).optional(),
    }),
    async execute({ issueIds, includeSubtasks, destination, newThreadTitle }, { threadId }) {
      const toThisThread = destination === "this_thread";
      const result = await desk.move({ issueIds, includeSubtasks, threadId: toThisThread ? threadId : null, newTitle: newThreadTitle, announce: false });
      return toThisThread ? scopeText(result.scope) : `Started a new thread ${result.threadId} for these tasks; it got a briefing.`;
    },
  });

  bb.agents.registerTool({
    name: "paperclip_unfollow_tasks",
    description:
      "Stop this thread following Paperclip tasks. follow_parent hands them back to the thread of their parent task, if any; stop_updates sends their updates to no thread. Changes only bb routing.",
    parameters: z.object({ issueIds: issueIdsSchema, mode: releaseModeSchema.default("follow_parent") }),
    async execute({ issueIds, mode }, { threadId }) {
      await desk.release(issueIds, mode);
      return scopeText(desk.scope(threadId));
    },
  });

  bb.agents.configure((context) => {
    const followsTasks = desk.assignments().some((assignment) => assignment.threadId === context.thread.id);
    const inPaperclipProject = deskConfig !== null && context.project.id === deskConfig.projectId;
    if (!followsTasks && !inPaperclipProject) return { tools: [], skills: [] };
    const tools = ["paperclip_find_tasks", "paperclip_thread_tasks", "paperclip_follow_tasks", "paperclip_unfollow_tasks"];
    return followsTasks ? { tools, skills: [], instructions: OPERATING_RULES } : { tools, skills: [] };
  });

  bb.background.schedule("inbox", "*/3 * * * *", async () => {
    await sync.refreshInbox();
    await desk.drain();
  });
  bb.background.schedule("tasks", "*/15 * * * *", () => sync.refreshTasks());
  bb.background.schedule("discover-roots", "7 * * * *", () => sync.refreshTasks(false, true));
  bb.background.schedule("routines", "*/10 * * * *", () => sync.refreshRoutines());
  bb.background.schedule("prune", "30 4 * * *", () => store.pruneInactive());

  void sync.refreshInbox(true);
  void sync.refreshTasks(true, true);
  void sync.refreshRoutines(true);
}
