import { useState } from "react";
import type { ReactNode } from "react";
import { UrlLink, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { Dashboard } from "../../server";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Item, ItemKind, StatusMix } from "../view";
import { inboxIdsOf, mayBeOutdated } from "../view";
import type { Pick, Selection } from "./state";

export const TONES = {
  waiting: "text-[oklch(0.62_0.15_65)]",
  stuck: "text-[oklch(0.62_0.2_25)]",
  review: "text-[oklch(0.6_0.16_295)]",
  working: "text-[oklch(0.62_0.14_245)]",
  blocked: "text-[oklch(0.62_0.03_250)]",
  idle: "text-muted-foreground",
  healthy: "text-[oklch(0.62_0.14_150)]",
};

type GlyphShape = { label: string; tone: string; drawing: ReactNode };

const RING = <circle cx="8" cy="8" r="6.2" />;
const DOT = <circle cx="8" cy="8" r="2" fill="currentColor" />;

const GLYPHS: Record<string, GlyphShape> = {
  question: { label: "Question for you", tone: TONES.waiting, drawing: <>{RING}<path d="M6.3 6.4a1.8 1.8 0 1 1 2.5 1.7c-.6.3-.8.6-.8 1.1M8 11.2v.1" /></> },
  review: { label: "Review for you", tone: TONES.review, drawing: <>{RING}{DOT}</> },
  stuck: { label: "Stuck task", tone: TONES.stuck, drawing: <>{RING}<path d="M5.2 8h5.6" /></> },
  access: { label: "Access request", tone: TONES.idle, drawing: <><circle cx="5.5" cy="8" r="2.8" /><path d="M8.3 8h5.5v2.4M11.2 8v1.8" /></> },
  backlog: { label: "Backlog", tone: TONES.idle, drawing: <circle cx="8" cy="8" r="6.2" strokeDasharray="2.4 2.4" /> },
  todo: { label: "To do", tone: TONES.idle, drawing: RING },
  in_progress: { label: "In progress", tone: TONES.working, drawing: <path d="M8 1.8a6.2 6.2 0 1 0 6.2 6.2" /> },
  in_review: { label: "In review", tone: TONES.review, drawing: <>{RING}{DOT}</> },
  blocked: { label: "Blocked", tone: TONES.blocked, drawing: <>{RING}<path d="M5.2 8h5.6" /></> },
  failing: { label: "Failing", tone: TONES.stuck, drawing: <>{RING}<path d="M6 6l4 4M10 6l-4 4" /></> },
  running: { label: "Running", tone: TONES.working, drawing: <path d="M8 1.8a6.2 6.2 0 1 0 6.2 6.2" /> },
  healthy: { label: "Healthy", tone: TONES.healthy, drawing: <>{RING}<path d="M5.5 8.2l1.7 1.7 3.3-3.6" /></> },
  never_run: { label: "Never run", tone: TONES.idle, drawing: <circle cx="8" cy="8" r="6.2" strokeDasharray="2.4 2.4" /> },
  paused: { label: "Paused", tone: TONES.idle, drawing: <>{RING}<path d="M6.8 5.8v4.4M9.2 5.8v4.4" /></> },
};

export function Glyph({ name, className }: { name: string; className?: string }) {
  const glyph = GLYPHS[name] ?? GLYPHS.todo;
  return (
    <svg role="img" aria-label={glyph.label} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" className={cn("size-4 shrink-0", glyph.tone, className)}>
      <title>{glyph.label}</title>
      {glyph.drawing}
    </svg>
  );
}

export const KIND_LABELS: Record<ItemKind, string> = { question: "Question for you", review: "Review for you", stuck: "Stuck task", access: "Access request" };

/** A status icon that turns into a checkbox on hover, on focus and while picking. */
export function PickGlyph({ name, label, checked, picking, disabled = false, onToggle }: { name: string; label: string; checked: boolean; picking: boolean; disabled?: boolean; onToggle: () => void }) {
  if (disabled) {
    return (
      <span className="p-2.5 pr-2">
        <Glyph name={name} />
      </span>
    );
  }
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={`Select ${label}`} className="group/pick shrink-0 cursor-pointer rounded-md p-2.5 pr-2 focus-visible:outline-none" onClick={onToggle}>
      <Glyph name={name} className={picking ? "hidden" : "group-hover/pick:hidden group-focus-visible/pick:hidden"} />
      <span
        className={cn(
          "size-4 items-center justify-center rounded border border-muted-foreground group-focus-visible/pick:ring-1 group-focus-visible/pick:ring-ring",
          checked && "border-foreground bg-foreground text-background",
          picking ? "flex" : "hidden group-hover/pick:flex group-focus-visible/pick:flex",
        )}
      >
        {checked ? <Icon name="Check" className="size-3" /> : null}
      </span>
    </button>
  );
}

export function pickOf(item: Item): Pick | null {
  return item.issueId === null ? null : { issueId: item.issueId, label: item.identifier ?? item.title, inboxIds: inboxIdsOf([item]) };
}

export function ItemRow({ item, note, selection, current, onOpen }: { item: Item; note: string; selection: Selection; current: boolean; onOpen: () => void }) {
  const pick = pickOf(item);
  const checked = selection.has(item.issueId);
  return (
    <li className={cn("flex items-start rounded-lg hover:bg-state-hover", current && "@3xl:bg-state-active", checked && "bg-foreground/10")}>
      <PickGlyph name={item.kind} label={item.title} checked={checked} picking={selection.active} disabled={pick === null} onToggle={() => pick !== null && selection.toggle(pick)} />
      <button type="button" aria-current={current} className="min-w-0 flex-1 cursor-pointer rounded-lg py-2 pr-3 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={onOpen}>
        <span className="line-clamp-2 text-sm font-medium">{item.title}</span>
        <span className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{note}</span>
          {item.entries.length > 1 ? <Count>×{item.entries.length}</Count> : null}
          {mayBeOutdated(item) ? <Count>task done</Count> : null}
          <span className="ml-auto shrink-0">{shortAge(item.activityAt)}</span>
        </span>
      </button>
    </li>
  );
}

export function FilterChip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn("shrink-0 cursor-pointer rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground hover:text-foreground", pressed && "border-transparent bg-secondary font-medium text-foreground")}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function Count({ children }: { children: ReactNode }) {
  return <span className="shrink-0 rounded-full bg-secondary px-1.5 text-xs font-medium leading-5 text-muted-foreground">{children}</span>;
}

export function ActionButton({ pendingLabel = "Opening…", onAct, children, ...props }: Omit<ButtonProps, "onClick"> & { pendingLabel?: string; onAct: () => Promise<unknown> }) {
  const [pending, setPending] = useState(false);
  return (
    <Button
      size="sm"
      {...props}
      disabled={pending || props.disabled}
      onClick={() => {
        setPending(true);
        onAct().finally(() => setPending(false));
      }}
    >
      {pending ? pendingLabel : children}
    </Button>
  );
}

export function LinkButton({ href, children }: { href: string | null; children: ReactNode }) {
  if (href === null) return null;
  return (
    <Button asChild size="sm" variant="outline">
      <UrlLink href={href}>
        {children}
        <Icon name="ExternalLink" className="size-3" />
      </UrlLink>
    </Button>
  );
}

export function ThreadChip({ issueId, dashboard }: { issueId: string; dashboard: Dashboard }) {
  const navigate = useBbNavigate();
  const route = dashboard.routes[issueId];
  if (route === null || route === undefined) return null;
  if (route.threadId === null) return <span className="text-xs text-muted-foreground">No thread updates</span>;
  const threadId = route.threadId;
  const thread = dashboard.threads[threadId];
  const closed = thread !== undefined && !thread.active ? " (closed)" : "";
  return (
    <button type="button" className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs hover:bg-state-hover" onClick={() => navigate.toThread(threadId)}>
      <Icon name="MessageSquare" className="size-3 shrink-0" />
      <span className="truncate">{`${thread?.title ?? "Thread"}${closed}`}</span>
    </button>
  );
}

const MIX_PARTS: Array<{ key: keyof StatusMix; label: string; tone: string }> = [
  { key: "working", label: "in progress", tone: TONES.working },
  { key: "review", label: "in review", tone: TONES.review },
  { key: "blocked", label: "blocked", tone: TONES.blocked },
  { key: "idle", label: "not started", tone: cn(TONES.idle, "opacity-40") },
];

export function MixBar({ mix, legend = false }: { mix: StatusMix; legend?: boolean }) {
  const parts = MIX_PARTS.filter((part) => mix[part.key] > 0);
  return (
    <div className="space-y-1.5" aria-label={parts.map((part) => `${mix[part.key]} ${part.label}`).join(", ")}>
      <div className="flex h-1 gap-0.5 overflow-hidden rounded-full">
        {parts.map((part) => (
          <span key={part.key} className={cn("bg-current", part.tone)} style={{ flexGrow: mix[part.key] }} />
        ))}
      </div>
      {legend ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {parts.map((part) => (
            <span key={part.key} className="inline-flex items-center gap-1.5">
              <span className={cn("size-2 rounded-full bg-current", part.tone)} />
              {mix[part.key]} {part.label}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ value: T; label: ReactNode }>; onChange: (value: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 gap-0.5 rounded-lg bg-secondary p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          className={cn(
            "cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            option.value === value && "bg-background font-medium text-foreground shadow-sm",
          )}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="m-3 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

export function paperclipUrl(baseUrl: string, path: string | null): string | null {
  return path !== null && path.startsWith("/") && !path.startsWith("//") ? `${baseUrl}${path}` : null;
}

export function issueUrl(baseUrl: string, identifier: string | null): string | null {
  if (identifier === null) return null;
  return paperclipUrl(baseUrl, `/${encodeURIComponent(identifier.split("-")[0])}/issues/${encodeURIComponent(identifier)}`);
}

export function slackUrl(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && (parsed.hostname === "slack.com" || parsed.hostname.endsWith(".slack.com")) ? url : null;
  } catch {
    return null;
  }
}

export function shortAge(iso: string): string {
  return shortDuration(Date.now() - Date.parse(iso));
}

export function shortUntil(iso: string): string {
  return shortDuration(Date.parse(iso) - Date.now());
}

function shortDuration(milliseconds: number): string {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}
