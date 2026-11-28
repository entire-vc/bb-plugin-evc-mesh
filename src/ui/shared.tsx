// Shared UI pieces for the EVC Mesh cockpit: a realtime-refreshed RPC read,
// status chips and the empty / loading / error states every surface uses.
// Types come from ../contracts only; the server module is never imported here.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useRealtime, useRpc, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { cn } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import type { RpcContract, TaskSummary } from "../contracts";

export const CHANNEL = {
  auth: "mesh.auth.updated",
  inbox: "mesh.inbox.updated",
  task: "mesh.task.updated",
  fleet: "mesh.fleet.updated",
} as const;

/** Panel path and its tab sub-paths (navPanel `path`). */
export const PANEL_PATH = "mesh";
export const PANEL_TABS = ["inbox", "tasks", "docs", "fleet"] as const;

/** The nav panel's one vertical scroller (the tab body); null outside the panel. */
export const PanelScrollContext = createContext<RefObject<HTMLDivElement | null> | null>(null);
export function usePanelScroller(): RefObject<HTMLDivElement | null> | null {
  return useContext(PanelScrollContext);
}
export type PanelTab = (typeof PANEL_TABS)[number];

/** Thread side-panel tab ids. */
export const THREAD_TAB = { id: "mesh", context: { kind: "thread" as const }, availability: "fixed" as const };
export const COMPOSE_TAB = { id: "mesh-compose", context: { kind: "thread" as const }, availability: "action" as const };

export type Rpc = PluginRpcClient<RpcContract>;
export type Method = keyof RpcContract & string;

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "Something went wrong.";
}

/** True when an RPC error means the plugin has no Mesh credentials yet. */
export function isNotConfigured(message: string | null | undefined): boolean {
  return !!message && /API key|workspace|not configured/i.test(message);
}

export interface MeshRead<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  refetch(): void;
}

/**
 * One RPC read that refetches on the given realtime channels. `inputKey`
 * re-runs the read when it changes; `enabled=false` keeps it idle.
 */
export function useMeshRead<T>(
  call: (rpc: Rpc) => Promise<T>,
  inputKey: string,
  channels: readonly string[] = [],
  enabled = true,
): MeshRead<T> {
  const rpc = useRpc<RpcContract>();
  // Data and error belong to the input key they were fetched for: a new query
  // never shows the previous query's results or error as its own.
  const [result, setResult] = useState<{ key: string; data?: T; error: string | null } | null>(null);
  const [loading, setLoading] = useState(enabled);
  const seq = useRef(0);
  const callRef = useRef(call);
  callRef.current = call;
  const keyRef = useRef(inputKey);
  keyRef.current = inputKey;

  const refetch = useCallback(() => {
    if (!enabled) return;
    const mine = ++seq.current;
    const key = keyRef.current;
    setLoading(true);
    callRef.current(rpc).then(
      (v) => {
        if (mine !== seq.current) return;
        setResult({ key, data: v, error: null });
        setLoading(false);
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        // a refresh of the same key keeps its last good data; a new key gets none
        setResult((prev) => ({ key, data: prev?.key === key ? prev.data : undefined, error: errorText(e) }));
        setLoading(false);
      },
    );
  }, [rpc, enabled]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    refetch();
  }, [refetch, inputKey, enabled]);

  useRealtime(channels[0] ?? CHANNEL.task, channels[0] ? refetch : noop);
  useRealtime(channels[1] ?? CHANNEL.task, channels[1] ? refetch : noop);
  useRealtime(channels[2] ?? CHANNEL.task, channels[2] ? refetch : noop);
  const current = result?.key === inputKey ? result : null;
  // A read that is on but has nothing for its key yet is loading, also in the
  // render between an enable or key change and the effect that starts the call.
  return { data: current?.data, error: current?.error ?? null, loading: enabled && (loading || current === null), refetch };
}

function noop() {}

// ---- chips ------------------------------------------------------------------

export type Tone = "gate" | "working" | "waiting" | "done" | "idle";

export function taskTone(t: Pick<TaskSummary, "humanGate" | "runtimeKind" | "statusCategory">): Tone {
  if (t.humanGate) return "gate";
  if (t.runtimeKind === "working") return "working";
  if (t.runtimeKind === "waiting" || t.runtimeKind === "queued") return "waiting";
  if (t.statusCategory === "done" || t.statusCategory === "cancelled") return "done";
  return "idle";
}

const TONE_DOT: Record<Tone, string> = {
  gate: "bg-amber-500",
  working: "bg-emerald-500",
  waiting: "bg-sky-500",
  done: "bg-muted-foreground/60",
  idle: "bg-muted-foreground/30",
};

const TONE_LABEL: Record<Tone, string> = {
  gate: "needs a human answer",
  working: "working",
  waiting: "waiting",
  done: "done",
  idle: "idle",
};

export function StatusDot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", TONE_DOT[tone], className)} />;
}

export function toneLabel(tone: Tone): string {
  return TONE_LABEL[tone];
}

export function statusText(t: Pick<TaskSummary, "statusSlug" | "statusName" | "statusCategory">): string {
  return t.statusSlug ?? t.statusName ?? t.statusCategory ?? "unknown";
}

/** `#a1b2c3d4 · in_progress · Alex · working` */
export function chipText(t: TaskSummary): string {
  const parts = [`#${t.shortId}`, statusText(t)];
  if (t.assigneeName) parts.push(t.assigneeName);
  if (t.humanGate) parts.push("human gate");
  else if (t.runtimeKind) parts.push(t.runtimeKind);
  return parts.join(" · ");
}

export function TaskChip({ task, className }: { task: TaskSummary; className?: string }) {
  const tone = taskTone(task);
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs", className)}>
      <StatusDot tone={tone} />
      <span className="truncate font-mono">{chipText(task)}</span>
      <span className="sr-only">({toneLabel(tone)})</span>
    </span>
  );
}

// ---- states -----------------------------------------------------------------

export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <p role="status" aria-live="polite" className="px-1 py-6 text-center text-sm text-muted-foreground">
      {label}
    </p>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {hint ? <p className="max-w-sm text-xs text-muted-foreground">{hint}</p> : null}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  if (isNotConfigured(message)) return <NotConfiguredState />;
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-destructive/40 px-3 py-3 text-sm">
      <p className="text-destructive">{message}</p>
      {onRetry ? (
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Passive hint for surfaces outside the Mesh panel (thread tab, compose): the
 * live connect form lives only in the panel (see ./connect).
 */
export function NotConfiguredState() {
  return (
    <EmptyState
      title="Connect EVC Mesh"
      hint="Open Mesh in the sidebar and choose Connect with browser, or set the Mesh URL and API key in this plugin's settings."
    />
  );
}

export function InlineError({ message, id }: { message: string | null; id?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {message}
    </p>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</h3>
      {right}
    </div>
  );
}

export function IconLabel({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <>
      <Icon name={icon} aria-hidden />
      {children}
    </>
  );
}

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
