// Shared RPC contract and normalized data shapes for the EVC Mesh plugin.
//
// Everything here is plugin-normalized: raw Mesh responses are parsed and
// stripped in src/client/mesh-api.ts, so these shapes never carry checkout
// tokens, emails, presigned URLs, custom fields or the API key. app.tsx imports
// only types from this module.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SHORT_ID_RE = /^[0-9a-f]{6,12}$/i;
export const SLUG_RE = /^[a-z0-9_-]{1,64}$/;

export const uuid = z.string().regex(UUID_RE, "expected a UUID");
/** A Mesh task reference: full UUID, 6–12 hex short id, optionally `#`-prefixed. */
export const taskRef = z
  .string()
  .trim()
  .regex(
    /^#?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{6,12})$/i,
    "expected a task UUID or 6–12 hex short id",
  );

/** Canonical form of a taskRef: no `#`, lowercase. */
export function normTaskRef(ref: string): string {
  return ref.trim().replace(/^#/, "").toLowerCase();
}

export const statusCategory = z.enum(["backlog", "todo", "in_progress", "review", "done", "cancelled", "triage"]);
export const priority = z.enum(["urgent", "high", "medium", "low", "none"]);
export const runtimeKind = z.enum(["working", "waiting", "queued", "stopped"]);
export const fleetNotifyMode = z.enum(["badge-only", "thread-note", "thread-message"]);
export type FleetNotifyMode = z.infer<typeof fleetNotifyMode>;

export const taskSummary = z.object({
  taskId: uuid,
  shortId: z.string(),
  projectId: uuid,
  title: z.string(),
  statusId: z.string().nullable(),
  statusSlug: z.string().nullable(),
  statusName: z.string().nullable(),
  statusCategory: statusCategory.nullable(),
  priority: priority.nullable(),
  assigneeId: z.string().nullable(),
  assigneeType: z.string().nullable(),
  assigneeName: z.string().nullable(),
  runtimeKind: runtimeKind.nullable(),
  humanGate: z.boolean(),
  humanGateClass: z.string().nullable(),
  humanGateArmedAt: z.string().nullable(),
  gateReason: z.string().nullable(),
  recommendedDefault: z.string().nullable(),
  labels: z.array(z.string()),
  updatedAt: z.string().nullable(),
  url: z.string(),
});
export type TaskSummary = z.infer<typeof taskSummary>;

export const comment = z.object({
  id: z.string(),
  authorName: z.string().nullable(),
  body: z.string(),
  createdAt: z.string().nullable(),
});
export type MeshComment = z.infer<typeof comment>;

export const dependencyEdge = z.object({
  /** "outgoing": this card waits on `taskId`; "incoming": `taskId` waits on this card. */
  direction: z.enum(["outgoing", "incoming"]),
  taskId: uuid,
  shortId: z.string(),
  title: z.string().nullable(),
  condition: z.string().nullable(),
  met: z.boolean(),
  url: z.string(),
});
export type DependencyEdge = z.infer<typeof dependencyEdge>;

export const vcsLink = z.object({
  id: z.string(),
  provider: z.string().nullable(),
  linkType: z.string().nullable(),
  externalId: z.string().nullable(),
  title: z.string().nullable(),
  status: z.string().nullable(),
  pipelineStatus: z.string().nullable(),
  /** http(s) only; anything else is dropped during normalization. */
  url: z.string(),
});
export type VcsLink = z.infer<typeof vcsLink>;

export const taskDetail = taskSummary.extend({
  description: z.string().nullable(),
  comments: z.array(comment),
  dependencies: z.array(dependencyEdge),
  vcsLinks: z.array(vcsLink),
});
export type TaskDetail = z.infer<typeof taskDetail>;

export const project = z.object({ id: uuid, name: z.string(), slug: z.string().nullable() });
export type MeshProject = z.infer<typeof project>;

export const docSummary = z.object({
  id: uuid,
  projectId: uuid,
  title: z.string(),
  slug: z.string().nullable(),
  version: z.number().nullable(),
  updatedAt: z.string().nullable(),
  url: z.string(),
});
export type DocSummary = z.infer<typeof docSummary>;
export const docDetail = docSummary.extend({ body: z.string() });
export type DocDetail = z.infer<typeof docDetail>;

export const projectBinding = z.object({
  bbProjectId: z.string(),
  meshProjectId: uuid,
  meshProjectName: z.string().nullable(),
  defaultAssigneeId: z.string().nullable(),
  updatedAt: z.number(),
});

export const threadBinding = z.object({
  threadId: z.string(),
  taskId: z.string().nullable(),
  docId: z.string().nullable(),
  updatedAt: z.number(),
  task: taskSummary.nullable(),
});

/** Thread chip data: the linked card (if cached) or doc of one BB thread. */
export const threadChip = z.object({
  taskId: z.string().nullable(),
  docId: z.string().nullable(),
  task: taskSummary.nullable(),
});
export type ThreadChip = z.infer<typeof threadChip>;

export const statusOutput = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  /** The saved Mesh URL; null until the user enters one (there is no default). */
  meshBaseUrl: z.string().nullable(),
  /** Why the plugin is not configured (no Mesh URL, no key, key rejected); null once it is. */
  configError: z.string().nullable(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  user: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  tokenKind: z.enum(["user_pat", "agent_key", "oauth", "jwt", "unknown", "none"]),
  scopes: z.array(z.string()),
  canAnswerHumanGate: z.boolean(),
  canAnswerReason: z.string().nullable(),
  fleetNotifyMode,
  pollIntervalSeconds: z.number(),
  lastSyncAt: z.number().nullable(),
  lastSyncError: z.string().nullable(),
  inboxCount: z.number(),
  activeWatches: z.number(),
});
export type StatusOutput = z.infer<typeof statusOutput>;

export const deviceConnectStatus = z.enum(["pending", "approved", "denied", "expired", "cancelled", "error"]);
export type DeviceConnectStatus = z.infer<typeof deviceConnectStatus>;

/** Sanitized RFC 8628 Device Flow state: strictly no device_code, token, mpat_, or user_email. */
export const deviceConnectState = z.object({
  sessionId: z.string(),
  status: deviceConnectStatus,
  userCode: z.string(),
  verificationUri: z.string(),
  verificationUriComplete: z.string(),
  expiresAt: z.string(),
  intervalSeconds: z.number(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  error: z.string().nullable(),
});
export type DeviceConnectState = z.infer<typeof deviceConnectState>;

export const bbProject = z.object({
  id: z.string(),
  name: z.string(),
});
export type BbProjectSummary = z.infer<typeof bbProject>;

export const syncResult = z.object({
  ok: z.boolean(),
  inboxCount: z.number(),
  activeTasks: z.number(),
  watchesChecked: z.number(),
  notificationsSent: z.number(),
  linkedRefreshed: z.number(),
  error: z.string().nullable(),
  at: z.number(),
});
export type SyncResult = z.infer<typeof syncResult>;

export const fleetPulse = z.object({
  working: z.number(),
  waiting: z.number(),
  humanGate: z.number(),
  agents: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.string().nullable(),
      isStale: z.boolean(),
      currentTaskId: z.string().nullable(),
    }),
  ),
  topTasks: z.array(taskSummary),
  watches: z.array(
    z.object({
      taskId: z.string(),
      originThreadId: z.string(),
      lastStatusSlug: z.string().nullable(),
      lastRuntimeKind: z.string().nullable(),
      active: z.boolean(),
    }),
  ),
});
export type FleetPulse = z.infer<typeof fleetPulse>;

const trimmed = (max: number) => z.string().trim().min(1).max(max);

export const createTaskInput = z.object({
  projectId: uuid.optional(),
  bbProjectId: z.string().optional(),
  title: trimmed(300),
  description: z.string().max(60_000).optional(),
  priority: priority.optional(),
  assigneeId: uuid.optional(),
  labels: z.array(z.string().regex(/^[a-z0-9:_.-]{1,64}$/i)).max(20).optional(),
  threadId: z.string().max(200).optional(),
});
export type CreateTaskInput = z.infer<typeof createTaskInput>;

export const rpcContract = defineRpcContract({
  status: { input: z.null(), output: statusOutput },
  syncNow: { input: z.null(), output: syncResult },
  listProjects: { input: z.null(), output: z.object({ projects: z.array(project) }) },
  getProjectBinding: {
    input: z.object({ bbProjectId: z.string().min(1) }),
    output: z.object({ binding: projectBinding.nullable() }),
  },
  setProjectBinding: {
    input: z.object({
      bbProjectId: z.string().min(1),
      meshProjectId: uuid,
      defaultAssigneeId: uuid.nullable().optional(),
    }),
    output: z.object({ binding: projectBinding }),
  },
  listInbox: { input: z.null(), output: z.object({ items: z.array(taskSummary), canAnswerHumanGate: z.boolean() }) },
  answerHumanGate: {
    input: z.object({
      taskId: taskRef,
      answer: trimmed(10_000),
      decision: z.string().trim().max(2_000).optional(),
    }),
    output: z.object({ ok: z.boolean(), taskId: z.string(), method: z.enum(["decision", "comment"]) }),
  },
  listTasks: {
    input: z
      .object({
        projectId: uuid.optional(),
        bbProjectId: z.string().optional(),
        status: z.string().regex(/^[a-z0-9_,-]{1,200}$/).optional(),
        assigneeId: uuid.optional(),
        search: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      })
      .nullable(),
    output: z.object({ tasks: z.array(taskSummary) }),
  },
  getTask: { input: z.object({ taskId: taskRef }), output: taskDetail },
  createTask: { input: createTaskInput, output: taskSummary },
  addComment: {
    input: z.object({ taskId: taskRef, body: trimmed(20_000) }),
    output: z.object({ ok: z.boolean(), commentId: z.string().nullable() }),
  },
  searchDocs: {
    input: z.object({
      query: trimmed(200),
      projectId: uuid.optional(),
      bbProjectId: z.string().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    output: z.object({ docs: z.array(docSummary) }),
  },
  getDoc: { input: z.object({ docId: uuid }), output: docDetail },
  upsertDoc: {
    input: z.object({
      docId: uuid.optional(),
      projectId: uuid.optional(),
      bbProjectId: z.string().optional(),
      title: trimmed(300).optional(),
      body: z.string().max(500_000).optional(),
      appendBody: z.string().max(500_000).optional(),
      baseVersion: z.number().int().optional(),
    }),
    output: docSummary,
  },
  linkThread: {
    input: z.object({
      threadId: z.string().min(1).max(200),
      taskId: taskRef.optional(),
      docId: uuid.optional(),
    }),
    output: threadBinding,
  },
  getThreadBinding: {
    input: z.object({ threadId: z.string().min(1).max(200) }),
    output: z.object({ binding: threadBinding.nullable() }),
  },
  threadBindings: {
    // Keyed batch read for thread-row chips: every requested key is present.
    input: z.object({ keys: z.array(z.string().min(1).max(200)).max(500) }),
    output: z.record(z.string(), threadChip.nullable()),
  },
  watchTask: {
    input: z.object({ threadId: z.string().min(1).max(200), taskId: taskRef }),
    output: z.object({ taskId: z.string(), watching: z.boolean() }),
  },
  sendTaskToFleet: {
    // An existing card: drop no-runner so the Runner queue takes it, and follow it from this thread.
    input: z.object({ threadId: z.string().min(1).max(200), taskId: taskRef }),
    output: z.object({ task: taskSummary, watching: z.boolean(), released: z.boolean() }),
  },
  sendToFleet: {
    input: z.object({
      threadId: z.string().min(1).max(200),
      payload: createTaskInput.omit({ threadId: true }),
    }),
    output: z.object({ task: taskSummary, watching: z.boolean() }),
  },
  takeOverInBb: {
    input: z.object({ taskId: taskRef, bbProjectId: z.string().min(1).optional() }),
    output: z.object({ threadId: z.string(), taskId: z.string() }),
  },
  getFleetPulse: { input: z.null(), output: fleetPulse },
  startDeviceConnect: {
    input: z.object({ baseUrl: z.string().max(500).optional() }).nullable(),
    output: deviceConnectState,
  },
  pollDeviceConnect: {
    input: z.object({ sessionId: z.string().min(1).max(200) }),
    output: deviceConnectState,
  },
  cancelDeviceConnect: {
    input: z.null(),
    output: z.object({ ok: z.boolean() }),
  },
  /** Is this address a Mesh? GET <url>/api/v1/version; nothing is saved. */
  checkMeshUrl: {
    input: z.object({ baseUrl: z.string().max(500) }),
    output: z.object({ ok: z.boolean(), baseUrl: z.string().nullable(), reason: z.string().nullable() }),
  },
  connectWithToken: {
    input: z.object({
      baseUrl: z.string().max(500).optional(),
      apiKey: z.string().trim().min(1).max(500),
    }),
    output: statusOutput,
  },
  disconnect: {
    input: z.null(),
    output: z.object({ ok: z.boolean(), revoked: z.boolean() }),
  },
  listBbProjects: {
    input: z.null(),
    output: z.object({ projects: z.array(bbProject) }),
  },
});
export type RpcContract = typeof rpcContract;

/** Realtime channels the server publishes on. */
export const CHANNELS = {
  auth: "mesh.auth.updated",
  inbox: "mesh.inbox.updated",
  task: "mesh.task.updated",
  fleet: "mesh.fleet.updated",
} as const;
