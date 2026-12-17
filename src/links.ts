import { PaperclipRequestError, type InboxEntry, type LinkedTask, type PaperclipClient } from "./paperclip";
import type { ChainsFor } from "./routing";

const IDENTIFIER = /\b([A-Z][A-Z0-9]*)-\d+\b/g;
const PLAIN_TASK_LINK = /\]\(\/[^/)]+\/issues\/([A-Z][A-Z0-9]*-\d+)\)/;

/** The task a question talks about: a plain link to it, else the first other task id it names. */
export function mentionedTask(entry: InboxEntry): string | null {
  const text = entry.excerpt ?? "";
  const linked = PLAIN_TASK_LINK.exec(text)?.[1];
  if (linked !== undefined) return linked === entry.issueIdentifier ? null : linked;
  const prefix = entry.issueIdentifier?.split("-")[0];
  const named = [...text.matchAll(IDENTIFIER)].find((match) => match[1] === prefix && match[0] !== entry.issueIdentifier);
  return named?.[0] ?? null;
}

/** Finds the task behind questions that are asked from outside your task trees, also when that task is done. */
export function createLinkResolver(getClient: () => PaperclipClient | null, chainsFor: ChainsFor) {
  const idByIdentifier = new Map<string, string | null>();

  async function issueIdOf(client: PaperclipClient, identifier: string): Promise<string | null> {
    const known = idByIdentifier.get(identifier);
    if (known !== undefined) return known;
    let issueId: string | null;
    try {
      issueId = await client.issueIdOf(identifier);
    } catch (error) {
      const isUnavailableTask = error instanceof PaperclipRequestError && (error.status === 404 || error.status === 403);
      if (!isUnavailableTask) throw error;
      issueId = null;
    }
    idByIdentifier.set(identifier, issueId);
    return issueId;
  }

  return async function linkEntries(entries: InboxEntry[], parents: Map<string, string | null>): Promise<InboxEntry[]> {
    const client = getClient();
    const identifiers = new Map<string, string>();
    for (const entry of entries) {
      const identifier = entry.issueId !== null && !parents.has(entry.issueId) ? mentionedTask(entry) : null;
      if (identifier !== null) identifiers.set(entry.id, identifier);
    }
    if (client === null || identifiers.size === 0) return entries;

    const issueIds = new Set<string>();
    for (const identifier of new Set(identifiers.values())) {
      const issueId = await issueIdOf(client, identifier);
      if (issueId !== null) issueIds.add(issueId);
    }
    if (issueIds.size === 0) return entries;
    const rows = await client.issuesByIds([...issueIds]);
    const chains = await chainsFor(rows.map((row) => row.id), new Map([...parents, ...rows.map((row): [string, string | null] => [row.id, row.parentId])]));
    const linked = new Map(
      rows.map((row): [string, LinkedTask] => [row.identifier, { issueId: row.id, identifier: row.identifier, status: row.status, chain: chains.get(row.id) ?? [row.id] }]),
    );
    return entries.map((entry) => ({ ...entry, about: linked.get(identifiers.get(entry.id) ?? "") }));
  };
}

export type LinkEntries = ReturnType<typeof createLinkResolver>;
