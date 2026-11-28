// @vitest-environment jsdom
// Connect Flow v1.1 in the Mesh nav panel: «Connect with browser» (Device Flow
// pending → approved / denied / expired / error / cancel, realtime and poll
// paths), the manual API-key fallback (the key never reaches the DOM, React
// state or logs), the connected bar with Disconnect, and the BB project
// picker + Bind in the global panel. Mock only the RPC boundary.
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot, type CapturedPluginApp, type RenderedSlot } from "@get-bb/plugin-sdk/testing/app";
import type { DeviceConnectState, StatusOutput, TaskSummary } from "../src/contracts";

const WS = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const PROJECT_B = "55555555-5555-4555-8555-555555555555";
const TASK = "bbbbbbbb-0000-4000-8000-000000000002";
const SECRET = "mpat_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"; // Synthetic test token.
const AUTH = "mesh.auth.updated";

function status(over: Partial<StatusOutput> = {}): StatusOutput {
  return {
    configured: true,
    connected: true,
    meshBaseUrl: "https://mesh.example.com",
    configError: null,
    workspaceId: WS,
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
    inboxCount: 0,
    activeWatches: 0,
    ...over,
  };
}

/** Not connected; `meshBaseUrl` is the URL a previous connection saved (null: none yet). */
const notConfigured = (over: Partial<StatusOutput> = {}): StatusOutput =>
  status({ configured: false, connected: false, configError: "EVC Mesh is not configured.", workspaceId: null, workspaceName: null, user: null, tokenKind: "none", scopes: [], canAnswerHumanGate: false, lastSyncAt: null, ...over });

function device(over: Partial<DeviceConnectState> = {}): DeviceConnectState {
  return {
    sessionId: "sess-1",
    status: "pending",
    userCode: "ABCD-1234",
    verificationUri: "https://mesh.example.com/connect",
    verificationUriComplete: "https://mesh.example.com/connect?code=ABCD-1234",
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    intervalSeconds: 5,
    workspaceId: null,
    workspaceName: null,
    error: null,
    ...over,
  };
}

const workingTask: TaskSummary = {
  taskId: TASK,
  shortId: TASK.slice(0, 8),
  projectId: PROJECT,
  title: "Build the importer",
  statusId: null,
  statusSlug: "in_progress",
  statusName: "In Progress",
  statusCategory: "in_progress",
  priority: "high",
  assigneeId: null,
  assigneeType: null,
  assigneeName: null,
  runtimeKind: "working",
  humanGate: false,
  humanGateClass: null,
  humanGateArmedAt: null,
  gateReason: null,
  recommendedDefault: null,
  labels: [],
  updatedAt: "2026-11-25T10:00:00Z",
  url: `https://mesh.example.com/t/${TASK}`,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test RPC handlers take the parsed input
type Handlers = Record<string, (input: any) => unknown>;

/** A tiny fake of the plugin server: `connected` flips what `status` reports. */
function fakeServer(over: Handlers = {}, initiallyConnected = false) {
  const server = { connected: initiallyConnected };
  const rpc: Handlers = {
    status: () => (server.connected ? status() : notConfigured()),
    startDeviceConnect: () => device(),
    pollDeviceConnect: () => device(),
    cancelDeviceConnect: () => ({ ok: true }),
    checkMeshUrl: ({ baseUrl }: { baseUrl: string }) => ({ ok: true, baseUrl: new URL(baseUrl).origin, reason: null }),
    connectWithToken: () => {
      server.connected = true;
      return status();
    },
    disconnect: () => {
      server.connected = false;
      return { ok: true, revoked: true };
    },
    listInbox: () => ({ items: [], canAnswerHumanGate: true }),
    listProjects: () => ({ projects: [{ id: PROJECT, name: "Mesh", slug: "mesh" }, { id: PROJECT_B, name: "Spark", slug: "spark" }] }),
    listBbProjects: () => ({ projects: [{ id: "bb-1", name: "Website" }, { id: "bb-2", name: "Importer" }] }),
    getProjectBinding: () => ({ binding: null }),
    getFleetPulse: () => ({ working: 0, waiting: 0, humanGate: 0, agents: [], topTasks: [], watches: [] }),
    ...over,
  };
  return { server, rpc };
}

let app: CapturedPluginApp;
async function panel() {
  app ??= await loadPluginApp(() => import("../src/app"));
  return app.navPanels[0]!;
}

function calls(slot: RenderedSlot, method: string) {
  return slot.inspection.rpcCalls.filter((c) => c.method === method);
}

/** A connect button once the Mesh URL check has passed (it stays disabled until then). */
async function enabledButton(slot: RenderedSlot, name: string) {
  const button = (await slot.findByRole("button", { name })) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

async function startConnect(slot: RenderedSlot) {
  fireEvent.click(await enabledButton(slot, "Connect with browser"));
  return slot.findByTestId("mesh-user-code");
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

// ---------------------------------------------------------------------------
describe("Connect with browser (Device Flow)", () => {
  it("starts from the not-configured panel and switches to the tabs on a realtime approved", async () => {
    const { server, rpc } = fakeServer();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });

    expect(await slot.findByRole("heading", { name: "Connect EVC Mesh" })).toBeTruthy();
    const url = slot.getByLabelText("Mesh URL") as HTMLInputElement;
    expect(url.value).toBe("https://mesh.example.com");
    expect(slot.queryByRole("tablist")).toBeNull();
    // no workspace id is asked for anywhere
    expect(slot.queryByLabelText(/workspace/i)).toBeNull();

    fireEvent.change(url, { target: { value: "https://mesh.example.invalid" } });
    const code = await startConnect(slot);
    expect(calls(slot, "startDeviceConnect").map((c) => c.input)).toEqual([{ baseUrl: "https://mesh.example.invalid" }]);
    expect(code.textContent).toBe("ABCD-1234");
    expect(code.className).toContain("font-mono");

    const link = slot.getByRole("link", { name: "Open Mesh to approve" }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://mesh.example.com/connect?code=ABCD-1234");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")?.split(/\s+/)).toEqual(expect.arrayContaining(["noopener", "noreferrer"]));
    expect(slot.getByText("Waiting for approval in Mesh…")).toBeTruthy();
    expect(slot.container.textContent).toMatch(/Expires in (9|10):\d\d/);
    expect(slot.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(url.disabled).toBe(true);
    // nothing reads Mesh projects before the connection exists
    expect(calls(slot, "listProjects")).toHaveLength(0);

    server.connected = true;
    await slot.behavior.emitRealtime(AUTH, device({ status: "approved", workspaceId: WS, workspaceName: "Acme" }));

    expect((await slot.findByRole("tab", { name: /Inbox/ })).getAttribute("aria-selected")).toBe("true");
    expect(slot.getByTestId("mesh-connection").textContent).toBe("Connected · Acme");
    expect(slot.queryByRole("heading", { name: "Connect EVC Mesh" })).toBeNull();
    await waitFor(() => expect(calls(slot, "listProjects").length).toBeGreaterThan(0));
    await waitFor(() => expect(calls(slot, "listInbox").length).toBeGreaterThan(0));
  });

  it("falls back to pollDeviceConnect when no realtime event arrives", async () => {
    let polls = 0;
    const { server, rpc } = fakeServer({
      startDeviceConnect: () => device({ intervalSeconds: 0.25 }),
      pollDeviceConnect: () => {
        polls += 1;
        if (polls < 2) return device({ intervalSeconds: 0.25 });
        server.connected = true;
        return device({ status: "approved", workspaceId: WS, workspaceName: "Acme", intervalSeconds: 0.25 });
      },
    });
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    await startConnect(slot);

    expect(await slot.findByRole("tab", { name: /Inbox/ }, { timeout: 4000 })).toBeTruthy();
    expect(calls(slot, "pollDeviceConnect").map((c) => c.input)).toEqual([{ sessionId: "sess-1" }, { sessionId: "sess-1" }]);
    await waitFor(() => expect(calls(slot, "listProjects").length).toBeGreaterThan(0));
  });

  it("shows a denied request with Try again, which starts a new code", async () => {
    let n = 0;
    const { rpc } = fakeServer({ startDeviceConnect: () => device({ sessionId: `sess-${++n}`, userCode: n === 1 ? "ABCD-1234" : "WXYZ-9876" }) });
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    await startConnect(slot);

    await slot.behavior.emitRealtime(AUTH, device({ status: "denied" }));
    expect((await slot.findByRole("alert")).textContent).toContain("denied in Mesh");
    expect(slot.queryByTestId("mesh-user-code")).toBeNull();
    expect((slot.getByLabelText("Mesh URL") as HTMLInputElement).disabled).toBe(false);

    fireEvent.click(slot.getByRole("button", { name: "Try again" }));
    expect((await slot.findByTestId("mesh-user-code")).textContent).toBe("WXYZ-9876");
    expect(calls(slot, "startDeviceConnect")).toHaveLength(2);
    expect(slot.queryByRole("alert")).toBeNull();
  });

  it("shows an expired code with Try again", async () => {
    const { rpc } = fakeServer();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    await startConnect(slot);
    await slot.behavior.emitRealtime(AUTH, device({ status: "expired" }));
    expect((await slot.findByRole("alert")).textContent).toContain("expired");
    expect(slot.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows server errors (start and session) with Try again, without token-shaped text", async () => {
    const { rpc } = fakeServer({
      startDeviceConnect: () => {
        throw new Error("Mesh URL must use https");
      },
    });
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    fireEvent.click(await enabledButton(slot, "Connect with browser"));
    expect((await slot.findByRole("alert")).textContent).toContain("Mesh URL must use https");
    expect(slot.getByRole("button", { name: "Try again" })).toBeTruthy();
    slot.lifecycle.unmount();

    const { rpc: rpc2 } = fakeServer();
    const s2 = renderSlot(await panel(), { subPath: "" }, { rpc: rpc2 });
    await startConnect(s2);
    await s2.behavior.emitRealtime(AUTH, device({ status: "error", error: `poll failed for ${SECRET}` }));
    const alert = await s2.findByRole("alert");
    expect(alert.textContent).toContain("poll failed");
    expect(s2.container.innerHTML).not.toContain(SECRET);
  });

  it("treats a lost session on poll as an error with Try again, not a loop", async () => {
    const { rpc } = fakeServer({
      startDeviceConnect: () => device({ intervalSeconds: 0.25 }),
      pollDeviceConnect: () => {
        throw new Error("Unknown device connect session.");
      },
    });
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    await startConnect(slot);
    expect((await slot.findByRole("alert", {}, { timeout: 3000 })).textContent).toContain("Unknown device connect session.");
    const n = calls(slot, "pollDeviceConnect").length;
    await new Promise((r) => setTimeout(r, 600));
    expect(calls(slot, "pollDeviceConnect")).toHaveLength(n);
  });

  it("keeps the pending code across a remount of the panel and forgets it once finished", async () => {
    const { rpc } = fakeServer();
    const first = renderSlot(await panel(), { subPath: "" }, { rpc });
    fireEvent.change(await first.findByLabelText("Mesh URL"), { target: { value: "https://mesh.example.test" } });
    await startConnect(first);
    expect(calls(first, "startDeviceConnect").map((c) => c.input)).toEqual([{ baseUrl: "https://mesh.example.test" }]);
    first.lifecycle.unmount();

    const again = renderSlot(await panel(), { subPath: "" }, { rpc });
    expect((await again.findByTestId("mesh-user-code")).textContent).toBe("ABCD-1234");
    // the field shows the Mesh the code belongs to, not the default
    expect((again.getByLabelText("Mesh URL") as HTMLInputElement).value).toBe("https://mesh.example.test");
    expect(calls(again, "pollDeviceConnect").map((c) => c.input)).toEqual([{ sessionId: "sess-1" }]);
    expect(calls(again, "startDeviceConnect")).toHaveLength(0);

    await again.behavior.emitRealtime(AUTH, device({ status: "denied" }));
    expect((await again.findByRole("alert")).textContent).toContain("denied in Mesh");
    again.lifecycle.unmount();

    // finished sessions are not restored
    const third = renderSlot(await panel(), { subPath: "" }, { rpc });
    expect(await third.findByRole("button", { name: "Connect with browser" })).toBeTruthy();
    expect(calls(third, "pollDeviceConnect")).toHaveLength(0);
  });

  it("Cancel calls cancelDeviceConnect and ignores later events of that session", async () => {
    const { rpc } = fakeServer();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    await startConnect(slot);

    // an event for another session never touches this one
    await slot.behavior.emitRealtime(AUTH, device({ sessionId: "someone-else", status: "denied" }));
    expect(slot.getByTestId("mesh-user-code")).toBeTruthy();
    expect(slot.queryByRole("alert")).toBeNull();

    fireEvent.click(slot.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls(slot, "cancelDeviceConnect").map((c) => c.input)).toEqual([null]));
    expect(await slot.findByRole("button", { name: "Connect with browser" })).toBeTruthy();
    expect(slot.queryByTestId("mesh-user-code")).toBeNull();

    await slot.behavior.emitRealtime(AUTH, device({ status: "denied" }));
    expect(slot.queryByRole("alert")).toBeNull();
    expect(slot.queryByRole("tablist")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("Connect with API key (manual fallback)", () => {
  function spyConsole() {
    return (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  }
  function logged(spies: ReturnType<typeof spyConsole>) {
    return JSON.stringify(spies.flatMap((s) => s.mock.calls));
  }

  it("connects with URL + key, no workspace id, and the key never stays in the DOM or logs", async () => {
    const spies = spyConsole();
    const { rpc } = fakeServer();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    expect((await slot.findByText("Or connect with API key manually")).tagName).toBe("SUMMARY");
    const key = slot.getByLabelText("API key") as HTMLInputElement;
    expect(key.type).toBe("password");

    fireEvent.change(slot.getByLabelText("Mesh URL"), { target: { value: "https://mesh.example.invalid" } });
    const submit = await enabledButton(slot, "Connect with key");
    fireEvent.change(key, { target: { value: `  ${SECRET}  ` } });
    fireEvent.click(submit);

    expect(key.value).toBe("");
    await waitFor(() => expect(calls(slot, "connectWithToken")).toHaveLength(1));
    expect(calls(slot, "connectWithToken")[0]!.input).toEqual({ baseUrl: "https://mesh.example.invalid", apiKey: SECRET });
    expect(await slot.findByRole("tab", { name: /Inbox/ })).toBeTruthy();
    expect(slot.getByTestId("mesh-connection").textContent).toBe("Connected · Acme");
    expect(slot.container.innerHTML).not.toContain(SECRET);
    expect(slot.container.innerHTML).not.toContain("mpat_live");
    expect(logged(spies)).not.toContain(SECRET);
  });

  it("a rejected key shows a redacted error and clears the field", async () => {
    const spies = spyConsole();
    const { rpc } = fakeServer({
      connectWithToken: ({ apiKey }: { apiKey: string }) => {
        throw new Error(`Mesh API 401: token ${apiKey} is revoked`);
      },
    });
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    const key = (await slot.findByLabelText("API key")) as HTMLInputElement;
    const submit = await enabledButton(slot, "Connect with key");
    fireEvent.change(key, { target: { value: SECRET } });
    fireEvent.click(submit);

    const alert = await slot.findByRole("alert");
    expect(alert.textContent).toContain("Mesh API 401");
    expect(alert.textContent).toContain("[redacted]");
    expect(key.value).toBe("");
    expect(slot.container.innerHTML).not.toContain(SECRET);
    expect(slot.queryByRole("tablist")).toBeNull();
    expect(logged(spies)).not.toContain(SECRET);
  });

  it("an empty key is not sent", async () => {
    const { rpc } = fakeServer();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    fireEvent.click(await enabledButton(slot, "Connect with key"));
    expect((await slot.findByRole("alert")).textContent).toBe("Paste an API key first.");
    expect(calls(slot, "connectWithToken")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe("connected bar", () => {
  it("shows the workspace and Disconnect returns to the connect form", async () => {
    const { rpc } = fakeServer({}, true);
    const slot = renderSlot(await panel(), { subPath: "inbox" }, { rpc });
    await waitFor(() => expect(slot.getByTestId("mesh-connection").textContent).toBe("Connected · Acme"));
    expect(slot.getByRole("tablist")).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(calls(slot, "disconnect").map((c) => c.input)).toEqual([null]));
    expect(await slot.findByRole("heading", { name: "Connect EVC Mesh" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "Connect with browser" })).toBeTruthy();
    expect(slot.queryByRole("tablist")).toBeNull();
    expect(slot.queryByTestId("mesh-connection")).toBeNull();
  });

  it("falls back to the workspace id without a name, and keeps the tabs when Disconnect fails", async () => {
    const { rpc } = fakeServer(
      {
        status: () => status({ workspaceName: null }),
        disconnect: () => {
          throw new Error("Mesh API 503");
        },
      },
      true,
    );
    const slot = renderSlot(await panel(), { subPath: "inbox" }, { rpc });
    await waitFor(() => expect(slot.getByTestId("mesh-connection").textContent).toBe(`Connected · ${WS}`));
    fireEvent.click(slot.getByRole("button", { name: "Disconnect" }));
    expect((await slot.findByRole("alert")).textContent).toContain("Mesh API 503");
    expect(slot.getByRole("tablist")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
describe("switching the connection", () => {
  const WS_B = "66666666-6666-4666-8666-666666666666";
  const DOC_A = "77777777-7777-4777-8777-777777777777";

  /** A connected server whose workspace flips between A and B; reads answer for the current one. */
  function twoWorkspaces() {
    const server = { ws: "A" as "A" | "B" };
    const { rpc } = fakeServer(
      {
        status: () => (server.ws === "A" ? status({ workspaceName: "Workspace A" }) : status({ workspaceId: WS_B, workspaceName: "Workspace B" })),
        listTasks: () => ({ tasks: [{ ...workingTask, title: `Card in ${server.ws}` }] }),
        searchDocs: () => ({
          docs: [{ id: DOC_A, projectId: PROJECT, title: `Spec in ${server.ws}`, slug: "spec", version: 1, updatedAt: null, url: `https://mesh.example.com/d/${DOC_A}` }],
        }),
        getDoc: () => ({ id: DOC_A, projectId: PROJECT, title: "Spec in A", slug: "spec", version: 1, updatedAt: null, url: `https://mesh.example.com/d/${DOC_A}`, body: "Body of the A spec." }),
      },
      true,
    );
    return { server, rpc };
  }

  async function switchToB(slot: RenderedSlot, server: { ws: "A" | "B" }) {
    server.ws = "B";
    await slot.behavior.emitRealtime(AUTH, { connected: true, workspaceId: WS_B });
    await waitFor(() => expect(slot.getByTestId("mesh-connection").textContent).toContain("Workspace B"));
  }

  it("drops the previous workspace's cards and search from Tasks", async () => {
    const { server, rpc } = twoWorkspaces();
    const slot = renderSlot(await panel(), { subPath: "tasks" }, { rpc });
    fireEvent.change(await slot.findByLabelText("Search"), { target: { value: "Card" } });
    expect(await slot.findByText("Card in A")).toBeTruthy();

    await switchToB(slot, server);
    expect(slot.queryByText("Card in A")).toBeNull();
    expect((slot.getByLabelText("Search") as HTMLInputElement).value).toBe("");
    expect(await slot.findByText("Pick a project or search")).toBeTruthy();

    fireEvent.change(slot.getByLabelText("Search"), { target: { value: "Card" } });
    expect(await slot.findByText("Card in B")).toBeTruthy();
    expect(calls(slot, "listTasks")).toHaveLength(2);
  });

  it("closes a document of the previous workspace in Docs", async () => {
    const { server, rpc } = twoWorkspaces();
    const slot = renderSlot(await panel(), { subPath: "docs" }, { rpc });
    await waitFor(() => expect(Array.from((slot.getByLabelText("Project") as HTMLSelectElement).options, (o) => o.value)).toContain(PROJECT));
    fireEvent.change(slot.getByLabelText("Project"), { target: { value: PROJECT } });
    fireEvent.change(slot.getByLabelText("Search documents"), { target: { value: "spec" } });
    fireEvent.click(await slot.findByRole("button", { name: /Spec in A/ }));
    expect(await slot.findByText("Body of the A spec.")).toBeTruthy();

    await switchToB(slot, server);
    expect(slot.queryByText("Body of the A spec.")).toBeNull();
    expect(slot.queryByText("Spec in A")).toBeNull();
    expect(await slot.findByText("Pick a project")).toBeTruthy();
  });
});

describe("global panel · BB project picker", () => {
  it("picks a BB project, binds the selected Mesh project and takes a card over into it", async () => {
    const bindings = new Map<string, { meshProjectId: string; meshProjectName: string }>([["bb-1", { meshProjectId: PROJECT_B, meshProjectName: "Spark" }]]);
    const { rpc } = fakeServer(
      {
        getProjectBinding: ({ bbProjectId }: { bbProjectId: string }) => {
          const b = bindings.get(bbProjectId);
          return { binding: b ? { bbProjectId, ...b, defaultAssigneeId: null, updatedAt: 1 } : null };
        },
        setProjectBinding: ({ bbProjectId, meshProjectId }: { bbProjectId: string; meshProjectId: string }) => {
          bindings.set(bbProjectId, { meshProjectId, meshProjectName: "Mesh" });
          return { binding: { bbProjectId, meshProjectId, meshProjectName: "Mesh", defaultAssigneeId: null, updatedAt: 2 } };
        },
        listTasks: () => ({ tasks: [workingTask] }),
        takeOverInBb: () => ({ threadId: "thread-take", taskId: TASK }),
      },
      true,
    );
    const slot = renderSlot(await panel(), { subPath: "tasks" }, { rpc, context: { projectId: null, threadId: null } });

    const bbSelect = (await slot.findByLabelText("BB project")) as HTMLSelectElement;
    await waitFor(() => expect(Array.from(bbSelect.options, (o) => o.textContent)).toEqual(["Pick a BB project", "Website", "Importer"]));
    expect(calls(slot, "listBbProjects")).toHaveLength(1);
    expect(slot.container.textContent).toContain("Pick the BB project where «Take over in BB» opens new threads.");

    fireEvent.change(bbSelect, { target: { value: "bb-2" } });
    await waitFor(() => expect(calls(slot, "getProjectBinding").map((c) => c.input)).toContainEqual({ bbProjectId: "bb-2" }));
    expect(await slot.findByText(/Importer has no Mesh project yet/)).toBeTruthy();
    expect((slot.getByRole("button", { name: "Bind" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(slot.getByLabelText("Project"), { target: { value: PROJECT } });
    const bind = await slot.findByRole("button", { name: "Bind to Mesh" });
    fireEvent.click(bind);
    await waitFor(() => expect(calls(slot, "setProjectBinding").map((c) => c.input)).toEqual([{ bbProjectId: "bb-2", meshProjectId: PROJECT }]));
    expect(await slot.findByText("Importer is bound to Mesh.")).toBeTruthy();
    expect((slot.getByRole("button", { name: "Bind to Mesh" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(await slot.findByRole("button", { name: /Take over in BB/ }));
    await waitFor(() => expect(calls(slot, "takeOverInBb").map((c) => c.input)).toEqual([{ taskId: TASK, bbProjectId: "bb-2" }]));
    await waitFor(() => expect(slot.inspection.navigateCalls).toContainEqual({ method: "toThread", threadId: "thread-take" }));
  });

  it("an already bound BB project preselects its Mesh project; Docs has the picker too", async () => {
    const { rpc } = fakeServer(
      {
        listBbProjects: () => ({ projects: [{ id: "bb-1", name: "Website" }] }),
        getProjectBinding: ({ bbProjectId }: { bbProjectId: string }) => ({
          binding: { bbProjectId, meshProjectId: PROJECT_B, meshProjectName: "Spark", defaultAssigneeId: null, updatedAt: 1 },
        }),
      },
      true,
    );
    const slot = renderSlot(await panel(), { subPath: "docs" }, { rpc, context: { projectId: null, threadId: null } });
    // one BB project: picked without a click
    await waitFor(() => expect((slot.getByLabelText("BB project") as HTMLSelectElement).value).toBe("bb-1"));
    await waitFor(() => expect((slot.getByLabelText("Project") as HTMLSelectElement).value).toBe(PROJECT_B));
    expect(await slot.findByText("Website is bound to Spark.")).toBeTruthy();
  });

  it("shows a BB projects error and stays usable", async () => {
    const { rpc } = fakeServer(
      {
        listBbProjects: () => {
          throw new Error("BB projects unavailable");
        },
      },
      true,
    );
    const slot = renderSlot(await panel(), { subPath: "tasks" }, { rpc, context: { projectId: null, threadId: null } });
    expect((await slot.findByRole("alert")).textContent).toBe("Could not load BB projects: BB projects unavailable");
    expect(slot.getByLabelText("Project")).toBeTruthy();
  });

  it("inside a BB project there is no picker and listBbProjects is never called", async () => {
    const { rpc } = fakeServer({ listTasks: () => ({ tasks: [workingTask] }) }, true);
    const slot = renderSlot(await panel(), { subPath: "tasks" }, { rpc, context: { projectId: "bb-ctx", threadId: null } });
    await waitFor(() => expect(calls(slot, "getProjectBinding").map((c) => c.input)).toContainEqual({ bbProjectId: "bb-ctx" }));
    // positive control: the tab is fully rendered
    expect(await slot.findByLabelText("Project")).toBeTruthy();
    expect(slot.queryByLabelText("BB project")).toBeNull();
    expect(calls(slot, "listBbProjects")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe("Mesh URL: no default address", () => {
  const MESH_RPCS = ["checkMeshUrl", "startDeviceConnect", "connectWithToken"];
  const meshCalls = (slot: RenderedSlot) => slot.inspection.rpcCalls.filter((c) => MESH_RPCS.includes(c.method));
  const settle = () => new Promise((r) => setTimeout(r, 700)); // past the typing debounce
  const fresh = () => fakeServer({ status: () => notConfigured({ meshBaseUrl: null }) });

  it("no saved URL: the field is empty, both ways to connect are disabled and nothing reaches Mesh", async () => {
    const { rpc } = fresh();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    const url = (await slot.findByLabelText("Mesh URL")) as HTMLInputElement;
    expect(url.value).toBe("");
    expect(url.placeholder).toBe("https://mesh.example.com");
    expect(slot.getByText("The address of your Mesh.")).toBeTruthy();
    const browser = slot.getByRole("button", { name: "Connect with browser" }) as HTMLButtonElement;
    const withKey = slot.getByRole("button", { name: "Connect with key" }) as HTMLButtonElement;
    const key = slot.getByLabelText("API key") as HTMLInputElement;
    expect(browser.disabled).toBe(true);
    expect(withKey.disabled).toBe(true);
    expect(key.disabled).toBe(true);

    fireEvent.click(browser);
    fireEvent.click(withKey);
    fireEvent.submit(slot.getByRole("form", { name: "Connect with API key" }));
    await settle();
    expect(meshCalls(slot)).toEqual([]);
    expect(slot.queryByTestId("mesh-user-code")).toBeNull();
    expect(slot.container.innerHTML).not.toContain("entire.host");
  });

  it("a non-https address is refused on the spot; a Mesh that answers enables both", async () => {
    const { rpc } = fresh();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    const url = (await slot.findByLabelText("Mesh URL")) as HTMLInputElement;
    const browser = slot.getByRole("button", { name: "Connect with browser" }) as HTMLButtonElement;

    fireEvent.change(url, { target: { value: "http://mesh.example.com" } });
    expect((await slot.findByText(/must use https/)).textContent).toBeTruthy();
    for (const local of ["http://localhost:43123", "http://127.0.0.1:43123"]) {
      fireEvent.change(url, { target: { value: local } });
      expect(slot.getByText("Mesh URL must use https://.")).toBeTruthy();
      expect(browser.disabled, local).toBe(true);
    }
    fireEvent.change(url, { target: { value: "mesh.example.com" } });
    expect((await slot.findByText(/full address/)).textContent).toBeTruthy();
    await settle();
    expect(meshCalls(slot)).toEqual([]);
    expect(browser.disabled).toBe(true);

    fireEvent.change(url, { target: { value: "https://mesh.example.com " } });
    await waitFor(() => expect(browser.disabled).toBe(false));
    expect(calls(slot, "checkMeshUrl").map((c) => c.input)).toEqual([{ baseUrl: "https://mesh.example.com" }]);
    expect(slot.getByText("Mesh found at this address.")).toBeTruthy();
    expect((slot.getByLabelText("API key") as HTMLInputElement).disabled).toBe(false);
    expect((slot.getByRole("button", { name: "Connect with key" }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(browser);
    await slot.findByTestId("mesh-user-code");
    expect(calls(slot, "startDeviceConnect").map((c) => c.input)).toEqual([{ baseUrl: "https://mesh.example.com" }]);
  });

  it("a server that is not a Mesh keeps them disabled and says why; editing a checked URL locks them again", async () => {
    const { rpc } = fakeServer({
      status: () => notConfigured({ meshBaseUrl: null }),
      checkMeshUrl: ({ baseUrl }: { baseUrl: string }) =>
        baseUrl.includes("wiki")
          ? { ok: false, baseUrl: null, reason: "No Mesh answered at https://wiki.example.com." }
          : { ok: true, baseUrl, reason: null },
    });
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    const url = (await slot.findByLabelText("Mesh URL")) as HTMLInputElement;
    const browser = slot.getByRole("button", { name: "Connect with browser" }) as HTMLButtonElement;

    fireEvent.change(url, { target: { value: "https://wiki.example.com" } });
    expect((await slot.findByText("No Mesh answered at https://wiki.example.com.")).textContent).toBeTruthy();
    expect(browser.disabled).toBe(true);
    expect((slot.getByLabelText("API key") as HTMLInputElement).disabled).toBe(true);

    fireEvent.change(url, { target: { value: "https://mesh.example.com" } });
    await waitFor(() => expect(browser.disabled).toBe(false));
    fireEvent.change(url, { target: { value: "https://mesh.example.co" } });
    expect(browser.disabled).toBe(true); // locked at once, before the new check answers
    fireEvent.click(browser);
    expect(calls(slot, "startDeviceConnect")).toHaveLength(0);
  });

  it("returning to an address that passed before locks the buttons until it is checked again", async () => {
    const { rpc } = fresh();
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    const url = (await slot.findByLabelText("Mesh URL")) as HTMLInputElement;
    const browser = slot.getByRole("button", { name: "Connect with browser" }) as HTMLButtonElement;
    const checksOf = (u: string) => calls(slot, "checkMeshUrl").filter((c) => (c.input as { baseUrl: string }).baseUrl === u).length;

    fireEvent.change(url, { target: { value: "https://mesh.example.com" } });
    await waitFor(() => expect(browser.disabled).toBe(false));
    expect(checksOf("https://mesh.example.com")).toBe(1);

    fireEvent.change(url, { target: { value: "https://other.example.com" } });
    fireEvent.change(url, { target: { value: "https://mesh.example.com" } });
    // the earlier answer for the same text does not count for this edit
    expect(browser.disabled).toBe(true);
    expect((slot.getByLabelText("API key") as HTMLInputElement).disabled).toBe(true);
    expect(slot.getByText("Checking the address…")).toBeTruthy();
    fireEvent.click(browser);
    expect(calls(slot, "startDeviceConnect")).toHaveLength(0);

    await waitFor(() => expect(browser.disabled).toBe(false));
    expect(checksOf("https://mesh.example.com")).toBe(2);
    expect(checksOf("https://other.example.com")).toBe(0); // superseded before its pause ended
  });

  it("a saved URL is pre-filled and checked once when the form opens", async () => {
    const { rpc } = fakeServer({ status: () => notConfigured({ meshBaseUrl: "https://mesh.example.com" }) });
    const slot = renderSlot(await panel(), { subPath: "" }, { rpc });
    const url = (await slot.findByLabelText("Mesh URL")) as HTMLInputElement;
    expect(url.value).toBe("https://mesh.example.com");
    await enabledButton(slot, "Connect with browser");
    await settle();
    expect(calls(slot, "checkMeshUrl").map((c) => c.input)).toEqual([{ baseUrl: "https://mesh.example.com" }]);
  });
});
