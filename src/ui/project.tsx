// Mesh project scope: defaults to the Mesh project bound to the current BB
// project, lets the user pick another one, and binds the BB project on demand.
// In the global Mesh panel (no BB project in view) the user picks the BB
// project too, so «Take over in BB» and Bind work without a manual RPC.
import { useEffect, useId, useState } from "react";
import { useBbContext, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import type { BbProjectSummary, MeshProject, RpcContract } from "../contracts";
import { InlineError, errorText, useMeshRead } from "./shared";

export interface ProjectScope {
  /** The BB project in view, or the one picked in the global panel. */
  bbProjectId: string | null;
  /** True when BB shows no project and the user picks one here. */
  pickBbProject: boolean;
  bbProjects: BbProjectSummary[];
  bbProjectsError: string | null;
  bbProjectsLoading: boolean;
  setBbProjectId(id: string): void;
  /** The Mesh project bound to it, if any. */
  boundProjectId: string | null;
  boundProjectName: string | null;
  projects: MeshProject[];
  projectsError: string | null;
  /** Selected Mesh project ("" = none). */
  projectId: string;
  setProjectId(id: string): void;
  /** Bind the BB project to the selected Mesh project. */
  bind(): Promise<void>;
  bindError: string | null;
  ready: boolean;
}

export interface ProjectScopeOptions {
  /**
   * Identity of the Mesh connection (base URL + workspace). Reads re-run when
   * it changes and stay idle while it is "" (not connected). Omitted: always on.
   */
  connectionKey?: string;
  /** Offer a BB project picker when BB has no project in view (global panel). */
  allowBbProjectPick?: boolean;
}

export function useProjectScope({ connectionKey, allowBbProjectPick = false }: ProjectScopeOptions = {}): ProjectScope {
  const rpc = useRpc<RpcContract>();
  const { projectId: contextBbProjectId } = useBbContext();
  const connected = connectionKey === undefined || connectionKey !== "";
  const pickBbProject = allowBbProjectPick && !contextBbProjectId;
  const [pickedBbProjectId, setPickedBbProjectId] = useState("");
  const bbProjectId = contextBbProjectId ?? (pickBbProject && pickedBbProjectId ? pickedBbProjectId : null);

  const projects = useMeshRead((r) => r.call("listProjects", null), `projects|${connectionKey ?? ""}`, [], connected);
  const bbProjects = useMeshRead((r) => r.call("listBbProjects", null), "bb-projects", [], pickBbProject);
  const binding = useMeshRead(
    (r) => r.call("getProjectBinding", { bbProjectId: bbProjectId ?? "" }),
    `${bbProjectId ?? ""}|${connectionKey ?? ""}`,
    [],
    !!bbProjectId && connected,
  );
  const boundProjectId = binding.data?.binding?.meshProjectId ?? null;
  const [projectId, setProjectId] = useState("");
  const [touched, setTouched] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);

  // A new connection (or workspace) invalidates the previous Mesh project pick.
  useEffect(() => {
    setProjectId("");
    setTouched(false);
    setBindError(null);
  }, [connectionKey]);

  useEffect(() => {
    if (!touched && boundProjectId) setProjectId(boundProjectId);
  }, [boundProjectId, touched]);

  // One BB project: nothing to choose.
  const bbList = bbProjects.data?.projects ?? [];
  const onlyBbProject = bbList.length === 1 ? bbList[0]!.id : "";
  useEffect(() => {
    if (pickBbProject && onlyBbProject && !pickedBbProjectId) setPickedBbProjectId(onlyBbProject);
  }, [pickBbProject, onlyBbProject, pickedBbProjectId]);

  return {
    bbProjectId,
    pickBbProject,
    bbProjects: bbList,
    bbProjectsError: bbProjects.error,
    bbProjectsLoading: bbProjects.loading,
    setBbProjectId(id) {
      setBindError(null);
      setPickedBbProjectId(id);
    },
    boundProjectId,
    boundProjectName: binding.data?.binding?.meshProjectName ?? null,
    projects: projects.data?.projects ?? [],
    projectsError: projects.error,
    projectId,
    setProjectId(id) {
      setTouched(true);
      setProjectId(id);
    },
    async bind() {
      if (!bbProjectId || !projectId) return;
      setBindError(null);
      try {
        await rpc.call("setProjectBinding", { bbProjectId, meshProjectId: projectId });
        binding.refetch();
      } catch (e) {
        setBindError(errorText(e));
      }
    },
    bindError,
    ready: !projects.loading && !(bbProjectId && binding.loading),
  };
}

export function ProjectSelect({ scope, label = "Project" }: { scope: ProjectScope; label?: string }) {
  const id = useId();
  return (
    <label htmlFor={id} className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <select
        id={id}
        value={scope.projectId}
        onChange={(e) => scope.setProjectId(e.target.value)}
        className="h-8 min-w-0 rounded-md border border-input bg-transparent px-2 text-sm text-foreground"
      >
        <option value="">{scope.projects.length ? "All / pick a project" : "No projects"}</option>
        {scope.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.id === scope.boundProjectId ? (scope.pickBbProject ? " (bound)" : " (this BB project)") : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Offer to bind the BB project when it has no Mesh project yet. In the global
 * panel this is a BB project picker plus Bind.
 */
export function BindHint({ scope }: { scope: ProjectScope }) {
  if (scope.pickBbProject) return <BbProjectBind scope={scope} />;
  if (!scope.bbProjectId || scope.boundProjectId || !scope.projectId) return null;
  const name = scope.projects.find((p) => p.id === scope.projectId)?.name ?? "this Mesh project";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>This BB project has no Mesh project yet.</span>
      <Button size="sm" variant="outline" onClick={() => void scope.bind()}>
        Bind to {name}
      </Button>
      {scope.bindError ? (
        <span role="alert" className="text-destructive">
          {scope.bindError}
        </span>
      ) : null}
    </div>
  );
}

function BbProjectBind({ scope }: { scope: ProjectScope }) {
  const id = useId();
  const hintId = useId();
  const [busy, setBusy] = useState(false);
  const meshName = scope.projects.find((p) => p.id === scope.projectId)?.name ?? null;
  const bbName = scope.bbProjects.find((p) => p.id === scope.bbProjectId)?.name ?? null;
  const boundName =
    scope.projects.find((p) => p.id === scope.boundProjectId)?.name ?? scope.boundProjectName ?? null;
  const canBind = !!scope.bbProjectId && !!scope.projectId && scope.boundProjectId !== scope.projectId;

  let hint: string;
  if (!scope.bbProjectId) hint = "Pick the BB project where «Take over in BB» opens new threads.";
  else if (scope.boundProjectId && scope.boundProjectId === scope.projectId) hint = `${bbName ?? "This BB project"} is bound to ${boundName ?? "this Mesh project"}.`;
  else if (scope.boundProjectId) hint = `${bbName ?? "This BB project"} is bound to ${boundName ?? "another Mesh project"}.${meshName ? ` Bind it to ${meshName} instead?` : ""}`;
  else hint = `${bbName ?? "This BB project"} has no Mesh project yet.${meshName ? "" : " Pick a Mesh project to bind it."}`;

  async function bind() {
    setBusy(true);
    try {
      await scope.bind();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-dashed border-border px-3 py-2.5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label htmlFor={id} className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
          BB project
          <select
            id={id}
            value={scope.bbProjectId ?? ""}
            onChange={(e) => scope.setBbProjectId(e.target.value)}
            aria-describedby={hintId}
            disabled={scope.bbProjectsLoading && scope.bbProjects.length === 0}
            className="h-8 min-w-0 rounded-md border border-input bg-transparent px-2 text-sm text-foreground disabled:opacity-50"
          >
            <option value="">
              {scope.bbProjectsLoading && scope.bbProjects.length === 0
                ? "Loading BB projects…"
                : scope.bbProjects.length
                  ? "Pick a BB project"
                  : "No BB projects"}
            </option>
            {scope.bbProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <Button size="sm" variant="outline" onClick={() => void bind()} disabled={!canBind || busy} className="sm:mb-px">
          {busy ? "Binding…" : meshName ? `Bind to ${meshName}` : "Bind"}
        </Button>
      </div>
      <p id={hintId} className="text-xs text-muted-foreground" aria-live="polite">
        {hint}
      </p>
      <InlineError message={scope.bbProjectsError ? `Could not load BB projects: ${scope.bbProjectsError}` : null} />
      <InlineError message={scope.bindError} />
    </div>
  );
}
