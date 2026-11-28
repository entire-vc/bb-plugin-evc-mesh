// EVC Mesh frontend entry: registers the cockpit (nav panel with a live inbox
// badge), the thread chip and «Mesh» tab, message actions and Fleet Pulse.
// Types come from ./contracts only; the server module is never imported here.
// Icons: evc-mesh/evc is the Entire VC mark declared in package.json
// bb.branding.experimental_icons; message actions keep BB's own glyphs
// (see README «Icons»).
import { definePluginApp, type PluginMessageActionContext } from "@get-bb/plugin-sdk/app";
import { ComposeTab, type ComposeMode } from "./ui/compose";
import { FleetPulseFooter } from "./ui/fleet";
import { MeshPanel, useInboxBadge } from "./ui/panel";
import { COMPOSE_TAB, PANEL_PATH } from "./ui/shared";
import { ThreadHeaderChip, ThreadMeshTab, ThreadRowChip, useThreadChips, type ChipMap } from "./ui/thread";

const COMPOSE_TITLE: Record<ComposeMode, string> = {
  task: "New Mesh task",
  comment: "Post to Mesh card",
  doc: "Save to Mesh Doc",
};

/** Open the compose tab for a message; selected text wins over the whole message. */
export function openCompose(mode: ComposeMode, ctx: PluginMessageActionContext): boolean {
  const text = (ctx.selectedText ?? ctx.message.text ?? "").slice(0, 50_000);
  const ok = ctx.experimental_panel.openTab({ tab: COMPOSE_TAB, params: { mode, text }, title: COMPOSE_TITLE[mode] });
  if (!ok) console.warn("[evc-mesh] this surface has no side panel for the Mesh compose tab");
  return ok;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "mesh",
    title: "Mesh",
    icon: "evc-mesh/evc",
    path: PANEL_PATH,
    component: MeshPanel,
    experimental_useBadge: useInboxBadge,
  });

  app.slots.experimental_threadHeaderRow({ id: "mesh-card", order: 50, component: ThreadHeaderChip });
  app.slots.experimental_threadRowMetadata<ChipMap>({ id: "mesh-card", order: 50, useData: useThreadChips, component: ThreadRowChip });

  app.slots.experimental_tab({
    id: "mesh",
    title: "Mesh",
    icon: "evc-mesh/evc",
    tooltip: "Linked Mesh card or doc",
    layout: "padded",
    context: { kind: "thread" },
    availability: "fixed",
    component: ThreadMeshTab,
  });
  app.slots.experimental_tab({
    id: COMPOSE_TAB.id,
    title: "Mesh",
    icon: "evc-mesh/evc",
    layout: "padded",
    context: { kind: "thread" },
    availability: "action",
    component: ComposeTab,
  });

  app.slots.messageAction({ id: "mesh-create-task", title: "Create Mesh task", icon: "ListTodo", run: (ctx) => void openCompose("task", ctx) });
  app.slots.messageAction({ id: "mesh-post-comment", title: "Post to linked Mesh card", icon: "MessageSquarePlus", run: (ctx) => void openCompose("comment", ctx) });
  app.slots.messageAction({ id: "mesh-save-doc", title: "Save to Mesh Doc", icon: "FileText", run: (ctx) => void openCompose("doc", ctx) });

  app.experimental_sidebarFooter.register({ kind: "disclosure", id: "fleet-pulse", label: "Fleet Pulse", icon: "evc-mesh/evc", component: FleetPulseFooter });
});
