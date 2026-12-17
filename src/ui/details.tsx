import { useState } from "react";
import { UrlLink, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import type { Dashboard, rpcContract } from "../../server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { entryIdentifier, entryText, inboxIdsOf, isAboutFinishedTask, isWaitingOnYou, mayBeOutdated, type Item, type PageView, type RequestView } from "../view";
import { ActionButton, Count, Glyph, ItemRow, KIND_LABELS, LinkButton, MixBar, PickGlyph, ThreadChip, issueUrl, paperclipUrl, shortAge, slackUrl } from "./shared";
import { errorText, type Discuss, type Selection, type Target } from "./state";

type PaneProps = { dashboard: Dashboard; selection: Selection; onOpen: (target: Target) => void; onDiscuss: Discuss; onSeparate: (pick: { issueIds: string[]; inboxIds: string[] }) => Promise<void> };

function discussHint(hasOwnThread: boolean, requestHasThread: boolean): string {
  if (hasOwnThread) return "Discuss posts this in the thread this task already has.";
  return requestHasThread ? "Discuss posts this in the request's thread." : "Discuss opens one thread for the whole request and starts with this.";
}

/** The tasks that leave the request's thread: the ones that ask, and the open task they ask about. */
function separatePick(item: Item, requestId: string): { issueIds: string[]; inboxIds: string[] } {
  const aboutIds = item.entries.flatMap((entry) => (entry.about === undefined || isAboutFinishedTask(entry) ? [] : [entry.about.issueId]));
  const askingIds = item.entries.flatMap((entry) => (entry.issueId === null ? [] : [entry.issueId]));
  const issueIds = new Set([...(item.issueId === null ? [] : [item.issueId]), ...askingIds, ...aboutIds]);
  issueIds.delete(requestId);
  return { issueIds: [...issueIds], inboxIds: inboxIdsOf([item]) };
}

function ItemDetails({ item, request, dashboard, onOpen, onDiscuss, onSeparate }: PaneProps & { item: Item; request: RequestView | undefined }) {
  const { issueId, entries, task } = item;
  const href = (entries.length > 0 ? paperclipUrl(dashboard.baseUrl, entries[0].href) : null) ?? issueUrl(dashboard.baseUrl, item.identifier);
  const requester = entries[0]?.requester ?? null;
  const requestThreadId = request?.liveThreadId ?? null;
  const hasOwnThread = item.liveThreadId !== null && item.liveThreadId !== requestThreadId;
  const canSeparate = request !== undefined && issueId !== null && issueId !== request.id && !hasOwnThread;
  const finishedTask = mayBeOutdated(item) ? entries[0].about?.identifier : undefined;
  return (
    <article className="space-y-4">
      <header className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Glyph name={item.kind} />
          {[KIND_LABELS[item.kind], item.identifier, requester, `${shortAge(item.activityAt)} ago`].filter(Boolean).join(" · ")}
        </div>
        <h2 className="text-lg font-semibold leading-snug">{item.title}</h2>
      </header>
      {item.details === null ? null : <p className="whitespace-pre-line text-sm text-muted-foreground">{item.details}</p>}
      {finishedTask === undefined ? null : <p className="text-sm">{finishedTask}, the task this is about, is already finished. This may no longer need an answer.</p>}
      <div className="flex flex-wrap gap-2">
        {issueId === null || item.kind === "access" ? null : (
          <ActionButton onAct={() => onDiscuss({ issueId, inboxIds: task === null ? inboxIdsOf([item]) : undefined, investigate: task !== null })}>Discuss</ActionButton>
        )}
        {canSeparate ? (
          <ActionButton variant="outline" onAct={() => onSeparate(separatePick(item, request.id))}>
            Separate thread
          </ActionButton>
        ) : null}
        <LinkButton href={href}>Open in Paperclip</LinkButton>
      </div>
      {request === undefined || item.kind === "access" ? null : <p className="text-xs text-muted-foreground">{discussHint(hasOwnThread, requestThreadId !== null)}</p>}
      {entries.length > 1 ? (
        <section className="space-y-1">
          <h3 className="text-xs font-medium text-muted-foreground">{item.kind === "access" ? `Asked ${entries.length} times` : `${entries.length} questions about the same task`}</h3>
          <ul className="divide-y divide-border text-sm">
            {entries.map((entry) => {
              const entryHref = paperclipUrl(dashboard.baseUrl, entry.href);
              const label = [entryIdentifier(entry), `${shortAge(entry.activityAt)} ago`].filter(Boolean).join(" · ");
              const { title, details } = entryText(entry);
              return (
                <li key={entry.id} className="space-y-0.5 py-2">
                  {item.kind === "access" ? null : <p>{title}</p>}
                  {details === null ? null : <p className="text-muted-foreground">{details}</p>}
                  {entryHref === null ? (
                    <span className="text-xs text-muted-foreground">{label}</span>
                  ) : (
                    <UrlLink href={entryHref} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                      {label}
                      <Icon name="ExternalLink" className="size-3" />
                    </UrlLink>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {request === undefined ? null : (
        <section className="space-y-3 rounded-lg border border-border p-3">
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">Part of {request.identifier}</div>
            <button type="button" className="cursor-pointer text-left text-sm font-medium hover:underline" onClick={() => onOpen({ kind: "request", id: request.id })}>
              {request.title}
            </button>
          </div>
          <MixBar mix={request.mix} legend />
          <ThreadChip issueId={request.id} dashboard={dashboard} />
        </section>
      )}
    </article>
  );
}

function RequestName({ request }: { request: RequestView }) {
  const rpc = useRpc<typeof rpcContract>();
  const [draft, setDraft] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const save = async (name: string) => {
    try {
      await rpc.call("rename_request", { issueId: request.id, name });
      setDraft(null);
      setRenameError(null);
    } catch (cause) {
      setRenameError(errorText(cause));
    }
  };
  if (draft === null) {
    return (
      <div className="space-y-1">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 text-lg font-semibold leading-snug">{request.title}</h2>
          <Button size="sm" variant="ghost" className="h-7 shrink-0 px-2" onClick={() => setDraft(request.title)}>
            Rename
          </Button>
        </div>
        {request.title === request.originalTitle ? null : <p className="line-clamp-3 text-xs text-muted-foreground">Original: “{request.originalTitle}”</p>}
      </div>
    );
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save(draft.trim());
      }}
    >
      <label htmlFor="paperclip-request-name" className="text-xs text-muted-foreground">
        Name in bb. Paperclip keeps its own title. Leave empty to go back to the automatic name.
      </label>
      <Input id="paperclip-request-name" autoFocus maxLength={120} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setDraft(null)} />
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
          Cancel
        </Button>
      </div>
      {renameError === null ? null : <p role="alert" className="text-xs text-destructive">{renameError}</p>}
    </form>
  );
}

function RequestDetails({ request, dashboard, selection, onOpen, onDiscuss }: PaneProps & { request: RequestView }) {
  const navigate = useBbNavigate();
  const [showTasks, setShowTasks] = useState(false);
  const waiting = request.items.filter(isWaitingOnYou);
  const stuck = request.items.filter((item) => item.kind === "stuck");
  const threadId = request.liveThreadId;
  const itemSection = (title: string, items: Item[], noteOf: (item: Item) => string) =>
    items.length === 0 ? null : (
      <section className="-mx-2">
        <h3 className="flex items-center gap-2 px-2.5 pb-1 text-sm font-medium">
          {title} <Count>{items.length}</Count>
        </h3>
        <ul>
          {items.map((item) => (
            <ItemRow key={item.key} item={item} note={noteOf(item)} selection={selection} current={false} onOpen={() => onOpen({ kind: "item", key: item.key })} />
          ))}
        </ul>
      </section>
    );
  return (
    <article className="space-y-4">
      <header className="space-y-1.5">
        <div className="text-xs text-muted-foreground">
          {[request.identifier, `${request.tasks.length} open ${request.tasks.length === 1 ? "task" : "tasks"}`, request.addedByYou ? "added by you" : null].filter(Boolean).join(" · ")}
        </div>
        <RequestName key={request.id} request={request} />
      </header>
      <div className="flex flex-wrap gap-2">
        {threadId === null ? (
          <ActionButton onAct={() => onDiscuss({ issueId: request.id, inboxIds: inboxIdsOf(request.items) })}>Discuss this request</ActionButton>
        ) : (
          <Button size="sm" onClick={() => navigate.toThread(threadId)}>
            Open thread
          </Button>
        )}
        <LinkButton href={issueUrl(dashboard.baseUrl, request.identifier)}>Paperclip</LinkButton>
        <LinkButton href={slackUrl(request.slackUrl)}>Slack</LinkButton>
      </div>
      <MixBar mix={request.mix} legend />
      {itemSection("Waiting on you", waiting, (item) => item.identifier ?? "Paperclip")}
      {itemSection("Stuck", stuck, (item) => [item.identifier, item.details].filter(Boolean).join(" · "))}
      {waiting.length + stuck.length === 0 ? <p className="text-sm text-muted-foreground">Nothing here needs you.</p> : null}
      <section className="-mx-2">
        <button type="button" aria-expanded={showTasks} className="flex cursor-pointer items-center gap-2 rounded px-2.5 pb-1 text-sm font-medium" onClick={() => setShowTasks(!showTasks)}>
          <Icon name={showTasks ? "ChevronDown" : "ChevronRight"} className="size-3" />
          All open tasks <Count>{request.tasks.length}</Count>
        </button>
        {showTasks ? (
          <ul>
            {request.tasks.map((task) => {
              const route = dashboard.routes[task.id];
              const checked = selection.has(task.id);
              const href = issueUrl(dashboard.baseUrl, task.identifier);
              return (
                <li key={task.id} className={cn("flex items-start rounded-lg hover:bg-state-hover", checked && "bg-foreground/10")}>
                  <PickGlyph name={task.status} label={task.identifier} checked={checked} picking={selection.active} onToggle={() => selection.toggle({ issueId: task.id, label: task.identifier, inboxIds: [] })} />
                  <div className="min-w-0 flex-1 space-y-1 py-2 pr-3 text-sm">
                    {href === null ? task.title : <UrlLink href={href} className="line-clamp-2 hover:underline">{task.title}</UrlLink>}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {task.identifier} · {task.status.replaceAll("_", " ")}
                      {route?.inherited === false ? <ThreadChip issueId={task.id} dashboard={dashboard} /> : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
    </article>
  );
}

export function DetailPane({ target, view, backLabel, backClassName, onBack, ...props }: PaneProps & { target: Target | null; view: PageView; backLabel: string; backClassName?: string; onBack: (() => void) | null }) {
  const item = target?.kind === "item" ? view.items.find((candidate) => candidate.key === target.key) : undefined;
  const requestId = target?.kind === "request" ? target.id : item?.rootId;
  const request = view.requests.find((candidate) => candidate.id === requestId);
  return (
    <div className="mx-auto w-full max-w-2xl space-y-3 p-4 pb-28 @3xl:p-6 @3xl:pb-28">
      {onBack === null ? null : (
        <Button size="sm" variant="ghost" className={cn("-ml-2 h-7 px-2 text-muted-foreground", backClassName)} onClick={onBack}>
          <Icon name="ChevronLeft" className="size-3.5" />
          {backLabel}
        </Button>
      )}
      {item !== undefined ? (
        <ItemDetails key={item.key} item={item} request={request} {...props} />
      ) : request !== undefined ? (
        <RequestDetails key={request.id} request={request} {...props} />
      ) : (
        <p className="text-sm text-muted-foreground">{target === null ? "Nothing is waiting on you." : "This one is done; it is no longer open in Paperclip."}</p>
      )}
    </div>
  );
}
