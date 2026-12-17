import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { Dashboard, rpcContract } from "../../server";
import { DASHBOARD_CHANGED } from "../events";

export type DiscussTarget = { issueId: string; inboxIds?: string[]; investigate?: boolean };
export type Discuss = (target: DiscussTarget) => Promise<void>;
export type Pick = { issueId: string; label: string; inboxIds: string[] };
export type Selection = {
  picks: Map<string, Pick>;
  active: boolean;
  has: (issueId: string | null) => boolean;
  toggle: (pick: Pick) => void;
  add: (picks: Pick[]) => void;
  start: () => void;
  stop: () => void;
};
/** What the detail side shows; opening something from a request adds to the trail so Back returns to it. */
export type Target = { kind: "item"; key: string } | { kind: "request"; id: string };

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function useSelection(): Selection {
  const [picks, setPicks] = useState(new Map<string, Pick>());
  const [picking, setPicking] = useState(false);
  return {
    picks,
    active: picking || picks.size > 0,
    has: (issueId) => issueId !== null && picks.has(issueId),
    toggle: (pick) =>
      setPicks((current) => {
        const next = new Map(current);
        if (!next.delete(pick.issueId)) next.set(pick.issueId, pick);
        return next;
      }),
    add: (added) => setPicks((current) => new Map([...current, ...added.map((pick): [string, Pick] => [pick.issueId, pick])])),
    start: () => setPicking(true),
    stop: () => {
      setPicks(new Map());
      setPicking(false);
    },
  };
}

/** A view choice that survives leaving the page. */
export function useStoredChoice<T extends string>(name: string, choices: readonly T[], initial: T): [T, (choice: T) => void] {
  const storageKey = `paperclip.${name}`;
  const [choice, setChoice] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      return choices.find((candidate) => candidate === stored) ?? initial;
    } catch {
      return initial;
    }
  });
  const store = (next: T) => {
    setChoice(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      return;
    }
  };
  return [choice, store];
}

export function useDashboard() {
  const rpc = useRpc<typeof rpcContract>();
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const refetch = useCallback(() => {
    rpc.call("dashboard_get", null).then(
      (result) => {
        setDashboard(result);
        setLoadError(null);
      },
      (cause: unknown) => setLoadError(errorText(cause)),
    );
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime(DASHBOARD_CHANGED, refetch);
  return { rpc, dashboard, loadError };
}
