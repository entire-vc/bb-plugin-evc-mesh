// Tasks: project / status / assignee / search filters with per-card actions.
import { useEffect, useId, useMemo, useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import type { RpcContract, TaskSummary } from "../contracts";
import { BindHint, ProjectSelect, type ProjectScope } from "./project";
import {
  CHANNEL,
  EmptyState,
  ErrorState,
  IconLabel,
  InlineError,
  LoadingState,
  TaskChip,
  errorText,
  relTime,
  useMeshRead,
} from "./shared";

export const STATUS_FILTERS = [
  { value: "", label: "Any status" },
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "review", label: "Review" },
  { value: "done", label: "Done" },
  { value: "backlog", label: "Backlog" },
] as const;

export function TasksTab({ scope }: { scope: ProjectScope }) {
  const [status, setStatus] = useState("");
  const [assignee, setAssignee] = useState("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const statusId = useId();
  const assigneeId = useId();
  const searchId = useId();

  // Debounce typing into the search request.
  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const enabled = !!scope.projectId || search.length > 0;
  const input = {
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(status ? { status } : {}),
    ...(assignee ? { assigneeId: assignee } : {}),
    ...(search ? { search } : {}),
    limit: 100,
  };
  const tasks = useMeshRead((r) => r.call("listTasks", input), JSON.stringify(input), [CHANNEL.task], enabled);

  // Assignee options come from what the project shows without that filter.
  const [assignees, setAssignees] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (assignee || !tasks.data) return;
    const m = new Map<string, string>();
    for (const t of tasks.data.tasks) if (t.assigneeId) m.set(t.assigneeId, t.assigneeName ?? t.assigneeId.slice(0, 8));
    setAssignees([...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)));
  }, [tasks.data, assignee]);

  const list = tasks.data?.tasks ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <ProjectSelect scope={scope} />
        <label htmlFor={statusId} className="flex flex-col gap-1 text-xs text-muted-foreground">
          Status
          <select
            id={statusId}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-8 rounded-md border border-input bg-transparent px-2 text-sm text-foreground"
          >
            {STATUS_FILTERS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={assigneeId} className="flex flex-col gap-1 text-xs text-muted-foreground">
          Assignee
          <select
            id={assigneeId}
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
            disabled={!scope.projectId}
            className="h-8 rounded-md border border-input bg-transparent px-2 text-sm text-foreground disabled:opacity-50"
          >
            <option value="">Anyone</option>
            {assignees.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={searchId} className="flex flex-col gap-1 text-xs text-muted-foreground">
          Search
          <Input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Title or #id"
            className="h-8 text-sm"
          />
        </label>
      </div>
      <BindHint scope={scope} />
      {!enabled && !scope.ready ? (
        <LoadingState label="Loading projects…" />
      ) : !enabled ? (
        <EmptyState title="Pick a project or search" hint="Bind this BB project to a Mesh project to see its cards by default." />
      ) : tasks.loading && !tasks.data ? (
        <LoadingState label="Loading cards…" />
      ) : tasks.error && !tasks.data ? (
        <ErrorState message={tasks.error} onRetry={tasks.refetch} />
      ) : list.length === 0 ? (
        <EmptyState title="No cards match" hint="Change the status, assignee or search." />
      ) : (
        <>
          {tasks.error ? <InlineError message={tasks.error} /> : null}
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {list.length} card{list.length === 1 ? "" : "s"}
          </p>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border" aria-label="Cards">
            {list.map((t) => (
              <li key={t.taskId}>
                <TaskRow task={t} bbProjectId={scope.bbProjectId} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function TaskRow({ task, bbProjectId }: { task: TaskSummary; bbProjectId: string | null }) {
  const rpc = useRpc<RpcContract>();
  const nav = useBbNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meta = useMemo(() => [task.priority, relTime(task.updatedAt)].filter(Boolean).join(" · "), [task]);

  async function takeOver() {
    setBusy(true);
    setError(null);
    try {
      const r = await rpc.call("takeOverInBb", { taskId: task.taskId, ...(bbProjectId ? { bbProjectId } : {}) });
      nav.toThread(r.threadId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="truncate text-sm text-foreground" title={task.title}>
          {task.title}
        </p>
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <TaskChip task={task} />
          {meta ? <span className="shrink-0">{meta}</span> : null}
        </div>
        <InlineError message={error} />
      </div>
      <div className="flex shrink-0 gap-1.5">
        <Button size="sm" variant="outline" onClick={() => void takeOver()} disabled={busy}>
          <IconLabel icon="Bot">{busy ? "Opening…" : "Take over in BB"}</IconLabel>
        </Button>
        <Button size="sm" variant="ghost" onClick={() => nav.openUrl(task.url)} aria-label={`Open #${task.shortId} in Mesh`}>
          <IconLabel icon="ExternalLink">Open in Mesh</IconLabel>
        </Button>
      </div>
    </div>
  );
}
