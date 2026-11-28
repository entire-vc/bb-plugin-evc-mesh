// @vitest-environment jsdom
// Frontend harness tests: every slot, the inbox badge, inbox answers (allowed
// and blocked), Fleet Bridge (Send to Fleet, watches, Fleet Pulse) and the
// empty / loading / error states. Mock only the RPC boundary.
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot, type CapturedPluginApp, type RenderedSlot } from "@get-bb/plugin-sdk/testing/app";
import type { ExperimentalBadge, PluginMessageActionContext } from "@get-bb/plugin-sdk/app";
import type { FleetPulse, StatusOutput, TaskDetail, TaskSummary } from "../src/contracts";

const PROJECT = "22222222-2222-4222-8222-222222222222";
const PROJECT_B = "55555555-5555-4555-8555-555555555555";
const GATED = "aaaaaaaa-0000-4000-8000-000000000001";
const GATED_B = "abababab-0000-4000-8000-00000000000b";
const WORKING = "bbbbbbbb-0000-4000-8000-000000000002";
const WAITING = "cccccccc-0000-4000-8000-000000000003";
const DOC = "dddddddd-0000-4000-8000-000000000004";
const AGENT = "66666666-6666-4666-8666-666666666666";
const THREAD = "thread-1";
const BB_PROJECT = "bb-project-1";

function task(id: string, over: Partial<TaskSummary> = {}): TaskSummary {
  return {
    taskId: id,
    shortId: id.slice(0, 8),
    projectId: PROJECT,
    title: `Card ${id.slice(0, 4)}`,
    statusId: null,
    statusSlug: "in_progress",
    statusName: "In Progress",
    statusCategory: "in_progress",
    priority: "high",
    assigneeId: AGENT,
    assigneeType: "agent",
    assigneeName: "Alex",
    runtimeKind: null,
    humanGate: false,
    humanGateClass: null,
    humanGateArmedAt: null,
    gateReason: null,
    recommendedDefault: null,
    labels: [],
    updatedAt: "2026-11-25T10:00:00Z",
    url: `https://mesh.example.invalid/t/${id}`,
    ...over,
  };
}

const gated = task(GATED, { title: "Pick a launch date", humanGate: true, gateReason: "Ship on Monday or Thursday?", recommendedDefault: "Thursday" });
const gatedB = task(GATED_B, { projectId: PROJECT_B, title: "Approve copy", humanGate: true, gateReason: "Approve the landing copy?" });
const working = task(WORKING, { title: "Build the importer", runtimeKind: "working" });
const waiting = task(WAITING, { title: "Wait for review", runtimeKind: "waiting", assigneeName: "Sam", assigneeId: "77777777-7777-4777-8777-777777777777" });

function detail(t: TaskSummary, over: Partial<TaskDetail> = {}): TaskDetail {
  return {
    ...t,
    description: "## Goal\nImport **everything**.",
    comments: [{ id: "c1", authorName: "Kim", body: "Looks good so far", createdAt: "2026-11-25T09:00:00Z" }],
    dependencies: [
      { direction: "outgoing", taskId: WAITING, shortId: WAITING.slice(0, 8), title: "Upstream contract", condition: "artifact_published", met: false, url: "https://mesh.example.invalid/t/up" },
    ],
    vcsLinks: [
      { id: "v1", provider: "gitlab", linkType: "pr", externalId: "7", title: "feat: importer", status: "open", pipelineStatus: "success", url: "https://git.example.invalid/mr/7" },
    ],
    ...over,
  };
}

function status(over: Partial<StatusOutput> = {}): StatusOutput {
  return {
    configured: true,
    connected: true,
    meshBaseUrl: "https://mesh.example.invalid",
    configError: null,
    workspaceId: "11111111-1111-4111-8111-111111111111",
    workspaceName: "Acme",
    user: { id: "u1", name: "Pat" },
    tokenKind: "user_pat",
    scopes: ["human_gate:answer"],
    canAnswerHumanGate: true,
    canAnswerReason: null,
    fleetNotifyMode: "thread-note",
    pollIntervalSeconds: 60,
    lastSyncAt: 1,
    lastSyncError: null,
    inboxCount: 2,
    activeWatches: 1,
    ...over,
  };
}

function pulse(over: Partial<FleetPulse> = {}): FleetPulse {
  return {
    working: 1,
    waiting: 1,
    humanGate: 1,
    agents: [],
    topTasks: [working, waiting, gated],
    watches: [{ taskId: WORKING, originThreadId: "thread-origin", lastStatusSlug: "in_progress", lastRuntimeKind: "working", active: true }],
    ...over,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test RPC handlers take the parsed input
type Handlers = Record<string, (input: any) => unknown>;
function baseRpc(over: Handlers = {}): Handlers {
  return {
    status: () => status(),
    listInbox: () => ({ items: [gated, gatedB], canAnswerHumanGate: true }),
    listProjects: () => ({ projects: [{ id: PROJECT, name: "Mesh", slug: "mesh" }, { id: PROJECT_B, name: "Spark", slug: "spark" }] }),
    getProjectBinding: () => ({ binding: { bbProjectId: BB_PROJECT, meshProjectId: PROJECT, meshProjectName: "Mesh", defaultAssigneeId: null, updatedAt: 1 } }),
    getFleetPulse: () => pulse(),
    getThreadBinding: () => ({ binding: null }),
    ...over,
  };
}

let app: CapturedPluginApp;
async function loadApp() {
  app ??= await loadPluginApp(() => import("../src/app"));
  return app;
}

function calls(slot: RenderedSlot, method: string) {
  return slot.inspection.rpcCalls.filter((c) => c.method === method);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
describe("registration", () => {
  it("registers the nav panel with a badge, thread chip/row/tab, three message actions and Fleet Pulse", async () => {
    const a = await loadApp();
    expect(a.navPanels).toHaveLength(1);
    expect(a.navPanels[0]).toMatchObject({ id: "mesh", title: "Mesh", path: "mesh" });
    expect(typeof a.navPanels[0]!.experimental_useBadge).toBe("function");
    expect(a.threadHeaderRows.map((r) => r.id)).toEqual(["mesh-card"]);
    expect(a.threadRowMetadata.map((r) => r.id)).toEqual(["mesh-card"]);
    expect(typeof a.threadRowMetadata[0]!.useData).toBe("function");
    expect(a.tabs.map((t) => [t.id, t.context.kind, t.availability])).toEqual([
      ["mesh", "thread", "fixed"],
      ["mesh-compose", "thread", "action"],
    ]);
    expect(a.messageActions.map((m) => m.title)).toEqual(["Create Mesh task", "Post to linked Mesh card", "Save to Mesh Doc"]);
    expect(a.experimentalSidebarFooterItems).toHaveLength(1);
    expect(a.experimentalSidebarFooterItems[0]).toMatchObject({ id: "fleet-pulse", kind: "disclosure", label: "Fleet Pulse" });
  });
});

// ---------------------------------------------------------------------------
describe("inbox badge", () => {
  function BadgeProbe({ useBadge }: { useBadge: () => ExperimentalBadge | null }) {
    const b = useBadge();
    return <output data-testid="badge">{JSON.stringify(b)}</output>;
  }

  it("counts open human gates and follows realtime updates to zero", async () => {
    const a = await loadApp();
    let count = 2;
    const slot = renderSlot({ component: BadgeProbe }, { useBadge: a.navPanels[0]!.experimental_useBadge! }, {
      rpc: baseRpc({ status: () => status({ inboxCount: count }) }),
    });
    await waitFor(() => expect(JSON.parse(slot.getByTestId("badge").textContent!)).toEqual({ count: 2, tone: "warning", label: "2 open Mesh questions" }));
    count = 0;
    await slot.behavior.emitRealtime("mesh.inbox.updated", { taskId: GATED });
    await waitFor(() => expect(slot.getByTestId("badge").textContent).toBe("null"));
    count = 1;
    await slot.behavior.emitRealtime("mesh.inbox.updated", {});
    await waitFor(() => expect(JSON.parse(slot.getByTestId("badge").textContent!)).toMatchObject({ count: 1, label: "1 open Mesh question" }));
  });

  it("shows no badge when Mesh is not configured or status fails", async () => {
    const a = await loadApp();
    const unconfigured = renderSlot({ component: BadgeProbe }, { useBadge: a.navPanels[0]!.experimental_useBadge! }, {
      rpc: baseRpc({ status: () => status({ configured: false, inboxCount: 5 }) }),
    });
    await waitFor(() => expect(calls(unconfigured, "status")).toHaveLength(1));
    expect(unconfigured.getByTestId("badge").textContent).toBe("null");
    unconfigured.lifecycle.unmount();
    const failing = renderSlot({ component: BadgeProbe }, { useBadge: a.navPanels[0]!.experimental_useBadge! }, {
      rpc: baseRpc({ status: () => { throw new Error("Mesh unreachable"); } }),
    });
    await waitFor(() => expect(calls(failing, "status")).toHaveLength(1));
    expect(failing.getByTestId("badge").textContent).toBe("null");
  });
});

// ---------------------------------------------------------------------------
describe("nav panel · Inbox", () => {
  it("answers a question with Submit Answer and re-reads the inbox", async () => {
    const a = await loadApp();
    let items = [gated, gatedB];
    const answer = vi.fn(() => {
      items = [gatedB];
      return { ok: true, taskId: GATED, method: "decision" as const };
    });
    const slot = renderSlot(a.navPanels[0]!, { subPath: "" }, {
      rpc: baseRpc({ listInbox: () => ({ items, canAnswerHumanGate: true }), answerHumanGate: answer }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    expect(await slot.findByText("Ship on Monday or Thursday?")).toBeTruthy();
    const card = slot.getByRole("article", { name: `Question on #${GATED.slice(0, 8)}` });
    const submit = () => Array.from(card.querySelectorAll("button")).find((b) => b.textContent === "Submit Answer")!;
    expect(submit().hasAttribute("disabled")).toBe(true); // empty answer
    fireEvent.click(slot.getByRole("button", { name: "Thursday" })); // recommended default fills the field
    expect((slot.getByLabelText(`Answer for #${GATED.slice(0, 8)}`) as HTMLTextAreaElement).value).toBe("Thursday");
    fireEvent.change(slot.getByLabelText(`Answer for #${GATED.slice(0, 8)}`), { target: { value: "Thursday, after QA" } });
    fireEvent.click(submit());
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(calls(slot, "answerHumanGate")[0]!.input).toEqual({ taskId: GATED, answer: "Thursday, after QA" });
    // re-read after the save: the answered question is gone, the other stays
    await waitFor(() => expect(slot.queryByText("Ship on Monday or Thursday?")).toBeNull());
    expect(slot.getByText("Approve the landing copy?")).toBeTruthy();
    expect(calls(slot, "listInbox").length).toBeGreaterThanOrEqual(2);
  });

  it("blocks Submit Answer with a visible reason when the token cannot answer", async () => {
    const a = await loadApp();
    const answer = vi.fn();
    const reason = "This token is an agent key; answering needs a personal token with human_gate:answer.";
    const slot = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, {
      rpc: baseRpc({
        status: () => status({ canAnswerHumanGate: false, canAnswerReason: reason }),
        listInbox: () => ({ items: [gated], canAnswerHumanGate: false }),
        answerHumanGate: answer,
      }),
    });
    const hint = await slot.findByText(`Answering is off: ${reason}`);
    const submit = slot.getByRole("button", { name: "Submit Answer" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    expect(submit.getAttribute("aria-describedby")).toBe(hint.id);
    expect((slot.getByLabelText(`Answer for #${GATED.slice(0, 8)}`) as HTMLTextAreaElement).disabled).toBe(true);
    fireEvent.click(submit);
    expect(answer).not.toHaveBeenCalled();
    expect(calls(slot, "answerHumanGate")).toHaveLength(0);
  });

  it("shows the server's refusal when an answer fails and keeps the question", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, {
      rpc: baseRpc({
        listInbox: () => ({ items: [gated], canAnswerHumanGate: true }),
        answerHumanGate: () => {
          throw new Error("Card #aaaaaaaa has no open human gate.");
        },
      }),
    });
    fireEvent.change(await slot.findByLabelText(`Answer for #${GATED.slice(0, 8)}`), { target: { value: "yes" } });
    fireEvent.click(slot.getByRole("button", { name: "Submit Answer" }));
    expect((await slot.findByRole("alert")).textContent).toContain("no open human gate");
    expect(slot.getByText("Ship on Monday or Thursday?")).toBeTruthy();
  });

  it("Discuss in thread spawns a linked BB thread and opens it", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, {
      rpc: baseRpc({ takeOverInBb: () => ({ threadId: "thread-new", taskId: GATED }) }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    const card = await slot.findByRole("article", { name: `Question on #${GATED.slice(0, 8)}` });
    fireEvent.click(Array.from(card.querySelectorAll("button")).find((b) => b.textContent?.includes("Discuss in thread"))!);
    await waitFor(() => expect(slot.inspection.navigateCalls).toContainEqual({ method: "toThread", threadId: "thread-new" }));
    expect(calls(slot, "takeOverInBb")[0]!.input).toEqual({ taskId: GATED, bbProjectId: BB_PROJECT });
  });

  it("filters questions by project", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, { rpc: baseRpc() });
    await slot.findByText("Approve the landing copy?");
    fireEvent.change(slot.getByLabelText("Project"), { target: { value: PROJECT_B } });
    expect(slot.queryByText("Ship on Monday or Thursday?")).toBeNull();
    expect(slot.getByText("Approve the landing copy?")).toBeTruthy();
  });

  it("empty, error with retry, and not-configured states", async () => {
    const a = await loadApp();
    const empty = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, { rpc: baseRpc({ listInbox: () => ({ items: [], canAnswerHumanGate: true }) }) });
    expect(await empty.findByText("No open questions")).toBeTruthy();
    empty.lifecycle.unmount();

    let fail = true;
    const broken = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, {
      rpc: baseRpc({
        listInbox: () => {
          if (fail) throw new Error("Mesh is unreachable (502)");
          return { items: [gated], canAnswerHumanGate: true };
        },
      }),
    });
    expect((await broken.findByRole("alert")).textContent).toContain("Mesh is unreachable (502)");
    fail = false;
    fireEvent.click(broken.getByRole("button", { name: "Retry" }));
    expect(await broken.findByText("Ship on Monday or Thursday?")).toBeTruthy();
    broken.lifecycle.unmount();

    const unconfigured = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, { rpc: baseRpc({ status: () => status({ configured: false }) }) });
    expect(await unconfigured.findByText("Connect EVC Mesh")).toBeTruthy();
    expect(calls(unconfigured, "listInbox")).toHaveLength(0);
  });

  it("tabs route through the panel subPath", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "" }, { rpc: baseRpc() });
    expect((await slot.findByRole("tab", { name: /Inbox/ })).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(slot.getByRole("tab", { name: "Fleet" }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "mesh", options: { subPath: "fleet" } });
  });
});

// ---------------------------------------------------------------------------
describe("nav panel · Tasks", () => {
  it("defaults to the bound project, filters by status and assignee, and acts on a card", async () => {
    const a = await loadApp();
    const listTasks = vi.fn((input: { status?: string; assigneeId?: string }) => ({
      tasks: [working, waiting].filter((t) => !input?.assigneeId || t.assigneeId === input.assigneeId),
    }));
    const slot = renderSlot(a.navPanels[0]!, { subPath: "tasks" }, {
      rpc: baseRpc({ listTasks, takeOverInBb: () => ({ threadId: "thread-take", taskId: WORKING }) }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    expect(await slot.findByText("Build the importer")).toBeTruthy();
    expect(calls(slot, "listTasks").at(-1)!.input).toMatchObject({ projectId: PROJECT });

    fireEvent.change(slot.getByLabelText("Status"), { target: { value: "review" } });
    await waitFor(() => expect(calls(slot, "listTasks").at(-1)!.input).toMatchObject({ projectId: PROJECT, status: "review" }));

    fireEvent.change(slot.getByLabelText("Assignee"), { target: { value: waiting.assigneeId } });
    await waitFor(() => expect(calls(slot, "listTasks").at(-1)!.input).toMatchObject({ assigneeId: waiting.assigneeId }));
    await waitFor(() => expect(slot.queryByText("Build the importer")).toBeNull());
    expect(slot.getByText("Wait for review")).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: `Open #${WAITING.slice(0, 8)} in Mesh` }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "openUrl", url: waiting.url });
    fireEvent.click(slot.getByRole("button", { name: /Take over in BB/ }));
    await waitFor(() => expect(slot.inspection.navigateCalls).toContainEqual({ method: "toThread", threadId: "thread-take" }));
  });

  it("asks for a project without a binding, then binds the BB project on request", async () => {
    const a = await loadApp();
    let bound = false;
    const slot = renderSlot(a.navPanels[0]!, { subPath: "tasks" }, {
      rpc: baseRpc({
        getProjectBinding: () => ({ binding: bound ? { bbProjectId: BB_PROJECT, meshProjectId: PROJECT_B, meshProjectName: "Spark", defaultAssigneeId: null, updatedAt: 2 } : null }),
        setProjectBinding: (input: object) => {
          bound = true;
          return { binding: { ...input, meshProjectName: "Spark", defaultAssigneeId: null, updatedAt: 2 } };
        },
        listTasks: () => ({ tasks: [] }),
      }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    expect(await slot.findByText("Pick a project or search")).toBeTruthy();
    expect(calls(slot, "listTasks")).toHaveLength(0);
    fireEvent.change(slot.getByLabelText("Project"), { target: { value: PROJECT_B } });
    expect(await slot.findByText("No cards match")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Bind to Spark" }));
    await waitFor(() => expect(calls(slot, "setProjectBinding")[0]!.input).toEqual({ bbProjectId: BB_PROJECT, meshProjectId: PROJECT_B }));
    await waitFor(() => expect(slot.queryByRole("button", { name: "Bind to Spark" })).toBeNull());
  });

  it("waits for the Mesh projects before asking to pick one", async () => {
    const a = await loadApp();
    let release!: () => void;
    const projectsReady = new Promise<void>((resolve) => (release = resolve));
    const slot = renderSlot(a.navPanels[0]!, { subPath: "tasks" }, {
      rpc: baseRpc({
        listProjects: async () => {
          await projectsReady;
          return { projects: [{ id: PROJECT, name: "Mesh", slug: "mesh" }, { id: PROJECT_B, name: "Spark", slug: "spark" }] };
        },
        getProjectBinding: () => ({ binding: null }),
        listTasks: () => ({ tasks: [] }),
      }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    await waitFor(() => expect(calls(slot, "listProjects")).toHaveLength(1));
    expect(await slot.findByText("Loading projects…")).toBeTruthy();
    expect(slot.queryByText("Pick a project or search")).toBeNull();

    release();
    expect(await slot.findByText("Pick a project or search")).toBeTruthy();
    fireEvent.change(slot.getByLabelText("Project"), { target: { value: PROJECT_B } });
    expect(await slot.findByText("No cards match")).toBeTruthy();
    expect(calls(slot, "listTasks").map((c) => c.input)).toEqual([{ projectId: PROJECT_B, limit: 100 }]);
  });

  it("shows a list error", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "tasks" }, {
      rpc: baseRpc({ listTasks: () => { throw new Error("Mesh API 500"); } }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    expect((await slot.findByRole("alert")).textContent).toContain("Mesh API 500");
  });
});

// ---------------------------------------------------------------------------
describe("nav panel · Docs", () => {
  it("searches the project's documents and opens one as Markdown", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "docs" }, {
      rpc: baseRpc({
        searchDocs: () => ({ docs: [{ id: DOC, projectId: PROJECT, title: "Launch spec", slug: "launch-spec", version: 3, updatedAt: null, url: `https://mesh.example.invalid/d/${DOC}` }] }),
        getDoc: () => ({ id: DOC, projectId: PROJECT, title: "Launch spec", slug: "launch-spec", version: 3, updatedAt: null, url: `https://mesh.example.invalid/d/${DOC}`, body: "# Launch\n\nShip **Thursday**." }),
      }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    expect(await slot.findByText("Search this project's documents")).toBeTruthy();
    await waitFor(() => expect((slot.getByLabelText("Search documents") as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(slot.getByLabelText("Search documents"), { target: { value: "launch" } });
    fireEvent.click(await slot.findByText("Launch spec"));
    expect(calls(slot, "searchDocs")[0]!.input).toMatchObject({ query: "launch", projectId: PROJECT });
    await waitFor(() => expect(slot.container.textContent).toContain("Ship"));
    fireEvent.click(slot.getByRole("button", { name: /Open in Mesh/ }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "openUrl", url: `https://mesh.example.invalid/d/${DOC}` });
    fireEvent.click(slot.getByRole("button", { name: /Back to results/ }));
    expect(await slot.findByText("Launch spec")).toBeTruthy();
  });

  it("a failed new search shows its error and Retry, not the previous query's results", async () => {
    const a = await loadApp();
    let fail = true;
    const slot = renderSlot(a.navPanels[0]!, { subPath: "docs" }, {
      rpc: baseRpc({
        searchDocs: (input: { query: string }) => {
          if (input.query === "launch") return { docs: [{ id: DOC, projectId: PROJECT, title: "Launch spec", slug: "launch-spec", version: 3, updatedAt: null, url: `https://mesh.example.invalid/d/${DOC}` }] };
          if (fail) throw new Error("Mesh API 503");
          return { docs: [] };
        },
      }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    await waitFor(() => expect((slot.getByLabelText("Search documents") as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(slot.getByLabelText("Search documents"), { target: { value: "launch" } });
    expect(await slot.findByText("Launch spec")).toBeTruthy(); // positive control: first query rendered
    fireEvent.change(slot.getByLabelText("Search documents"), { target: { value: "roadmap" } });
    expect((await slot.findByRole("alert")).textContent).toContain("Mesh API 503");
    expect(slot.queryByText("Launch spec")).toBeNull();
    fail = false;
    fireEvent.click(slot.getByRole("button", { name: /Retry/ }));
    expect(await slot.findByText("No documents found")).toBeTruthy();
    expect(calls(slot, "searchDocs").filter((c) => (c.input as { query: string }).query === "roadmap")).toHaveLength(2);
  });

  it("no results", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "docs" }, {
      rpc: baseRpc({ searchDocs: () => ({ docs: [] }) }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    await waitFor(() => expect((slot.getByLabelText("Search documents") as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(slot.getByLabelText("Search documents"), { target: { value: "zzz" } });
    expect(await slot.findByText("No documents found")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
describe("nav panel · Fleet", () => {
  it("lists active cards with filters and watched cards with their thread", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "fleet" }, { rpc: baseRpc() });
    expect(await slot.findByText("Build the importer")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: /Human gate/ }));
    expect(slot.queryByText("Build the importer")).toBeNull();
    expect(slot.getByText("Pick a launch date")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: /Working/ }));
    expect(slot.getByText("Build the importer")).toBeTruthy();
    expect(slot.queryByText("Wait for review")).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: /Open thread/ }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "toThread", threadId: "thread-origin" });
  });

  it("empty fleet", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "fleet" }, {
      rpc: baseRpc({ getFleetPulse: () => pulse({ working: 0, waiting: 0, humanGate: 0, topTasks: [], watches: [] }) }),
    });
    expect(await slot.findByText("Nothing active here")).toBeTruthy();
    expect(slot.getByText("No watched cards")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// BB 0.50.1 mounts the nav panel in `div[data-testid=plugin-panel-body]`, a
// fixed-height flex column that clips (`overflow-hidden`) and never scrolls,
// through a `display: contents` slot wrapper. jsdom computes no layout, so these
// tests pin the class contract that makes a long list reachable: walking up from
// the list's last item there is exactly one vertical scroller, the tab bar is not
// inside it, and every box from the scroller up to the host is a flex child that
// may shrink (`flex-1 min-h-0`) inside a flex column. Reachability itself is
// measured on the BB stand.
describe("nav panel · layout", () => {
  const HOST_CLASSES = "-m-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-m-5";
  const LONG = 60;
  const longId = (i: number) => `${String(i).padStart(8, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const longTasks = (over: Partial<TaskSummary> = {}) =>
    Array.from({ length: LONG }, (_, i) => task(longId(i + 1), { title: `Long list item ${i + 1}`, ...over }));

  let host: HTMLElement | null = null;
  afterEach(() => {
    host?.remove();
    host = null;
  });

  /** Re-parents the rendered slot into a replica of the host's panel body. */
  function inHost(slot: RenderedSlot): HTMLElement {
    host = document.createElement("div");
    host.dataset.testid = "plugin-panel-body";
    host.className = HOST_CLASSES;
    slot.container.className = "contents"; // stands in for the host's slot wrapper
    host.append(slot.container);
    document.body.append(host);
    return host;
  }

  const classes = (el: Element) => new Set((el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
  const scrollsY = (el: Element) => ["overflow-y-auto", "overflow-auto", "overflow-y-scroll", "overflow-scroll"].some((c) => classes(el).has(c));
  const layoutParent = (el: Element): Element => {
    let p = el.parentElement!;
    while (classes(p).has("contents")) p = p.parentElement!;
    return p;
  };

  /** The scroller between `last` and the host, after checking the layout contract. */
  function expectReachable(hostEl: HTMLElement, last: Element, slot: RenderedSlot): HTMLElement {
    const chain: HTMLElement[] = [];
    for (let el = last.parentElement; el && el !== hostEl; el = el.parentElement) chain.push(el);
    expect(hostEl.contains(last)).toBe(true);
    const scrollers = chain.filter(scrollsY);
    expect(scrollers, "exactly one vertical scroller between the last item and the host").toHaveLength(1);
    const scroller = scrollers[0]!;
    const tablist = slot.queryByRole("tablist");
    if (tablist) expect(scroller.contains(tablist), "the tab bar stays outside the scroller").toBe(false);
    for (const el of chain.slice(chain.indexOf(scroller))) {
      if (classes(el).has("contents")) continue;
      const own = classes(el);
      const parent = classes(layoutParent(el));
      const label = `<${el.tagName.toLowerCase()} class="${el.className}">`;
      expect(own.has("min-h-0") && own.has("flex-1"), `${label} must be flex-1 min-h-0`).toBe(true);
      expect(parent.has("flex") && parent.has("flex-col"), `${label} must sit in a flex column`).toBe(true);
    }
    return scroller;
  }

  it("a long Tasks list scrolls inside the panel and the tab bar stays put", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "tasks" }, {
      rpc: baseRpc({ listTasks: () => ({ tasks: longTasks() }) }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    const hostEl = inHost(slot);
    const last = await slot.findByText(`Long list item ${LONG}`);
    const scroller = expectReachable(hostEl, last, slot);
    expect(scroller.id).toBe("mesh-tabpanel");
    expect(scroller.tabIndex, "PageDown/End work once the tab body has focus").toBe(0);
  });

  it("a long Inbox scrolls inside the panel", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, {
      rpc: baseRpc({ listInbox: () => ({ items: longTasks({ humanGate: true, gateReason: "Go or no go?" }), canAnswerHumanGate: true }) }),
    });
    const hostEl = inHost(slot);
    expectReachable(hostEl, await slot.findByText(`Long list item ${LONG}`), slot);
  });

  it("a long Fleet list scrolls inside the panel", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "fleet" }, {
      rpc: baseRpc({ getFleetPulse: () => pulse({ working: LONG, topTasks: longTasks({ runtimeKind: "working" }) }) }),
    });
    const hostEl = inHost(slot);
    expectReachable(hostEl, await slot.findByText(`Long list item ${LONG}`), slot);
  });

  it("a long document scrolls inside the panel; opening it starts at the top and Back returns to the results", async () => {
    const a = await loadApp();
    const doc = { id: DOC, projectId: PROJECT, title: "Launch spec", slug: "launch-spec", version: 3, updatedAt: null, url: `https://mesh.example.invalid/d/${DOC}` };
    const body = Array.from({ length: LONG }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    const slot = renderSlot(a.navPanels[0]!, { subPath: "docs" }, {
      rpc: baseRpc({ searchDocs: () => ({ docs: [doc] }), getDoc: () => ({ ...doc, body }) }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    const hostEl = inHost(slot);
    await waitFor(() => expect((slot.getByLabelText("Search documents") as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(slot.getByLabelText("Search documents"), { target: { value: "launch" } });
    const row = await slot.findByText("Launch spec");
    const scroller = expectReachable(hostEl, row, slot);

    scroller.scrollTop = 400;
    fireEvent.click(row);
    // The innermost element holding the document's last paragraph, however the Markdown renders it.
    const end = await slot.findByText((_, el) => !!el && el.children.length === 0 && (el.textContent ?? "").includes(`Paragraph ${LONG}.`));
    expect(expectReachable(hostEl, end, slot)).toBe(scroller);
    expect(scroller.scrollTop, "an opened document starts at its top").toBe(0);

    scroller.scrollTop = 900;
    fireEvent.click(slot.getByRole("button", { name: /Back to results/ }));
    expect(await slot.findByText("Launch spec")).toBeTruthy();
    expect(scroller.scrollTop, "Back returns to where the results were").toBe(400);
  });

  it("switching tabs starts the new tab at its top", async () => {
    const a = await loadApp();
    const Panel = a.navPanels[0]!.component;
    const slot = renderSlot(a.navPanels[0]!, { subPath: "tasks" }, {
      rpc: baseRpc({ listTasks: () => ({ tasks: longTasks() }) }),
      context: { projectId: BB_PROJECT, threadId: null },
    });
    const hostEl = inHost(slot);
    const scroller = expectReachable(hostEl, await slot.findByText(`Long list item ${LONG}`), slot);
    scroller.scrollTop = 900;
    slot.lifecycle.rerender(<Panel subPath="fleet" />);
    expect(await slot.findByText("Build the importer")).toBeTruthy();
    expect(slot.container.querySelector("#mesh-tabpanel")).toBe(scroller);
    expect(scroller.scrollTop).toBe(0);
  });

  it("the Connect screen scrolls too (393px with the manual key form open)", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.navPanels[0]!, { subPath: "inbox" }, { rpc: baseRpc({ status: () => status({ configured: false }) }) });
    const hostEl = inHost(slot);
    fireEvent.click(await slot.findByText("Or connect with API key manually"));
    expectReachable(hostEl, slot.getByRole("button", { name: "Connect with key" }), slot);
  });
});

// ---------------------------------------------------------------------------
describe("thread header chip", () => {
  it("renders nothing for an unlinked thread", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.threadHeaderRows[0]!, { threadId: THREAD, projectId: BB_PROJECT, environment: null }, { rpc: baseRpc() });
    await waitFor(() => expect(calls(slot, "getThreadBinding")).toHaveLength(1));
    expect(slot.container.textContent).toBe("");
  });

  it("shows the live card chip and opens the Mesh tab", async () => {
    const a = await loadApp();
    let t = working;
    const openTab = vi.fn(() => true);
    const slot = renderSlot(a.threadHeaderRows[0]!, { threadId: THREAD, projectId: BB_PROJECT, environment: null }, {
      rpc: baseRpc({ getThreadBinding: () => ({ binding: { threadId: THREAD, taskId: WORKING, docId: null, updatedAt: 1, task: t } }) }),
      experimental_panel: { openTab },
    });
    expect(await slot.findByText(`#${WORKING.slice(0, 8)} · in_progress · Alex · working`)).toBeTruthy();
    fireEvent.click(slot.getByRole("button"));
    expect(slot.inspection.experimental_panelCalls[0]).toMatchObject({ method: "openTab", options: { tab: { id: "mesh", availability: "fixed" } } });
    t = { ...working, statusSlug: "review", runtimeKind: "waiting" };
    await slot.behavior.emitRealtime("mesh.task.updated", { taskId: WORKING });
    expect(await slot.findByText(`#${WORKING.slice(0, 8)} · review · Alex · waiting`)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
describe("thread row metadata", () => {
  it("loads every row in one batch and draws the chip only for linked threads", async () => {
    const a = await loadApp();
    const reg = a.threadRowMetadata[0]!;
    const threads = [{ id: "t-linked" }, { id: "t-plain" }] as never[];
    function Probe() {
      const data = reg.useData!({ threads });
      const Comp = reg.component;
      return (
        <ul>
          {(threads as Array<{ id: string }>).map((th) => (
            <li key={th.id} data-testid={th.id}>
              {data === undefined ? "…" : <Comp thread={th as never} data={data} />}
            </li>
          ))}
        </ul>
      );
    }
    const slot = renderSlot({ component: Probe }, {}, {
      rpc: baseRpc({ threadBindings: () => ({ "t-linked": { taskId: GATED, docId: null, task: gated }, "t-plain": null }) }),
    });
    await waitFor(() => expect(slot.getByTestId("t-linked").textContent).toContain(`#${GATED.slice(0, 8)}`));
    expect(slot.getByTestId("t-linked").textContent).toContain(`#${GATED.slice(0, 8)} · in_progress · Alex · human gate`);
    expect(slot.getByTestId("t-linked").textContent).toContain("needs a human answer");
    expect(slot.getByTestId("t-plain").textContent).toBe("");
    expect(calls(slot, "threadBindings")).toHaveLength(1);
    expect(calls(slot, "threadBindings")[0]!.input).toEqual({ keys: ["t-linked", "t-plain"] });
  });
});

// ---------------------------------------------------------------------------
describe("thread tab «Mesh»", () => {
  const props = { threadId: THREAD, environment: null };

  it("shows the linked card in full and posts a comment, re-reading the card", async () => {
    const a = await loadApp();
    let comments = detail(working).comments;
    const slot = renderSlot(a.tabs[0]! as never, props, {
      rpc: baseRpc({
        getThreadBinding: () => ({ binding: { threadId: THREAD, taskId: WORKING, docId: null, updatedAt: 1, task: working } }),
        getTask: () => detail(working, { comments }),
        addComment: (input: { body: string }) => {
          comments = [{ id: "c2", authorName: "Pat", body: input.body, createdAt: null }, ...comments];
          return { ok: true, commentId: "c2" };
        },
        sendTaskToFleet: () => ({ task: working, watching: true, released: true }),
      }),
    });
    expect(await slot.findByText("Build the importer")).toBeTruthy();
    expect(slot.container.textContent).toContain("everything");
    expect(slot.container.textContent).toContain("Upstream contract");
    expect(slot.container.textContent).toContain("artifact_published");
    expect(slot.container.textContent).toContain("feat: importer");
    expect(slot.container.textContent).toContain("CI success");
    expect(slot.container.textContent).toContain("Looks good so far");

    fireEvent.change(slot.getByLabelText(`Comment on #${WORKING.slice(0, 8)}`), { target: { value: "Ready for QA" } });
    fireEvent.click(slot.getByRole("button", { name: "Post comment" }));
    await waitFor(() => expect(calls(slot, "addComment")[0]!.input).toEqual({ taskId: WORKING, body: "Ready for QA" }));
    await waitFor(() => expect(slot.container.textContent).toContain("Ready for QA"));
    expect(calls(slot, "getTask").length).toBeGreaterThanOrEqual(2);

    fireEvent.click(slot.getByRole("button", { name: /Send to Fleet/ }));
    await waitFor(() => expect(calls(slot, "sendTaskToFleet")[0]!.input).toEqual({ threadId: THREAD, taskId: WORKING }));
    expect(await slot.findByText(/no-runner removed, the card is in the Fleet queue/)).toBeTruthy();
    expect(calls(slot, "watchTask")).toHaveLength(0);
    fireEvent.click(slot.getByRole("button", { name: /Open in Mesh/ }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "openUrl", url: working.url });
  });

  it("links an unlinked thread to a card found by search", async () => {
    const a = await loadApp();
    let linked = false;
    const slot = renderSlot(a.tabs[0]! as never, props, {
      rpc: baseRpc({
        getThreadBinding: () => ({ binding: linked ? { threadId: THREAD, taskId: WORKING, docId: null, updatedAt: 1, task: working } : null }),
        listTasks: () => ({ tasks: [working] }),
        searchDocs: () => ({ docs: [] }),
        linkThread: () => {
          linked = true;
          return { threadId: THREAD, taskId: WORKING, docId: null, updatedAt: 1, task: working };
        },
        getTask: () => detail(working),
      }),
      context: { projectId: BB_PROJECT, threadId: THREAD },
    });
    expect(await slot.findByText("This thread is not linked to Mesh")).toBeTruthy();
    fireEvent.change(slot.getByLabelText("Find a card or document"), { target: { value: "importer" } });
    fireEvent.click(await slot.findByRole("button", { name: "Link card" }));
    await waitFor(() => expect(calls(slot, "linkThread")[0]!.input).toEqual({ threadId: THREAD, taskId: WORKING }));
    expect(await slot.findByText("Latest comments")).toBeTruthy();
  });

  it("shows an error state when the binding cannot be read", async () => {
    const a = await loadApp();
    const slot = renderSlot(a.tabs[0]! as never, props, { rpc: baseRpc({ getThreadBinding: () => { throw new Error("plugin storage locked"); } }) });
    expect((await slot.findByRole("alert")).textContent).toContain("plugin storage locked");
  });
});

// ---------------------------------------------------------------------------
describe("message actions", () => {
  function ctx(openTab: (o: unknown) => boolean, selectedText?: string): PluginMessageActionContext {
    return {
      threadId: THREAD,
      message: { id: "m1", threadId: THREAD, role: "assistant", text: "Plan:\nShip the importer", sourceSeqEnd: 1, experimental_messageSeq: 1 },
      selectedText,
      experimental_panel: { openTab } as never,
      composer: null,
    };
  }

  it("each action opens the compose tab with its mode and the message text", async () => {
    const a = await loadApp();
    const openTab = vi.fn(() => true);
    for (const m of a.messageActions) await m.run(ctx(openTab));
    expect(openTab.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { tab: { id: "mesh-compose", context: { kind: "thread" }, availability: "action" }, params: { mode: "task", text: "Plan:\nShip the importer" }, title: "New Mesh task" },
      { tab: { id: "mesh-compose", context: { kind: "thread" }, availability: "action" }, params: { mode: "comment", text: "Plan:\nShip the importer" }, title: "Post to Mesh card" },
      { tab: { id: "mesh-compose", context: { kind: "thread" }, availability: "action" }, params: { mode: "doc", text: "Plan:\nShip the importer" }, title: "Save to Mesh Doc" },
    ]);
  });

  it("prefers the selected text and warns when the surface has no side panel", async () => {
    const a = await loadApp();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const openTab = vi.fn(() => false);
    await a.messageActions[0]!.run(ctx(openTab, "Only this part"));
    expect((openTab.mock.calls[0] as unknown[])[0]).toMatchObject({ params: { mode: "task", text: "Only this part" } });
    expect(warn).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe("compose tab (message action targets)", () => {
  const tab = async () => (await loadApp()).tabs[1]! as never;
  const props = (params: unknown) => ({ threadId: THREAD, environment: null, params });

  it("Create Mesh task with Send to Fleet queues the card and watches it", async () => {
    const slot = renderSlot(await tab(), props({ mode: "task", text: "Ship the importer\nDetails below" }), {
      rpc: baseRpc({ sendToFleet: () => ({ task: working, watching: true }) }),
      context: { projectId: BB_PROJECT, threadId: THREAD },
    });
    const title = (await slot.findByLabelText("Title")) as HTMLInputElement;
    expect(title.value).toBe("Ship the importer");
    await waitFor(() => expect((slot.getByLabelText("Project") as HTMLSelectElement).value).toBe(PROJECT));
    fireEvent.click(slot.getByLabelText(/Send to Fleet/));
    fireEvent.click(slot.getByRole("button", { name: "Create and send to Fleet" }));
    await waitFor(() =>
      expect(calls(slot, "sendToFleet")[0]!.input).toEqual({
        threadId: THREAD,
        payload: { projectId: PROJECT, title: "Ship the importer", description: "Ship the importer\nDetails below" },
      }),
    );
    expect(await slot.findByText(/sent it to the Fleet/)).toBeTruthy();
    expect(calls(slot, "createTask")).toHaveLength(0);
  });

  it("Create Mesh task without Fleet creates the card and links the unlinked thread", async () => {
    const slot = renderSlot(await tab(), props({ mode: "task", text: "Write docs" }), {
      rpc: baseRpc({ createTask: () => working, linkThread: () => ({ threadId: THREAD, taskId: WORKING, docId: null, updatedAt: 1, task: working }) }),
      context: { projectId: BB_PROJECT, threadId: THREAD },
    });
    await waitFor(() => expect((slot.getByLabelText("Project") as HTMLSelectElement).value).toBe(PROJECT));
    fireEvent.click(slot.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(calls(slot, "createTask")[0]!.input).toMatchObject({ projectId: PROJECT, title: "Write docs", threadId: THREAD }));
    await waitFor(() => expect(calls(slot, "linkThread")[0]!.input).toEqual({ threadId: THREAD, taskId: WORKING }));
    expect(calls(slot, "sendToFleet")).toHaveLength(0);
  });

  it("Create Mesh task needs a project", async () => {
    const slot = renderSlot(await tab(), props({ mode: "task", text: "x" }), {
      rpc: baseRpc({ getProjectBinding: () => ({ binding: null }) }),
      context: { projectId: BB_PROJECT, threadId: THREAD },
    });
    expect(await slot.findByText("Pick the Mesh project for this card.")).toBeTruthy();
    expect(slot.getByRole("button", { name: "Create task" }).hasAttribute("disabled")).toBe(true);
  });

  it("Post to linked Mesh card: empty state without a link, comment with one", async () => {
    const none = renderSlot(await tab(), props({ mode: "comment", text: "Decision: Thursday" }), { rpc: baseRpc() });
    expect(await none.findByText("This thread has no linked card")).toBeTruthy();
    none.lifecycle.unmount();

    const slot = renderSlot(await tab(), props({ mode: "comment", text: "Decision: Thursday" }), {
      rpc: baseRpc({
        getThreadBinding: () => ({ binding: { threadId: THREAD, taskId: GATED, docId: null, updatedAt: 1, task: gated } }),
        addComment: () => ({ ok: true, commentId: "c9" }),
      }),
    });
    fireEvent.click(await slot.findByRole("button", { name: "Post comment" }));
    await waitFor(() => expect(calls(slot, "addComment")[0]!.input).toEqual({ taskId: GATED, body: "Decision: Thursday" }));
    expect(await slot.findByText(`Posted to #${GATED.slice(0, 8)}.`)).toBeTruthy();
  });

  it("Save to Mesh Doc creates a document in the project, or appends to the linked doc", async () => {
    const created = { id: DOC, projectId: PROJECT, title: "Release notes", slug: null, version: 1, updatedAt: null, url: `https://mesh.example.invalid/d/${DOC}` };
    const slot = renderSlot(await tab(), props({ mode: "doc", text: "# Release notes\nAll good" }), {
      rpc: baseRpc({ upsertDoc: () => created, linkThread: () => ({ threadId: THREAD, taskId: null, docId: DOC, updatedAt: 1, task: null }) }),
      context: { projectId: BB_PROJECT, threadId: THREAD },
    });
    await waitFor(() => expect((slot.getByLabelText("Project") as HTMLSelectElement).value).toBe(PROJECT));
    expect((slot.getByLabelText("Title") as HTMLInputElement).value).toBe("Release notes");
    fireEvent.click(slot.getByRole("button", { name: "Create document" }));
    await waitFor(() => expect(calls(slot, "upsertDoc")[0]!.input).toEqual({ projectId: PROJECT, title: "Release notes", body: "# Release notes\nAll good" }));
    await waitFor(() => expect(calls(slot, "linkThread")[0]!.input).toEqual({ threadId: THREAD, docId: DOC }));
    expect(await slot.findByText("Saved to “Release notes”.")).toBeTruthy();
    slot.lifecycle.unmount();

    const append = renderSlot(await tab(), props({ mode: "doc", text: "More" }), {
      rpc: baseRpc({
        getThreadBinding: () => ({ binding: { threadId: THREAD, taskId: null, docId: DOC, updatedAt: 1, task: null } }),
        upsertDoc: () => created,
      }),
      context: { projectId: BB_PROJECT, threadId: THREAD },
    });
    fireEvent.click(await append.findByLabelText("Append to the linked doc"));
    fireEvent.click(append.getByRole("button", { name: "Append" }));
    await waitFor(() => expect(calls(append, "upsertDoc")[0]!.input).toEqual({ docId: DOC, appendBody: "\n\nMore" }));
    expect(calls(append, "linkThread")).toHaveLength(0);
  });

  it("refuses unknown params with an empty state", async () => {
    const slot = renderSlot(await tab(), props({ mode: "rm -rf" }), { rpc: baseRpc() });
    expect(await slot.findByText("Nothing to do")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
describe("Fleet Pulse (sidebar footer)", () => {
  it("summarises the fleet and jumps to the panel", async () => {
    const a = await loadApp();
    const item = a.experimentalSidebarFooterItems[0]! as unknown as { component: React.ComponentType<{ dismiss(): void }> };
    const dismiss = vi.fn();
    const slot = renderSlot({ component: item.component }, { dismiss }, { rpc: baseRpc() });
    expect(await slot.findByText("Build the importer")).toBeTruthy();
    expect(slot.container.textContent).toContain("1 working");
    expect(slot.container.textContent).toContain("1 waiting");
    expect(slot.container.textContent).toContain("1 gate");
    fireEvent.click(slot.getByRole("button", { name: "Open Fleet" }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "mesh", options: { subPath: "fleet" } });
    expect(dismiss).toHaveBeenCalled();
    fireEvent.click(slot.getByRole("button", { name: /1 gate/ }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "mesh", options: { subPath: "inbox" } });
  });

  it("updates on realtime and shows errors and the not-configured hint", async () => {
    const a = await loadApp();
    const item = a.experimentalSidebarFooterItems[0]! as unknown as { component: React.ComponentType<{ dismiss(): void }> };
    let working = 1;
    const slot = renderSlot({ component: item.component }, { dismiss: () => {} }, { rpc: baseRpc({ getFleetPulse: () => pulse({ working }) }) });
    await waitFor(() => expect(slot.container.textContent).toContain("1 working"));
    working = 4;
    await slot.behavior.emitRealtime("mesh.fleet.updated", {});
    await waitFor(() => expect(slot.container.textContent).toContain("4 working"));
    slot.lifecycle.unmount();

    const err = renderSlot({ component: item.component }, { dismiss: () => {} }, { rpc: baseRpc({ getFleetPulse: () => { throw new Error("Mesh API 503"); } }) });
    expect((await err.findByRole("alert")).textContent).toContain("Mesh API 503");
    err.lifecycle.unmount();

    const unc = renderSlot({ component: item.component }, { dismiss: () => {} }, {
      rpc: baseRpc({ getFleetPulse: () => { throw new Error("Mesh API key is not set"); } }),
    });
    expect(await unc.findByText("EVC Mesh is not connected.")).toBeTruthy();
    fireEvent.click(unc.getByRole("button", { name: "Connect" }));
    expect(unc.inspection.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "mesh", options: { subPath: "" } });
  });
});

