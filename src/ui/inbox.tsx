import { useState } from "react";
import type { ReactNode } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { inboxIdsOf, isWaitingOnYou, type Item, type PageView, type RequestView } from "../view";
import { ActionButton, Count, EmptyState, ItemRow, Segmented } from "./shared";
import { useStoredChoice, type Discuss, type Selection, type Target } from "./state";

export type InboxFilter = "all" | "question" | "review" | "stuck" | "access" | "unlinked";

const FILTERS: Array<{ value: InboxFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "question", label: "Questions" },
  { value: "review", label: "Reviews" },
  { value: "stuck", label: "Stuck" },
  { value: "access", label: "Access" },
  { value: "unlinked", label: "No request" },
];
const SORTS = ["newest", "request"] as const;

export function isUnlinked(item: Item): boolean {
  return item.rootId === null && item.kind !== "access";
}

function matches(item: Item, filter: InboxFilter): boolean {
  if (filter === "all") return true;
  return filter === "unlinked" ? isUnlinked(item) : item.kind === filter;
}

function Section({ title, count, onOpenTitle, actions, startClosed = false, children }: { title: string; count: number; onOpenTitle?: () => void; actions?: ReactNode; startClosed?: boolean; children: ReactNode }) {
  const [closed, setClosed] = useState(startClosed);
  if (count === 0) return null;
  const toggle = () => setClosed(!closed);
  return (
    <section>
      <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-3 text-xs">
        <button type="button" aria-label={closed ? `Show ${title}` : `Hide ${title}`} aria-expanded={!closed} className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={toggle}>
          <Icon name={closed ? "ChevronRight" : "ChevronDown"} className="size-3" />
        </button>
        <button type="button" className={cn("min-w-0 cursor-pointer truncate rounded font-medium text-muted-foreground hover:text-foreground", onOpenTitle !== undefined && "text-foreground hover:underline")} onClick={onOpenTitle ?? toggle}>
          {title}
        </button>
        <Count>{count}</Count>
        <span className="flex-1" />
        {actions}
      </div>
      {closed ? null : <ul>{children}</ul>}
    </section>
  );
}

export function InboxFilters({ items, filter, onFilter }: { items: Item[]; filter: InboxFilter; onFilter: (filter: InboxFilter) => void }) {
  return (
    <div role="group" aria-label="Show" className="flex gap-1.5 overflow-x-auto px-3 py-2 [scrollbar-width:none]">
      {FILTERS.map(({ value, label }) => {
        const count = items.filter((item) => matches(item, value)).length;
        if (count === 0 && value !== filter) return null;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            className={cn("shrink-0 cursor-pointer rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground hover:text-foreground", filter === value && "border-transparent bg-secondary font-medium text-foreground")}
            onClick={() => onFilter(value)}
          >
            {label} {count}
          </button>
        );
      })}
    </div>
  );
}

export function InboxList({ view, filter, selection, currentKey, onOpen, onDiscuss }: { view: PageView; filter: InboxFilter; selection: Selection; currentKey: string | null; onOpen: (target: Target) => void; onDiscuss: Discuss }) {
  const navigate = useBbNavigate();
  const [sort, setSort] = useStoredChoice("inboxSort", SORTS, "newest");
  const shown = view.items.filter((item) => matches(item, filter));
  const requestsById = new Map(view.requests.map((request) => [request.id, request]));
  const noteOf = (item: Item) => {
    if (item.kind === "stuck") return item.details ?? "Stuck";
    const request = item.rootId === null ? undefined : requestsById.get(item.rootId);
    return sort === "newest" && request !== undefined ? request.title : (item.identifier ?? "Paperclip");
  };
  const rows = (items: Item[]) =>
    items.map((item) => (
      <ItemRow key={item.key} item={item} note={noteOf(item)} selection={selection} current={item.key === currentKey} onOpen={() => onOpen({ kind: "item", key: item.key })} />
    ));
  const section = (title: string, items: Item[], startClosed = false) => (
    <Section key={`${title}:${filter}`} title={title} count={items.length} startClosed={startClosed}>
      {rows(items)}
    </Section>
  );
  const requestSection = (request: RequestView) => {
    const items = request.items.filter((item) => matches(item, filter));
    const threadId = request.liveThreadId;
    const actions =
      threadId === null ? (
        <ActionButton variant="ghost" className="h-6 px-2" onAct={() => onDiscuss({ issueId: request.id, inboxIds: inboxIdsOf(request.items) })}>
          Discuss all
        </ActionButton>
      ) : (
        <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => navigate.toThread(threadId)}>
          Open thread
        </Button>
      );
    return (
      <Section key={request.id} title={request.title} count={items.length} onOpenTitle={() => onOpen({ kind: "request", id: request.id })} actions={actions}>
        {rows(items)}
      </Section>
    );
  };
  const accessSection = section("Access requests", shown.filter((item) => item.kind === "access"), filter !== "access");
  return (
    <div className="px-1.5 pb-24">
      <div className="flex items-center justify-between px-1.5 pt-2.5">
        <Segmented label="Sort" value={sort} options={[{ value: "newest", label: "Newest" }, { value: "request", label: "By request" }]} onChange={setSort} />
        <Button size="sm" variant="ghost" className="h-7 px-2 @3xl:hidden" onClick={selection.active ? selection.stop : selection.start}>
          {selection.active ? "Done" : "Select"}
        </Button>
      </div>
      {shown.length === 0 ? <EmptyState>Nothing here needs you.</EmptyState> : null}
      {sort === "newest" ? (
        <>
          {section("Waiting on you", shown.filter(isWaitingOnYou))}
          {section("Stuck", shown.filter((item) => item.kind === "stuck"))}
        </>
      ) : (
        <>
          {view.requests.map(requestSection)}
          {section("Not part of a request", shown.filter(isUnlinked))}
        </>
      )}
      {accessSection}
    </div>
  );
}
