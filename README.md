# EVC Mesh for BB

Bring an EVC Mesh workspace into BB: the questions waiting for you, cards,
documents and the state of the work you hand off, next to your threads.
See [PLUGIN_OVERVIEW.md](PLUGIN_OVERVIEW.md) for what the plugin adds.

## Requirements

- BB 0.50.1 or newer
- An EVC Mesh account with access to a workspace. The plugin connects through
  your browser; no key or workspace id has to be copied by hand.

## Install

```bash
bb plugin install git:https://github.com/entire-vc/bb-plugin-evc-mesh.git@v0.1.0
```

The BB server clones the repository at the `v0.1.0` tag, installs the runtime
dependencies and builds the plugin itself: nothing is built by hand. `bb` can
run on another machine than the BB server; the machine where the BB server
runs needs `git`. BB takes `git:https://…` URLs; ssh URLs (`git@github.com:…`)
are not accepted.

Then open **Mesh** in the BB sidebar and connect (see below).

### Update

A plugin installed from a tag stays on that tag. To move to newer releases,
give it a version range:

```bash
bb plugin update evc-mesh --range ^0.1.0
```

This installs the newest `0.1.x` release and saves the range; from then on
`bb plugin update evc-mesh` updates within it. The range can also be given at
install time: `git:https://github.com/entire-vc/bb-plugin-evc-mesh.git@^0.1.0`.

## Install from source

Run these commands on the machine where the BB server runs. `path:` is read
by the BB server from its own disk, and the server builds the plugin from the
`node_modules` it finds there: a checkout on another machine (for example a
laptop whose `bb` talks to a remote BB server) is not found, and a checkout
without `npm ci` does not build.

```bash
npm ci
bb plugin build .
bb plugin install path:"$PWD" --yes
```

## Connect

The plugin has no built-in Mesh: every install connects to its own. Enter the
address of your Mesh (for example `https://mesh.example.com`) in the
**Mesh URL** field of the panel. The panel checks that the address uses https
and that a Mesh answers there; until then both ways to connect stay disabled.
A URL saved by an earlier connection is kept and filled in.

- **Connect with browser** (default). In the Mesh panel, enter the Mesh URL
  and choose **Connect with browser**. The panel shows a short code and
  **Open Mesh to approve**. In Mesh, sign in, check that the code matches,
  pick the workspace and approve. The panel switches to Inbox, Tasks, Docs
  and Fleet as soon as Mesh approves. The code expires after a few minutes;
  a denied or expired request can be started again. The plugin receives a
  personal token with the `read`, `write` and `human_gate:answer` scopes and
  keeps it in BB's secret settings.
- **From the command line**: `bb mesh login [--url <mesh-url>] [--json]`
  prints the link and the code at once and exits. Without `--url` it uses the
  saved Mesh URL; with neither it exits with an error asking for `--url`.
  Approve the request in Mesh; BB saves the key by itself, and
  `bb mesh status` shows the connection. `--wait` keeps the command running
  until Mesh approves or denies, but bb prints a plugin command's output only
  when the command ends, so with `--wait` the link and code appear after the
  approval: approve from the BB Mesh panel or Mesh itself. `--no-wait` is
  accepted for older scripts and does what the default does.
- **With an API key** (fallback). Open **Or connect with API key manually** in
  the panel and paste a personal token (`mpat_…`) created in Mesh under
  Settings → API Tokens. The workspace is read from the token.
- **In the plugin settings**: Mesh URL, Mesh API key and, optionally, the
  workspace id. With a personal token (`mpat_…`) and no workspace id the
  plugin looks the workspace up from the token and saves it. Any other key
  type still needs the workspace id. A key saved without a Mesh URL stays
  unused, and `bb mesh status` says so, until the Mesh URL is set.

The panel header shows `Connected · <workspace>` with **Disconnect**.
Disconnect (or `bb mesh logout`) revokes a personal token in Mesh when it can
and clears the key and workspace id from the plugin settings.

If Mesh stops accepting the saved key (it was revoked under API Tokens or has
expired, and Mesh answers 401), the plugin clears the key and workspace id
itself, drops its local cache and the panel returns to **Connect**;
`bb mesh status` names the reason. A 403 (missing scope), a Mesh outage or a
network error keeps the key.

In the global Mesh panel (no BB project open), Tasks and Docs offer a
**BB project** picker and **Bind**: pick the BB project, pick the Mesh project
and bind them, so **Take over in BB** opens its thread in that BB project.

## Icons

The plugin's icon is the standard Entire VC mark, built against bb 0.50.1 and
`@get-bb/plugin-sdk` 0.6.157.

- `assets/icon.svg` is the Entire VC mark from the EVC brand kit
  (`packages/tokens/logos/entire-icon-black.svg`), centred on a 24×24 grid
  and filled with `currentColor`. It is `bb.branding.icon` and also the
  declared glyph `evc` in `bb.branding.experimental_icons`.
- `"evc-mesh/evc"` is the icon of the sidebar entry and page title, the
  thread «Mesh» tab, the compose tab and Fleet Pulse in the sidebar footer.
- The message actions keep BB's own glyphs: `ListTodo` (Create Mesh task),
  `MessageSquarePlus` (Post to linked Mesh card) and `FileText` (Save to Mesh
  Doc). Use names from BB's icon set: in bb 0.50.1 a name BB does not know is
  drawn as the branding icon.

BB draws the icon as a `currentColor` mask, so it must stay a single-colour
shape with no `style`, script, external reference or embedded image, at most
32 KiB. `test/icons.test.ts` checks that every `"evc-mesh/<name>"` in `src/`
is declared, exists and passes these rules, and that the message actions use
BB names.

`experimental_icons` is an experimental BB API. If a BB update changes or
drops it (the build or the plugin load fails on the manifest or on
`"evc-mesh/evc"`), remove `bb.branding.experimental_icons` from
`package.json` and the `"evc-mesh/evc"` references from `src/app.tsx`.
`icon` is required on the sidebar entry, the tabs and the footer item, so put
the names used before back: `Network` (sidebar entry and tabs) and `Activity`
(Fleet Pulse). bb 0.50.1 does not know them, so the sidebar entry and tabs
show the branding icon and the footer shows BB's Zap. Update the expected
references in `test/icons.test.ts`. After a BB update, run `bb plugin types`,
rebuild and check the sidebar, thread tabs, message actions and Fleet Pulse
on the stand again.

## Develop

```bash
npm run typecheck   # TypeScript
npm test            # server and UI tests (Vitest, jsdom)
npm run scan        # public SDK only, branding checks
npm run check       # all of the above
bb plugin build .   # dist/server.js, dist/app.js, dist/app.css
```

- `src/server.ts`: RPC, background sync, `bb mesh` command, tools.
- `src/app.tsx` and `src/ui/`: sidebar page (with the connect flow in
  `src/ui/connect.tsx`), thread chip and tab, message actions, Fleet Pulse.
- `src/contracts.ts`: the RPC contract shared by both sides (types only on the
  page side).

Changes land on `main` through merge requests.
