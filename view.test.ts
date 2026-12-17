import { describe, expect, it } from "vitest";
import type { Dashboard, InboxView } from "./server";
import type { TaskView } from "./src/sync";
import { buildPageView, entryText, groupTasks, mayBeOutdated, tidyRequestTitle } from "./src/view";

function task(overrides: Partial<TaskView>): TaskView {
  return {
    id: "root",
    identifier: "FRO-1",
    title: "Fleet health",
    status: "blocked",
    parentId: null,
    assigneeAgentId: null,
    assigneeUserId: null,
    lastActivityAt: "2026-12-14T10:00:00.000Z",
    stuck: null,
    covered: false,
    blockedById: null,
    waitingOnId: null,
    blocksCount: 0,
    ...overrides,
  };
}

function entry(id: string, overrides: Partial<InboxView>): InboxView {
  return {
    id,
    sourceKind: "issue_thread_interaction",
    cardKind: "ask_user_questions",
    title: "Questions need answers",
    excerpt: "Should Forge fix it?",
    whyNow: null,
    severity: null,
    verbs: [],
    inlineResolvable: true,
    href: "/FRO/issues/FRO-2#interaction-1",
    issueId: `issue-${id}`,
    issueIdentifier: "FRO-2",
    issueTitle: null,
    audienceReason: null,
    requester: "SKynet",
    createdAt: "2026-12-14T10:00:00.000Z",
    activityAt: "2026-12-14T10:00:00.000Z",
    fingerprint: id,
    groupKey: id,
    rootId: null,
    rootIdentifier: null,
    rootTitle: null,
    threadId: null,
    ...overrides,
  };
}

function dashboard(entries: InboxView[], trees: TaskView[][], names: Record<string, string> = {}, agentNames: Record<string, string> = {}): Dashboard {
  return {
    configured: true,
    baseUrl: "https://paperclip.test",
    inbox: { savedAt: "", entries },
    tasks: { savedAt: "", roots: trees.map(([root, ...descendants]) => ({ root, descendants, slackUrl: null })), agentNames },
    routines: null,
    statuses: [],
    routes: {},
    assignments: [],
    threads: {},
    names,
  };
}

describe("request names", () => {
  it.each([
    ["can you plz start working on fixing the critical issues, when ready send the pr here", "Fixing the critical issues"],
    ["plz start work on it example.atlassian.net/jira/browse/FR-123", "FR-123"],
    ["start working on this [Web] settings-page: dark mode resets on reload lets fix it", "[Web] settings-page: dark mode resets on reload"],
    ["plz fix this [Web] settings-page: broken avatar create pr for it", "[Web] settings-page: broken avatar"],
    ["lets do it! Reports page: GET /api/reports returns 500", "Reports page: GET /api/reports returns 500"],
    ["FR-124 · Prepare and test a fix", "FR-124 · Prepare and test a fix"],
    ["plz fix this login bug", "Fix this login bug"],
    ["review", "Review"],
    ["plz", "Plz"],
  ])("shortens %j", (rawTitle, expected) => {
    expect(tidyRequestTitle(rawTitle)).toBe(expected);
  });
});

describe("question text", () => {
  it("shows the question itself as the title and the rest as details, without markdown or a greeting", () => {
    const excerpt = "Dana, should Forge fix the [export fix](/FRO/issues/FRO-9) in web-app#12? The PR waits. [Review evidence](/FRO/issues/FRO-8#doc)";
    expect(entryText(entry("a", { excerpt }))).toEqual({ title: "Should Forge fix the export fix in web-app#12?", details: "The PR waits." });
  });

  it("keeps the card title of reviews and confirmations", () => {
    expect(entryText(entry("a", { cardKind: "request_confirmation", title: "Plan approval", excerpt: "Plan text" }))).toEqual({ title: "Plan approval", details: "Plan text" });
  });
});

describe("page view", () => {
  it("merges repeated access requests and questions about the same linked task, keeping every original", () => {
    const access = { cardKind: "connection_intent", title: "Grant GitHub access to Helper?", excerpt: null };
    const aboutFix = "Please use Send back on the [export fix](/FRO/issues/FRO-9).";
    const evidence = "Should Forge fix it? [Evidence](/FRO/issues/FRO-9#document)";
    const { items } = buildPageView(
      dashboard([entry("a1", access), entry("a2", access), entry("q1", { excerpt: aboutFix }), entry("q2", { excerpt: aboutFix }), entry("q3", { excerpt: evidence }), entry("q4", { excerpt: evidence })], []),
    );
    expect(items.map((item) => [item.kind, item.entries.map((merged) => merged.id)])).toEqual([
      ["access", ["a1", "a2"]],
      ["question", ["q1", "q2"]],
      ["question", ["q3"]],
      ["question", ["q4"]],
    ]);
  });

  it("marks a row as outdated only when every question in it is about a finished task", () => {
    const about = (status: string) => ({ issueId: "x", identifier: "FRO-9", status, chain: ["x"] });
    const { items } = buildPageView(dashboard([entry("q1", { about: about("done") }), entry("q2", { about: { ...about("in_review"), identifier: "FRO-10" } })], []));
    expect(items.map(mayBeOutdated)).toEqual([true, false]);
  });

  it("shows a stuck task once when the inbox also reports it as a blocker", () => {
    const stuck = task({ id: "child", identifier: "FRO-2", parentId: "root", stuck: { kind: "blocker_needs_attention", text: "Blocked and needs attention" } });
    const blocker = entry("b", { sourceKind: "blocker_attention", cardKind: null, issueId: "child", rootId: "root" });
    const { items } = buildPageView(dashboard([blocker], [[task({}), stuck]]));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "stuck", identifier: "FRO-2", details: "Blocked and needs attention", entries: [{ id: "b" }] });
  });

  it("puts each request in the column of whoever has to move next, yours first", () => {
    const stuckReason = { kind: "blocker_needs_attention", text: "Blocked" };
    const { requests } = buildPageView(
      dashboard(
        [entry("q", { rootId: "asked" })],
        [
          [task({ id: "waiting", status: "backlog" })],
          [task({ id: "moving", status: "in_progress" })],
          [task({ id: "jammed", stuck: stuckReason })],
          [task({ id: "asked", stuck: stuckReason })],
        ],
      ),
    );
    expect(requests.map((request) => [request.id, request.column])).toEqual([
      ["asked", "yours"],
      ["jammed", "stuck"],
      ["moving", "agents"],
      ["waiting", "idle"],
    ]);
    expect(requests[0].items.map((item) => item.kind)).toEqual(["question", "stuck"]);
  });

  it("uses the name you gave a request", () => {
    const { requests } = buildPageView(dashboard([], [[task({})]], { root: "My fleet" }));
    expect(requests[0]).toMatchObject({ title: "My fleet", originalTitle: "Fleet health" });
  });
});

describe("tasks by agent", () => {
  const stuckReason = { kind: "blocker_needs_attention", text: "Blocked" };
  const trees = [
    [
      task({ id: "root", status: "in_progress", assigneeAgentId: "forge" }),
      task({ id: "a", parentId: "root", status: "in_review", assigneeAgentId: "forge" }),
      task({ id: "b", parentId: "root", status: "todo", assigneeAgentId: "skynet" }),
      task({ id: "c", parentId: "root", status: "blocked", assigneeAgentId: "gone", stuck: stuckReason }),
      task({ id: "d", parentId: "root", status: "backlog", assigneeUserId: "user-me" }),
      task({ id: "e", parentId: "root", status: "todo" }),
    ],
  ];
  const { tasks } = buildPageView(dashboard([], trees, {}, { forge: "Forge", skynet: "SKynet" }));

  it("groups tasks by agent with each agent's status counts, people and unassigned last", () => {
    const groups = groupTasks(tasks, "agent");
    expect(groups.map((group) => [group.label, group.entries.length, group.stuck])).toEqual([
      ["Forge", 2, 0],
      ["SKynet", 1, 0],
      ["Unknown agent", 1, 1],
      ["Assigned to a person", 1, 0],
      ["Unassigned", 1, 0],
    ]);
    expect(groups[0].mix).toEqual({ working: 1, review: 1, blocked: 0, idle: 0 });
  });

  it("groups tasks by status with stuck tasks first", () => {
    expect(groupTasks(tasks, "status").map((group) => [group.label, group.entries.map((entry) => entry.task.id)])).toEqual([
      ["Stuck", ["c"]],
      ["In progress", ["root"]],
      ["In review", ["a"]],
      ["Not started", ["b", "d", "e"]],
    ]);
  });
});
