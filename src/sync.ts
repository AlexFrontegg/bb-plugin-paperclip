import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { OPEN_STATUSES, type InboxEntry, type IssueRow, type PaperclipClient, type RoutineEntry } from "./paperclip";
import { DASHBOARD_CHANGED } from "./events";
import type { LinkEntries } from "./links";
import { snapshotParents } from "./routing";
import type { NewDelivery, SourceName, Store } from "./store";

const DESCENDANT_FETCH_CONCURRENCY = 4;
const BASE_BACKOFF_MS = 3 * 60_000;
const MAX_BACKOFF_MS = 30 * 60_000;

export type StuckReason = { kind: string; text: string };

export type TaskView = {
  id: string;
  identifier: string;
  title: string;
  status: string;
  parentId: string | null;
  assigneeAgentId: string | null;
  assigneeUserId: string | null;
  lastActivityAt: string;
  stuck: StuckReason | null;
  covered: boolean;
  blockedById: string | null;
  waitingOnId: string | null;
  blocksCount: number;
};

/** An external root is a task you assigned to a thread that is outside the task trees you started. */
export type TrackedRoot = { root: TaskView; slackUrl: string | null; descendants: TaskView[]; external?: boolean };
export type TasksSnapshot = { roots: TrackedRoot[]; agentNames?: Record<string, string> };
export type InboxSnapshot = { entries: InboxEntry[] };
export type RoutinesSnapshot = { routines: RoutineEntry[] };

const INTERRUPTIONS_SHOWN_IN_INBOX = new Set(["question", "approval"]);

function blockedByAnotherTask(row: IssueRow): string | null {
  const terminalId = row.blockerAttention?.terminalBlockerIssueId ?? null;
  return terminalId !== null && terminalId !== row.id ? terminalId : null;
}

function stuckReason(row: IssueRow): StuckReason | null {
  const blocker = row.blockerAttention;
  if (blocker?.state === "needs_attention" || blocker?.state === "stalled") {
    if (blockedByAnotherTask(row) !== null) {
      return { kind: "blocked_by", text: `Waiting on ${blocker.terminalBlocker?.identifier ?? "another task"}, which needs attention` };
    }
    return blocker.state === "stalled"
      ? { kind: "blocker_stalled", text: "Blocked by a stalled task" }
      : { kind: "blocker_needs_attention", text: "Blocked and needs attention" };
  }
  if (row.reviewAttention?.state === "stalled") {
    return { kind: "review_stalled", text: row.reviewAttention.reason ?? "Review is stalled with nobody owning the next step" };
  }
  if (row.activeRecoveryAction !== null && row.activeRecoveryAction !== undefined) return { kind: "recovery_action", text: "A recovery action is open" };
  const userAction = row.interruption?.userAction;
  if (userAction && !INTERRUPTIONS_SHOWN_IN_INBOX.has(userAction)) {
    return { kind: `interruption_${userAction}`, text: `Run interrupted: needs ${userAction.replaceAll("_", " ")}` };
  }
  return null;
}

function toTaskView(row: IssueRow): TaskView {
  return {
    id: row.id,
    identifier: row.identifier,
    title: row.title,
    status: row.status,
    parentId: row.parentId,
    assigneeAgentId: row.assigneeAgentId ?? null,
    assigneeUserId: row.assigneeUserId ?? null,
    lastActivityAt: row.lastActivityAt ?? row.updatedAt,
    stuck: stuckReason(row),
    covered: row.blockerAttention?.state === "covered" || row.reviewAttention?.state === "covered",
    blockedById: blockedByAnotherTask(row),
    waitingOnId: null,
    blocksCount: 0,
  };
}

/** A task waiting on a stuck task you also track is shown once, on that blocker. */
function collapseBlockedChains(roots: TrackedRoot[]): void {
  const tasksById = new Map(roots.flatMap((tracked) => [tracked.root, ...tracked.descendants]).map((task) => [task.id, task]));
  for (const task of tasksById.values()) {
    const blocker = task.blockedById === null ? undefined : tasksById.get(task.blockedById);
    if (task.stuck?.kind !== "blocked_by" || blocker?.stuck === null || blocker === undefined) continue;
    task.stuck = null;
    task.waitingOnId = blocker.id;
    blocker.blocksCount += 1;
  }
}

async function mapWithConcurrency<Input, Output>(inputs: Input[], limit: number, work: (input: Input) => Promise<Output>): Promise<Output[]> {
  const results: Output[] = new Array(inputs.length);
  let nextIndex = 0;
  async function worker(): Promise<void> {
    while (nextIndex < inputs.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await work(inputs[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, inputs.length) }, worker));
  return results;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const notificationReplySchema = z.object({ ok: z.literal(true), channels: z.array(z.string()) });

export type SyncHooks = {
  queueDeliveries: () => boolean;
  assignedIssueIds: () => string[];
  linkEntries: LinkEntries;
  onCommitted: () => void;
};

export function createSync(bb: BbPluginApi, store: Store, getClient: () => PaperclipClient | null, hooks: SyncHooks) {
  const running = new Map<SourceName, Promise<void>>();
  const failures = new Map<SourceName, { count: number; at: number }>();
  let currentUserId: string | null = null;
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
  });

  function resetIdentity(): void {
    currentUserId = null;
    failures.clear();
  }

  async function notify(title: string, body: string): Promise<void> {
    try {
      const reply = await bb.sdk.plugins.callRpc({
        pluginId: "push-notifications",
        method: "notifications.send",
        input: { title: title.slice(0, 80), body: body.slice(0, 180) },
        outputSchema: notificationReplySchema,
      });
      if (reply.channels.length === 0) bb.log.warn("notification was not delivered to any channel");
    } catch (error) {
      bb.log.warn(`sending a notification failed: ${errorMessage(error)}`);
    }
  }

  /** A failed lookup keeps the links of the last scan, so it never hides the inbox. */
  async function withLinkedTasks(entries: InboxEntry[]): Promise<InboxEntry[]> {
    try {
      return await hooks.linkEntries(entries, snapshotParents(store.readSnapshot<TasksSnapshot>("tasks")?.payload));
    } catch (error) {
      bb.log.warn(`finding the tasks that questions are about failed: ${errorMessage(error)}`);
      const previous = new Map((store.readSnapshot<InboxSnapshot>("inbox")?.payload.entries ?? []).map((entry) => [entry.id, entry.about]));
      return entries.map((entry) => ({ ...entry, about: previous.get(entry.id) }));
    }
  }

  async function refreshInbox(client: PaperclipClient): Promise<void> {
    const entries = await withLinkedTasks(await client.inbox());
    const fingerprints = new Map(entries.map((entry) => [`inbox:${entry.id}`, entry.fingerprint]));
    const deliveriesFor = (keys: string[]): NewDelivery[] =>
      !hooks.queueDeliveries()
        ? []
        : entries
            .filter((entry) => entry.issueId !== null && keys.includes(`inbox:${entry.id}`))
            .map((entry) => ({ kind: "inbox", issueId: entry.issueId!, payload: entry }));
    const changedKeys = new Set(store.commitScan<InboxSnapshot>("inbox", { entries }, "inbox", fingerprints, deliveriesFor));
    hooks.onCommitted();
    const changed = entries.filter((entry) => changedKeys.has(`inbox:${entry.id}`));
    const changedGroups = new Set(changed.map((entry) => entry.groupKey));
    if (changedGroups.size === 1) {
      const [entry] = changed;
      await notify(`${entry.requester ?? "Paperclip"} needs you${entry.issueIdentifier ? ` on ${entry.issueIdentifier}` : ""}`, entry.excerpt ?? entry.title);
    } else if (changedGroups.size > 1) {
      await notify(`Paperclip: ${changedGroups.size} items need you`, changed.map((entry) => entry.issueIdentifier ?? entry.title).slice(0, 6).join(", "));
    }
  }

  /** A failed lookup keeps the names of the last scan, so it never fails the task sync. */
  async function agentNames(client: PaperclipClient, previous: TasksSnapshot | undefined): Promise<Record<string, string>> {
    try {
      return await client.agentNames();
    } catch (error) {
      bb.log.warn(`reading agent names failed: ${errorMessage(error)}`);
      return previous?.agentNames ?? {};
    }
  }

  async function refreshTasks(client: PaperclipClient, discoverRoots: boolean): Promise<void> {
    currentUserId ??= await client.currentUserId();
    const userId = currentUserId;
    const previous = store.readSnapshot<TasksSnapshot>("tasks");
    const ownRoots = previous?.payload.roots.filter((tracked) => tracked.external !== true) ?? [];
    const coveredIds = new Set(ownRoots.flatMap((tracked) => [tracked.root.id, ...tracked.descendants.map((task) => task.id)]));
    const externalIds = [...new Set(hooks.assignedIssueIds())].filter((issueId) => !coveredIds.has(issueId));
    const ownRootRows =
      discoverRoots || previous === null
        ? await client.openRootsCreatedBy(userId)
        : ownRoots.length === 0
          ? []
          : (await client.issuesByIds(ownRoots.map((tracked) => tracked.root.id))).filter((row) => row.parentId === null && OPEN_STATUSES.includes(row.status));
    const ownRootIds = new Set(ownRootRows.map((row) => row.id));
    const externalRows =
      externalIds.length === 0
        ? []
        : (await client.issuesByIds(externalIds)).filter((row) => !ownRootIds.has(row.id) && OPEN_STATUSES.includes(row.status));
    const rootRows = [...ownRootRows, ...externalRows];

    const cachedLinks = store.slackLinks(rootRows.map((row) => row.id));
    const fetchedRoots = await mapWithConcurrency(rootRows, DESCENDANT_FETCH_CONCURRENCY, async (row): Promise<TrackedRoot> => {
      let slackUrl = cachedLinks.get(row.id) ?? null;
      if (!cachedLinks.has(row.id)) {
        try {
          slackUrl = row.originKind === "chat_channel" ? await client.slackThreadUrl(row.id) : null;
          store.saveSlackLink(row.id, slackUrl);
        } catch (error) {
          bb.log.warn(`could not read the Slack thread link of ${row.identifier}: ${errorMessage(error)}`);
        }
      }
      const descendants = (await client.openDescendantsOf(row.id)).map(toTaskView);
      return { root: toTaskView(row), slackUrl, descendants, external: !ownRootIds.has(row.id) };
    });
    const nestedIds = new Set(fetchedRoots.flatMap((tracked) => tracked.descendants.map((task) => task.id)));
    const roots = fetchedRoots.filter((tracked) => !nestedIds.has(tracked.root.id));
    roots.sort((left, right) => right.root.lastActivityAt.localeCompare(left.root.lastActivityAt));
    collapseBlockedChains(roots);
    const names = await agentNames(client, previous?.payload);

    const stuckTasks = roots.flatMap((tracked) => [tracked.root, ...tracked.descendants]).filter((task) => task.stuck !== null);
    const fingerprints = new Map(stuckTasks.map((task) => [`stuck:${task.id}`, task.stuck!.kind]));
    const deliveriesFor = (keys: string[]): NewDelivery[] =>
      !hooks.queueDeliveries()
        ? []
        : stuckTasks.filter((task) => keys.includes(`stuck:${task.id}`)).map((task) => ({ kind: "stuck", issueId: task.id, payload: task }));
    const changedKeys = new Set(store.commitScan<TasksSnapshot>("tasks", { roots, agentNames: names }, "stuck", fingerprints, deliveriesFor));
    hooks.onCommitted();
    const newlyStuck = stuckTasks.filter((task) => changedKeys.has(`stuck:${task.id}`));
    if (newlyStuck.length === 1) {
      await notify(`${newlyStuck[0].identifier} is stuck`, newlyStuck[0].stuck!.text);
    } else if (newlyStuck.length > 1) {
      await notify(`Paperclip: ${newlyStuck.length} tasks are stuck`, newlyStuck.map((task) => task.identifier).slice(0, 8).join(", "));
    }
  }

  async function refreshRoutines(client: PaperclipClient): Promise<void> {
    currentUserId ??= await client.currentUserId();
    const routines = await client.routinesOf(currentUserId);
    const failing = routines.filter((routine) => routine.lastRun?.status === "failed");
    const fingerprints = new Map(failing.map((routine) => [`routine_failed:${routine.id}`, routine.lastRun!.id]));
    const changedKeys = new Set(store.commitScan<RoutinesSnapshot>("routines", { routines }, "routine_failed", fingerprints, () => []));
    const newlyFailed = failing.filter((routine) => changedKeys.has(`routine_failed:${routine.id}`));
    if (newlyFailed.length === 1) {
      await notify(`Routine failed: ${newlyFailed[0].title}`, newlyFailed[0].lastRun!.failureReason ?? "The last run failed");
    } else if (newlyFailed.length > 1) {
      await notify(`Paperclip: ${newlyFailed.length} routines failed`, newlyFailed.map((routine) => routine.title).slice(0, 4).join(", "));
    }
  }

  function inBackoff(source: SourceName): boolean {
    const failure = failures.get(source);
    if (failure === undefined) return false;
    const backoffMs = Math.min(BASE_BACKOFF_MS * 2 ** (failure.count - 1), MAX_BACKOFF_MS);
    return Date.now() - failure.at < backoffMs;
  }

  function run(source: SourceName, options: { manual: boolean; discoverRoots?: boolean }): Promise<void> {
    const inFlight = running.get(source);
    if (inFlight !== undefined) return inFlight;
    const client = getClient();
    if (disposed || client === null || (!options.manual && inBackoff(source))) return Promise.resolve();
    const task = (async () => {
      store.recordAttempt(source);
      try {
        if (source === "inbox") await refreshInbox(client);
        else if (source === "routines") await refreshRoutines(client);
        else await refreshTasks(client, options.discoverRoots === true);
        failures.delete(source);
      } catch (error) {
        if (disposed) return;
        const message = errorMessage(error);
        const previousCount = failures.get(source)?.count ?? 0;
        failures.set(source, { count: previousCount + 1, at: Date.now() });
        store.recordFailure(source, message);
        bb.log.warn(`${source} sync failed: ${message}`);
      } finally {
        running.delete(source);
        if (!disposed) bb.realtime.publish(DASHBOARD_CHANGED, { source });
      }
    })();
    running.set(source, task);
    return task;
  }

  return {
    resetIdentity,
    refreshInbox: (manual = false) => run("inbox", { manual }),
    refreshTasks: (manual = false, discoverRoots = false) => run("tasks", { manual, discoverRoots }),
    refreshRoutines: (manual = false) => run("routines", { manual }),
  };
}

export type Sync = ReturnType<typeof createSync>;
