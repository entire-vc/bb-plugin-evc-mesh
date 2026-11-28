// Docs: search a Mesh project's documents and read one as Markdown.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Markdown, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import type { DocSummary } from "../contracts";
import { BindHint, ProjectSelect, type ProjectScope } from "./project";
import { EmptyState, ErrorState, IconLabel, LoadingState, relTime, useMeshRead, usePanelScroller } from "./shared";

export function DocsTab({ scope }: { scope: ProjectScope }) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  const searchId = useId();
  // The panel scrolls the tab body: an opened document starts at its top and
  // Back returns to where the results were.
  const scroller = usePanelScroller();
  const resultsScrollTop = useRef(0);
  useLayoutEffect(() => {
    const el = scroller?.current;
    if (el) el.scrollTop = openDoc ? 0 : resultsScrollTop.current;
  }, [openDoc, scroller]);
  const open = (id: string) => {
    resultsScrollTop.current = scroller?.current?.scrollTop ?? 0;
    setOpenDoc(id);
  };

  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const enabled = !!scope.projectId && search.length > 0;
  const docs = useMeshRead(
    (r) => r.call("searchDocs", { query: search, projectId: scope.projectId, limit: 30 }),
    `${scope.projectId}|${search}`,
    [],
    enabled,
  );

  if (openDoc) return <DocView docId={openDoc} onBack={() => setOpenDoc(null)} />;

  const list = docs.data?.docs ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <ProjectSelect scope={scope} />
        <label htmlFor={searchId} className="flex flex-col gap-1 text-xs text-muted-foreground">
          Search documents
          <Input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="spec, runbook, ADR…"
            className="h-8 text-sm"
            disabled={!scope.projectId}
          />
        </label>
      </div>
      <BindHint scope={scope} />
      {!scope.projectId && !scope.ready ? (
        <LoadingState label="Loading projects…" />
      ) : !scope.projectId ? (
        <EmptyState title="Pick a project" hint="Documents are searched inside one Mesh project." />
      ) : !search ? (
        <EmptyState title="Search this project's documents" hint="Type a word from the title or body." />
      ) : docs.loading && !docs.data ? (
        <LoadingState label="Searching…" />
      ) : docs.error && !docs.data ? (
        <ErrorState message={docs.error} onRetry={docs.refetch} />
      ) : list.length === 0 ? (
        <EmptyState title="No documents found" hint={`Nothing matches “${search}”.`} />
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border" aria-label="Documents">
          {list.map((d) => (
            <li key={d.id}>
              <DocRow doc={d} onOpen={() => open(d.id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DocRow({ doc, onOpen }: { doc: DocSummary; onOpen(): void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full cursor-pointer flex-col items-start gap-0.5 px-3 py-2.5 text-left hover:bg-state-hover"
    >
      <span className="w-full truncate text-sm text-foreground">{doc.title}</span>
      <span className="text-xs text-muted-foreground">
        {[doc.slug, doc.version ? `v${doc.version}` : null, relTime(doc.updatedAt)].filter(Boolean).join(" · ")}
      </span>
    </button>
  );
}

export function DocView({ docId, onBack }: { docId: string; onBack?: () => void }) {
  const nav = useBbNavigate();
  const doc = useMeshRead((r) => r.call("getDoc", { docId }), docId);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {onBack ? (
          <Button size="sm" variant="ghost" onClick={onBack}>
            <IconLabel icon="ArrowLeft">Back to results</IconLabel>
          </Button>
        ) : null}
        {doc.data ? (
          <Button size="sm" variant="ghost" onClick={() => nav.openUrl(doc.data!.url)}>
            <IconLabel icon="ExternalLink">Open in Mesh</IconLabel>
          </Button>
        ) : null}
      </div>
      {doc.loading && !doc.data ? (
        <LoadingState label="Loading document…" />
      ) : doc.error && !doc.data ? (
        <ErrorState message={doc.error} onRetry={doc.refetch} />
      ) : doc.data ? (
        <article className="min-w-0">
          <h2 className="mb-2 text-base font-semibold break-words text-foreground">{doc.data.title}</h2>
          {doc.data.body.trim() ? (
            <Markdown content={doc.data.body} className="min-w-0 text-sm break-words" />
          ) : (
            <EmptyState title="This document is empty" />
          )}
        </article>
      ) : null}
    </div>
  );
}
