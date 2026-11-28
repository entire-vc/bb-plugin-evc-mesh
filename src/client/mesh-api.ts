// EVC Mesh REST client (contract: spec §3.2, verified by M0 against evc-mesh 563f1b9c2).
//
// Boundary rules:
// - Every response is parsed with a Zod object schema, which strips unknown
//   keys. checkout_token / checkout_session_id / checkout_request_id, email,
//   custom_fields and presigned URLs are therefore never read past this file.
// - The API key travels only in the Authorization (or X-Agent-Key) header and
//   is redacted from every error message.
// - Runner-exclusive and destructive operations (checkout, extend checkout,
//   release, task delete) are not implemented and are refused by assertAllowed().
// - Plain global fetch: Node's fetch does not route through HTTP(S)_PROXY, so
//   *.entire.host goes direct as the Mini network requires (NO_PROXY honoured
//   by construction). Timeout 10s (15s for /context), Retry-After on 429.
import { z } from "zod";
import { SLUG_RE, UUID_RE, type DependencyEdge, type DocDetail, type DocSummary, type MeshComment, type MeshProject, type TaskDetail, type TaskSummary, type VcsLink } from "../contracts";
import { redact, scrubSecrets, scrubText, safeBaseUrl, safeHttpUrl, taskUrl } from "../security";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const CONTEXT_TIMEOUT_MS = 15_000;

export class MeshApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errorCode: string | null = null,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "MeshApiError";
  }
}

export type TokenKind = "user_pat" | "agent_key" | "oauth" | "jwt" | "unknown" | "none";

export function tokenKind(apiKey: string | undefined): TokenKind {
  if (!apiKey) return "none";
  if (apiKey.startsWith("mpat_")) return "user_pat";
  if (apiKey.startsWith("agk_")) return "agent_key";
  if (apiKey.startsWith("mot_")) return "oauth";
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(apiKey)) return "jwt";
  return "unknown";
}

// ---- forbidden operations ------------------------------------------------
const FORBIDDEN: Array<{ method: string | null; re: RegExp; why: string }> = [
  { method: null, re: /^\/tasks\/[^/]+\/checkout(\/|$)/, why: "checkout is Runner-exclusive" },
  { method: null, re: /^\/tasks\/[^/]+\/(extend|release)(-checkout)?(\/|$)/, why: "checkout is Runner-exclusive" },
  { method: "DELETE", re: /^\/tasks\/[^/]+$/, why: "task deletion is not allowed from BB" },
  { method: null, re: /^\/tasks\/[^/]+\/human-gate$/, why: "a gate is closed only by a recorded decision" },
];

export function assertAllowed(method: string, path: string): void {
  const p = path.split("?")[0] ?? path;
  for (const f of FORBIDDEN) {
    if ((f.method === null || f.method === method) && f.re.test(p)) {
      throw new MeshApiError(`refused: ${method} ${p} (${f.why})`, 0, "forbidden_operation");
    }
  }
}

// ---- wire schemas (unknown keys stripped) --------------------------------
const nstr = z.string().nullable().optional();
/** Mesh ids are UUIDs; anything else is refused before it can reach agent text or a URL. */
const uuid = z.string().regex(UUID_RE);
const nuuid = uuid.nullable().optional();
/** Names, titles, labels and gate text: emails, presigned URLs and checkout values are scrubbed before anything stores or shows them. */
const text = z.string().transform(scrubText);
const ntext = z.string().transform(scrubText).nullable().optional();
/** Descriptions, comment and doc bodies keep working emails and plain links; only credentials are scrubbed. */
const body = z.string().transform(scrubSecrets);
const nbody = z.string().transform(scrubSecrets).nullable().optional();
/** Timestamps and slugs are stored and printed as they are, so anything else becomes null. */
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const ndate = z.string().nullable().optional().transform((v) => (v && ISO_RE.test(v) ? v : null));
const nslug = z.string().nullable().optional().transform((v) => (v && SLUG_RE.test(v) ? v : null));
const wireTask = z.object({
  // Ids end up in agent-facing lines and URLs: anything but a UUID is refused.
  id: uuid,
  project_id: uuid,
  status_id: nuuid,
  status_category: nslug,
  title: text,
  description: nbody,
  priority: nslug,
  assignee_id: nuuid,
  assignee_type: nslug,
  assignee_name: ntext,
  labels: z.array(text).nullable().optional(),
  human_gate: z.boolean().optional(),
  human_gate_class: nslug,
  human_gate_armed_at: ndate,
  gate_reason: ntext,
  recommended_default: ntext,
  updated_at: ndate,
  runtime_state: z.object({ kind: z.string() }).nullable().optional(),
  // Only GET /tasks/:id carries it: the live "❓ Blocking" marker is the question a decision answers.
  human_gate_info: z.object({ marker_comment_id: nuuid }).nullable().optional(),
});
type WireTask = z.infer<typeof wireTask>;

const SYNC_PAGE_SIZE = 50;
const MAX_SYNC_PAGES = 20;

const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item).nullable(), has_more: z.boolean().optional(), total_count: z.number().optional() });

const wireStatus = z.object({ id: uuid, slug: z.string(), name: text, category: z.string() });
const wireWorkspace = z.object({ id: uuid, name: text });
const wireProject = z.object({ id: uuid, name: text, slug: nslug, is_archived: z.boolean().optional() });
const wireUser = z.object({ id: uuid, name: ntext, username: ntext });
const wireTokenSelf = z.object({
  user_id: uuid,
  workspace_id: uuid,
  scopes: z.array(z.string()),
  label: ntext,
  expires_at: ndate,
});
export type TokenSelfInfo = z.output<typeof wireTokenSelf>;
const safeUrlField = z.string().min(1).superRefine((v, ctx) => {
  try {
    safeHttpUrl(v);
  } catch {
    ctx.addIssue({ code: "custom", message: "invalid url" });
  }
}).transform((v) => safeHttpUrl(v));
const wireDeviceStart = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1).max(64),
  verification_uri: safeUrlField,
  verification_uri_complete: safeUrlField,
  expires_in: z.number().positive(),
  interval: z.number().positive(),
});
const wireDevicePollApproved = z.object({
  status: z.literal("approved"),
  token: z.string().min(1),
  workspace_id: uuid,
  workspace_name: ntext,
  scopes: z.array(z.string()).optional(),
});
const wireDevicePollWait = z.object({
  status: z.enum(["authorization_pending", "slow_down"]).optional(),
  interval: z.number().positive().optional(),
});
const wireComment = z.object({ id: uuid, body: body, author_name: ntext, created_at: ndate });
const wireDoc = z.object({
  id: uuid,
  project_id: uuid,
  title: text,
  slug: nslug,
  version: z.number().nullable().optional(),
  updated_at: ndate,
  body: nbody,
});
const wireDocHit = z.object({ id: uuid, project_id: uuid, title: text, slug: nslug });
const wireAgentStatus = z.object({
  agents: z
    .array(
      z.object({
        id: uuid,
        name: text,
        status: nslug,
        is_stale: z.boolean().optional(),
        current_task_id: nuuid,
      }),
    )
    .nullable(),
});
const wireDependency = z.object({
  task_id: z.string(),
  depends_on_task_id: z.string(),
  condition: nstr,
  condition_met_at: nstr,
  related_task_title: nstr,
});
const wireDependencies = z.object({
  outgoing: z.array(wireDependency).nullable().optional(),
  incoming: z.array(wireDependency).nullable().optional(),
});
const wireVcsLink = z.object({
  id: z.string(),
  provider: nstr,
  link_type: nstr,
  external_id: nstr,
  url: z.string(),
  title: nstr,
  status: nstr,
  pipeline_status: nstr,
});
const wireVcsLinks = z.object({ vcs_links: z.array(wireVcsLink).nullable().optional() });
const wireError = z.object({ message: z.string().optional(), error_code: z.string().optional() });

export interface StatusInfo {
  slug: string;
  name: string;
  category: string;
}

export interface MeshApiOptions {
  baseUrl: string;
  apiKey: string;
  workspaceId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Max automatic retries of a 429 that carries Retry-After (default 1). */
  maxRateLimitRetries?: number;
  /** Upper bound on a Retry-After sleep (ms); longer waits fail fast instead. */
  maxRetryAfterMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * Called when Mesh answers 401 to this client's key (revoked or expired), before the
   * request throws. Only 401: 403 (scope), 5xx and network failures never call it.
   */
  onUnauthorized?: (err: MeshApiError) => void;
}

/** True for Mesh's 401: the key itself is no longer accepted. */
export function isUnauthorized(err: unknown): err is MeshApiError {
  return err instanceof MeshApiError && err.status === 401;
}

export interface CreateTaskBody {
  title: string;
  description?: string;
  priority?: string;
  assignee_id?: string;
  assignee_type?: string;
  labels?: string[];
  thread_id?: string;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });

export class MeshApiClient {
  readonly baseUrl: string;
  readonly workspaceId: string;
  readonly kind: TokenKind;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxRetryAfterMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly onUnauthorized: ((err: MeshApiError) => void) | null;
  private readonly statusCache = new Map<string, Map<string, StatusInfo>>();
  /** Earliest time the next request may be sent after a 429. */
  private blockedUntil = 0;

  constructor(opts: MeshApiOptions) {
    this.baseUrl = safeBaseUrl(opts.baseUrl);
    this.apiKey = opts.apiKey;
    this.workspaceId = opts.workspaceId;
    this.kind = tokenKind(opts.apiKey);
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = opts.maxRateLimitRetries ?? 1;
    this.maxRetryAfterMs = opts.maxRetryAfterMs ?? 30_000;
    this.sleep = opts.sleep ?? defaultSleep;
    this.onUnauthorized = opts.onUnauthorized ?? null;
  }

  /** Seconds until a rate-limit backoff ends (0 when none). */
  backoffRemainingSeconds(now = Date.now()): number {
    return Math.max(0, Math.ceil((this.blockedUntil - now) / 1000));
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { Accept: "application/json", ...extra };
    if (this.kind === "agent_key") h["X-Agent-Key"] = this.apiKey;
    else h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  private clean(message: string): string {
    // The JSON-escaped form too, so a key echoed inside a raw response body is caught.
    return redact(message, [this.apiKey, JSON.stringify(this.apiKey).slice(1, -1)]);
  }

  private async request<T extends z.ZodType>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    schema: T,
    opts: { body?: unknown; timeoutMs?: number; signal?: AbortSignal; headers?: Record<string, string> } = {},
  ): Promise<z.output<T>> {
    assertAllowed(method, path);
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) {
      throw new MeshApiError(`rate limited by Mesh; retry in ${Math.ceil(wait / 1000)}s`, 429, "rate_limited", Math.ceil(wait / 1000));
    }
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(method, path, opts);
      if (res.status === 429) {
        const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
        const ms = (retryAfter ?? 5) * 1000;
        if (attempt < this.maxRetries && retryAfter !== null && ms <= this.maxRetryAfterMs) {
          await this.sleep(ms, opts.signal);
          continue;
        }
        this.blockedUntil = Date.now() + ms;
        throw new MeshApiError(`rate limited by Mesh; retry in ${Math.ceil(ms / 1000)}s`, 429, "rate_limited", Math.ceil(ms / 1000));
      }
      // Every response body is redacted before parsing: a Mesh echo of the key
      // (or any token-shaped value) never reaches the cache, RPC results or tools.
      const text = this.clean(res.text);
      if (!res.ok) {
        // Mesh's free-text error message is never forwarded: it can carry card
        // text, emails, checkout tokens or presigned URLs. Only the status and
        // a plain error code reach callers.
        let msg = `Mesh ${method} ${path.split("?")[0]} failed: HTTP ${res.status}`;
        let code: string | null = null;
        try {
          const err = wireError.safeParse(JSON.parse(text));
          if (err.success && err.data.error_code && SLUG_RE.test(err.data.error_code)) {
            code = err.data.error_code;
            msg += ` (${code})`;
          }
        } catch {
          /* non-JSON error body: keep the status line only */
        }
        const err = new MeshApiError(this.clean(msg), res.status, code);
        // Reported even when a caller swallows the error (cache fallbacks, best-effort reads).
        if (res.status === 401) {
          try {
            this.onUnauthorized?.(err);
          } catch {
            /* the caller still gets the 401 */
          }
        }
        throw err;
      }
      let json: unknown = null;
      if (text.length > 0) {
        try {
          json = JSON.parse(text);
        } catch {
          throw new MeshApiError(`Mesh ${method} ${path.split("?")[0]} returned non-JSON`, res.status);
        }
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        throw new MeshApiError(`Mesh ${method} ${path.split("?")[0]} returned an unexpected shape`, res.status, "bad_shape");
      }
      return parsed.data;
    }
  }

  private async send(
    method: string,
    path: string,
    opts: { body?: unknown; timeoutMs?: number; signal?: AbortSignal; headers?: Record<string, string> },
  ): Promise<{ status: number; ok: boolean; headers: Headers; text: string }> {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? this.timeoutMs);
    const onAbort = () => ctrl.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const headers = this.headers(opts.headers);
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/v1${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: ctrl.signal,
        // A redirect would resend the key (X-Agent-Key is not stripped cross-origin): never follow one.
        redirect: "error",
      });
      // The body is read under the same timeout: a server that stalls after the headers is cut off too.
      const text = await res.text();
      return { status: res.status, ok: res.ok, headers: res.headers, text };
    } catch (err) {
      const reason = ctrl.signal.aborted ? "timed out or aborted" : err instanceof Error ? err.message : String(err);
      throw new MeshApiError(this.clean(`Mesh ${method} ${path.split("?")[0]} ${reason}`), 0, "network");
    } finally {
      clearTimeout(timeout);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }

  private ws(): string {
    return encodeURIComponent(this.workspaceId);
  }

  // ---- identity ---------------------------------------------------------
  async me(): Promise<{ id: string; name: string | null }> {
    const u = await this.request("GET", "/auth/me", wireUser);
    return { id: u.id, name: u.name ?? u.username ?? null };
  }

  /** PAT introspection; null when the endpoint is absent (pre-M1a backend). */
  async tokenSelf(): Promise<TokenSelfInfo | null> {
    try {
      return await this.request("GET", "/me/tokens/self", wireTokenSelf);
    } catch (err) {
      if (err instanceof MeshApiError && (err.status === 404 || err.status === 405)) return null;
      throw err;
    }
  }

  /** Revoke strictly the personal API token authenticating this client (DELETE /me/tokens/self). */
  async revokeSelf(): Promise<void> {
    await this.request("DELETE", "/me/tokens/self", z.unknown());
  }

  /** Workspace metadata (name); null when the endpoint is unavailable to this token. */
  async workspaceInfo(): Promise<{ id: string; name: string } | null> {
    try {
      const w = await this.request("GET", `/workspaces/${this.ws()}`, wireWorkspace);
      return { id: w.id, name: w.name };
    } catch (err) {
      if (err instanceof MeshApiError && (err.status === 403 || err.status === 404 || err.status === 405)) return null;
      throw err;
    }
  }

  // ---- metadata ---------------------------------------------------------
  async listProjects(): Promise<MeshProject[]> {
    const res = await this.request(
      "GET",
      `/workspaces/${this.ws()}/projects?is_archived=false&page_size=200`,
      page(wireProject),
    );
    return (res.items ?? []).map((p) => ({ id: p.id, name: p.name, slug: p.slug ?? null }));
  }

  async statuses(projectId: string): Promise<Map<string, StatusInfo>> {
    const cached = this.statusCache.get(projectId);
    if (cached) return cached;
    const list = await this.request("GET", `/projects/${encodeURIComponent(projectId)}/statuses`, z.array(wireStatus));
    const map = new Map(list.map((s) => [s.id, { slug: s.slug, name: s.name, category: s.category }]));
    this.statusCache.set(projectId, map);
    return map;
  }

  async agentsStatus(): Promise<z.output<typeof wireAgentStatus>["agents"]> {
    const res = await this.request("GET", `/workspaces/${this.ws()}/agents/status`, wireAgentStatus);
    return res.agents ?? [];
  }

  // ---- tasks ------------------------------------------------------------
  private async normalize(t: WireTask): Promise<TaskSummary> {
    let status: StatusInfo | undefined;
    if (t.status_id) {
      try {
        status = (await this.statuses(t.project_id)).get(t.status_id);
      } catch {
        status = undefined;
      }
    }
    return toSummary(t, status, this.baseUrl);
  }

  private async normalizeAll(items: WireTask[] | null): Promise<TaskSummary[]> {
    const out: TaskSummary[] = [];
    for (const t of items ?? []) out.push(await this.normalize(t));
    return out;
  }

  /**
   * Reads every page of a page/page_size list (50 per page, Mesh's maximum)
   * up to MAX_SYNC_PAGES, so a large inbox or fleet is not cut at page one.
   */
  private async allPages(path: string, q: URLSearchParams, sizeParam: "page_size" | "limit" = "page_size"): Promise<WireTask[]> {
    const items: WireTask[] = [];
    for (let n = 1; n <= MAX_SYNC_PAGES; n++) {
      q.set("page", String(n));
      q.set(sizeParam, String(SYNC_PAGE_SIZE));
      const res = await this.request("GET", `${path}?${q}`, page(wireTask));
      const got = res.items ?? [];
      items.push(...got);
      const more = res.has_more ?? (res.total_count !== undefined ? items.length < res.total_count : got.length === SYNC_PAGE_SIZE);
      if (!more || got.length === 0) return items;
    }
    return items;
  }

  async triage(opts: { projectId?: string } = {}): Promise<TaskSummary[]> {
    const q = new URLSearchParams({ gates_only: "true" });
    if (opts.projectId) q.set("project_id", opts.projectId);
    const items = await this.allPages(`/workspaces/${this.ws()}/triage`, q);
    // gates_only is an M1a addition; older backends ignore it, so filter here too.
    return (await this.normalizeAll(items)).filter((t) => t.humanGate);
  }

  async listProjectTasks(
    projectId: string,
    f: { status?: string; assigneeId?: string; search?: string; runtimeKind?: string; limit?: number } = {},
  ): Promise<TaskSummary[]> {
    const q = new URLSearchParams({
      include_description: "false",
      page_size: String(f.limit ?? 100),
      sort_by: "updated_at",
      sort_dir: "desc",
    });
    if (f.status) {
      const ids = await this.resolveStatusFilter(projectId, f.status);
      // An unknown slug or category matches nothing; never widen it to the unfiltered list.
      if (!ids.length) return [];
      q.set("status", ids.join(","));
    }
    if (f.assigneeId) q.set("assignee_id", f.assigneeId);
    if (f.search) q.set("search", f.search);
    if (f.runtimeKind) q.set("runtime_kind", f.runtimeKind);
    const res = await this.request("GET", `/projects/${encodeURIComponent(projectId)}/tasks?${q}`, page(wireTask));
    return this.normalizeAll(res.items);
  }

  /** Every card of a project in the given runtime kinds (all pages; sync fallback). */
  async listAllProjectTasks(projectId: string, f: { runtimeKind: string }): Promise<TaskSummary[]> {
    const q = new URLSearchParams({ include_description: "false", runtime_kind: f.runtimeKind });
    return this.normalizeAll(await this.allPages(`/projects/${encodeURIComponent(projectId)}/tasks`, q));
  }

  /** Accepts status slugs or categories (comma list) and returns status UUIDs. */
  private async resolveStatusFilter(projectId: string, status: string): Promise<string[]> {
    const wanted = new Set(status.split(",").map((s) => s.trim()).filter(Boolean));
    const ids: string[] = [];
    for (const [id, s] of await this.statuses(projectId)) {
      if (wanted.has(s.slug) || wanted.has(s.category)) ids.push(id);
    }
    return ids;
  }

  async searchWorkspaceTasks(search: string, limit = 50): Promise<TaskSummary[]> {
    const q = new URLSearchParams({ search, include_description: "false", page_size: String(limit) });
    const res = await this.request("GET", `/workspaces/${this.ws()}/tasks?${q}`, page(wireTask));
    return this.normalizeAll(res.items);
  }

  async queryWorkspaceTasks(f: { runtimeKind?: string; statusCategory?: string } = {}): Promise<TaskSummary[]> {
    const q = new URLSearchParams({ scope: "workspace", include_description: "false" });
    if (f.runtimeKind) q.set("runtime_kind", f.runtimeKind);
    if (f.statusCategory) q.set("status_category", f.statusCategory);
    // The M0 contract names `limit` (1-50) for /tasks/query; the server also takes page_size.
    return this.normalizeAll(await this.allPages(`/workspaces/${this.ws()}/tasks/query`, q, "limit"));
  }

  async getTask(taskRef: string): Promise<TaskSummary & { description: string | null }> {
    const ref = taskRef.trim().replace(/^#/, "").toLowerCase();
    if (!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{6,12})$/.test(ref)) {
      throw new MeshApiError("invalid task reference", 0, "invalid_ref");
    }
    const t = await this.request("GET", `/tasks/${ref}`, wireTask);
    return { ...(await this.normalize(t)), description: t.description ?? null };
  }

  async listComments(taskId: string, limit = 10): Promise<MeshComment[]> {
    const q = new URLSearchParams({ include_internal: "false", page_size: String(limit), sort_dir: "desc" });
    const res = await this.request("GET", `/tasks/${encodeURIComponent(taskId)}/comments?${q}`, page(wireComment));
    return (res.items ?? []).map((c) => ({
      id: c.id,
      authorName: c.author_name ?? null,
      body: c.body,
      createdAt: c.created_at ?? null,
    }));
  }

  async listDependencies(taskId: string): Promise<DependencyEdge[]> {
    const res = await this.request("GET", `/tasks/${encodeURIComponent(taskId)}/dependencies`, wireDependencies);
    const edge = (direction: DependencyEdge["direction"], d: z.output<typeof wireDependency>): DependencyEdge | null => {
      const other = (direction === "outgoing" ? d.depends_on_task_id : d.task_id).toLowerCase();
      if (!UUID_RE.test(other)) return null;
      return {
        direction,
        taskId: other,
        shortId: other.slice(0, 8),
        title: d.related_task_title ?? null,
        condition: d.condition && SLUG_RE.test(d.condition) ? d.condition : null,
        met: Boolean(d.condition_met_at),
        url: taskUrl(this.baseUrl, other),
      };
    };
    return [
      ...(res.outgoing ?? []).map((d) => edge("outgoing", d)),
      ...(res.incoming ?? []).map((d) => edge("incoming", d)),
    ].filter((e): e is DependencyEdge => e !== null);
  }

  async listVcsLinks(taskId: string): Promise<VcsLink[]> {
    const res = await this.request("GET", `/tasks/${encodeURIComponent(taskId)}/vcs-links`, wireVcsLinks);
    return (res.vcs_links ?? [])
      .filter((l) => /^https?:\/\//i.test(l.url))
      .map((l) => ({
        id: l.id,
        provider: l.provider ?? null,
        linkType: l.link_type ?? null,
        externalId: l.external_id ?? null,
        title: l.title ?? null,
        status: l.status ?? null,
        pipelineStatus: l.pipeline_status ?? null,
        url: l.url,
      }));
  }

  /** Card + comments, dependencies and VCS links; the side lists are fail-soft. */
  async getTaskDetail(taskRef: string): Promise<TaskDetail> {
    const task = await this.getTask(taskRef);
    const [comments, dependencies, vcsLinks] = await Promise.all([
      this.listComments(task.taskId).catch(() => []),
      this.listDependencies(task.taskId).catch(() => []),
      this.listVcsLinks(task.taskId).catch(() => []),
    ]);
    return { ...task, comments, dependencies, vcsLinks };
  }

  async createTask(projectId: string, body: CreateTaskBody): Promise<TaskSummary> {
    const t = await this.request("POST", `/projects/${encodeURIComponent(projectId)}/tasks`, wireTask, { body });
    return this.normalize(t);
  }

  async updateTaskLabels(taskId: string, labels: string[]): Promise<TaskSummary> {
    const t = await this.request("PATCH", `/tasks/${encodeURIComponent(taskId)}`, wireTask, { body: { labels } });
    return this.normalize(t);
  }

  async addComment(taskId: string, body: string, idempotencyKey?: string): Promise<{ id: string }> {
    const headers = idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined;
    const c = await this.request("POST", `/tasks/${encodeURIComponent(taskId)}/comments`, z.object({ id: uuid }), {
      body: { body },
      headers,
    });
    return { id: c.id };
  }

  /** Record a direct human decision; clears any live gate (needs user actor). */
  /**
   * Who may answer human gates with this key. Only a personal mpat_ token whose
   * /me/tokens/self shows this workspace, the human_gate:answer scope and the
   * signed-in user qualifies; decider is that user, otherwise null with a reason.
   */
  async gateAuthority(): Promise<{ user: { id: string; name: string | null }; scopes: string[]; decider: string | null; reason: string | null }> {
    const user = await this.me();
    const self = this.kind === "user_pat" ? await this.tokenSelf() : null;
    const scopes = self?.scopes ?? [];
    let reason: string | null = null;
    if (this.kind !== "user_pat") reason = "Answering needs a personal mpat_ token.";
    else if (!self) reason = "This Mesh server cannot confirm token scopes yet.";
    else if (self.workspace_id.toLowerCase() !== this.workspaceId.toLowerCase()) reason = "The token belongs to another workspace.";
    else if (!scopes.includes("human_gate:answer")) reason = "The token lacks the human_gate:answer scope.";
    else if (self.user_id.toLowerCase() !== user.id.toLowerCase()) reason = "The token owner does not match the signed-in Mesh user.";
    return { user, scopes, decider: reason === null && self ? self.user_id.toLowerCase() : null, reason };
  }

  /**
   * The only way to close a gate: re-confirms the key's authority, then records a direct
   * decision by the token's user that answers the gate's live question. Mesh requires the
   * decision to name that question (question_ref = the live marker comment, as the Mesh web
   * app sends it); a key is never invented. A gate armed through the API has no marker, so
   * there is nothing to cite: it is refused with a pointer to Mesh instead of a raw 400.
   * Returns whether the gate is still up after the write.
   */
  async recordHumanGateDecision(taskId: string, quote: string): Promise<{ decisionId: string; humanGate: boolean }> {
    const auth = await this.gateAuthority();
    if (!auth.decider) throw new MeshApiError(`refused: human-gate decision (${auth.reason ?? "not permitted"})`, 0, "forbidden_operation");
    const path = `/tasks/${encodeURIComponent(taskId)}`;
    const before = await this.request("GET", path, wireTask);
    if (before.human_gate !== true) throw new MeshApiError("refused: the card has no open human gate", 0, "no_open_gate");
    const questionRef = before.human_gate_info?.marker_comment_id ?? null;
    if (!questionRef) {
      throw new MeshApiError(
        "refused: this gate has no question comment to answer (it was raised through the API); answer it on the card in Mesh",
        0,
        "no_gate_question",
      );
    }
    const d = await this.request("POST", `${path}/human-gate-decisions`, z.object({ id: uuid }), {
      body: { question_ref: questionRef, decided_by: auth.decider, provenance: "direct", channel: "mesh", quote },
    });
    const after = await this.request("GET", path, wireTask);
    return { decisionId: d.id, humanGate: after.human_gate === true };
  }

  // ---- documents --------------------------------------------------------
  async searchDocs(projectId: string, query: string, limit = 20): Promise<DocSummary[]> {
    const q = new URLSearchParams({ q: query, limit: String(limit) });
    const res = await this.request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/documents/search?${q}`,
      z.object({ items: z.array(wireDocHit).nullable() }),
    );
    return (res.items ?? []).map((d) => ({
      id: d.id,
      projectId: d.project_id,
      title: d.title,
      slug: d.slug ?? null,
      version: null,
      updatedAt: null,
      url: `${this.baseUrl}/d/${d.id}`,
    }));
  }

  async getDoc(docId: string): Promise<DocDetail> {
    const d = await this.request("GET", `/documents/${encodeURIComponent(docId)}`, wireDoc);
    return { ...docSummary(d, this.baseUrl), body: d.body ?? "" };
  }

  async createDoc(projectId: string, title: string, body: string): Promise<DocSummary> {
    const d = await this.request("POST", `/projects/${encodeURIComponent(projectId)}/documents`, wireDoc, {
      body: { title, body },
    });
    return docSummary(d, this.baseUrl);
  }

  async updateDoc(
    docId: string,
    patch: { title?: string; body?: string; append_body?: string; base_version?: number },
  ): Promise<DocSummary> {
    const d = await this.request("PATCH", `/documents/${encodeURIComponent(docId)}`, wireDoc, { body: patch });
    return docSummary(d, this.baseUrl);
  }
}

function docSummary(d: z.output<typeof wireDoc>, baseUrl: string): DocSummary {
  return {
    id: d.id,
    projectId: d.project_id,
    title: d.title,
    slug: d.slug ?? null,
    version: d.version ?? null,
    updatedAt: d.updated_at ?? null,
    url: `${baseUrl}/d/${d.id}`,
  };
}

const CATEGORIES = new Set(["backlog", "todo", "in_progress", "review", "done", "cancelled", "triage"]);
const PRIORITIES = new Set(["urgent", "high", "medium", "low", "none"]);
const RUNTIME = new Set(["working", "waiting", "queued", "stopped"]);

export function toSummary(t: WireTask, status: StatusInfo | undefined, baseUrl: string): TaskSummary {
  const id = t.id.toLowerCase();
  const category = status?.category ?? t.status_category ?? null;
  const rk = t.runtime_state?.kind ?? null;
  return {
    taskId: id,
    shortId: id.slice(0, 8),
    projectId: t.project_id.toLowerCase(),
    title: t.title,
    statusId: t.status_id ?? null,
    // The slug is printed outside the external-data envelope: keep only a plain slug.
    statusSlug: status?.slug && SLUG_RE.test(status.slug) ? status.slug : null,
    statusName: status?.name ?? null,
    statusCategory: category && CATEGORIES.has(category) ? (category as TaskSummary["statusCategory"]) : null,
    priority: t.priority && PRIORITIES.has(t.priority) ? (t.priority as TaskSummary["priority"]) : null,
    assigneeId: t.assignee_id ?? null,
    assigneeType: t.assignee_type && SLUG_RE.test(t.assignee_type) ? t.assignee_type : null,
    assigneeName: t.assignee_name ?? null,
    runtimeKind: rk && RUNTIME.has(rk) ? (rk as TaskSummary["runtimeKind"]) : null,
    humanGate: t.human_gate === true,
    humanGateClass: t.human_gate_class && SLUG_RE.test(t.human_gate_class) ? t.human_gate_class : null,
    humanGateArmedAt: t.human_gate_armed_at ?? null,
    gateReason: t.gate_reason ?? null,
    recommendedDefault: t.recommended_default ?? null,
    labels: t.labels ?? [],
    updatedAt: t.updated_at ?? null,
    url: taskUrl(baseUrl, id),
  };
}

export function parseRetryAfter(v: string | null): number | null {
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const at = Date.parse(v);
  if (Number.isFinite(at)) return Math.max(0, Math.ceil((at - Date.now()) / 1000));
  return null;
}

// ---- standalone auth helpers (used before workspaceId/client exist) ------

export interface StandaloneFetchOpts {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function rawSend(
  baseUrl: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  opts: {
    headers?: Record<string, string>;
    body?: unknown;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
    secrets?: Array<string | undefined>;
  } = {},
): Promise<{ status: number; ok: boolean; headers: Headers; text: string }> {
  const origin = safeBaseUrl(baseUrl);
  const fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  const headers: Record<string, string> = { Accept: "application/json", ...opts.headers };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const secrets = (opts.secrets ?? []).flatMap((s) => (s ? [s, JSON.stringify(s).slice(1, -1)] : []));
  try {
    const res = await fetchImpl(`${origin}/api/v1${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: ctrl.signal,
      redirect: "error",
    });
    const text = await res.text();
    return { status: res.status, ok: res.ok, headers: res.headers, text };
  } catch (err) {
    const reason = ctrl.signal.aborted ? "timed out or aborted" : err instanceof Error ? err.message : String(err);
    throw new MeshApiError(redact(`Mesh ${method} ${path} ${reason}`, secrets), 0, "network");
  } finally {
    clearTimeout(timeout);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

function buildStatusError(
  method: string,
  path: string,
  status: number,
  rawText: string,
  secrets: Array<string | undefined> = [],
): MeshApiError {
  const cleanText = redact(rawText, secrets);
  let msg = `Mesh ${method} ${path} failed: HTTP ${status}`;
  let code: string | null = null;
  try {
    const err = wireError.safeParse(JSON.parse(cleanText));
    if (err.success && err.data.error_code && SLUG_RE.test(err.data.error_code)) {
      code = err.data.error_code;
      msg += ` (${code})`;
    }
  } catch {
    /* non-JSON error body */
  }
  return new MeshApiError(redact(msg, secrets), status, code);
}

export interface DeviceStartResult {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export type DevicePollResult =
  | { status: "approved"; token: string; workspaceId: string; workspaceName: string | null; scopes: string[] }
  | { status: "authorization_pending"; interval: number | null }
  | { status: "slow_down"; interval: number | null }
  | { status: "access_denied" }
  | { status: "expired_token" };

/** What every Mesh API answers on GET /api/v1/version (cmd/api/version.go). */
const MESH_SERVICE = "evc-mesh-api";
const wireVersion = z.object({ service: z.string().optional() });
/** A quick answer while the user types the address. */
const PROBE_TIMEOUT_MS = 5_000;

/**
 * GET /api/v1/version (public): is there a Mesh at this address? Resolves with the
 * validated origin; throws a MeshApiError naming why not (network, HTTP status,
 * not JSON, another service). Sends no credentials and stores nothing.
 */
export async function probeMesh(opts: StandaloneFetchOpts): Promise<{ baseUrl: string }> {
  const origin = safeBaseUrl(opts.baseUrl);
  const res = await rawSend(origin, "GET", "/version", {
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? PROBE_TIMEOUT_MS,
    signal: opts.signal,
  });
  if (!res.ok) throw buildStatusError("GET", "/version", res.status, res.text);
  let json: unknown;
  try {
    json = JSON.parse(res.text);
  } catch {
    throw new MeshApiError(`${origin} is not a Mesh: /api/v1/version returned no JSON`, res.status, "not_mesh");
  }
  const parsed = wireVersion.safeParse(json);
  if (!parsed.success || parsed.data.service !== MESH_SERVICE) {
    throw new MeshApiError(`${origin} is not a Mesh: /api/v1/version names another service`, res.status, "not_mesh");
  }
  return { baseUrl: origin };
}

/** POST /api/v1/auth/device/start (public, RFC 8628). */
export async function startDeviceAuth(
  opts: StandaloneFetchOpts & { clientName?: string; deviceLabel?: string; scopes?: string[] },
): Promise<DeviceStartResult> {
  const body: Record<string, unknown> = { client_name: opts.clientName ?? "BB Plugin" };
  if (opts.deviceLabel) body.device_label = opts.deviceLabel;
  if (opts.scopes && opts.scopes.length > 0) body.scopes = opts.scopes;
  const res = await rawSend(opts.baseUrl, "POST", "/auth/device/start", {
    body,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  });
  if (!res.ok) throw buildStatusError("POST", "/auth/device/start", res.status, res.text);
  let json: unknown;
  try {
    json = JSON.parse(res.text);
  } catch {
    throw new MeshApiError("Mesh POST /auth/device/start returned non-JSON", res.status);
  }
  const parsed = wireDeviceStart.safeParse(json);
  if (!parsed.success) {
    throw new MeshApiError("Mesh POST /auth/device/start returned an unexpected shape", res.status, "bad_shape");
  }
  return {
    deviceCode: parsed.data.device_code,
    userCode: parsed.data.user_code,
    verificationUri: parsed.data.verification_uri,
    verificationUriComplete: parsed.data.verification_uri_complete,
    expiresIn: parsed.data.expires_in,
    interval: parsed.data.interval,
  };
}

/** POST /api/v1/auth/device/poll (public, RFC 8628). */
export async function pollDeviceAuth(
  opts: StandaloneFetchOpts & { deviceCode: string },
): Promise<DevicePollResult> {
  const secrets = [opts.deviceCode];
  const res = await rawSend(opts.baseUrl, "POST", "/auth/device/poll", {
    body: { device_code: opts.deviceCode },
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    secrets,
  });
  const tryJson = (): unknown => {
    try {
      return res.text ? JSON.parse(res.text) : null;
    } catch {
      return null;
    }
  };
  if (res.status === 200) {
    const parsed = wireDevicePollApproved.safeParse(tryJson());
    if (!parsed.success) {
      throw new MeshApiError("Mesh POST /auth/device/poll returned an unexpected shape", res.status, "bad_shape");
    }
    return {
      status: "approved",
      token: parsed.data.token,
      workspaceId: parsed.data.workspace_id.toLowerCase(),
      workspaceName: parsed.data.workspace_name ?? null,
      scopes: parsed.data.scopes ?? [],
    };
  }
  if (res.status === 202) {
    const parsed = wireDevicePollWait.safeParse(tryJson());
    return { status: "authorization_pending", interval: parsed.success ? (parsed.data.interval ?? null) : null };
  }
  if (res.status === 429) {
    const parsed = wireDevicePollWait.safeParse(tryJson());
    const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
    return { status: "slow_down", interval: (parsed.success ? parsed.data.interval : undefined) ?? retryAfter ?? null };
  }
  if (res.status === 403) return { status: "access_denied" };
  if (res.status === 410) return { status: "expired_token" };
  throw buildStatusError("POST", "/auth/device/poll", res.status, res.text, secrets);
}

/** GET /api/v1/me/tokens/self without requiring workspaceId first. Null on 404/405. */
export async function introspectToken(
  opts: StandaloneFetchOpts & { apiKey: string },
): Promise<TokenSelfInfo | null> {
  const secrets = [opts.apiKey];
  const kind = tokenKind(opts.apiKey);
  const headers: Record<string, string> =
    kind === "agent_key" ? { "X-Agent-Key": opts.apiKey } : { Authorization: `Bearer ${opts.apiKey}` };
  const res = await rawSend(opts.baseUrl, "GET", "/me/tokens/self", {
    headers,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    secrets,
  });
  if (res.status === 404 || res.status === 405) return null;
  if (!res.ok) throw buildStatusError("GET", "/me/tokens/self", res.status, res.text, secrets);
  const cleanText = redact(res.text, secrets);
  let json: unknown;
  try {
    json = JSON.parse(cleanText);
  } catch {
    throw new MeshApiError("Mesh GET /me/tokens/self returned non-JSON", res.status);
  }
  const parsed = wireTokenSelf.safeParse(json);
  if (!parsed.success) {
    throw new MeshApiError("Mesh GET /me/tokens/self returned an unexpected shape", res.status, "bad_shape");
  }
  return parsed.data;
}

/** DELETE /api/v1/me/tokens/self without requiring workspaceId first. */
export async function revokeSelfToken(
  opts: StandaloneFetchOpts & { apiKey: string },
): Promise<void> {
  const secrets = [opts.apiKey];
  const res = await rawSend(opts.baseUrl, "DELETE", "/me/tokens/self", {
    headers: { Authorization: `Bearer ${opts.apiKey}` },
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    secrets,
  });
  if (!res.ok) throw buildStatusError("DELETE", "/me/tokens/self", res.status, res.text, secrets);
}
