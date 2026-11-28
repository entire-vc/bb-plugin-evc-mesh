// Message actions land here: a thread action tab that creates a card (with an
// optional Send to Fleet), posts to the linked card, or saves to a Mesh doc.
import { useId, useState } from "react";
import { useBbNavigate, useRpc, type ExperimentalThreadActionTabProps } from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import type { RpcContract } from "../contracts";
import { ProjectSelect, useProjectScope } from "./project";
import { CHANNEL, EmptyState, ErrorState, IconLabel, InlineError, LoadingState, errorText, useMeshRead } from "./shared";

export type ComposeMode = "task" | "comment" | "doc";
export interface ComposeParams {
  mode: ComposeMode;
  text: string;
}

export function parseComposeParams(raw: unknown): ComposeParams | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (p.mode !== "task" && p.mode !== "comment" && p.mode !== "doc") return null;
  return { mode: p.mode, text: typeof p.text === "string" ? p.text : "" };
}

/** First non-empty line, trimmed to a card title. */
export function titleFrom(text: string, max = 120): string {
  const line = text.split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const TEXTAREA =
  "w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60";

export function ComposeTab({ threadId, params }: ExperimentalThreadActionTabProps) {
  const p = parseComposeParams(params);
  if (!p) return <EmptyState title="Nothing to do" hint="Start from a message: Create Mesh task, Post to linked Mesh card or Save to Mesh Doc." />;
  if (p.mode === "task") return <CreateTaskForm threadId={threadId} initialText={p.text} />;
  if (p.mode === "comment") return <PostToLinkedCard threadId={threadId} text={p.text} />;
  return <SaveToDoc threadId={threadId} text={p.text} />;
}

function Success({ text, url }: { text: string; url?: string }) {
  const nav = useBbNavigate();
  return (
    <div role="status" className="flex flex-col items-start gap-2 rounded-md border border-border px-3 py-3 text-sm">
      <p className="text-foreground">{text}</p>
      {url ? (
        <Button size="sm" variant="outline" onClick={() => nav.openUrl(url)}>
          <IconLabel icon="ExternalLink">Open in Mesh</IconLabel>
        </Button>
      ) : null}
    </div>
  );
}

export function CreateTaskForm({ threadId, initialText, onDone }: { threadId: string; initialText: string; onDone?: () => void }) {
  const rpc = useRpc<RpcContract>();
  const scope = useProjectScope();
  const binding = useMeshRead((r) => r.call("getThreadBinding", { threadId }), threadId);
  const [title, setTitle] = useState(() => titleFrom(initialText));
  const [description, setDescription] = useState(initialText);
  const [fleet, setFleet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ shortId: string; url: string; watching: boolean } | null>(null);
  const titleId = useId();
  const descId = useId();
  const fleetId = useId();

  async function submit() {
    if (!title.trim() || !scope.projectId) return;
    setBusy(true);
    setError(null);
    const payload = {
      projectId: scope.projectId,
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
    };
    try {
      if (fleet) {
        const r = await rpc.call("sendToFleet", { threadId, payload });
        setDone({ shortId: r.task.shortId, url: r.task.url, watching: r.watching });
      } else {
        const t = await rpc.call("createTask", { ...payload, threadId });
        // Link the thread to its new card unless it already follows one.
        if (!binding.data?.binding) await rpc.call("linkThread", { threadId, taskId: t.taskId });
        setDone({ shortId: t.shortId, url: t.url, watching: false });
      }
      onDone?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Success
        text={`Created #${done.shortId}${done.watching ? " and sent it to the Fleet; this thread will follow its status." : "."}`}
        url={done.url}
      />
    );
  }

  return (
    <form
      className="flex flex-col gap-3 text-sm"
      aria-label="Create Mesh task"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="text-base font-semibold">Create Mesh task</h2>
      <ProjectSelect scope={scope} />
      {scope.ready && !scope.projectId ? (
        <p className="text-xs text-muted-foreground">Pick the Mesh project for this card.</p>
      ) : null}
      <label htmlFor={titleId} className="flex flex-col gap-1 text-xs text-muted-foreground">
        Title
        <Input id={titleId} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} required className="h-8 text-sm" />
      </label>
      <label htmlFor={descId} className="flex flex-col gap-1 text-xs text-muted-foreground">
        Description
        <textarea id={descId} value={description} onChange={(e) => setDescription(e.target.value)} rows={8} className={TEXTAREA} />
      </label>
      <label htmlFor={fleetId} className="flex items-start gap-2 text-sm">
        <input id={fleetId} type="checkbox" checked={fleet} onChange={(e) => setFleet(e.target.checked)} className="mt-0.5 size-4" />
        <span>
          Send to Fleet
          <span className="block text-xs text-muted-foreground">Queue the card for an agent and follow its status from this thread.</span>
        </span>
      </label>
      <InlineError message={error} />
      <div>
        <Button type="submit" size="sm" disabled={busy || !title.trim() || !scope.projectId}>
          {busy ? "Creating…" : fleet ? "Create and send to Fleet" : "Create task"}
        </Button>
      </div>
    </form>
  );
}

function PostToLinkedCard({ threadId, text }: { threadId: string; text: string }) {
  const rpc = useRpc<RpcContract>();
  const binding = useMeshRead((r) => r.call("getThreadBinding", { threadId }), threadId, [CHANNEL.task]);
  const [body, setBody] = useState(text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const bodyId = useId();

  if (binding.loading && !binding.data) return <LoadingState />;
  if (binding.error && !binding.data) return <ErrorState message={binding.error} onRetry={binding.refetch} />;
  const b = binding.data?.binding;
  if (!b?.taskId) {
    return (
      <EmptyState
        title="This thread has no linked card"
        hint="Link a card in the thread's Mesh tab, or use Create Mesh task on this message."
      />
    );
  }
  const label = b.task ? `#${b.task.shortId}` : `#${b.taskId.slice(0, 8)}`;
  if (done) return <Success text={`Posted to ${label}.`} url={b.task?.url} />;

  async function post() {
    if (!body.trim() || !b?.taskId) return;
    setBusy(true);
    setError(null);
    try {
      await rpc.call("addComment", { taskId: b.taskId, body: body.trim() });
      setDone(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-3 text-sm"
      aria-label="Post to linked Mesh card"
      onSubmit={(e) => {
        e.preventDefault();
        void post();
      }}
    >
      <h2 className="text-base font-semibold">Post to {label}</h2>
      {b.task ? <p className="truncate text-xs text-muted-foreground">{b.task.title}</p> : null}
      <label htmlFor={bodyId} className="flex flex-col gap-1 text-xs text-muted-foreground">
        Comment
        <textarea id={bodyId} value={body} onChange={(e) => setBody(e.target.value)} rows={8} className={TEXTAREA} />
      </label>
      <InlineError message={error} />
      <div>
        <Button type="submit" size="sm" disabled={busy || !body.trim()}>
          {busy ? "Posting…" : "Post comment"}
        </Button>
      </div>
    </form>
  );
}

function SaveToDoc({ threadId, text }: { threadId: string; text: string }) {
  const rpc = useRpc<RpcContract>();
  const scope = useProjectScope();
  const binding = useMeshRead((r) => r.call("getThreadBinding", { threadId }), threadId);
  const linkedDoc = binding.data?.binding?.docId ?? null;
  const [target, setTarget] = useState<"new" | "linked">("new");
  const [title, setTitle] = useState(() => titleFrom(text));
  const [body, setBody] = useState(text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ title: string; url: string } | null>(null);
  const titleId = useId();
  const bodyId = useId();
  const useLinked = target === "linked" && !!linkedDoc;

  async function save() {
    if (!body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const d = useLinked
        ? await rpc.call("upsertDoc", { docId: linkedDoc!, appendBody: `\n\n${body.trim()}` })
        : await rpc.call("upsertDoc", { projectId: scope.projectId, title: title.trim(), body: body.trim() });
      if (!useLinked && !binding.data?.binding) await rpc.call("linkThread", { threadId, docId: d.id });
      setDone({ title: d.title, url: d.url });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) return <Success text={`Saved to “${done.title}”.`} url={done.url} />;
  const canSave = !!body.trim() && (useLinked || (!!scope.projectId && !!title.trim()));

  return (
    <form
      className="flex flex-col gap-3 text-sm"
      aria-label="Save to Mesh Doc"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2 className="text-base font-semibold">Save to Mesh Doc</h2>
      {linkedDoc ? (
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="sr-only">Where to save</legend>
          <label className="flex items-center gap-1.5">
            <input type="radio" name="doc-target" checked={target === "linked"} onChange={() => setTarget("linked")} />
            Append to the linked doc
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name="doc-target" checked={target === "new"} onChange={() => setTarget("new")} />
            New document
          </label>
        </fieldset>
      ) : null}
      {!useLinked ? (
        <>
          <ProjectSelect scope={scope} />
          <label htmlFor={titleId} className="flex flex-col gap-1 text-xs text-muted-foreground">
            Title
            <Input id={titleId} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} className="h-8 text-sm" />
          </label>
        </>
      ) : null}
      <label htmlFor={bodyId} className="flex flex-col gap-1 text-xs text-muted-foreground">
        Content (Markdown)
        <textarea id={bodyId} value={body} onChange={(e) => setBody(e.target.value)} rows={10} className={TEXTAREA} />
      </label>
      <InlineError message={error} />
      <div>
        <Button type="submit" size="sm" disabled={busy || !canSave}>
          {busy ? "Saving…" : useLinked ? "Append" : "Create document"}
        </Button>
      </div>
    </form>
  );
}
