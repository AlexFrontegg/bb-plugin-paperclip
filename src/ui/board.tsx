import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { isWaitingOnYou, type ColumnId, type PageView, type RequestView } from "../view";
import { isUnlinked, type InboxFilter } from "./inbox";
import { Count, MixBar, Segmented, TONES, shortAge } from "./shared";
import type { Pick, Selection, Target } from "./state";

const COLUMNS: Array<{ id: ColumnId; label: string; tone: string }> = [
  { id: "yours", label: "Your turn", tone: TONES.waiting },
  { id: "stuck", label: "Stuck", tone: TONES.stuck },
  { id: "agents", label: "Agents on it", tone: TONES.working },
  { id: "idle", label: "Not started", tone: TONES.idle },
];

function pickRequest(request: RequestView): Pick {
  return { issueId: request.id, label: request.identifier, inboxIds: [] };
}

export function RequestCounts({ request }: { request: RequestView }) {
  const waiting = request.items.filter(isWaitingOnYou).length;
  const stuck = request.items.filter((item) => item.kind === "stuck").length;
  return (
    <>
      {waiting > 0 ? <span className={TONES.waiting}>{waiting} for you</span> : null}
      {stuck > 0 ? <span className={TONES.stuck}>{stuck} stuck</span> : null}
    </>
  );
}

function RequestCard({ request, selection, dragged, onDrag, onOpen }: { request: RequestView; selection: Selection; dragged: RequestView | null; onDrag: (request: RequestView | null) => void; onOpen: () => void }) {
  const [isDropTarget, setIsDropTarget] = useState(false);
  const picked = selection.has(request.id);
  const firstItem = request.items.find(isWaitingOnYou) ?? request.items[0];
  const canDrop = dragged !== null && dragged.id !== request.id;
  return (
    <button
      type="button"
      draggable
      aria-pressed={selection.active ? picked : undefined}
      className={cn(
        "w-full cursor-pointer space-y-1.5 rounded-lg border border-border bg-background p-3 text-left text-xs hover:border-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        picked && "border-foreground ring-1 ring-foreground",
        isDropTarget && "outline-2 outline-dashed outline-foreground",
      )}
      onClick={() => (selection.active ? selection.toggle(pickRequest(request)) : onOpen())}
      onDragStart={() => onDrag(request)}
      onDragEnd={() => onDrag(null)}
      onDragOver={(event) => {
        if (!canDrop) return;
        event.preventDefault();
        setIsDropTarget(true);
      }}
      onDragLeave={() => setIsDropTarget(false)}
      onDrop={(event) => {
        setIsDropTarget(false);
        if (!canDrop) return;
        event.preventDefault();
        selection.add([pickRequest(dragged), pickRequest(request)]);
      }}
    >
      <span className="flex items-center gap-1.5 text-muted-foreground">
        {picked ? <Icon name="Check" className="size-3 text-foreground" /> : null}
        {request.identifier}
        <span className="ml-auto">
          {request.tasks.length} {request.tasks.length === 1 ? "task" : "tasks"} · {shortAge(request.lastActivityAt)}
        </span>
      </span>
      <span className="line-clamp-2 text-sm font-medium">{request.title}</span>
      {firstItem === undefined || firstItem.title === request.title ? null : <span className="line-clamp-2 text-muted-foreground">{firstItem.title}</span>}
      <MixBar mix={request.mix} />
      <span className="flex flex-wrap items-center gap-x-2 font-medium">
        <RequestCounts request={request} />
        {request.liveThreadId === null ? null : <span className="ml-auto font-normal text-muted-foreground">In a thread</span>}
      </span>
    </button>
  );
}

export function Board({ view, selection, onOpen, onShowInbox }: { view: PageView; selection: Selection; onOpen: (target: Target) => void; onShowInbox: (filter: InboxFilter) => void }) {
  const [phoneColumn, setPhoneColumn] = useState<ColumnId>("yours");
  const [dragged, setDragged] = useState<RequestView | null>(null);
  const inColumn = (column: ColumnId) => view.requests.filter((request) => request.column === column);
  const accessCount = view.items.filter((item) => item.kind === "access").reduce((total, item) => total + item.entries.length, 0);
  const unlinkedCount = view.items.filter(isUnlinked).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-2 [scrollbar-width:none]">
        {accessCount === 0 ? null : (
          <Button size="sm" variant="outline" className="h-7 shrink-0 rounded-full px-2.5 font-normal" onClick={() => onShowInbox("access")}>
            {accessCount} access requests
          </Button>
        )}
        {unlinkedCount === 0 ? null : (
          <Button size="sm" variant="outline" className="h-7 shrink-0 rounded-full px-2.5 font-normal" onClick={() => onShowInbox("unlinked")}>
            {unlinkedCount} without a request
          </Button>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={selection.active ? selection.stop : selection.start}>
          {selection.active ? "Done" : "Select"}
        </Button>
      </div>
      <div className="overflow-x-auto px-3 pb-2 [scrollbar-width:none] @3xl:hidden">
        <Segmented label="Column" value={phoneColumn} options={COLUMNS.map((column) => ({ value: column.id, label: `${column.label} ${inColumn(column.id).length}` }))} onChange={setPhoneColumn} />
      </div>
      <div className="flex min-h-0 flex-1 gap-2.5 overflow-x-auto px-3 pb-3">
        {COLUMNS.map((column) => (
          <section key={column.id} aria-label={column.label} className={cn("min-w-0 flex-1 flex-col rounded-xl bg-secondary/60 @3xl:flex @3xl:min-w-56", column.id === phoneColumn ? "flex" : "hidden")}>
            <h2 className="hidden items-center gap-2 px-3 py-2.5 text-xs font-medium @3xl:flex">
              <span className={cn("size-2 rounded-full bg-current", column.tone)} />
              {column.label}
              <Count>{inColumn(column.id).length}</Count>
            </h2>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2 pb-24 @3xl:pt-0">
              {inColumn(column.id).length === 0 ? <p className="px-1 py-2 text-xs text-muted-foreground">Nothing here.</p> : null}
              {inColumn(column.id).map((request) => (
                <RequestCard key={request.id} request={request} selection={selection} dragged={dragged} onDrag={setDragged} onOpen={() => onOpen({ kind: "request", id: request.id })} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
