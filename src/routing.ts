import type { PaperclipClient } from "./paperclip";
import type { Assignment } from "./store";
import type { TasksSnapshot } from "./sync";

const MAX_DEPTH = 20;

export type Route = { threadId: string | null; anchorId: string; inherited: boolean };

/** The nearest assignment wins: the task's own, else the closest parent assigned with its subtasks. */
export function routeFor(chain: string[], assignments: Map<string, Assignment>): Route | null {
  for (const [depth, issueId] of chain.entries()) {
    const assignment = assignments.get(issueId);
    if (assignment === undefined || (depth > 0 && !assignment.includeSubtasks)) continue;
    return { threadId: assignment.threadId, anchorId: issueId, inherited: depth > 0 };
  }
  return null;
}

/** A question asked from outside your task trees follows the thread of the task it is about. */
export function entryRoute(ownChain: string[], aboutChain: string[] | undefined, assignments: Map<string, Assignment>): Route | null {
  return routeFor(ownChain, assignments) ?? (aboutChain === undefined ? null : routeFor(aboutChain, assignments));
}

/** Walks up the known parents; incomplete when a parent is not known yet. */
export function chainFrom(issueId: string, parents: Map<string, string | null>): { chain: string[]; complete: boolean } {
  const chain = [issueId];
  let current = issueId;
  while (chain.length < MAX_DEPTH) {
    if (!parents.has(current)) return { chain, complete: false };
    const parentId = parents.get(current) ?? null;
    if (parentId === null || chain.includes(parentId)) return { chain, complete: true };
    chain.push(parentId);
    current = parentId;
  }
  return { chain, complete: true };
}

export function snapshotParents(snapshot: TasksSnapshot | undefined): Map<string, string | null> {
  const parents = new Map<string, string | null>();
  for (const tracked of snapshot?.roots ?? []) {
    for (const task of [tracked.root, ...tracked.descendants]) {
      if (task.parentId !== undefined) parents.set(task.id, task.parentId);
    }
  }
  return parents;
}

export function assignmentMap(assignments: Assignment[]): Map<string, Assignment> {
  return new Map(assignments.map((assignment) => [assignment.issueId, assignment]));
}

/** Resolves parent chains, reading parents Paperclip has that the task snapshot lacks. */
export function createAncestry(getClient: () => PaperclipClient | null) {
  const fetchedParents = new Map<string, string | null>();

  return async function chainsFor(issueIds: string[], knownParents: Map<string, string | null>): Promise<Map<string, string[]>> {
    const parents = new Map([...fetchedParents, ...knownParents]);
    for (let round = 0; round < MAX_DEPTH; round += 1) {
      const missing = new Set<string>();
      for (const issueId of issueIds) {
        const { chain, complete } = chainFrom(issueId, parents);
        if (!complete) missing.add(chain[chain.length - 1]);
      }
      if (missing.size === 0) break;
      const client = getClient();
      if (client === null) throw new Error("Paperclip is not configured");
      const rows = await client.issuesByIds([...missing]);
      for (const row of rows) fetchedParents.set(row.id, row.parentId);
      for (const issueId of missing) parents.set(issueId, fetchedParents.get(issueId) ?? null);
    }
    return new Map(issueIds.map((issueId) => [issueId, chainFrom(issueId, parents).chain]));
  };
}

export type ChainsFor = ReturnType<typeof createAncestry>;
