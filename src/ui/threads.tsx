import { useEffect, useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import type { Dashboard, SearchResult, rpcContract } from "../../server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { EmptyState, PickGlyph } from "./shared";
import { errorText, type Selection } from "./state";

const NEW_THREAD = "new";

export function FindTasks({ selection }: { selection: Selection }) {
  const rpc = useRpc<typeof rpcContract>();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const search = () => {
    rpc.call("search_tasks", { query }).then(
      (found) => {
        setResults(found);
        setSearchError(null);
      },
      (cause: unknown) => setSearchError(errorText(cause)),
    );
  };
  return (
    <section className="max-h-80 shrink-0 space-y-2 overflow-y-auto border-b border-border p-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          search();
        }}
      >
        <label htmlFor="paperclip-search" className="sr-only">
          Find tasks
        </label>
        <Input id="paperclip-search" autoFocus value={query} placeholder="Jira key, FRO id or words" onChange={(event) => setQuery(event.target.value)} />
        <Button type="submit" variant="secondary" size="sm" disabled={query.trim().length < 2}>
          Search
        </Button>
      </form>
      {searchError === null ? null : <p role="alert" className="text-xs text-destructive">{searchError}</p>}
      {results === null ? (
        <p className="text-xs text-muted-foreground">Find any Paperclip task, pick it, and discuss it or add it to a thread.</p>
      ) : results.length === 0 ? (
        <p className="text-xs text-muted-foreground">No matches.</p>
      ) : (
        <ul>
          {results.map((result) => (
            <li key={result.id} className="flex items-start rounded-lg hover:bg-state-hover">
              <PickGlyph
                name={result.status}
                label={result.identifier}
                checked={selection.has(result.id)}
                picking
                onToggle={() => selection.toggle({ issueId: result.id, label: result.identifier, inboxIds: [] })}
              />
              <div className="min-w-0 flex-1 py-2 pr-3 text-sm">
                <p className="line-clamp-2">{result.title}</p>
                <p className="text-xs text-muted-foreground">
                  {[result.identifier, result.status.replaceAll("_", " "), result.parentIdentifier === null ? "top level" : `under ${result.parentIdentifier}`].join(" · ")}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function SelectionBar({ selection, onDone }: { selection: Selection; onDone: (threadId: string | null) => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [showOptions, setShowOptions] = useState(false);
  const [threads, setThreads] = useState<Array<{ id: string; title: string }>>([]);
  const [target, setTarget] = useState(NEW_THREAD);
  const [newTitle, setNewTitle] = useState("");
  const [includeSubtasks, setIncludeSubtasks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [barError, setBarError] = useState<string | null>(null);
  useEffect(() => {
    if (showOptions) rpc.call("thread_candidates", null).then(setThreads, (cause: unknown) => setBarError(errorText(cause)));
  }, [rpc, showOptions]);
  const picks = [...selection.picks.values()];
  const issueIds = picks.map((pick) => pick.issueId);
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    try {
      const threadId = await work();
      setBarError(null);
      selection.stop();
      onDone(threadId);
    } catch (cause) {
      setBarError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const discuss = () =>
    run(async () => {
      const threadId = target === NEW_THREAD ? null : target;
      const inboxIds = picks.flatMap((pick) => pick.inboxIds).slice(0, 100);
      const result = await rpc.call("move_tasks", { issueIds, includeSubtasks, threadId, newTitle: threadId === null ? newTitle : null, inboxIds });
      return result.threadId;
    });
  const release = (mode: "follow_parent" | "stop_updates") =>
    run(async () => {
      await rpc.call("release_tasks", { issueIds, mode });
      return null;
    });
  const discussLabel = target !== NEW_THREAD ? "Add to thread" : picks.length === 1 ? "Discuss" : "Discuss together";
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3">
      <div role="region" aria-label="Selected tasks" className="pointer-events-auto w-full max-w-md space-y-3 rounded-xl border border-border bg-card p-2 pl-3.5 text-sm shadow-lg">
        {showOptions ? (
          <div className="space-y-2.5 pr-1.5 pt-1.5">
            <p className="line-clamp-2 text-xs text-muted-foreground">{picks.map((pick) => pick.label).join(", ")}</p>
            <div className="space-y-1">
              <label htmlFor="move-target" className="text-xs text-muted-foreground">
                Discuss in
              </label>
              <select id="move-target" className="h-9 w-full rounded-md border border-input bg-background px-2" value={target} onChange={(event) => setTarget(event.target.value)}>
                <option value={NEW_THREAD}>A new thread</option>
                {threads.map((thread) => (
                  <option key={thread.id} value={thread.id}>
                    {thread.title}
                  </option>
                ))}
              </select>
            </div>
            {target === NEW_THREAD ? <Input aria-label="New thread name" value={newTitle} maxLength={120} placeholder="Thread name (optional)" onChange={(event) => setNewTitle(event.target.value)} /> : null}
            <label htmlFor="include-subtasks" className="flex items-center gap-2 text-xs">
              <input id="include-subtasks" type="checkbox" className="size-4" checked={includeSubtasks} onChange={(event) => setIncludeSubtasks(event.target.checked)} />
              Include subtasks, also ones added later
            </label>
            <div className="flex flex-wrap gap-2 border-t border-border pt-2.5">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => release("follow_parent")}>
                Follow parent's thread
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => release("stop_updates")}>
                Stop updates
              </Button>
            </div>
          </div>
        ) : null}
        {barError === null ? null : <p role="alert" className="text-xs text-destructive">{barError}</p>}
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate">{picks.length} selected</span>
          <Button size="sm" variant="ghost" className="px-2" disabled={busy} onClick={selection.stop}>
            Clear
          </Button>
          <Button size="sm" variant="ghost" className="px-2" aria-expanded={showOptions} onClick={() => setShowOptions(!showOptions)}>
            Options
          </Button>
          <Button size="sm" disabled={busy} onClick={discuss}>
            {busy ? "Working…" : discussLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Threads({ dashboard }: { dashboard: Dashboard }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [actionError, setActionError] = useState<string | null>(null);
  const identifiers = new Map((dashboard.tasks?.roots ?? []).flatMap((tracked) => [tracked.root, ...tracked.descendants]).map((task) => [task.id, task.identifier]));
  const groups = new Map<string | null, typeof dashboard.assignments>();
  for (const assignment of dashboard.assignments) groups.set(assignment.threadId, [...(groups.get(assignment.threadId) ?? []), assignment]);
  if (groups.size === 0) return <EmptyState>No thread follows any task yet. Open a request or question and choose Discuss.</EmptyState>;
  const release = (issueId: string) =>
    rpc.call("release_tasks", { issueIds: [issueId], mode: "follow_parent" }).then(
      () => setActionError(null),
      (cause: unknown) => setActionError(errorText(cause)),
    );
  return (
    <div className="mx-auto w-full max-w-2xl space-y-3 p-3 pb-24">
      {actionError === null ? null : <p role="alert" className="text-sm text-destructive">{actionError}</p>}
      {[...groups.entries()].map(([threadId, assignments]) => {
        const thread = threadId === null ? undefined : dashboard.threads[threadId];
        return (
          <section key={threadId ?? "muted"} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium">
                {threadId === null ? "No thread updates" : `${thread?.title ?? "Thread"}${thread !== undefined && !thread.active ? " (closed)" : ""}`}
              </span>
              {threadId === null ? null : (
                <Button variant="ghost" size="sm" onClick={() => navigate.toThread(threadId)}>
                  Open
                </Button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {assignments.map((assignment) => (
                <span key={assignment.issueId} className="inline-flex items-center gap-1 rounded-full border border-border py-0.5 pl-2 pr-1 text-xs">
                  {identifiers.get(assignment.issueId) ?? "closed task"}
                  {assignment.includeSubtasks ? " + subtasks" : ""}
                  <button type="button" aria-label="Follow parent instead" title="Follow parent instead" className="cursor-pointer rounded-full p-1 text-muted-foreground hover:text-foreground" onClick={() => release(assignment.issueId)}>
                    <Icon name="X" className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
