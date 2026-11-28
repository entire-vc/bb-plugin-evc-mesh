// The «Mesh» nav panel: Inbox, Tasks, Docs and Fleet tabs, routed by subPath.
import { Fragment, useLayoutEffect, useMemo, useRef } from "react";
import { useBbNavigate, type ExperimentalBadge, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { cn } from "../../lib/utils";
import { DocsTab } from "./docs";
import { FleetTab } from "./fleet";
import { InboxTab } from "./inbox";
import { ConnectPanel, ConnectedBar } from "./connect";
import { useProjectScope } from "./project";
import { CHANNEL, PANEL_PATH, PANEL_TABS, PanelScrollContext, type PanelTab, LoadingState, ErrorState, isNotConfigured, useMeshRead } from "./shared";
import { TasksTab } from "./tasks";

const TAB_LABEL: Record<PanelTab, string> = { inbox: "Inbox", tasks: "Tasks", docs: "Docs", fleet: "Fleet" };

// The host mounts the panel in a fixed-height flex column that clips and never
// scrolls (BB 0.50.1 `plugin-panel-body`: `flex min-h-0 flex-1 flex-col
// overflow-hidden`). The panel fills that column at full width, keeps its header
// still and scrolls only its body; the content column stays centred inside the
// scroller so the wheel works over the side gutters too.
const FRAME = "flex min-h-0 flex-1 flex-col";
const SCROLLER = "min-h-0 flex-1 overflow-y-auto";
const COLUMN = "mx-auto w-full min-w-0 max-w-4xl px-4 sm:px-6";

export function tabFromSubPath(subPath: string): PanelTab {
  const first = decodeURIComponent(subPath.split("/")[0] ?? "");
  return (PANEL_TABS as readonly string[]).includes(first) ? (first as PanelTab) : "inbox";
}

export function MeshPanel({ subPath }: PluginNavPanelProps) {
  const nav = useBbNavigate();
  const tab = tabFromSubPath(subPath);
  const status = useMeshRead((r) => r.call("status", null), "status", [CHANNEL.inbox, CHANNEL.fleet, CHANNEL.auth]);
  const configured = status.data?.configured === true;
  // Project reads follow the connection: a new workspace never shows the old one's projects.
  const connectionKey = configured ? `${status.data!.meshBaseUrl}|${status.data!.workspaceId ?? ""}` : "";
  const scope = useProjectScope({ connectionKey, allowBbProjectPick: true });
  const projectNames = useMemo(() => new Map(scope.projects.map((p) => [p.id, p.name])), [scope.projects]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  // The tab body is one element across tabs and connections: each starts at its top.
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [tab, connectionKey]);

  if (!configured && !(status.loading && !status.data)) {
    const notConfigured = status.data ? true : isNotConfigured(status.error);
    if (notConfigured) {
      return (
        <div className={FRAME}>
          <div className={SCROLLER}>
            <div className={cn(COLUMN, "py-4")}>
              {/* The saved Mesh URL, if any: there is no default Mesh. */}
              <ConnectPanel defaultUrl={status.data?.meshBaseUrl ?? null} onConnected={status.refetch} />
            </div>
          </div>
        </div>
      );
    }
  }

  const body = (() => {
    if (status.loading && !status.data) return <LoadingState />;
    if (status.error && !status.data) return <ErrorState message={status.error} onRetry={status.refetch} />;
    switch (tab) {
      case "inbox":
        return <InboxTab projectNames={projectNames} />;
      case "tasks":
        return <TasksTab scope={scope} />;
      case "docs":
        return <DocsTab scope={scope} />;
      case "fleet":
        return <FleetTab />;
    }
  })();

  const inboxCount = status.data?.inboxCount ?? 0;
  return (
    <div className={FRAME}>
      <div className={cn(COLUMN, "flex shrink-0 flex-col gap-4 pt-4")}>
        {status.data ? <ConnectedBar status={status.data} onDisconnected={status.refetch} /> : null}
        <div role="tablist" aria-label="Mesh sections" className="flex gap-1 overflow-x-auto border-b border-border">
          {PANEL_TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`mesh-tab-${t}`}
              aria-selected={tab === t}
              aria-controls="mesh-tabpanel"
              onClick={() => nav.toPluginPanel(PANEL_PATH, { subPath: t })}
              className={cn(
                "-mb-px flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-sm",
                tab === t ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {TAB_LABEL[t]}
              {t === "inbox" && inboxCount > 0 ? (
                <span className="rounded-full bg-amber-500/15 px-1.5 text-xs tabular-nums text-amber-700 dark:text-amber-400">{inboxCount}</span>
              ) : null}
            </button>
          ))}
        </div>
        {status.data?.lastSyncError ? (
          <p className="text-xs text-muted-foreground">Last sync failed: {status.data.lastSyncError}</p>
        ) : null}
      </div>
      {/* tabIndex: PageDown / End / arrows scroll the tab body once it has focus. */}
      <div
        ref={scrollerRef}
        id="mesh-tabpanel"
        role="tabpanel"
        aria-labelledby={`mesh-tab-${tab}`}
        tabIndex={0}
        className={cn(SCROLLER, "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset")}
      >
        <div className={cn(COLUMN, "py-4")}>
          <PanelScrollContext.Provider value={scrollerRef}>
            {/* A new connection (URL or workspace) remounts the tab: its reads, filters,
                search and an open document all belong to the previous workspace. */}
            <Fragment key={connectionKey}>{body}</Fragment>
          </PanelScrollContext.Provider>
        </div>
      </div>
    </div>
  );
}

/** Live count of open human-gate questions for the panel's nav entry. */
export function useInboxBadge(): ExperimentalBadge | null {
  const status = useMeshRead((r) => r.call("status", null), "badge", [CHANNEL.inbox]);
  const n = status.data?.configured ? status.data.inboxCount : 0;
  if (!Number.isInteger(n) || n <= 0) return null;
  return { count: n, tone: "warning", label: `${n} open Mesh question${n === 1 ? "" : "s"}` };
}
