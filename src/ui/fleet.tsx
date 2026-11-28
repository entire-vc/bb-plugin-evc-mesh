// Fleet: active cards (working / waiting / human gate) and the cards this BB
// install watches for threads; plus the compact Fleet Pulse sidebar footer.
import { useState } from "react";
import { useBbNavigate, type ExperimentalSidebarFooterDisclosureProps } from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import type { FleetPulse, TaskSummary } from "../contracts";
import {
  CHANNEL,
  EmptyState,
  ErrorState,
  IconLabel,
  LoadingState,
  PANEL_PATH,
  SectionTitle,
  StatusDot,
  TaskChip,
  isNotConfigured,
  taskTone,
  useMeshRead,
} from "./shared";

const FLEET_CHANNELS = [CHANNEL.fleet, CHANNEL.inbox, CHANNEL.task] as const;

export function useFleetPulse() {
  return useMeshRead((r) => r.call("getFleetPulse", null), "pulse", FLEET_CHANNELS);
}

type Filter = "all" | "working" | "waiting" | "gate";

export function pulseSummary(p: Pick<FleetPulse, "working" | "waiting" | "humanGate">): string {
  return `${p.working} working · ${p.waiting} waiting · ${p.humanGate} gate${p.humanGate === 1 ? "" : "s"}`;
}

export function FleetTab() {
  const pulse = useFleetPulse();
  const nav = useBbNavigate();
  const [filter, setFilter] = useState<Filter>("all");

  if (pulse.loading && !pulse.data) return <LoadingState label="Loading fleet…" />;
  if (pulse.error && !pulse.data) return <ErrorState message={pulse.error} onRetry={pulse.refetch} />;
  const p = pulse.data!;

  const match = (t: TaskSummary) =>
    filter === "all" || (filter === "gate" ? t.humanGate : taskTone(t) === filter && !t.humanGate);
  const tasks = p.topTasks.filter(match);
  const counts: Array<{ key: Filter; label: string; n: number }> = [
    { key: "all", label: "All", n: p.topTasks.length },
    { key: "working", label: "Working", n: p.working },
    { key: "waiting", label: "Waiting", n: p.waiting },
    { key: "gate", label: "Human gate", n: p.humanGate },
  ];
  const activeWatches = p.watches.filter((w) => w.active);

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Filter active cards" className="flex flex-wrap gap-1.5">
        {counts.map((c) => (
          <Button key={c.key} size="sm" variant="ghost" aria-pressed={filter === c.key} onClick={() => setFilter(c.key)}>
            {c.label} <span className="tabular-nums text-muted-foreground">{c.n}</span>
          </Button>
        ))}
      </div>

      <section className="flex flex-col gap-2" aria-label="Active cards">
        <SectionTitle>Active cards</SectionTitle>
        {tasks.length === 0 ? (
          <EmptyState title="Nothing active here" hint="Cards that agents are working on or waiting for appear here." />
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {tasks.map((t) => (
              <li key={t.taskId} className="flex items-center gap-3 px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="truncate text-sm text-foreground" title={t.title}>
                    {t.title}
                  </p>
                  <TaskChip task={t} className="text-muted-foreground" />
                </div>
                <Button size="sm" variant="ghost" onClick={() => nav.openUrl(t.url)} aria-label={`Open #${t.shortId} in Mesh`}>
                  <IconLabel icon="ExternalLink">Open</IconLabel>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2" aria-label="Watched from threads">
        <SectionTitle>Watched from threads</SectionTitle>
        {activeWatches.length === 0 ? (
          <EmptyState title="No watched cards" hint="Use Send to Fleet in a thread to follow a card's progress there." />
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {activeWatches.map((w) => (
              <li key={`${w.taskId}|${w.originThreadId}`} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  #{w.taskId.slice(0, 8)} · {w.lastStatusSlug ?? "pending"}
                  {w.lastRuntimeKind ? ` · ${w.lastRuntimeKind}` : ""}
                </span>
                <Button size="sm" variant="ghost" onClick={() => nav.toThread(w.originThreadId)}>
                  <IconLabel icon="MessageSquare">Open thread</IconLabel>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Sidebar footer disclosure: a one-line summary plus the top active cards. */
export function FleetPulseFooter({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const pulse = useFleetPulse();
  const nav = useBbNavigate();
  const p = pulse.data;

  function open(subPath: string) {
    nav.toPluginPanel(PANEL_PATH, { subPath });
    dismiss();
  }

  return (
    <div className="flex w-full flex-col gap-2 p-2 text-sm" aria-label="Fleet Pulse">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Fleet Pulse</span>
        <Button size="sm" variant="ghost" onClick={() => open("fleet")}>
          Open Fleet
        </Button>
      </div>
      {!p && pulse.loading ? (
        <p role="status" className="text-xs text-muted-foreground">
          Loading…
        </p>
      ) : !p && pulse.error ? (
        isNotConfigured(pulse.error) ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>EVC Mesh is not connected.</span>
            <Button size="sm" variant="outline" onClick={() => open("")}>
              Connect
            </Button>
          </div>
        ) : (
          <p role="alert" className="text-xs text-destructive">
            {pulse.error}
          </p>
        )
      ) : p ? (
        <>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" aria-live="polite">
            <span className="inline-flex items-center gap-1">
              <StatusDot tone="working" /> {p.working} working
            </span>
            <span className="inline-flex items-center gap-1">
              <StatusDot tone="waiting" /> {p.waiting} waiting
            </span>
            <button type="button" className="inline-flex cursor-pointer items-center gap-1 hover:underline" onClick={() => open("inbox")}>
              <StatusDot tone="gate" /> {p.humanGate} gate{p.humanGate === 1 ? "" : "s"}
            </button>
          </p>
          {p.topTasks.length ? (
            <ul className="flex flex-col gap-1">
              {p.topTasks.slice(0, 5).map((t) => (
                <li key={t.taskId} className="min-w-0">
                  <button
                    type="button"
                    className="flex w-full min-w-0 cursor-pointer flex-col items-start rounded px-1 py-0.5 text-left hover:bg-state-hover"
                    onClick={() => nav.openUrl(t.url)}
                    title={t.title}
                  >
                    <span className="w-full truncate text-xs text-foreground">{t.title}</span>
                    <TaskChip task={t} className="text-muted-foreground" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No active cards.</p>
          )}
        </>
      ) : null}
    </div>
  );
}
