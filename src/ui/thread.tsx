// Thread surfaces: the linked-card chip in the thread header and thread rows,
// and the thread side-panel tab «Mesh» (card / doc view, or search and link).
import { useEffect, useId, useState } from "react";
import {
  Markdown,
  experimental_useAppPanel,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalThreadHeaderRowProps,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import type { RpcContract, TaskDetail, TaskSummary, ThreadChip } from "../contracts";
import { DocView } from "./docs";
import { CreateTaskForm } from "./compose";
import {
  CHANNEL,
  EmptyState,
  ErrorState,
  IconLabel,
  InlineError,
  LoadingState,
  SectionTitle,
  StatusDot,
  THREAD_TAB,
  TaskChip,
  chipText,
  errorText,
  relTime,
  statusText,
  taskTone,
  toneLabel,
  useMeshRead,
} from "./shared";

export function useThreadBinding(threadId: string) {
  return useMeshRead((r) => r.call("getThreadBinding", { threadId }), threadId, [CHANNEL.task, CHANNEL.fleet]);
}

// ---- header row -------------------------------------------------------------

export function ThreadHeaderChip({ threadId }: ExperimentalThreadHeaderRowProps) {
  const binding = useThreadBinding(threadId);
  const panel = experimental_useAppPanel();
  const nav = useBbNavigate();
  const b = binding.data?.binding;
  if (!b) return null;
  const openTab = () => {
    if (!panel.openTab({ tab: THREAD_TAB })) {
      if (b.task) nav.openUrl(b.task.url);
    }
  };
  return (
    <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-1 text-xs text-muted-foreground">
      <span className="shrink-0 font-medium">Mesh</span>
      <button
        type="button"
        onClick={openTab}
        className="flex min-w-0 cursor-pointer items-center rounded px-1 py-0.5 hover:bg-state-hover hover:text-foreground"
        aria-label={b.task ? `Linked Mesh card ${chipText(b.task)}. Open the Mesh tab` : "Open the Mesh tab"}
      >
        {b.task ? (
          <TaskChip task={b.task} />
        ) : b.taskId ? (
          <span className="font-mono">#{b.taskId.slice(0, 8)}</span>
        ) : (
          <span>Linked Mesh doc</span>
        )}
      </button>
    </div>
  );
}

// ---- thread row metadata ----------------------------------------------------

export type ChipMap = Record<string, ThreadChip | null> | undefined;

/** One batched, cache-only read for every thread a list may draw. */
export function useThreadChips({ threads }: ExperimentalThreadRowMetadataDataInput): ChipMap {
  const rpc = useRpc<RpcContract>();
  const keys = threads.map((t) => t.id);
  const keyStr = keys.join("|");
  const [data, setData] = useState<ChipMap>(undefined);
  const [tick, setTick] = useState(0);
  useRealtime(CHANNEL.task, () => setTick((n) => n + 1));
  useRealtime(CHANNEL.fleet, () => setTick((n) => n + 1));
  useEffect(() => {
    if (!keyStr) {
      setData({});
      return;
    }
    let live = true;
    rpc.call("threadBindings", { keys: keyStr.split("|").slice(0, 500) }).then(
      (r) => live && setData(r),
      () => live && setData((d) => d ?? {}),
    );
    return () => {
      live = false;
    };
  }, [rpc, keyStr, tick]);
  return data;
}

export function ThreadRowChip({ thread, data }: ExperimentalThreadRowMetadataProps<ChipMap>) {
  const chip = data?.[thread.id];
  if (!chip) return null;
  const t = chip.task;
  if (!t) {
    if (!chip.taskId) return null;
    return <span className="font-mono text-xs text-muted-foreground">#{chip.taskId.slice(0, 8)}</span>;
  }
  const tone = taskTone(t);
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground" title={`Mesh ${chipText(t)}`}>
      <StatusDot tone={tone} />
      <span className="truncate font-mono">{chipText(t)}</span>
      <span className="sr-only">({toneLabel(tone)})</span>
    </span>
  );
}

// ---- thread tab «Mesh» --------------------------------------------------------

export function ThreadMeshTab({ threadId }: ExperimentalThreadTabProps) {
  const binding = useThreadBinding(threadId);
  if (binding.loading && !binding.data) return <LoadingState />;
  if (binding.error && !binding.data) return <ErrorState message={binding.error} onRetry={binding.refetch} />;
  const b = binding.data?.binding;
  if (b?.taskId) return <LinkedCard threadId={threadId} taskId={b.taskId} />;
  if (b?.docId) return <DocView docId={b.docId} />;
  return <LinkFinder threadId={threadId} onLinked={binding.refetch} />;
}

function LinkedCard({ threadId, taskId }: { threadId: string; taskId: string }) {
  const task = useMeshRead((r) => r.call("getTask", { taskId }), taskId, [CHANNEL.task, CHANNEL.inbox]);
  if (task.loading && !task.data) return <LoadingState label="Loading card…" />;
  if (task.error && !task.data) return <ErrorState message={task.error} onRetry={task.refetch} />;
  return <CardView threadId={threadId} task={task.data!} onChanged={task.refetch} stale={task.error} />;
}

function CardView({ threadId, task, onChanged, stale }: { threadId: string; task: TaskDetail; onChanged(): void; stale: string | null }) {
  const rpc = useRpc<RpcContract>();
  const nav = useBbNavigate();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<"comment" | "fleet" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const commentId = useId();

  async function postComment() {
    if (!comment.trim()) return;
    setBusy("comment");
    setError(null);
    setNotice(null);
    try {
      await rpc.call("addComment", { taskId: task.taskId, body: comment.trim() });
      setComment("");
      setNotice("Comment posted.");
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function sendToFleet() {
    setBusy("fleet");
    setError(null);
    setNotice(null);
    try {
      const r = await rpc.call("sendTaskToFleet", { threadId, taskId: task.taskId });
      setNotice(
        r.released
          ? "Sent to Fleet: no-runner removed, the card is in the Fleet queue and this thread follows its status."
          : "Sent to Fleet: the card is already in the Fleet queue; this thread now follows its status.",
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const outgoing = task.dependencies.filter((d) => d.direction === "outgoing");
  const incoming = task.dependencies.filter((d) => d.direction === "incoming");

  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm">
      <header className="flex flex-col gap-1.5">
        <TaskChip task={task} className="text-muted-foreground" />
        <h2 className="text-base font-semibold break-words text-foreground">{task.title}</h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          <dt className="text-muted-foreground">Status</dt>
          <dd>{task.statusName ?? statusText(task)}</dd>
          <dt className="text-muted-foreground">Assignee</dt>
          <dd>{task.assigneeName ?? "Unassigned"}</dd>
          <dt className="text-muted-foreground">Priority</dt>
          <dd>{task.priority ?? "none"}</dd>
          {task.humanGate ? (
            <>
              <dt className="text-muted-foreground">Human gate</dt>
              <dd className="text-amber-600">{task.gateReason ?? "open question"}</dd>
            </>
          ) : null}
        </dl>
        <div className="flex flex-wrap gap-1.5 pt-1">
          <Button size="sm" onClick={() => void sendToFleet()} disabled={busy !== null}>
            <IconLabel icon="Send">{busy === "fleet" ? "Sending…" : "Send to Fleet"}</IconLabel>
          </Button>
          <Button size="sm" variant="outline" onClick={() => nav.openUrl(task.url)}>
            <IconLabel icon="ExternalLink">Open in Mesh</IconLabel>
          </Button>
        </div>
        {notice ? (
          <p role="status" className="text-xs text-muted-foreground">
            {notice}
          </p>
        ) : null}
        <InlineError message={error} />
        {stale ? <InlineError message={`Showing the last loaded card: ${stale}`} /> : null}
      </header>

      <section className="flex flex-col gap-1.5" aria-label="Description">
        <SectionTitle>Description</SectionTitle>
        {task.description?.trim() ? (
          <div className="max-h-96 overflow-y-auto rounded-md border border-border px-3 py-2">
            <Markdown content={task.description} className="min-w-0 text-sm break-words" />
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No description.</p>
        )}
      </section>

      <section className="flex flex-col gap-1.5" aria-label="Dependencies">
        <SectionTitle>Dependencies</SectionTitle>
        {task.dependencies.length === 0 ? (
          <p className="text-xs text-muted-foreground">No dependencies.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-xs">
            {[...outgoing, ...incoming].map((d) => (
              <li key={`${d.direction}-${d.taskId}`} className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-muted-foreground">{d.direction === "outgoing" ? "Waits on" : "Blocks"}</span>
                <button type="button" className="min-w-0 cursor-pointer truncate text-left hover:underline" onClick={() => nav.openUrl(d.url)}>
                  <span className="font-mono">#{d.shortId}</span> {d.title ?? ""}
                </button>
                <span className="shrink-0 text-muted-foreground">
                  {d.condition ?? "task_done"}
                  {d.met ? " ✓" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-1.5" aria-label="Merge requests and commits">
        <SectionTitle>VCS / MR</SectionTitle>
        {task.vcsLinks.length === 0 ? (
          <p className="text-xs text-muted-foreground">No linked merge requests.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-xs">
            {task.vcsLinks.map((l) => (
              <li key={l.id} className="flex min-w-0 items-center gap-2">
                <button type="button" className="min-w-0 cursor-pointer truncate text-left hover:underline" onClick={() => nav.openUrl(l.url)}>
                  {l.title || l.externalId || l.url}
                </button>
                <span className="shrink-0 text-muted-foreground">
                  {[l.status, l.pipelineStatus ? `CI ${l.pipelineStatus}` : null].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-1.5" aria-label="Comments">
        <SectionTitle>Latest comments</SectionTitle>
        {task.comments.length === 0 ? (
          <p className="text-xs text-muted-foreground">No comments yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {task.comments.map((c) => (
              <li key={c.id} className="rounded-md border border-border px-3 py-2">
                <p className="mb-1 text-xs text-muted-foreground">
                  {[c.authorName ?? "Someone", relTime(c.createdAt)].filter(Boolean).join(" · ")}
                </p>
                <Markdown content={c.body} className="min-w-0 text-sm break-words" />
              </li>
            ))}
          </ul>
        )}
        <label htmlFor={commentId} className="sr-only">
          Comment on #{task.shortId}
        </label>
        <textarea
          id={commentId}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={3}
          placeholder="Write a comment…"
          disabled={busy !== null}
          className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        />
        <div>
          <Button size="sm" variant="outline" onClick={() => void postComment()} disabled={busy !== null || !comment.trim()}>
            {busy === "comment" ? "Posting…" : "Post comment"}
          </Button>
        </div>
      </section>
    </div>
  );
}

function LinkFinder({ threadId, onLinked }: { threadId: string; onLinked(): void }) {
  const rpc = useRpc<RpcContract>();
  const { projectId: bbProjectId } = useBbContext();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const searchId = useId();

  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const isRef = /^#?[0-9a-f]{6,12}$/i.test(search);
  const tasks = useMeshRead(
    (r) => (isRef ? r.call("getTask", { taskId: search }).then((t) => ({ tasks: [t as TaskSummary] })) : r.call("listTasks", { search, limit: 20 })),
    search,
    [],
    search.length > 0,
  );
  const docs = useMeshRead(
    (r) => r.call("searchDocs", { query: search, ...(bbProjectId ? { bbProjectId } : {}), limit: 10 }),
    `${bbProjectId}|${search}`,
    [],
    search.length > 0 && !isRef && !!bbProjectId,
  );

  async function link(input: { taskId?: string; docId?: string }, key: string) {
    setBusy(key);
    setError(null);
    try {
      await rpc.call("linkThread", { threadId, ...input });
      onLinked();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  if (creating) {
    return (
      <div className="flex flex-col gap-3">
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setCreating(false)}>
          <IconLabel icon="ArrowLeft">Back to search</IconLabel>
        </Button>
        <CreateTaskForm threadId={threadId} initialText="" onDone={onLinked} />
      </div>
    );
  }

  const taskList = tasks.data?.tasks ?? [];
  const docList = docs.data?.docs ?? [];
  return (
    <div className="flex flex-col gap-3 text-sm">
      <EmptyState
        title="This thread is not linked to Mesh"
        hint="Find a card or document to link, or create a card from this thread."
        action={
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            <IconLabel icon="Plus">Create task from thread</IconLabel>
          </Button>
        }
      />
      <label htmlFor={searchId} className="flex flex-col gap-1 text-xs text-muted-foreground">
        Find a card or document
        <Input id={searchId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title or #id" className="h-8 text-sm" />
      </label>
      <InlineError message={error} />
      {!search ? null : tasks.loading && !tasks.data ? (
        <LoadingState label="Searching…" />
      ) : tasks.error && !tasks.data ? (
        <ErrorState message={tasks.error} onRetry={tasks.refetch} />
      ) : (
        <>
          <section aria-label="Cards found" className="flex flex-col gap-1.5">
            <SectionTitle>Cards</SectionTitle>
            {taskList.length === 0 ? (
              <p className="text-xs text-muted-foreground">No cards match.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {taskList.map((t) => (
                  <li key={t.taskId} className="flex items-center gap-2 px-3 py-2">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{t.title}</span>
                      <TaskChip task={t} className="text-muted-foreground" />
                    </div>
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void link({ taskId: t.taskId }, t.taskId)}>
                      {busy === t.taskId ? "Linking…" : "Link card"}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {!isRef ? (
            <section aria-label="Documents found" className="flex flex-col gap-1.5">
              <SectionTitle>Documents</SectionTitle>
              {!bbProjectId ? (
                <p className="text-xs text-muted-foreground">Open a project to search its documents.</p>
              ) : docs.error && !docs.data ? (
                <p className="text-xs text-muted-foreground">{docs.error}</p>
              ) : docList.length === 0 ? (
                <p className="text-xs text-muted-foreground">{docs.loading ? "Searching…" : "No documents match."}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                  {docList.map((d) => (
                    <li key={d.id} className="flex items-center gap-2 px-3 py-2">
                      <span className="min-w-0 flex-1 truncate">{d.title}</span>
                      <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void link({ docId: d.id }, d.id)}>
                        {busy === d.id ? "Linking…" : "Link doc"}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
