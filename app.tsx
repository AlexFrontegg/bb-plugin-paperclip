import { useCallback, useEffect, useMemo, useState } from "react";
import { definePluginApp, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { Dashboard, ThreadSummary, rpcContract } from "./server";
import type { SourceStatus } from "./src/store";
import { DASHBOARD_CHANGED } from "./src/events";
import { Board } from "./src/ui/board";
import { DetailPane } from "./src/ui/details";
import { RoutineList } from "./src/ui/routines";
import { InboxFilters, InboxList, type InboxFilter } from "./src/ui/inbox";
import { EmptyState, Segmented, shortAge } from "./src/ui/shared";
import { errorText, useDashboard, useSelection, useStoredChoice, type Discuss, type Target } from "./src/ui/state";
import { TaskGroups } from "./src/ui/tasks";
import { FindTasks, SelectionBar, Threads } from "./src/ui/threads";
import { buildPageView, isWaitingOnYou } from "./src/view";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const VIEWS = ["inbox", "board", "tasks", "routines", "threads"] as const;
type ViewId = (typeof VIEWS)[number];
const VIEW_LABELS: Record<ViewId, string> = { inbox: "Inbox", board: "Board", tasks: "Tasks", routines: "Routines", threads: "Threads" };
const SOURCE_LABELS: Record<SourceStatus["source"], string> = { inbox: "Inbox", tasks: "Task trees", routines: "Routines" };

function FreshnessBanner({ dashboard }: { dashboard: Dashboard }) {
  const failing = dashboard.statuses.filter(
    (status) => status.lastErrorAt !== null && (status.lastSuccessAt === null || status.lastErrorAt > status.lastSuccessAt),
  );
  if (failing.length === 0) return null;
  return (
    <div role="alert" className="shrink-0 space-y-1 border-b border-destructive/40 px-4 py-2 text-xs">
      {failing.map((status) => (
        <div key={status.source}>
          <span className="font-medium">{SOURCE_LABELS[status.source]}</span>{" "}
          {status.lastSuccessAt === null ? "have not loaded yet" : `last updated ${shortAge(status.lastSuccessAt)} ago`}:{" "}
          <span className="text-muted-foreground">{status.lastError}</span>
        </div>
      ))}
    </div>
  );
}

function PaperclipPage() {
  const { rpc, dashboard, loadError } = useDashboard();
  const [view, setView] = useStoredChoice("view", VIEWS, "inbox");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [trail, setTrail] = useState<Target[]>([]);
  const [finding, setFinding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const navigate = useBbNavigate();
  const selection = useSelection();
  const pageView = useMemo(() => (dashboard === null ? null : buildPageView(dashboard)), [dashboard]);
  const openThread = async (request: Promise<{ threadId: string }>) => {
    try {
      const { threadId } = await request;
      setActionError(null);
      navigate.toThread(threadId);
    } catch (cause) {
      setActionError(errorText(cause));
    }
  };
  const discuss: Discuss = (target) => openThread(rpc.call("discuss", target));
  const refresh = () => {
    setRefreshing(true);
    rpc
      .call("refresh_now", null)
      .catch((cause: unknown) => setActionError(errorText(cause)))
      .finally(() => setRefreshing(false));
  };
  const showView = (next: ViewId) => {
    setView(next);
    setTrail([]);
  };
  const showInbox = (nextFilter: InboxFilter) => {
    setFilter(nextFilter);
    showView("inbox");
  };
  const opened = trail.at(-1) ?? null;
  const open = (target: Target) => setTrail([target]);
  const openFromDetails = (target: Target) => setTrail((current) => [...current, target]);
  const back = () => setTrail((current) => current.slice(0, -1));

  const renderContent = () => {
    if (dashboard === null || pageView === null) return <EmptyState>Loading…</EmptyState>;
    if (view === "threads") return <div className="min-h-0 flex-1 overflow-y-auto"><Threads dashboard={dashboard} /></div>;
    if (view === "routines") return dashboard.configured ? <RoutineList dashboard={dashboard} /> : null;
    if (dashboard.inbox === null && dashboard.tasks === null) return dashboard.configured ? <EmptyState>Loading your Paperclip tasks…</EmptyState> : null;
    const nested = trail.length > 1;
    const details = (target: Target | null) => (
      <DetailPane
        target={target}
        view={pageView}
        dashboard={dashboard}
        selection={selection}
        backLabel={nested ? "Back" : VIEW_LABELS[view]}
        backClassName={view === "inbox" && !nested ? "@3xl:hidden" : undefined}
        onBack={opened === null ? null : back}
        onOpen={openFromDetails}
        onDiscuss={discuss}
        onSeparate={(pick) => openThread(rpc.call("move_tasks", { ...pick, includeSubtasks: true }))}
      />
    );
    if (view === "board" || view === "tasks") {
      return (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {view === "board" ? <Board view={pageView} selection={selection} onOpen={open} onShowInbox={showInbox} /> : <TaskGroups view={pageView} selection={selection} onOpen={open} />}
          {opened === null ? null : (
            <aside aria-label="Details" className="absolute inset-y-0 right-0 z-10 w-full overflow-y-auto border-border bg-background @3xl:w-[28rem] @3xl:border-l @3xl:shadow-lg">
              {details(opened)}
            </aside>
          )}
        </div>
      );
    }
    const firstItem = pageView.items.find(isWaitingOnYou) ?? pageView.items[0];
    const shownByDefault: Target | null = firstItem === undefined ? null : { kind: "item", key: firstItem.key };
    const listKey = trail[0] ?? shownByDefault;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className={cn("shrink-0 border-b border-border @3xl:block", opened !== null && "hidden")}>
          <InboxFilters items={pageView.items} filter={filter} onFilter={setFilter} />
        </div>
        <div className="flex min-h-0 flex-1">
          <div className={cn("min-w-0 flex-1 overflow-y-auto border-border @3xl:block @3xl:w-[24rem] @3xl:flex-none @3xl:border-r", opened !== null && "hidden")}>
            <InboxList view={pageView} filter={filter} selection={selection} currentKey={listKey?.kind === "item" ? listKey.key : null} onOpen={open} onDiscuss={discuss} />
          </div>
          <div className={cn("min-w-0 flex-1 overflow-y-auto @3xl:block", opened === null && "hidden")}>
            {details(opened ?? shownByDefault)}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="@container relative flex h-full min-h-0 flex-1 flex-col bg-background">
      <header className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        <Segmented label="View" value={view} options={VIEWS.map((id) => ({ value: id, label: VIEW_LABELS[id] }))} onChange={showView} />
        <span className="flex-1" />
        <Button variant="ghost" size="sm" className="px-2" aria-label="Find tasks" aria-expanded={finding} disabled={dashboard?.configured !== true} onClick={() => setFinding(!finding)}>
          <Icon name={finding ? "X" : "Search"} className="size-4" />
        </Button>
        <Button variant="ghost" size="sm" className="px-2" aria-label="Refresh" disabled={refreshing || dashboard?.configured !== true} onClick={refresh}>
          <Icon name="RotateCcw" className={cn("size-4", refreshing && "animate-spin")} />
        </Button>
      </header>
      {[loadError, actionError].map((message, index) =>
        message === null ? null : (
          <p key={index} role="alert" className="shrink-0 border-b border-border px-4 py-2 text-sm text-destructive">
            {message}
          </p>
        ),
      )}
      {dashboard === null ? null : <FreshnessBanner dashboard={dashboard} />}
      {dashboard !== null && !dashboard.configured ? (
        <EmptyState>
          Add your Paperclip board API key in Settings → Installed plugins → Paperclip, or run <code>bb plugin config paperclip set apiKey &lt;key&gt;</code>.
        </EmptyState>
      ) : null}
      {finding ? <FindTasks selection={selection} /> : null}
      {renderContent()}
      {selection.picks.size === 0 ? null : <SelectionBar selection={selection} onDone={(threadId) => threadId !== null && navigate.toThread(threadId)} />}
    </div>
  );
}

function usePaperclipBadge() {
  const { dashboard } = useDashboard();
  const items = useMemo(() => (dashboard === null ? [] : buildPageView(dashboard).items), [dashboard]);
  const needsYou = items.filter(isWaitingOnYou).length;
  const stuck = items.filter((item) => item.kind === "stuck").length;
  if (needsYou + stuck === 0) return null;
  return {
    count: needsYou + stuck,
    tone: stuck > 0 ? ("critical" as const) : ("warning" as const),
    label: `${needsYou} need you, ${stuck} stuck`,
  };
}

function ThreadPaperclipRow({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [summary, setSummary] = useState<ThreadSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const refetch = useCallback(() => {
    rpc.call("thread_summary", { threadId }).then(setSummary, (cause: unknown) => setRowError(errorText(cause)));
  }, [rpc, threadId]);
  useEffect(refetch, [refetch]);
  useRealtime(DASHBOARD_CHANGED, refetch);
  if (summary === null) return null;
  const act = (work: Promise<unknown>) => work.then(() => setRowError(null), (cause: unknown) => setRowError(errorText(cause)));
  const splitOut = (issueId: string) =>
    act(rpc.call("move_tasks", { issueIds: [issueId], includeSubtasks: true, threadId: null }).then((result) => navigate.toThread(result.threadId)));
  return (
    <div className="border-b border-border px-4 py-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="paperclip/clip" className="size-3.5 text-muted-foreground" />
        <span>
          Paperclip · {summary.taskCount} tasks · {summary.waitingCount} waiting on you ·{" "}
          <span className={summary.stuckCount > 0 ? "text-destructive" : undefined}>{summary.stuckCount} stuck</span>
        </span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Done" : "Manage"}
        </Button>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => navigate.toPluginPanel("paperclip")}>
          + Add tasks
        </Button>
      </div>
      {open ? (
        <ul className="mt-1.5 space-y-1">
          {summary.following.map((task) => (
            <li key={task.issueId} className="flex items-center gap-2">
              <span className="font-mono text-muted-foreground">{task.identifier ?? "closed task"}</span>
              <span className="min-w-0 flex-1 truncate">
                {task.title ?? ""}
                {task.includeSubtasks ? " + subtasks" : ""}
              </span>
              {summary.following.length > 1 ? (
                <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => splitOut(task.issueId)}>
                  Split out
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => act(rpc.call("release_tasks", { issueIds: [task.issueId], mode: "follow_parent" }))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {rowError === null ? null : <p role="alert" className="mt-1 text-destructive">{rowError}</p>}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderRow({ id: "paperclip-tasks", component: ThreadPaperclipRow });
  app.slots.navPanel({
    id: "paperclip",
    title: "Paperclip",
    icon: "paperclip/clip",
    path: "paperclip",
    component: PaperclipPage,
    experimental_useBadge: usePaperclipBadge,
  });
});
