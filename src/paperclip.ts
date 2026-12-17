import { z } from "zod";

const REQUEST_TIMEOUT_MS = 30_000;
const ISSUE_PAGE_LIMIT = 1000;
const ATTENTION_PAGE_LIMIT = 100;
const MAX_PAGES = 50;
const MAX_IDS_PER_REQUEST = 100;
const SEARCH_RESULT_LIMIT = 20;
export const OPEN_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked"];

export class PaperclipRequestError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "PaperclipRequestError";
  }
}

const attentionStateSchema = z
  .object({ state: z.string(), reason: z.string().nullable().optional() })
  .passthrough();

const terminalBlockerSchema = z
  .object({ identifier: z.string().nullable().optional(), title: z.string().nullable().optional() })
  .passthrough()
  .nullable()
  .optional();

export const issueRowSchema = z
  .object({
    id: z.string(),
    identifier: z.string(),
    title: z.string(),
    status: z.string(),
    parentId: z.string().nullable(),
    createdByUserId: z.string().nullable(),
    originKind: z.string().nullable().optional(),
    assigneeAgentId: z.string().nullable().optional(),
    assigneeUserId: z.string().nullable().optional(),
    updatedAt: z.string(),
    lastActivityAt: z.string().nullable().optional(),
    blockerAttention: attentionStateSchema
      .extend({ terminalBlocker: terminalBlockerSchema, terminalBlockerIssueId: z.string().nullable().optional() })
      .nullable()
      .optional(),
    reviewAttention: attentionStateSchema.nullable().optional(),
    activeRecoveryAction: z.unknown().optional(),
    interruption: z
      .object({ userAction: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();
export type IssueRow = z.infer<typeof issueRowSchema>;

const issueDetailSchema = z
  .object({
    id: z.string(),
    externalChannelBinding: z
      .object({ provider: z.string().optional(), externalUrl: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const attentionItemSchema = z
  .object({
    id: z.string(),
    sourceKind: z.string(),
    whyNow: z.string().nullable().optional(),
    severity: z.string().nullable().optional(),
    inlineResolvable: z.boolean().nullable().optional(),
    decisionVerbs: z.array(z.object({ id: z.string(), label: z.string().optional() }).passthrough()).default([]),
    createdAt: z.string(),
    activityAt: z.string().nullable().optional(),
    changeFingerprint: z.string().nullable().optional(),
    obligationLeadId: z.string().nullable().optional(),
    originAgentName: z.string().nullable().optional(),
    snoozedUntil: z.string().nullable().optional(),
    subject: z
      .object({
        kind: z.string(),
        id: z.string(),
        title: z.string().nullable().optional(),
        href: z.string().nullable().optional(),
        metadata: z.object({ kind: z.string().nullable().optional(), issueId: z.string().nullable().optional() }).passthrough().nullable().optional(),
      })
      .passthrough(),
    relatedIssue: z
      .object({
        id: z.string(),
        identifier: z.string().nullable().optional(),
        title: z.string().nullable().optional(),
        status: z.string().nullable().optional(),
        href: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    detail: z
      .object({
        firstQuestionText: z.string().nullable().optional(),
        promptExcerpt: z.string().nullable().optional(),
        summaryExcerpt: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    audience: z.object({ reason: z.string().nullable().optional() }).passthrough().nullable().optional(),
  })
  .passthrough();
type AttentionItem = z.infer<typeof attentionItemSchema>;

const attentionPageSchema = z.object({
  items: z.array(attentionItemSchema),
  nextCursor: z.string().nullable().optional(),
});

const sessionSchema = z.object({ user: z.object({ id: z.string() }).passthrough() }).passthrough();

const agentListSchema = z.array(z.object({ id: z.string(), name: z.string() }).passthrough());

const routineIssueSchema = z
  .object({ id: z.string(), identifier: z.string().nullable().optional(), title: z.string(), status: z.string() })
  .passthrough()
  .nullable()
  .optional();

const routineListItemSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    status: z.string(),
    assigneeAgentId: z.string().nullable().optional(),
    createdByUserId: z.string().nullable().optional(),
    responsibleUserId: z.string().nullable().optional(),
    lastTriggeredAt: z.string().nullable().optional(),
    triggers: z
      .array(
        z
          .object({
            id: z.string(),
            kind: z.string(),
            label: z.string().nullable().optional(),
            enabled: z.boolean(),
            cronExpression: z.string().nullable().optional(),
            timezone: z.string().nullable().optional(),
            nextRunAt: z.string().nullable().optional(),
          })
          .passthrough(),
      )
      .default([]),
    lastRun: z
      .object({
        id: z.string(),
        status: z.string(),
        triggeredAt: z.string(),
        completedAt: z.string().nullable().optional(),
        failureReason: z.string().nullable().optional(),
        linkedIssue: routineIssueSchema,
      })
      .passthrough()
      .nullable()
      .optional(),
    activeIssue: routineIssueSchema,
  })
  .passthrough();
type RoutineListItem = z.infer<typeof routineListItemSchema>;

/** The chain holds the task and its parents, closest first. */
export type LinkedTask = { issueId: string; identifier: string; status: string; chain: string[] };

export type InboxEntry = {
  id: string;
  sourceKind: string;
  cardKind: string | null;
  title: string;
  excerpt: string | null;
  whyNow: string | null;
  severity: string | null;
  verbs: string[];
  inlineResolvable: boolean;
  href: string | null;
  issueId: string | null;
  issueIdentifier: string | null;
  issueTitle: string | null;
  audienceReason: string | null;
  requester: string | null;
  createdAt: string;
  activityAt: string;
  fingerprint: string;
  groupKey: string;
  about?: LinkedTask;
};

function toInboxEntry(item: AttentionItem): InboxEntry {
  const detail = item.detail ?? {};
  const issueId = item.relatedIssue?.id ?? item.subject.metadata?.issueId ?? (item.subject.kind === "issue" ? item.subject.id : null);
  return {
    id: item.id,
    sourceKind: item.sourceKind,
    cardKind: item.subject.metadata?.kind ?? null,
    title: item.subject.title ?? item.relatedIssue?.title ?? item.sourceKind,
    excerpt: detail.firstQuestionText ?? detail.promptExcerpt ?? detail.summaryExcerpt ?? null,
    whyNow: item.whyNow ?? null,
    severity: item.severity ?? null,
    verbs: item.decisionVerbs.map((verb) => verb.label ?? verb.id),
    inlineResolvable: item.inlineResolvable === true,
    href: item.subject.href ?? item.relatedIssue?.href ?? null,
    issueId,
    issueIdentifier: item.relatedIssue?.identifier ?? null,
    issueTitle: item.relatedIssue?.title ?? null,
    audienceReason: item.audience?.reason ?? null,
    requester: item.originAgentName ?? null,
    createdAt: item.createdAt,
    activityAt: item.activityAt ?? item.createdAt,
    fingerprint: item.changeFingerprint ?? `${item.id}:${item.activityAt ?? item.createdAt}`,
    groupKey: item.obligationLeadId ?? item.id,
  };
}

export type RoutineIssue = { identifier: string | null; title: string; status: string };
export type RoutineTrigger = { kind: string; label: string | null; enabled: boolean; cronExpression: string | null; timezone: string | null; nextRunAt: string | null };
export type RoutineRun = { id: string; status: string; triggeredAt: string; completedAt: string | null; failureReason: string | null; issue: RoutineIssue | null };

export type RoutineEntry = {
  id: string;
  title: string;
  status: string;
  assigneeAgentId: string | null;
  lastTriggeredAt: string | null;
  triggers: RoutineTrigger[];
  lastRun: RoutineRun | null;
  activeIssue: RoutineIssue | null;
};

function toRoutineIssue(issue: z.infer<typeof routineIssueSchema>): RoutineIssue | null {
  return issue === null || issue === undefined ? null : { identifier: issue.identifier ?? null, title: issue.title, status: issue.status };
}

function toRoutineEntry(item: RoutineListItem): RoutineEntry {
  const lastRun = item.lastRun ?? null;
  return {
    id: item.id,
    title: item.title,
    status: item.status,
    assigneeAgentId: item.assigneeAgentId ?? null,
    lastTriggeredAt: item.lastTriggeredAt ?? null,
    triggers: item.triggers.map((trigger) => ({
      kind: trigger.kind,
      label: trigger.label ?? null,
      enabled: trigger.enabled,
      cronExpression: trigger.cronExpression ?? null,
      timezone: trigger.timezone ?? null,
      nextRunAt: trigger.nextRunAt ?? null,
    })),
    lastRun:
      lastRun === null
        ? null
        : {
            id: lastRun.id,
            status: lastRun.status,
            triggeredAt: lastRun.triggeredAt,
            completedAt: lastRun.completedAt ?? null,
            failureReason: lastRun.failureReason ?? null,
            issue: toRoutineIssue(lastRun.linkedIssue),
          },
    activeIssue: toRoutineIssue(item.activeIssue),
  };
}

export type PaperclipConnection = { baseUrl: string; companyId: string; apiKey: string };

export function createPaperclipClient(connection: PaperclipConnection) {
  const apiRoot = `${connection.baseUrl}/api`;
  const companyPath = `/companies/${encodeURIComponent(connection.companyId)}`;

  async function getJson(path: string, signal?: AbortSignal): Promise<{ body: unknown; headers: Headers }> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${apiRoot}${path}`, {
        method: "GET",
        redirect: "error",
        headers: { Authorization: `Bearer ${connection.apiKey}`, Accept: "application/json" },
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      });
    } catch (cause) {
      throw new PaperclipRequestError(`Paperclip is unreachable: ${cause instanceof Error ? cause.message : String(cause)}`, null);
    }
    if (!response.ok) {
      throw new PaperclipRequestError(`Paperclip answered ${response.status} for ${path.split("?")[0]}`, response.status);
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      throw new PaperclipRequestError(`Paperclip returned ${contentType || "no content type"} instead of JSON`, response.status);
    }
    return { body: await response.json(), headers: response.headers };
  }

  async function listIssues(query: Record<string, string>, signal?: AbortSignal): Promise<IssueRow[]> {
    const rows: IssueRow[] = [];
    let afterId: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ ...query, view: "rows", limit: String(ISSUE_PAGE_LIMIT), sortField: "id", sortDir: "asc" });
      if (afterId !== null) params.set("afterId", afterId);
      const { body, headers } = await getJson(`${companyPath}/issues?${params}`, signal);
      const pageRows = z.array(issueRowSchema).parse(body);
      rows.push(...pageRows);
      const hasMore = headers.get("x-paperclip-has-more");
      if (hasMore === null && pageRows.length >= ISSUE_PAGE_LIMIT) {
        throw new PaperclipRequestError("Paperclip returned a full page without pagination headers", null);
      }
      if (hasMore !== "true") return rows;
      afterId = headers.get("x-paperclip-next-after-id");
      if (afterId === null) throw new PaperclipRequestError("Paperclip reported more issues without a next page cursor", null);
    }
    throw new PaperclipRequestError(`Issue list exceeded ${MAX_PAGES} pages`, null);
  }

  return {
    async currentUserId(signal?: AbortSignal): Promise<string> {
      const { body } = await getJson("/auth/get-session", signal);
      return sessionSchema.parse(body).user.id;
    },

    async agentNames(signal?: AbortSignal): Promise<Record<string, string>> {
      const { body } = await getJson(`${companyPath}/agents`, signal);
      return Object.fromEntries(agentListSchema.parse(body).map((agent) => [agent.id, agent.name]));
    },

    /** Routines the user created or is responsible for, archived ones left out. */
    async routinesOf(userId: string, signal?: AbortSignal): Promise<RoutineEntry[]> {
      const { body } = await getJson(`${companyPath}/routines`, signal);
      return z
        .array(routineListItemSchema)
        .parse(body)
        .filter((item) => item.status !== "archived" && (item.createdByUserId === userId || item.responsibleUserId === userId))
        .map(toRoutineEntry);
    },

    async inbox(signal?: AbortSignal): Promise<InboxEntry[]> {
      const entries: InboxEntry[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const params = new URLSearchParams({ view: "mine", limit: String(ATTENTION_PAGE_LIMIT) });
        if (cursor !== null) params.set("cursor", cursor);
        const { body } = await getJson(`${companyPath}/attention?${params}`, signal);
        const parsed = attentionPageSchema.parse(body);
        entries.push(...parsed.items.map(toInboxEntry));
        cursor = parsed.nextCursor ?? null;
        if (cursor === null) return entries;
      }
      throw new PaperclipRequestError(`Inbox exceeded ${MAX_PAGES} pages`, null);
    },

    async openRootsCreatedBy(userId: string, signal?: AbortSignal): Promise<IssueRow[]> {
      const status = OPEN_STATUSES.join(",");
      const [fromChat, fromManual] = await Promise.all([
        listIssues({ originKind: "chat_channel", status }, signal),
        listIssues({ originKind: "manual", touchedByUserId: userId, status }, signal),
      ]);
      const roots = new Map<string, IssueRow>();
      for (const row of [...fromChat, ...fromManual]) {
        if (row.parentId === null && row.createdByUserId === userId) roots.set(row.id, row);
      }
      return [...roots.values()];
    },

    async issuesByIds(ids: string[], signal?: AbortSignal): Promise<IssueRow[]> {
      const rows: IssueRow[] = [];
      for (let start = 0; start < ids.length; start += MAX_IDS_PER_REQUEST) {
        rows.push(...(await listIssues({ ids: ids.slice(start, start + MAX_IDS_PER_REQUEST).join(",") }, signal)));
      }
      return rows;
    },

    async searchIssues(text: string, signal?: AbortSignal): Promise<IssueRow[]> {
      const params = new URLSearchParams({ q: text, view: "rows", limit: String(SEARCH_RESULT_LIMIT) });
      const { body } = await getJson(`${companyPath}/issues?${params}`, signal);
      return z.array(issueRowSchema).parse(body);
    },

    async issueIdOf(identifier: string, signal?: AbortSignal): Promise<string> {
      const { body } = await getJson(`/issues/${encodeURIComponent(identifier)}`, signal);
      return issueDetailSchema.parse(body).id;
    },

    openDescendantsOf(rootId: string, signal?: AbortSignal): Promise<IssueRow[]> {
      return listIssues({ descendantOf: rootId, status: OPEN_STATUSES.join(",") }, signal);
    },

    async slackThreadUrl(issueId: string, signal?: AbortSignal): Promise<string | null> {
      const { body } = await getJson(`/issues/${encodeURIComponent(issueId)}`, signal);
      const binding = issueDetailSchema.parse(body).externalChannelBinding;
      return binding?.provider === "slack" ? binding.externalUrl ?? null : null;
    },
  };
}

export type PaperclipClient = ReturnType<typeof createPaperclipClient>;
