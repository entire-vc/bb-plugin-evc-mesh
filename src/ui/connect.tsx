// Connect Flow v1.1 in the Mesh panel: «Connect with browser» (RFC 8628 Device
// Flow run by the plugin server), a manual API-key fallback, and the compact
// connected bar with Disconnect. The browser never sees a token: the server
// stores it; a manually pasted key lives only in the input until submit.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { UrlLink, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import type { DeviceConnectState, RpcContract, StatusOutput } from "../contracts";
import { CHANNEL, InlineError, StatusDot, errorText } from "./shared";

/** Placeholder and hint only, never a value: every install connects to its own Mesh. */
export const EXAMPLE_MESH_URL = "https://mesh.example.com";
/** Wait for a pause in typing before asking the server whether the address is a Mesh. */
const URL_CHECK_DELAY_MS = 400;

const DEVICE_STATUSES = new Set(["pending", "approved", "denied", "expired", "cancelled", "error"]);

/** `mesh.auth.updated` carries either a device-state snapshot or `{ connected, workspaceId }`. */
export function isDeviceState(payload: unknown): payload is DeviceConnectState {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return typeof p.sessionId === "string" && typeof p.status === "string" && DEVICE_STATUSES.has(p.status);
}

/** Strip a pasted key and anything token-shaped from text shown in the page. */
export function redactSecret(text: string, secret?: string): string {
  let out = text;
  if (secret) out = out.split(secret).join("[redacted]");
  return out.replace(/\b(mpat|agk|mot)_[A-Za-z0-9._-]{4,}/g, "[redacted]");
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/**
 * What is wrong with a typed Mesh URL before any request: https only (this machine
 * included) and no credentials. The server's checkMeshUrl applies the same rule.
 */
export function meshUrlProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `Enter the full address, e.g. ${EXAMPLE_MESH_URL}.`;
  }
  if (u.protocol !== "https:") return "Mesh URL must use https://.";
  if (u.username || u.password) return "Mesh URL must not carry a user name or password.";
  return null;
}

type UrlCheck =
  | { state: "empty" }
  | { state: "invalid"; message: string }
  | { state: "checking"; url: string }
  | { state: "ok"; url: string }
  | { state: "failed"; url: string; message: string };

/** A checkMeshUrl answer, tied to the edit of the field it was asked for. */
type UrlAnswer = { edit: number; url: string } & ({ ok: true } | { ok: false; message: string });

/**
 * Is the address in the field a Mesh? Empty or malformed: decided here, nothing is
 * sent. Otherwise the plugin server reads <url>/api/v1/version (checkMeshUrl), after a
 * pause in typing; a saved URL (edit 0) is checked at once. Only the answer for the
 * current edit of the field counts: every edit locks the connect buttons until the
 * text now in the field is checked again, even text that passed before.
 */
function useMeshUrlCheck(url: string, edit: number): UrlCheck {
  const rpc = useRpc<RpcContract>();
  const target = url.trim();
  const problem = target ? meshUrlProblem(target) : null;
  const [answer, setAnswer] = useState<UrlAnswer | null>(null);
  useEffect(() => {
    if (!target || problem) return;
    let stop = false;
    const t = setTimeout(
      () => {
        rpc.call("checkMeshUrl", { baseUrl: target }).then(
          (r) => {
            if (stop) return;
            setAnswer(
              r.ok
                ? { edit, url: target, ok: true }
                : { edit, url: target, ok: false, message: redactSecret(r.reason ?? "No Mesh answered at this address.") },
            );
          },
          (e: unknown) => {
            if (!stop) setAnswer({ edit, url: target, ok: false, message: redactSecret(errorText(e)) });
          },
        );
      },
      edit > 0 ? URL_CHECK_DELAY_MS : 0,
    );
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [target, problem, edit, rpc]);
  if (!target) return { state: "empty" };
  if (problem) return { state: "invalid", message: problem };
  if (answer && answer.edit === edit && answer.url === target) {
    return answer.ok ? { state: "ok", url: target } : { state: "failed", url: target, message: answer.message };
  }
  return { state: "checking", url: target };
}

function UrlHint({ id, check }: { id: string; check: UrlCheck }) {
  const bad = check.state === "invalid" || check.state === "failed";
  const text =
    check.state === "empty"
      ? "The address of your Mesh."
      : check.state === "checking"
        ? "Checking the address…"
        : check.state === "ok"
          ? "Mesh found at this address."
          : check.message;
  return (
    <p id={id} aria-live="polite" className={bad ? "break-words text-xs text-destructive" : "flex items-center gap-1.5 text-xs text-muted-foreground"}>
      {check.state === "ok" ? <StatusDot tone="working" /> : null}
      {text}
    </p>
  );
}

function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type Flow =
  | { phase: "idle"; notice: string | null }
  | { phase: "starting" }
  | { phase: "pending"; state: DeviceConnectState }
  | { phase: "approved"; state: DeviceConnectState }
  | { phase: "failed"; kind: "denied" | "expired" | "error"; message: string };

function flowFor(state: DeviceConnectState): Flow {
  switch (state.status) {
    case "pending":
      return { phase: "pending", state };
    case "approved":
      return { phase: "approved", state };
    case "denied":
      return { phase: "failed", kind: "denied", message: "The request was denied in Mesh. Start again to get a new code." };
    case "expired":
      return { phase: "failed", kind: "expired", message: "The code expired before it was approved. Start again to get a new code." };
    case "cancelled":
      return { phase: "idle", notice: "The connection request was cancelled." };
    case "error":
      return { phase: "failed", kind: "error", message: redactSecret(state.error ?? "Mesh could not finish the connection.") };
  }
}

// The pending session survives a remount of the panel (BB re-mounts it on
// layout changes and navigation) so the code stays on screen. Only the session
// id and the Mesh URL it was started for are kept: neither is a credential,
// the server holds the device code.
const SESSION_KEY = "evc-mesh:device-session";

interface StoredSession {
  id: string;
  url: string;
}

function storedSession(): StoredSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredSession> | null;
    return v && typeof v.id === "string" && v.id ? { id: v.id, url: typeof v.url === "string" ? v.url : "" } : null;
  } catch {
    return null;
  }
}

function storeSession(value: StoredSession | null): void {
  try {
    if (value) window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable: the flow still works, only a remount loses the code
  }
}

/** Poll period for the server-side session state: realtime is primary, this is the fallback. */
function pollMs(state: DeviceConnectState): number {
  const s = Number.isFinite(state.intervalSeconds) ? state.intervalSeconds : 5;
  return Math.round(Math.min(Math.max(s, 0.25), 10) * 1000);
}

export function ConnectPanel({ defaultUrl, onConnected }: { defaultUrl?: string | null; onConnected(): void }) {
  const rpc = useRpc<RpcContract>();
  const titleId = useId();
  const urlId = useId();
  const keyId = useId();
  const keyHintId = useId();
  const urlHintId = useId();
  const [url, setUrl] = useState(defaultUrl?.trim() ?? "");
  const [urlEdit, setUrlEdit] = useState(0); // 0 = the saved URL as filled in
  const check = useMeshUrlCheck(url, urlEdit);
  const urlReady = check.state === "ok";
  const [flow, setFlow] = useState<Flow>({ phase: "idle", notice: null });
  const session = useRef<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  const apply = useCallback((state: DeviceConnectState) => {
    if (state.sessionId !== session.current) return;
    const next = flowFor(state);
    if (next.phase !== "pending") {
      session.current = null;
      storeSession(null);
    }
    setFlow(next);
    if (next.phase === "approved") onConnectedRef.current();
  }, []);

  useRealtime(CHANNEL.auth, (payload) => {
    if (isDeviceState(payload)) apply(payload);
    else if (payload && typeof payload === "object" && (payload as { connected?: unknown }).connected === true) {
      onConnectedRef.current();
    }
  });

  // Fallback poll of the plugin server's session state while pending.
  const pendingId = flow.phase === "pending" ? flow.state.sessionId : null;
  const pendingEvery = flow.phase === "pending" ? pollMs(flow.state) : 0;
  useEffect(() => {
    if (!pendingId) return;
    let stop = false;
    const t = setTimeout(() => {
      rpc.call("pollDeviceConnect", { sessionId: pendingId }).then(
        (s) => {
          if (!stop) apply(s);
        },
        (e: unknown) => {
          if (stop || session.current !== pendingId) return;
          session.current = null;
          storeSession(null);
          setFlow({ phase: "failed", kind: "error", message: redactSecret(errorText(e)) });
        },
      );
    }, pendingEvery);
    return () => {
      stop = true;
      clearTimeout(t);
    };
    // re-arms after every poll result: `flow` changes identity on each apply
  }, [pendingId, pendingEvery, flow, rpc, apply]);

  // Back after a remount: show the still-pending code instead of a fresh form.
  useEffect(() => {
    const saved = storedSession();
    if (!saved) return;
    let stop = false;
    rpc.call("pollDeviceConnect", { sessionId: saved.id }).then(
      (s) => {
        if (stop || session.current !== null) return;
        if (s.status === "pending") {
          session.current = s.sessionId;
          if (saved.url) setUrl(saved.url);
          setFlow({ phase: "pending", state: s });
        } else storeSession(null);
      },
      () => {
        if (!stop) storeSession(null);
      },
    );
    return () => {
      stop = true;
    };
  }, [rpc]);

  async function start() {
    if (!urlReady) return;
    setFlow({ phase: "starting" });
    session.current = null;
    try {
      const baseUrl = url.trim();
      const s = await rpc.call("startDeviceConnect", { baseUrl });
      session.current = s.sessionId;
      storeSession({ id: s.sessionId, url: baseUrl });
      apply(s);
    } catch (e) {
      setFlow({ phase: "failed", kind: "error", message: redactSecret(errorText(e)) });
    }
  }

  async function cancel() {
    session.current = null;
    storeSession(null);
    setFlow({ phase: "idle", notice: null });
    try {
      await rpc.call("cancelDeviceConnect", null);
    } catch {
      // the session ends on the server by expiry either way
    }
  }

  const busy = flow.phase === "starting" || flow.phase === "pending" || flow.phase === "approved";

  return (
    <section aria-labelledby={titleId} className="mx-auto flex w-full max-w-md flex-col gap-4 py-4 sm:py-8">
      <div className="flex flex-col gap-1">
        <h2 id={titleId} className="text-base font-semibold text-foreground">
          Connect EVC Mesh
        </h2>
        <p className="text-sm text-muted-foreground">
          Approve this BB in Mesh with your account. No keys to copy: the plugin keeps the token in BB&apos;s secret settings.
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={urlId} className="flex flex-col gap-1 text-xs text-muted-foreground">
          Mesh URL
          <Input
            id={urlId}
            type="url"
            inputMode="url"
            autoComplete="url"
            value={url}
            onChange={(e) => {
              setUrlEdit((n) => n + 1);
              setUrl(e.target.value);
            }}
            disabled={busy}
            placeholder={EXAMPLE_MESH_URL}
            spellCheck={false}
            aria-describedby={urlHintId}
            aria-invalid={check.state === "invalid" || check.state === "failed"}
            className="h-9 text-sm text-foreground placeholder:text-muted-foreground/60"
          />
        </label>
        <UrlHint id={urlHintId} check={check} />
      </div>

      {flow.phase === "pending" ? (
        <PendingCard state={flow.state} onCancel={() => void cancel()} />
      ) : flow.phase === "approved" ? (
        <p role="status" className="rounded-md border border-border px-3 py-3 text-sm text-foreground">
          Connected{flow.state.workspaceName ? ` to ${flow.state.workspaceName}` : ""}. Loading Mesh…
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {flow.phase === "failed" ? (
            <div role="alert" className="rounded-md border border-destructive/40 px-3 py-2.5 text-sm text-destructive">
              {flow.message}
            </div>
          ) : flow.phase === "idle" && flow.notice ? (
            <p role="status" className="text-xs text-muted-foreground">
              {flow.notice}
            </p>
          ) : null}
          <Button onClick={() => void start()} disabled={flow.phase === "starting" || !urlReady} className="w-full">
            {flow.phase === "starting" ? "Starting…" : flow.phase === "failed" ? "Try again" : "Connect with browser"}
          </Button>
        </div>
      )}

      <ManualConnect
        url={url}
        ready={urlReady}
        disabled={busy}
        keyId={keyId}
        keyHintId={keyHintId}
        onConnected={() => onConnectedRef.current()}
      />
    </section>
  );
}

function PendingCard({ state, onCancel }: { state: DeviceConnectState; onCancel(): void }) {
  const expiresAt = Date.parse(state.expiresAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Number.isNaN(expiresAt) ? null : expiresAt - now;
  const link = state.verificationUriComplete || state.verificationUri;

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border px-4 py-4">
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">Your code</span>
        <code data-testid="mesh-user-code" className="select-all font-mono text-2xl font-semibold tracking-[0.2em] text-foreground">
          {state.userCode}
        </code>
        <span className="text-xs text-muted-foreground">Check that Mesh shows the same code before you approve.</span>
      </div>
      {isHttpUrl(link) ? (
        <UrlLink
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-9 w-full items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          Open Mesh to approve
        </UrlLink>
      ) : (
        <p className="break-all text-xs text-muted-foreground">Open {link} and enter the code.</p>
      )}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span role="status" aria-live="polite" className="flex items-center gap-1.5">
          <StatusDot tone="waiting" className="animate-pulse" />
          Waiting for approval in Mesh…
        </span>
        {left !== null ? (
          <span aria-hidden className="tabular-nums">
            {left > 0 ? `Expires in ${formatLeft(left)}` : "Checking…"}
          </span>
        ) : null}
      </div>
      <Button variant="ghost" size="sm" onClick={onCancel} className="self-start">
        Cancel
      </Button>
    </div>
  );
}

function ManualConnect({
  url,
  ready,
  disabled,
  keyId,
  keyHintId,
  onConnected,
}: {
  url: string;
  /** The Mesh URL above has been checked: until then no key is taken or sent. */
  ready: boolean;
  disabled: boolean;
  keyId: string;
  keyHintId: string;
  onConnected(): void;
}) {
  const rpc = useRpc<RpcContract>();
  // Uncontrolled on purpose: the key never enters React state.
  const keyRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || disabled) return;
    const el = keyRef.current;
    const apiKey = el?.value.trim() ?? "";
    if (el) el.value = "";
    if (!apiKey) {
      setError("Paste an API key first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await rpc.call("connectWithToken", { baseUrl: url.trim(), apiKey });
      onConnected();
    } catch (err) {
      setError(redactSecret(errorText(err), apiKey));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="group rounded-md border border-border px-3 py-2 text-sm">
      <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
        Or connect with API key manually
      </summary>
      <form onSubmit={(e) => void submit(e)} className="mt-3 flex flex-col gap-2" aria-label="Connect with API key">
        <label htmlFor={keyId} className="flex flex-col gap-1 text-xs text-muted-foreground">
          API key
          <Input
            id={keyId}
            ref={keyRef}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="mpat_…"
            aria-describedby={keyHintId}
            disabled={disabled || busy || !ready}
            className="h-9 font-mono text-sm text-foreground placeholder:text-muted-foreground/60"
          />
        </label>
        <p id={keyHintId} className="text-xs text-muted-foreground">
          Create a personal token in Mesh under Settings → API Tokens. It connects to the Mesh URL above; the workspace is read from the token.
        </p>
        <InlineError message={error} />
        <Button type="submit" variant="outline" size="sm" disabled={disabled || busy || !ready} className="self-start">
          {busy ? "Connecting…" : "Connect with key"}
        </Button>
      </form>
    </details>
  );
}

/** Compact connection line above the panel tabs: account, workspace and Disconnect. */
export function ConnectedBar({ status, onDisconnected }: { status: StatusOutput; onDisconnected(): void }) {
  const rpc = useRpc<RpcContract>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspace = status.workspaceName || status.workspaceId || status.meshBaseUrl || "Mesh";
  const label = `${status.connected ? "Connected" : "Not reachable"} · ${workspace}`;

  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      await rpc.call("disconnect", null);
      onDisconnected();
    } catch (e) {
      setError(redactSecret(errorText(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5" title={status.user?.name ? `${label} · ${status.user.name}` : label}>
          <StatusDot tone={status.connected ? "working" : "gate"} />
          <span className="truncate" data-testid="mesh-connection">
            {label}
          </span>
        </span>
        <Button size="sm" variant="ghost" onClick={() => void disconnect()} disabled={busy} className="shrink-0">
          {busy ? "Disconnecting…" : "Disconnect"}
        </Button>
      </div>
      <InlineError message={error} />
    </div>
  );
}
