// `bb mesh …` command line: status, inbox, answer, task, tasks, create, link, fleet.
import type { BbPluginApi, PluginCliResult } from "@get-bb/plugin-sdk";
import { cliCommand, defineCli } from "@get-bb/plugin-sdk";
import { UUID_RE, type TaskSummary } from "./contracts";
import type { MeshService } from "./server";
import { redact } from "./security";

const json = { type: "boolean", description: "Print JSON" } as const;

function out(asJson: boolean, value: unknown, text: string): PluginCliResult {
  return { exitCode: 0, stdout: asJson ? JSON.stringify(value) : text };
}

function failure(err: unknown): PluginCliResult {
  return { exitCode: 1, stderr: `bb mesh: ${redact(err instanceof Error ? err.message : String(err))}` };
}

function row(t: TaskSummary): string {
  const status = t.statusSlug ?? t.statusCategory ?? "?";
  const flags = [t.runtimeKind, t.humanGate ? "gate" : null].filter(Boolean).join(",");
  return `#${t.shortId}  ${status.padEnd(12)} ${flags ? `[${flags}] ` : ""}${t.title}`;
}

export function registerCli(bb: BbPluginApi, svc: MeshService): void {
  const safe = async (fn: () => Promise<PluginCliResult>): Promise<PluginCliResult> => {
    try {
      return await fn();
    } catch (err) {
      return failure(err);
    }
  };

  bb.cli.register(
    defineCli({
      name: "mesh",
      summary: "EVC Mesh: inbox, cards and fleet from BB",
      commands: {
        status: cliCommand({
          summary: "Connection, token scopes and sync state",
          options: { json },
          run: ({ options }) => safe(async () => {
            const s = await svc.status();
            const text = [
              `Mesh: ${s.meshBaseUrl ?? "not set"} workspace=${s.workspaceId ?? "-"}${s.workspaceName ? ` (${s.workspaceName})` : ""}`,
              `Configured: ${s.configured}  Connected: ${s.connected}  Token: ${s.tokenKind}`,
              ...(s.configError ? [`Not configured: ${s.configError}${s.meshBaseUrl ? "" : " From here: bb mesh login --url <your Mesh URL>"}`] : []),
              `User: ${s.user?.name ?? s.user?.id ?? "-"}  Scopes: ${s.scopes.join(",") || "-"}`,
              `Answer human gates: ${s.canAnswerHumanGate ? "yes" : `no (${s.canAnswerReason ?? "unknown"})`}`,
              `Inbox: ${s.inboxCount}  Watches: ${s.activeWatches}  Notify: ${s.fleetNotifyMode}  Poll: ${s.pollIntervalSeconds}s`,
              `Last sync: ${s.lastSyncAt ? new Date(s.lastSyncAt).toISOString() : "never"}${s.lastSyncError ? `  Error: ${s.lastSyncError}` : ""}`,
            ].join("\n");
            return out(options.json, s, text);
          }),
        }),
        inbox: cliCommand({
          summary: "Open human-gate questions",
          options: { json },
          run: ({ options }) => safe(async () => {
            const r = await svc.listInbox();
            const text = r.items.length
              ? r.items.map((t) => `${row(t)}\n    ${t.url}`).join("\n")
              : "Inbox is empty.";
            return out(options.json, r, text);
          }),
        }),
        answer: cliCommand({
          summary: "Answer a card's human gate",
          positionals: [{ name: "taskId", description: "Card UUID or short id", required: true }],
          options: {
            text: { type: "string", description: "The answer", required: true },
            decision: { type: "string", description: "Short decision line recorded before the answer" },
            json,
          },
          run: ({ options, positionals }) => safe(async () => {
            const r = await svc.answerHumanGate(positionals.taskId, options.text, options.decision);
            return out(options.json, r, `Answered ${r.taskId.slice(0, 8)} (${r.method}).`);
          }),
        }),
        task: cliCommand({
          summary: "Show one card",
          positionals: [{ name: "taskId", description: "Card UUID or short id", required: true }],
          options: { json },
          run: ({ options, positionals }) => safe(async () => {
            const t = await svc.client().getTaskDetail(positionals.taskId);
            const text = [row(t), t.url, `Assignee: ${t.assigneeName ?? "-"}  Priority: ${t.priority ?? "-"}`, "", t.description ?? ""].join("\n");
            return out(options.json, t, text);
          }),
        }),
        tasks: cliCommand({
          summary: "List cards of a project",
          options: {
            project: { type: "string", description: "Mesh project UUID (default: the bound one)" },
            status: { type: "string", description: "Status slugs or categories, comma separated" },
            search: { type: "string", description: "Text, #short id or UUID" },
            json,
          },
          run: ({ options }, ctx) => safe(async () => {
            const tasks = await svc.listTasks({
              projectId: options.project,
              bbProjectId: options.project ? undefined : ctx.projectId,
              status: options.status,
              search: options.search,
            });
            return out(options.json, { tasks }, tasks.length ? tasks.map(row).join("\n") : "No cards.");
          }),
        }),
        create: cliCommand({
          summary: "Create a card (--fleet sends it to the fleet and watches it)",
          options: {
            project: { type: "string", description: "Mesh project UUID (default: the bound one)" },
            title: { type: "string", description: "Card title", required: true },
            description: { type: "string", description: "Card description" },
            assignee: { type: "string", description: "Assignee UUID" },
            priority: { type: "enum", values: ["urgent", "high", "medium", "low", "none"], description: "Priority" },
            fleet: { type: "boolean", description: "Send to the fleet and watch it from this thread" },
            json,
          },
          run: ({ options }, ctx) => safe(async () => {
            if (options.project && !UUID_RE.test(options.project)) throw new Error("--project must be a UUID");
            if (options.assignee && !UUID_RE.test(options.assignee)) throw new Error("--assignee must be a UUID");
            const payload = {
              projectId: options.project,
              bbProjectId: options.project ? undefined : ctx.projectId,
              title: options.title,
              description: options.description,
              assigneeId: options.assignee,
              priority: options.priority as "urgent" | "high" | "medium" | "low" | "none" | undefined,
            };
            if (options.fleet) {
              if (!ctx.threadId) throw new Error("--fleet needs a thread: run it from a BB thread");
              const r = await svc.sendToFleet(ctx.threadId, payload);
              return out(options.json, r, `Sent to fleet: ${row(r.task)}\n${r.task.url}`);
            }
            const t = await svc.createTask({ ...payload, threadId: ctx.threadId });
            return out(options.json, t, `Created ${row(t)}\n${t.url}`);
          }),
        }),
        link: cliCommand({
          summary: "Link a BB thread to a card",
          positionals: [
            { name: "threadId", description: "BB thread id", required: true },
            { name: "taskId", description: "Card UUID or short id", required: true },
          ],
          options: { json },
          run: ({ options, positionals }) => safe(async () => {
            const r = await svc.linkThread(positionals.threadId, positionals.taskId);
            return out(options.json, r, `Linked ${r.threadId} → #${r.task?.shortId ?? r.taskId}`);
          }),
        }),
        fleet: cliCommand({
          summary: "Fleet pulse: working, waiting and gated cards",
          options: { json },
          run: ({ options }) => safe(async () => {
            const p = await svc.fleetPulse();
            const text = [
              `Fleet: ${p.working} working · ${p.waiting} waiting · ${p.humanGate} gate`,
              ...p.topTasks.map(row),
              p.watches.length ? `Watches: ${p.watches.filter((w) => w.active).length} active` : "",
            ]
              .filter(Boolean)
              .join("\n");
            return out(options.json, p, text);
          }),
        }),
        login: cliCommand({
          // bb shows a plugin command's output only when it ends: PluginCliCommand.run returns a
          // single PluginCliResult { exitCode, stdout, stderr } and PluginCliContext carries no
          // stream (@get-bb/plugin-sdk 0.6.157). So login prints the link and the code and exits;
          // the plugin server keeps polling Mesh and saves the key once the request is approved.
          summary: "Connect to EVC Mesh via browser Device Flow: prints the link and code, then exits",
          options: {
            url: { type: "string", description: "Address of your Mesh, e.g. https://mesh.example.com (default: the saved Mesh URL)" },
            wait: {
              type: "boolean",
              description:
                "Wait in this terminal until Mesh approves or denies. bb prints a plugin command's output only when the command ends, so the link and code appear after approval; approve from the BB Mesh panel or Mesh itself",
            },
            "no-wait": { type: "boolean", description: "Default behaviour; kept for older scripts" },
            json,
          },
          run: ({ options }, ctx) => safe(async () => {
            // No --url and nothing saved: there is no default Mesh to fall back to.
            if (!options.url?.trim() && !svc.baseUrl()) {
              return {
                exitCode: 1,
                stderr: "bb mesh: no Mesh URL is set. Pass the address of your Mesh: bb mesh login --url https://mesh.example.com",
              };
            }
            const started = await svc.startDeviceConnect(options.url ? { baseUrl: options.url } : null);
            bb.log.info(`Mesh device login started: code=${started.userCode} url=${started.verificationUriComplete}`);
            if (!options.wait || options["no-wait"]) {
              // Not tied to ctx.signal: the server-side poll outlives this command on purpose.
              const text = [
                `Open: ${started.verificationUriComplete}`,
                `Code: ${started.userCode}`,
                `Approve it in Mesh before ${started.expiresAt}; BB saves the key by itself.`,
                "Then check with: bb mesh status",
              ].join("\n");
              return out(options.json, started, text);
            }
            const final = await svc.waitForDeviceConnect(started.sessionId, ctx.signal);
            if (final.status === "approved") {
              const wsLabel = final.workspaceName ? `${final.workspaceName} (${final.workspaceId})` : (final.workspaceId ?? "-");
              const text = [
                `Open: ${final.verificationUriComplete}`,
                `Code: ${final.userCode}`,
                `Connected to ${svc.baseUrl()} · workspace: ${wsLabel}`,
              ].join("\n");
              return out(options.json, final, text);
            }
            const reason = final.error ?? `device login ${final.status}`;
            if (options.json) {
              return { exitCode: 1, stdout: JSON.stringify(final), stderr: `bb mesh: ${redact(reason)}` };
            }
            return {
              exitCode: 1,
              stdout: [`Open: ${final.verificationUriComplete}`, `Code: ${final.userCode}`].join("\n"),
              stderr: `bb mesh: ${redact(reason)}`,
            };
          }),
        }),
        logout: cliCommand({
          summary: "Revoke the Mesh API token (best-effort) and clear saved settings",
          options: { json },
          run: ({ options }) => safe(async () => {
            const r = await svc.disconnect();
            const text = r.revoked
              ? "Disconnected from EVC Mesh (token revoked and local settings cleared)."
              : "Disconnected from EVC Mesh (local settings cleared; token revoke skipped or unavailable).";
            return out(options.json, r, text);
          }),
        }),
      },
    }),
  );
}
