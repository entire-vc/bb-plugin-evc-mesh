// Inbox: open human-gate questions, answered from BB.
import { useId, useMemo, useState } from "react";
import { useBbContext, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import type { RpcContract, TaskSummary } from "../contracts";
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

export function InboxTab({ projectNames }: { projectNames: Map<string, string> }) {
  const inbox = useMeshRead((r) => r.call("listInbox", null), "inbox", [CHANNEL.inbox, CHANNEL.task]);
  const status = useMeshRead((r) => r.call("status", null), "status", [CHANNEL.inbox]);
  const [project, setProject] = useState("");
  const filterId = useId();

  const items = inbox.data?.items ?? [];
  const projectsInInbox = useMemo(() => [...new Set(items.map((t) => t.projectId))], [items]);
  const shown = project ? items.filter((t) => t.projectId === project) : items;

  if (inbox.loading && !inbox.data) return <LoadingState label="Loading questions…" />;
  if (inbox.error && !inbox.data) return <ErrorState message={inbox.error} onRetry={inbox.refetch} />;

  const canAnswer = inbox.data?.canAnswerHumanGate ?? false;
  const reason = canAnswer ? null : (status.data?.canAnswerReason ?? "This Mesh token cannot answer human gates.");

  return (
    <div className="flex flex-col gap-3">
      {items.length > 0 && projectsInInbox.length > 1 ? (
        <label htmlFor={filterId} className="flex items-center gap-2 text-xs text-muted-foreground">
          Project
          <select
            id={filterId}
            value={project}
            onChange={(e) => setProject(e.target.value)}
            className="h-8 min-w-0 rounded-md border border-input bg-transparent px-2 text-sm text-foreground"
          >
            <option value="">All ({items.length})</option>
            {projectsInInbox.map((id) => (
              <option key={id} value={id}>
                {projectNames.get(id) ?? id.slice(0, 8)} ({items.filter((t) => t.projectId === id).length})
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {reason ? (
        <p id="mesh-inbox-cannot-answer" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Answering is off: {reason}
        </p>
      ) : null}
      {inbox.error ? <InlineError message={`Showing cached questions: ${inbox.error}`} /> : null}
      {shown.length === 0 ? (
        <EmptyState title="No open questions" hint="Cards waiting for a human answer show up here." />
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Open questions">
          {shown.map((t) => (
            <li key={t.taskId}>
              <InboxItem task={t} canAnswer={canAnswer} projectName={projectNames.get(t.projectId) ?? null} onAnswered={inbox.refetch} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InboxItem({
  task,
  canAnswer,
  projectName,
  onAnswered,
}: {
  task: TaskSummary;
  canAnswer: boolean;
  projectName: string | null;
  onAnswered(): void;
}) {
  const rpc = useRpc<RpcContract>();
  const nav = useBbNavigate();
  const { projectId: bbProjectId } = useBbContext();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<"answer" | "discuss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();
  const errId = useId();

  async function submit() {
    if (!answer.trim()) return;
    setBusy("answer");
    setError(null);
    try {
      await rpc.call("answerHumanGate", { taskId: task.taskId, answer: answer.trim() });
      setAnswer("");
      onAnswered();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function discuss() {
    setBusy("discuss");
    setError(null);
    try {
      const r = await rpc.call("takeOverInBb", { taskId: task.taskId, ...(bbProjectId ? { bbProjectId } : {}) });
      nav.toThread(r.threadId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const question = task.gateReason ?? task.title;
  return (
    <article className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3" aria-label={`Question on #${task.shortId}`}>
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <TaskChip task={task} />
        <span className="text-xs text-muted-foreground">
          {[projectName, relTime(task.humanGateArmedAt ?? task.updatedAt)].filter(Boolean).join(" · ")}
        </span>
      </header>
      <p className="text-sm font-medium break-words text-foreground">{task.title}</p>
      {question !== task.title ? <p className="text-sm break-words whitespace-pre-wrap text-foreground/90">{question}</p> : null}
      {task.recommendedDefault ? (
        <p className="text-xs text-muted-foreground">
          Recommended:{" "}
          <button
            type="button"
            className="cursor-pointer underline underline-offset-2 hover:text-foreground disabled:cursor-not-allowed"
            disabled={!canAnswer}
            onClick={() => setAnswer(task.recommendedDefault ?? "")}
          >
            {task.recommendedDefault}
          </button>
        </p>
      ) : null}
      <label htmlFor={fieldId} className="sr-only">
        Answer for #{task.shortId}
      </label>
      <textarea
        id={fieldId}
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        disabled={!canAnswer || busy !== null}
        placeholder={canAnswer ? "Your answer…" : "Answering is off for this token"}
        rows={2}
        className="min-h-16 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      />
      <InlineError id={errId} message={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => void submit()}
          disabled={!canAnswer || busy !== null || !answer.trim()}
          aria-describedby={canAnswer ? (error ? errId : undefined) : "mesh-inbox-cannot-answer"}
        >
          {busy === "answer" ? "Sending…" : "Submit Answer"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void discuss()} disabled={busy !== null}>
          <IconLabel icon="MessageSquare">{busy === "discuss" ? "Opening…" : "Discuss in thread"}</IconLabel>
        </Button>
        <Button size="sm" variant="ghost" onClick={() => nav.openUrl(task.url)}>
          <IconLabel icon="ExternalLink">Open in Mesh</IconLabel>
        </Button>
      </div>
    </article>
  );
}

