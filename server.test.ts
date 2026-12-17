import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin, { type Dashboard } from "./server";

const ME = "user-me";
const COMPANY = "6e58282f-40b6-4f8d-b572-3e1881bedb9c";

type FakeResponse = { status?: number; body: unknown; headers?: Record<string, string> };

function issueRow(overrides: Record<string, unknown>) {
  return {
    id: "root-1",
    identifier: "FRO-1",
    title: "Root task",
    status: "in_progress",
    parentId: null,
    createdByUserId: ME,
    originKind: "chat_channel",
    updatedAt: "2026-12-14T10:00:00.000Z",
    lastActivityAt: "2026-12-14T10:00:00.000Z",
    blockerAttention: { state: "none", reason: null, terminalBlocker: null },
    reviewAttention: { state: "none", reason: null },
    activeRecoveryAction: null,
    interruption: null,
    ...overrides,
  };
}

function attentionItem(id: string, fingerprint: string) {
  return {
    id,
    sourceKind: "issue_thread_interaction",
    whyNow: "Questions need answers",
    severity: "medium",
    inlineResolvable: true,
    decisionVerbs: [{ id: "respond", label: "Respond" }],
    createdAt: "2026-12-14T09:00:00.000Z",
    activityAt: "2026-12-14T09:00:00.000Z",
    changeFingerprint: fingerprint,
    obligationLeadId: null,
    originAgentName: "SKynet",
    subject: { kind: "interaction", id: `interaction-${id}`, title: "Pick a design", href: `/FRO/issues/FRO-2#interaction-${id}`, metadata: { kind: "ask_user_questions", issueId: "child-1" } },
    relatedIssue: { id: "child-1", identifier: "FRO-2", title: "Child", status: "in_review", href: "/FRO/issues/FRO-2" },
    detail: { firstQuestionText: "A, B or C?" },
    audience: { reason: "addressee" },
  };
}

function routineItem(overrides: Record<string, unknown>) {
  return {
    id: "routine-1",
    title: "Nightly triage",
    status: "active",
    assigneeAgentId: "agent-forge",
    createdByUserId: ME,
    responsibleUserId: null,
    lastTriggeredAt: "2026-12-14T09:00:00.000Z",
    triggers: [{ id: "trigger-1", kind: "schedule", label: null, enabled: true, cronExpression: "0 9 * * *", timezone: "UTC", nextRunAt: "2026-12-15T09:00:00.000Z", lastFiredAt: null, lastResult: null }],
    lastRun: { id: "run-1", status: "completed", triggeredAt: "2026-12-14T09:00:00.000Z", completedAt: "2026-12-14T09:10:00.000Z", failureReason: null, linkedIssue: { id: "issue-7", identifier: "FRO-7", title: "Triage", status: "done" } },
    activeIssue: null,
    ...overrides,
  };
}

type Row = ReturnType<typeof issueRow>;

class FakePaperclip {
  inboxItems: unknown[] = [];
  agents: unknown = [{ id: "agent-forge", name: "Forge", role: "engineer" }];
  routines: unknown = [routineItem({})];
  chatRoots: Row[] = [issueRow({}), issueRow({ id: "root-other", identifier: "FRO-9", createdByUserId: "someone-else" })];
  descendants: Row[] = [issueRow({ id: "child-1", identifier: "FRO-2", parentId: "root-1", reviewAttention: { state: "stalled", reason: "Nobody owns the review" } })];
  /** Issues Paperclip has that are not open descendants of a root, such as closed parents. */
  others: Row[] = [];
  failWith: number | null = null;
  failTaskLookups = false;
  methods: string[] = [];

  allRows(): Row[] {
    return [...this.chatRoots, ...this.descendants, ...this.others];
  }

  descendantsOf(rootId: string): Row[] {
    const byParent = new Map<string, Row[]>();
    for (const row of this.descendants) byParent.set(row.parentId as string, [...(byParent.get(row.parentId as string) ?? []), row]);
    const found: Row[] = [];
    const visit = (id: string) => {
      for (const child of byParent.get(id) ?? []) {
        found.push(child);
        visit(child.id as string);
      }
    };
    visit(rootId);
    return found;
  }

  handle(url: URL): FakeResponse {
    if (this.failWith !== null) return { status: this.failWith, body: { error: "unavailable" } };
    const path = url.pathname.replace("/api", "");
    const query = url.searchParams;
    if (path === "/auth/get-session") return { body: { user: { id: ME } } };
    if (path === `/companies/${COMPANY}/agents`) return { body: this.agents };
    if (path === `/companies/${COMPANY}/routines`) return { body: this.routines };
    if (path === `/companies/${COMPANY}/attention`) return { body: { items: this.inboxItems, nextCursor: null } };
    if (path === `/companies/${COMPANY}/issues`) {
      const ids = query.get("ids")?.split(",");
      const descendantOf = query.get("descendantOf");
      const text = query.get("q");
      const rows =
        ids !== undefined
          ? this.allRows().filter((row) => ids.includes(row.id as string))
          : descendantOf !== null
            ? this.descendantsOf(descendantOf)
            : text !== null
              ? this.allRows().filter((row) => String(row.title).includes(text) || row.identifier === text)
              : query.get("originKind") === "chat_channel"
                ? this.chatRoots
                : [];
      return { body: rows, headers: { "x-paperclip-has-more": "false" } };
    }
    if (this.failTaskLookups && path.startsWith("/issues/FRO-")) return { status: 500, body: { error: "unavailable" } };
    const named = this.allRows().find((row) => path === `/issues/${row.identifier}`);
    if (named !== undefined) return { body: { id: named.id } };
    if (path.startsWith("/issues/FRO-")) return { status: 404, body: { error: "not found" } };
    if (path.startsWith("/issues/")) {
      return { body: { id: "root-1", externalChannelBinding: { provider: "slack", externalUrl: "https://app.slack.com/client/T/C/thread/1" } } };
    }
    return { status: 404, body: { error: "not found" } };
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    this.methods.push(init?.method ?? "GET");
    const response = this.handle(new URL(String(input)));
    return new Response(JSON.stringify(response.body), {
      status: response.status ?? 200,
      headers: { "content-type": "application/json", ...response.headers },
    });
  };
}

class FakeThreads {
  spawned: Array<{ prompt: string; projectId: string; title: string; providerId?: string; model?: string; reasoningLevel?: string }> = [];
  sent: Array<{ threadId: string; text: string }> = [];
  archived = new Set<string>();
  failSends = false;
  failLookups = false;

  api = {
    spawn: async (args: FakeThreads["spawned"][number]) => {
      this.spawned.push(args);
      await Promise.resolve();
      return { id: `thr_${this.spawned.length}` };
    },
    list: async ({ threadIds }: { threadIds?: string[] }) => {
      if (this.failLookups) throw new Error("bb is busy");
      return (threadIds ?? []).map((id) => ({ id, title: `Thread ${id}`, titleFallback: null, archivedAt: this.archived.has(id) ? 1 : null, deletedAt: null, updatedAt: 1 }));
    },
    send: async ({ threadId, input }: { threadId: string; input: Array<{ text: string }> }) => {
      if (this.failSends) throw new Error("send failed");
      this.sent.push({ threadId, text: input[0].text });
      return { delivery: "sent" };
    },
  };

  sentTo(threadId: string): string[] {
    return this.sent.filter((message) => message.threadId === threadId).map((message) => message.text);
  }
}

function fakeHost(threads: FakeThreads, notifications: Array<{ title: string; body: string }>) {
  return createFakePluginHost({
    pluginId: "paperclip",
    settings: { apiKey: "test-key" },
    sdk: {
      plugins: {
        callRpc: async ({ input }: { input: { title: string; body: string } }) => {
          notifications.push(input);
          return { ok: true, channels: ["desktop"] };
        },
      },
      threads: threads.api,
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
}

async function startPlugin(paperclip: FakePaperclip, threads = new FakeThreads()) {
  const notifications: Array<{ title: string; body: string }> = [];
  const { bb, harness } = fakeHost(threads, notifications);
  await plugin(bb);
  await harness.behavior.callRpc("refresh_now", null);
  const dashboard = async () => (await harness.behavior.callRpc("dashboard_get", null)) as Dashboard;
  const refresh = () => harness.behavior.callRpc("refresh_now", null);
  const rpc = <T>(method: string, input: unknown) => harness.behavior.callRpc(method, input) as Promise<T>;
  return { harness, notifications, dashboard, threads, spawned: threads.spawned, sent: threads.sent, refresh, rpc };
}

type ThreadResult = { threadId: string; created: boolean };

describe("paperclip plugin", () => {
  let paperclip: FakePaperclip;

  beforeEach(() => {
    paperclip = new FakePaperclip();
    vi.stubGlobal("fetch", paperclip.fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("finds Slack roots you created with their subtasks and marks stalled reviews as stuck", async () => {
    const { dashboard, harness } = await startPlugin(paperclip);
    const tasks = (await dashboard()).tasks!;
    expect(tasks.roots.map((tracked) => tracked.root.identifier)).toEqual(["FRO-1"]);
    expect(tasks.roots[0].slackUrl).toBe("https://app.slack.com/client/T/C/thread/1");
    expect(tasks.roots[0].descendants[0].stuck?.kind).toBe("review_stalled");
    await harness.lifecycle.dispose();
  });

  it("keeps each task's assignee with the agent names, and the last names when the agent list fails", async () => {
    paperclip.descendants = [issueRow({ id: "child-1", identifier: "FRO-2", parentId: "root-1", assigneeAgentId: "agent-forge" })];
    const { dashboard, refresh, harness } = await startPlugin(paperclip);
    const tasks = (await dashboard()).tasks!;
    expect(tasks.roots[0].descendants[0]).toMatchObject({ assigneeAgentId: "agent-forge", assigneeUserId: null });
    expect(tasks.agentNames).toEqual({ "agent-forge": "Forge" });

    paperclip.agents = { error: "unexpected" };
    await refresh();
    expect((await dashboard()).tasks!.agentNames).toEqual({ "agent-forge": "Forge" });
    await harness.lifecycle.dispose();
  });

  it("lists the routines you created or are responsible for, without archived ones", async () => {
    paperclip.routines = [
      routineItem({}),
      routineItem({ id: "routine-owned", title: "Weekly report", createdByUserId: "someone-else", responsibleUserId: ME, lastRun: null }),
      routineItem({ id: "routine-archived", status: "archived" }),
      routineItem({ id: "routine-other", createdByUserId: "someone-else" }),
    ];
    const { dashboard, harness } = await startPlugin(paperclip);
    const routines = (await dashboard()).routines!.routines;
    expect(routines.map((routine) => routine.id)).toEqual(["routine-1", "routine-owned"]);
    expect(routines[0]).toMatchObject({
      assigneeAgentId: "agent-forge",
      triggers: [{ kind: "schedule", cronExpression: "0 9 * * *", timezone: "UTC", nextRunAt: "2026-12-15T09:00:00.000Z" }],
      lastRun: { status: "completed", issue: { identifier: "FRO-7" } },
    });
    expect(routines[1].lastRun).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("notifies once for each new failed run of a routine, but not on the first sync", async () => {
    const failedRun = (id: string) => ({ id, status: "failed", triggeredAt: "2026-12-14T09:00:00.000Z", completedAt: null, failureReason: "Agent crashed", linkedIssue: null });
    paperclip.routines = [routineItem({ lastRun: failedRun("run-1") })];
    const { notifications, refresh, harness } = await startPlugin(paperclip);
    expect(notifications).toEqual([]);

    paperclip.routines = [routineItem({ lastRun: failedRun("run-2") })];
    await refresh();
    await refresh();
    expect(notifications).toEqual([{ title: "Routine failed: Nightly triage", body: "Agent crashed" }]);
    await harness.lifecycle.dispose();
  });

  it("keeps tasks and the last routines when the routine list fails", async () => {
    const { dashboard, refresh, harness } = await startPlugin(paperclip);
    paperclip.routines = { error: "unexpected" };
    await refresh();
    const current = await dashboard();
    expect(current.tasks!.roots).toHaveLength(1);
    expect(current.routines!.routines.map((routine) => routine.id)).toEqual(["routine-1"]);
    expect(current.statuses.find((status) => status.source === "routines")?.lastError).toBeTruthy();
    await harness.lifecycle.dispose();
  });

  it("shows a blocked chain once, on the task that needs attention, and leaves question waits to the inbox", async () => {
    const needsAttention = (id: string, terminalId: string) => ({ state: "needs_attention", reason: "attention_required", terminalBlockerIssueId: terminalId, terminalBlocker: null });
    paperclip.descendants = [
      issueRow({ id: "cause", identifier: "FRO-10", parentId: "root-1", blockerAttention: needsAttention("cause", "cause") }),
      issueRow({ id: "waiting", identifier: "FRO-11", parentId: "root-1", blockerAttention: needsAttention("waiting", "cause") }),
      issueRow({ id: "asked", identifier: "FRO-12", parentId: "root-1", interruption: { userAction: "question" } }),
    ];
    const { dashboard, harness } = await startPlugin(paperclip);
    const tasks = (await dashboard()).tasks!.roots[0].descendants;
    const stuck = tasks.filter((task) => task.stuck !== null).map((task) => [task.identifier, task.blocksCount]);
    expect(stuck).toEqual([["FRO-10", 1]]);
    await harness.lifecycle.dispose();
  });

  it("stays silent on the first scan, then notifies new and returning items once", async () => {
    paperclip.inboxItems = [attentionItem("a", "fp-a")];
    const { harness, notifications } = await startPlugin(paperclip);
    expect(notifications).toHaveLength(0);

    paperclip.inboxItems = [attentionItem("a", "fp-a"), attentionItem("b", "fp-b")];
    await harness.behavior.runSchedule("inbox");
    expect(notifications.map((notification) => notification.body)).toEqual(["A, B or C?"]);

    await harness.behavior.runSchedule("inbox");
    expect(notifications).toHaveLength(1);

    paperclip.inboxItems = [attentionItem("a", "fp-a")];
    await harness.behavior.runSchedule("inbox");
    paperclip.inboxItems = [attentionItem("a", "fp-a"), attentionItem("b", "fp-b")];
    await harness.behavior.runSchedule("inbox");
    expect(notifications).toHaveLength(2);
    await harness.lifecycle.dispose();
  });

  it("keeps the last good snapshot during an outage and does not re-notify after recovery", async () => {
    paperclip.inboxItems = [attentionItem("a", "fp-a")];
    const { harness, notifications, dashboard } = await startPlugin(paperclip);

    paperclip.failWith = 503;
    await harness.behavior.callRpc("refresh_now", null);
    const duringOutage = await dashboard();
    expect(duringOutage.inbox?.entries.map((entry) => entry.id)).toEqual(["a"]);
    expect(duringOutage.statuses.find((status) => status.source === "inbox")?.lastError).toContain("503");

    paperclip.failWith = null;
    await harness.behavior.callRpc("refresh_now", null);
    expect(notifications).toHaveLength(0);
    expect((await dashboard()).statuses.find((status) => status.source === "inbox")?.lastError).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("rejects a full issue page that has no pagination headers instead of saving a partial list", async () => {
    const { harness, dashboard } = await startPlugin(paperclip);
    paperclip.chatRoots = Array.from({ length: 1000 }, (_, index) => issueRow({ id: `root-${index}`, identifier: `FRO-${index}` }));
    const originalHandle = paperclip.handle.bind(paperclip);
    paperclip.handle = (url) => ({ ...originalHandle(url), headers: {} });
    await harness.behavior.callRpc("refresh_now", null);
    const tasks = await dashboard();
    expect(tasks.tasks?.roots.map((tracked) => tracked.root.identifier)).toEqual(["FRO-1"]);
    expect(tasks.statuses.find((status) => status.source === "tasks")?.lastError).toContain("pagination");
    await harness.lifecycle.dispose();
  });

  it("opens one briefed thread for a task, reuses it, and posts new questions on its subtasks there", async () => {
    paperclip.inboxItems = [attentionItem("a", "fp-a")];
    const { harness, spawned, threads, dashboard, refresh, rpc } = await startPlugin(paperclip);

    const first = await rpc<ThreadResult>("discuss", { issueId: "root-1" });
    expect(first).toEqual({ threadId: "thr_1", created: true });
    expect(spawned[0].projectId).toBe("proj_personal");
    expect(spawned[0].prompt).toContain("FRO-2");
    expect(spawned[0].prompt).toContain("wait for my explicit OK");
    expect((await dashboard()).routes["child-1"]).toMatchObject({ threadId: "thr_1", inherited: true, anchorIdentifier: "FRO-1" });

    expect(await rpc<ThreadResult>("discuss", { issueId: "child-1" })).toEqual({ threadId: "thr_1", created: false });

    paperclip.inboxItems = [attentionItem("a", "fp-a"), attentionItem("b", "fp-b")];
    await refresh();
    expect(spawned).toHaveLength(1);
    expect(threads.sentTo("thr_1")).toHaveLength(1);
    expect(threads.sentTo("thr_1")[0]).toContain("A, B or C?");
    await harness.lifecycle.dispose();
  });

  it("Discuss all sends every waiting question of a task tree to its thread in one message", async () => {
    paperclip.inboxItems = [attentionItem("a", "fp-a"), { ...attentionItem("b", "fp-b"), detail: { firstQuestionText: "Ship it today?" } }];
    const { harness, threads, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "root-1" });
    await rpc("discuss", { issueId: "root-1", inboxIds: ["a", "b"] });
    const [message] = threads.sentTo("thr_1");
    expect(message).toContain("A, B or C?");
    expect(message).toContain("Ship it today?");
    await harness.lifecycle.dispose();
  });

  it("Discuss on one subtask's question opens a single thread for the whole request, starting with that question", async () => {
    paperclip.inboxItems = [attentionItem("a", "fp-a")];
    const { harness, dashboard, threads, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "child-1", inboxIds: ["a"] });
    expect((await dashboard()).assignments).toEqual([{ issueId: "root-1", threadId: "thr_1", includeSubtasks: true }]);
    const { prompt, title } = threads.spawned[0];
    expect(title).toContain("FRO-1");
    expect(prompt).toContain("status per Jira ticket");
    expect(prompt.split("Start with this:")[1]).toContain("A, B or C?");

    const separate = await rpc<ThreadResult>("move_tasks", { issueIds: ["child-1"], includeSubtasks: true, inboxIds: ["a"] });
    expect(separate).toEqual({ threadId: "thr_2", created: true });
    expect(await rpc<ThreadResult>("discuss", { issueId: "child-1", inboxIds: ["a"] })).toEqual({ threadId: "thr_2", created: false });
    expect(await rpc<ThreadResult>("discuss", { issueId: "root-1" })).toEqual({ threadId: "thr_1", created: false });
    await harness.lifecycle.dispose();
  });

  it("Discuss never replaces the thread of a request that was set to follow only its top task", async () => {
    const { harness, dashboard, rpc } = await startPlugin(paperclip);
    await rpc("move_tasks", { issueIds: ["root-1"], includeSubtasks: false });
    await rpc("discuss", { issueId: "child-1" });
    expect((await dashboard()).assignments).toEqual([
      { issueId: "root-1", threadId: "thr_1", includeSubtasks: false },
      { issueId: "child-1", threadId: "thr_2", includeSubtasks: true },
    ]);
    await harness.lifecycle.dispose();
  });

  describe("a watchdog question about a task of your request", () => {
    const watchdogItem = (id: string, text: string) => ({
      ...attentionItem(id, `fp-${id}`),
      relatedIssue: { id: "watchdog", identifier: "FRO-70", title: "Stuck task watchdog", status: "in_review", href: "/FRO/issues/FRO-70" },
      detail: { firstQuestionText: text },
    });

    beforeEach(() => {
      paperclip.others = [
        issueRow({ id: "watchdog", identifier: "FRO-70", createdByUserId: "agent" }),
        issueRow({ id: "finished", identifier: "FRO-8", parentId: "child-1", status: "done" }),
      ];
    });

    it("shows in that request, reaches its thread, and says when the task is finished", async () => {
      const { harness, dashboard, threads, refresh, rpc } = await startPlugin(paperclip);
      await rpc("discuss", { issueId: "root-1" });
      paperclip.inboxItems = [watchdogItem("w", "Can you send FRO-8 back to Forge? FR-123 waits.")];
      await refresh();
      expect((await dashboard()).inbox?.entries[0]).toMatchObject({ rootId: "root-1", threadId: "thr_1", about: { identifier: "FRO-8", status: "done" } });
      expect(threads.sentTo("thr_1")).toHaveLength(1);
      expect(threads.sentTo("thr_1")[0]).toContain("about FRO-8, which is already finished");
      await harness.lifecycle.dispose();
    });

    it("opens the request's thread on Discuss", async () => {
      paperclip.inboxItems = [watchdogItem("w", "Please use Send back on the [fix](/FRO/issues/FRO-8).")];
      const { harness, dashboard, refresh, rpc } = await startPlugin(paperclip);
      await refresh();
      await rpc("discuss", { issueId: "watchdog", inboxIds: ["w"] });
      expect((await dashboard()).assignments).toEqual([{ issueId: "root-1", threadId: "thr_1", includeSubtasks: true }]);
      await harness.lifecycle.dispose();
    });

    it("stays outside requests when it names no task that exists", async () => {
      paperclip.inboxItems = [watchdogItem("w", "Should Forge retry FRO-999?")];
      const { harness, dashboard } = await startPlugin(paperclip);
      const entry = (await dashboard()).inbox?.entries[0];
      expect(entry?.rootId).toBeNull();
      expect(entry?.about).toBeUndefined();
      await harness.lifecycle.dispose();
    });

    it("keeps the inbox fresh and the known links when looking a task up fails", async () => {
      paperclip.inboxItems = [watchdogItem("w", "Can you send FRO-8 back to Forge?")];
      const { harness, dashboard, refresh } = await startPlugin(paperclip);
      paperclip.failTaskLookups = true;
      paperclip.inboxItems = [watchdogItem("w", "Can you send FRO-8 back to Forge?"), watchdogItem("new", "Should Forge retry FRO-9?")];
      await refresh();
      const entries = (await dashboard()).inbox?.entries ?? [];
      expect(entries.map((entry) => [entry.id, entry.rootId])).toEqual([
        ["w", "root-1"],
        ["new", null],
      ]);
      await harness.lifecycle.dispose();
    });
  });

  it("starts a thread for picked questions with exactly those questions first", async () => {
    paperclip.inboxItems = [attentionItem("a", "fp-a"), { ...attentionItem("b", "fp-b"), detail: { firstQuestionText: "Ship it today?" } }];
    const { harness, threads, rpc } = await startPlugin(paperclip);
    await rpc("move_tasks", { issueIds: ["child-1"], includeSubtasks: true, inboxIds: ["b"] });
    const focus = threads.spawned[0].prompt.split("Start with this:")[1];
    expect(focus).toContain("Ship it today?");
    expect(focus).not.toContain("A, B or C?");
    await harness.lifecycle.dispose();
  });

  it("names the thread after the name you gave the request, and an empty name restores the automatic one", async () => {
    const { harness, dashboard, threads, rpc } = await startPlugin(paperclip);
    await rpc("rename_request", { issueId: "root-1", name: "Login fixes" });
    expect((await dashboard()).names).toEqual({ "root-1": "Login fixes" });
    await rpc("discuss", { issueId: "root-1" });
    expect(threads.spawned[0].title).toBe("Paperclip FRO-1: Login fixes");

    await rpc("rename_request", { issueId: "root-1", name: " " });
    expect((await dashboard()).names).toEqual({});
    await harness.lifecycle.dispose();
  });

  it("starts threads with the project's default agent unless the settings choose one", async () => {
    const { harness, threads, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "root-1" });
    expect(threads.spawned[0]).not.toHaveProperty("providerId", expect.anything());

    await harness.behavior.setSettings({ threadAgent: "codex", threadModel: "gpt-6.3-astra", threadReasoning: "high" });
    await rpc("move_tasks", { issueIds: ["child-1"], includeSubtasks: true, newTitle: "On Codex" });
    expect(threads.spawned[1]).toMatchObject({ providerId: "codex", model: "gpt-6.3-astra", reasoningLevel: "high" });
    await harness.lifecycle.dispose();
  });

  it("splitting a subtask out moves its questions to the new thread only, and follow parent moves them back", async () => {
    const { harness, threads, refresh, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "root-1" });
    const split = await rpc<ThreadResult>("move_tasks", { issueIds: ["child-1"], includeSubtasks: true, newTitle: "Jira B" });
    expect(split).toEqual({ threadId: "thr_2", created: true });
    expect(threads.spawned[1].title).toBe("Jira B");

    paperclip.inboxItems = [attentionItem("b", "fp-b")];
    await refresh();
    expect(threads.sentTo("thr_2")).toHaveLength(1);
    expect(threads.sentTo("thr_1")).toHaveLength(0);

    await rpc("release_tasks", { issueIds: ["child-1"], mode: "follow_parent" });
    paperclip.inboxItems = [attentionItem("b", "fp-b"), attentionItem("c", "fp-c")];
    await refresh();
    expect(threads.sentTo("thr_1")).toHaveLength(1);
    expect(threads.sentTo("thr_2")).toHaveLength(1);
    await harness.lifecycle.dispose();
  });

  it("routes a grandchild to the thread of its nearest assigned parent, and stop updates silences a subtree", async () => {
    paperclip.descendants = [
      issueRow({ id: "child-1", identifier: "FRO-2", parentId: "root-1" }),
      issueRow({ id: "grandchild", identifier: "FRO-3", parentId: "child-1" }),
    ];
    const grandchildItem = (id: string) => ({ ...attentionItem(id, `fp-${id}`), relatedIssue: { id: "grandchild", identifier: "FRO-3", title: "Grandchild" } });
    const { harness, threads, refresh, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "root-1" });
    await rpc("move_tasks", { issueIds: ["child-1"], includeSubtasks: true, newTitle: "Middle" });

    paperclip.inboxItems = [grandchildItem("g1")];
    await refresh();
    expect(threads.sentTo("thr_2")).toHaveLength(1);
    expect(threads.sentTo("thr_1")).toHaveLength(0);

    await rpc("release_tasks", { issueIds: ["child-1"], mode: "stop_updates" });
    paperclip.inboxItems = [grandchildItem("g1"), grandchildItem("g2")];
    await refresh();
    expect(threads.sent).toHaveLength(1);
    await harness.lifecycle.dispose();
  });

  it("select all saves only the top task, so the whole tree moves together later", async () => {
    paperclip.descendants = [
      issueRow({ id: "child-1", identifier: "FRO-2", parentId: "root-1" }),
      issueRow({ id: "grandchild", identifier: "FRO-3", parentId: "child-1" }),
    ];
    const { harness, dashboard, rpc } = await startPlugin(paperclip);
    await rpc("move_tasks", { issueIds: ["child-1"], includeSubtasks: true, newTitle: "Split" });
    await rpc("move_tasks", { issueIds: ["root-1", "child-1", "grandchild"], includeSubtasks: true, newTitle: "Whole tree" });
    expect((await dashboard()).assignments).toEqual([{ issueId: "root-1", threadId: "thr_2", includeSubtasks: true }]);

    await rpc("move_tasks", { issueIds: ["root-1"], includeSubtasks: true, newTitle: "Moved again" });
    expect((await dashboard()).routes["grandchild"]).toMatchObject({ threadId: "thr_3", inherited: true });
    await harness.lifecycle.dispose();
  });

  it("routes a question on a subtask the task list has not seen yet by reading its parent from Paperclip", async () => {
    const { harness, threads, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "root-1" });
    paperclip.others = [issueRow({ id: "brand-new", identifier: "FRO-50", parentId: "root-1" })];
    paperclip.inboxItems = [{ ...attentionItem("n", "fp-n"), relatedIssue: { id: "brand-new", identifier: "FRO-50", title: "New subtask" } }];
    await harness.behavior.runSchedule("inbox");
    expect(threads.sentTo("thr_1")).toHaveLength(1);
    expect(threads.sentTo("thr_1")[0]).toContain("FRO-50");
    await harness.lifecycle.dispose();
  });

  it("keeps a failed post pending and sends it once when bb accepts it", async () => {
    const { harness, threads, refresh, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "root-1" });
    threads.failSends = true;
    paperclip.inboxItems = [attentionItem("b", "fp-b")];
    await refresh();
    expect(threads.sent).toHaveLength(0);

    threads.failSends = false;
    await refresh();
    await refresh();
    expect(threads.sentTo("thr_1")).toHaveLength(1);
    await harness.lifecycle.dispose();
  });

  it("starts one thread when Discuss is clicked twice at once, and none when bb cannot read threads", async () => {
    const { harness, threads, rpc } = await startPlugin(paperclip);
    const [first, second] = await Promise.all([rpc<ThreadResult>("discuss", { issueId: "root-1" }), rpc<ThreadResult>("discuss", { issueId: "child-1" })]);
    expect(threads.spawned).toHaveLength(1);
    expect(second.threadId).toBe(first.threadId);

    threads.failLookups = true;
    await expect(rpc("discuss", { issueId: "root-1" })).rejects.toThrow("bb is busy");
    expect(threads.spawned).toHaveLength(1);
    await harness.lifecycle.dispose();
  });

  it("replaces an archived thread on Discuss and refuses to move tasks into one", async () => {
    const { harness, threads, rpc } = await startPlugin(paperclip);
    await rpc("discuss", { issueId: "root-1" });
    threads.archived.add("thr_1");
    expect(await rpc<ThreadResult>("discuss", { issueId: "child-1" })).toEqual({ threadId: "thr_2", created: true });
    await expect(rpc("move_tasks", { issueIds: ["child-1"], includeSubtasks: true, threadId: "thr_1" })).rejects.toThrow("archived");
    await harness.lifecycle.dispose();
  });

  it("lets a thread's agent add a task to its own thread and list what it follows", async () => {
    const { harness, threads } = await startPlugin(paperclip);
    const found = await harness.behavior.callAgentTool("paperclip_find_tasks", { query: "FRO-2" });
    expect(String(found)).toContain("FRO-2 (child-1)");

    const listed = await harness.behavior.callAgentTool(
      "paperclip_follow_tasks",
      { issueIds: ["child-1"], destination: "this_thread" },
      { threadId: "thr_agent", projectId: "proj_personal" },
    );
    expect(String(listed)).toContain("FRO-2");
    expect(threads.sent).toHaveLength(0);
    expect(String(await harness.behavior.callAgentTool("paperclip_thread_tasks", {}, { threadId: "thr_agent" }))).toContain("follows 1 open tasks");
    await harness.lifecycle.dispose();
  });

  it("carries the old per-tree thread link over as an assignment with subtasks", async () => {
    const threads = new FakeThreads();
    const { bb, harness } = fakeHost(threads, []);
    const database = bb.storage.database();
    bb.storage.migrate(database, [
      `CREATE TABLE IF NOT EXISTS snapshots (source TEXT PRIMARY KEY, payload TEXT NOT NULL, saved_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS source_status (source TEXT PRIMARY KEY, last_attempt_at TEXT, last_success_at TEXT, last_error TEXT, last_error_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS notified (key TEXT PRIMARY KEY, scope TEXT NOT NULL, fingerprint TEXT NOT NULL, active INTEGER NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS slack_links (issue_id TEXT PRIMARY KEY, url TEXT)`,
      `CREATE TABLE IF NOT EXISTS thread_links (link_key TEXT PRIMARY KEY, thread_id TEXT NOT NULL, linked_at TEXT NOT NULL)`,
    ]);
    database.prepare(`INSERT INTO thread_links (link_key, thread_id, linked_at) VALUES ('root-1', 'thr_old', '2026-12-14T10:00:00.000Z')`).run();
    await plugin(bb);
    await harness.behavior.callRpc("refresh_now", null);
    const dashboard = (await harness.behavior.callRpc("dashboard_get", null)) as Dashboard;
    expect(dashboard.assignments).toEqual([{ issueId: "root-1", threadId: "thr_old", includeSubtasks: true }]);
    expect(dashboard.routes["child-1"]).toMatchObject({ threadId: "thr_old", inherited: true });
    await harness.lifecycle.dispose();
  });

  it("only ever sends GET requests to Paperclip", async () => {
    paperclip.inboxItems = [attentionItem("a", "fp-a")];
    const { harness } = await startPlugin(paperclip);
    await harness.behavior.runSchedule("tasks");
    await harness.behavior.runSchedule("discover-roots");
    expect(new Set(paperclip.methods)).toEqual(new Set(["GET"]));
    await harness.lifecycle.dispose();
  });
});
