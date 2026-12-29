<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-on-dark.svg">
    <img src="docs/logo-on-light.svg" alt="Hey Hey" width="360">
  </picture>
</p>

## A living workspace

Plan, design, build, and review in one workspace. It integrates with your existing coding subscriptions and provides first-class integration with a sophisticated knowledge graph and memory system.

Use it hosted at <a href="https://heyhey.dev">heyhey.dev</a>, or run it locally: as a Mac app, or in your browser of choice through the `heyhey` CLI.

**[Download for Mac](https://github.com/zsutton00/hey-hey/releases/download/mac-latest/Hey-Hey-arm64.dmg)** (Apple Silicon, macOS 14 or newer)

Or install the CLI:

```sh
npm install -g @hey-hey/cli
heyhey local
```

**Local CLI requirements:** AMD64 (x86-64) Docker, Node 20 or newer, and a Claude, Codex or OpenCode subscription of your own. See [Installation](#installation) for setup on macOS, Windows and Linux.

## Features

<table>
  <tr>
    <td width="50%">
      <h3>Agent Development Environment</h3>
      Agent sessions, a secure relay for mobile devices, custom agent modes (skills backed by the knowledge graph), and integrated review and commit subagents.
    </td>
    <td width="50%">
      <a href="docs/session.png"><img src="docs/session.png" alt="An agent conversation inside a Hey Hey project. The question mentions a user flow, a mockup appears inline with its description, and the agent's answer follows in the same thread."></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>Product management with multi-tiered memory</h3>
      Agent-assisted knowledge management with a proposal system that leaves you in control. Support for custom types and evals to test your project structure.
    </td>
    <td width="50%">
      <a href="docs/feature-tree.png"><img src="docs/feature-tree.png" alt="The Features page in Hey Hey: a tree of features on the left and the selected feature's document on the right, with each requirement showing what fulfills it."></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>Human Controlled</h3>
      You retain complete control over the direction and design of your project. All non-code changes are controlled via a proposal system. Customizable rules for approval requirements help you keep a multi-user project manageable.
    </td>
    <td width="50%">
      <a href="docs/proposal-with-diff.png"><img src="docs/proposal-with-diff.png" alt="A proposal is created by agents for tasks, features, docs, etc. You approve, revise or reject."></a>
    </td>
  </tr>
</table>

## Your project, connected

Diagrams, design docs, plans, decisions, contracts, and mockups are first-class items, not attachments. Each one links to the features and tasks it affects, and together they form the project's knowledge graph. You can reference them in any session, during planning, task creation, or implementation. Hey Hey helps keep them updated as your project evolves.

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>Diagrams</h3>
      <a href="docs/diagram.png"><img src="docs/diagram.png" alt="A diagram in Hey Hey: the lifecycle of an input queue drawn as connected steps, with the agreements that apply attached to each step."></a>
    </td>
    <td width="33%" valign="top">
      <h3>Design docs</h3>
      <a href="docs/design-doc.png"><img src="docs/design-doc.png" alt="A design doc in Hey Hey: the written outcome and user journey beside its history, a linked diagram, and the features, plans and tasks it relates to."></a>
    </td>
    <td width="33%" valign="top">
      <h3>Decisions</h3>
      <a href="docs/decisions.png"><img src="docs/decisions.png" alt="A decision represents a key choice in your project. Agents discover and follow these as they help you build."></a>
    </td>
  </tr>
  <tr>
    <td colspan="3" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/graph-fill-dark.gif">
        <img src="docs/graph-fill-light.gif" alt="A project graph filling in: a feature gains its design doc, decisions, contract, tasks, mockup, bug and plan, each connected to the others.">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <h3>Plans</h3>
      <a href="docs/plans.png"><img src="docs/plans.png" alt="A plan in Hey Hey: tasks arranged in dependency order, each showing its status and what it is waiting on."></a>
    </td>
    <td width="33%" valign="top">
      <h3>Mockups and user flows</h3>
      <a href="docs/ux-flow.png"><img src="docs/ux-flow.png" alt="A user flow in Hey Hey for the local install journey: terminal and browser screens connected by the steps between them."></a>
    </td>
    <td width="33%" valign="top">
      <h3>Agent Modes</h3>
      <a href="docs/agent-modes.png"><img src="docs/agent-modes.png" alt="An agent mode is like a skill that lives in the knowledge graph."></a>
    </td>
  </tr>
</table>

<div align="center">
  <h3>Continue from your phone</h3>
  <p>Pair your devices through a secure relay. With a local install, your phone also needs a route to your computer, for example through Tailscale.</p>
  <a href="docs/mobile.png"><img src="docs/mobile.png" alt="Hey Hey on a phone: a running agent session with a suggested code change and Approve, Always approve, Whitelist and Deny buttons, and a box for a follow-up message." height="420"></a>
</div>

## Installation

The local version runs on your own computer. Your projects are stored there, and your coding agents use your own Claude, Codex or OpenCode subscription.

### Mac app

[Download Hey Hey for Mac](https://github.com/zsutton00/hey-hey/releases/download/mac-latest/Hey-Hey-arm64.dmg), open the `.dmg` and drag Hey Hey to Applications. It needs an Apple Silicon Mac with macOS 14 or newer, and doesn't need Docker or Node.js. You still need your own coding agent.

The rest of this section covers the CLI install.

### What you need

|                  |                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| **System**       | AMD64 (x86-64) on macOS, Windows 10 or 11 with WSL 2, or Linux                                   |
| **Docker**       | Docker Desktop on macOS and Windows; Docker Engine with the Compose plugin on Linux              |
| **Node.js**      | Version 20 or newer, for the `heyhey` CLI                                                        |
| **Coding agent** | Claude Code, Codex or OpenCode, installed and signed in with your subscription                   |
| **Memory**       | About 600 MB while idle. Any computer with 8 GB of memory has plenty of room.                    |
| **Disk**         | About 5 GB for the application, plus your project data                                           |
| **Network**      | Needed for the first install and updates. The search model runs on your computer, without a GPU. |

### 1. Install Docker

Hey Hey runs its services in Docker containers, so they don't change anything else on your computer.

- **macOS:** install [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/) and open it once. Docker Desktop doesn't always start by itself after a restart; open it before running `heyhey local`, or turn on **Start Docker Desktop when you sign in to your computer** in its settings.
- **Windows:** install [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) with the WSL 2 backend, then open it.
- **Linux:** install [Docker Engine](https://docs.docker.com/engine/install/) and the [Compose plugin](https://docs.docker.com/compose/install/linux/), and make sure the Docker service is running.

Check that Docker is ready:

```sh
docker info
```

### 2. Install the CLI

Install [Node.js](https://nodejs.org/) 20 or newer, then:

```sh
npm install -g @hey-hey/cli
```

### 3. Start Hey Hey

```sh
heyhey local
```

The first time, `heyhey local` checks Docker, asks before installing, and then downloads the application and a small search model (about 35 MB). It starts the services and opens Hey Hey in your browser at <http://localhost:3850>. You create your account there; it is separate from any heyhey.dev account.

After that, `heyhey local` reconnects to the running application and offers updates when a new release is out.

### Stopping

```sh
heyhey local stop
```

Stopping keeps your data. Run `heyhey local` to start again.

### What runs on your computer

| Service          | What it does                                    | Memory at idle |
| ---------------- | ----------------------------------------------- | -------------- |
| Web app          | The interface you use in the browser            | about 30 MB    |
| API              | Stores your projects and coordinates everything | about 400 MB   |
| Graph and search | Links your project's items and searches them    | about 60 MB    |
| PostgreSQL       | The database                                    | about 95 MB    |
| Redis            | Live updates and background jobs                | about 10 MB    |

The web app and API are reachable only from your computer, on ports 3850 and 3000. If 3850 is taken, set `HEYHEY_WEB_PORT` to another port before running `heyhey local`; sign-in, pairing and live updates follow it.

## License

See the [changelog](CHANGELOG.md) for release notes.

Hey Hey is open source under [AGPL-3.0](LICENSE). The hosted version at heyhey.dev is in open beta.

## What's here

This repository holds the core of Hey Hey in one checkout. Each part keeps its own README with the details.

| Path                                                 | What it is                                                                                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [`apps/ui`](apps/ui/README.md)                       | The web app people work in: features, documents, proposals, conversations and live agent sessions.                            |
| [`apps/api`](apps/api/README.md)                     | The one backend. It owns project data and its rules, and coordinates the other services.                                      |
| [`apps/cli`](apps/cli/README.md)                     | `heyhey`, the command-line tool that connects your project to the coding agents you already use.                              |
| [`apps/graph-search`](apps/graph-search/README.md)   | The graph and search service the local install runs: one process that stores and queries the project graph and powers search. |
| [`packages/ui-common`](packages/ui-common/README.md) | Code the web app and CLI share: components, hooks, the API client and translations.                                           |
| [`openapi`](openapi/README.md)                       | The OpenAPI specifications every consumer generates its contracts from.                                                       |

## Getting started

To build from source you need Node 24 (see `.nvmrc`) and pnpm 10.18.1 (`corepack enable` picks up the pinned version).

```sh
pnpm install --frozen-lockfile   # one install for every package
pnpm generate:contracts          # validate the specs, then generate every consumer's contracts
pnpm build                       # UI, then CLI, then API
pnpm check                       # UI type-check and tests, CLI type-check and tests
```

Generated contract code isn't committed, so run `pnpm generate:contracts` after cloning, in each new worktree, and after pulling spec changes. It needs Java 17 or newer for the OpenAPI generator, and Rust with `rustfmt` for the graph and search models. Builds and checks stop with the reason if that output is missing or stale.

To work on a single part, run its scripts with a filter, for example `pnpm --filter ./apps/ui dev`. The web app compiles UI Common straight from `packages/ui-common`, so edits there reload live.

## Changing the API contract

The specifications in [`openapi`](openapi/README.md) are the single source for the API's server models, the web app's and UI Common's client, and the CLI's clients. After changing a spec, run `pnpm generate:contracts` and commit the spec. The generated files are ignored by Git.

- Before generating, it validates the specs, and generates nothing if validation fails.
- Each consumer still uses its own generator version and options, so outputs that look alike are not merged.
- If one consumer fails to generate, the others still finish and the failed one keeps its previous files.
- It records which spec content was used in `generated-contracts.json`. `pnpm build` and `pnpm check` refuse to run if the generated files don't match the current specs or a consumer's last generation failed.
- It reuses earlier output for every consumer whose specs and recipe haven't changed. When nothing needs generating, no generator or spec validation runs.
- CI generates once per workflow run, hands that output to the jobs that need it, and carries it between runs in the Actions cache.

By default every command uses the `openapi` folder of the checkout you're in, including linked worktrees. To generate from a different copy, set `HEY_HEY_OPENAPI_ROOT` to its `openapi` folder. If that path is wrong, generation stops instead of quietly using another copy.

## Images

The web app and the API ship as two separate images, `ui-service` and `api-service`. Both build from the repository root, after `pnpm generate:contracts`:

```sh
docker build -f apps/ui/Dockerfile -t hey-hey-ui:local .
docker build -f apps/api/Dockerfile -t hey-hey-api:local .
```

An image build stops before compiling if the generated files are missing or don't match the specs, the same check `pnpm build` runs. The root `.dockerignore` keeps dependencies, build output, local state and secrets out of both images.

On every pull request and push, CI works out what a change affects and runs only those checks and image builds:

- A change inside one app selects that app.
- A UI Common change also selects every package that depends on it: the web app, and the CLI for as long as it still uses UI Common.
- A spec change, or a change to root workspace, lockfile or build files, selects everything.
- Documentation alone selects nothing.

Run `node scripts/affected-builds.mjs -- <changed files>` to see the selection for any set of paths. Each built image's evidence (source commit, intended image name and digests of its inputs) is attached to the CI run. CI never pushes, releases or deploys. Publishing an image or changing what a deployment runs is a separately reviewed step.

## Dependencies

All packages share one `pnpm-lock.yaml` and one `pnpm-workspace.yaml`. Each package still declares its own dependencies. The workspace file holds the shared rules:

- New package versions are held back for three days before they can be installed.
- Only packages listed there may run install-time native builds.
- React is pinned to a single version so the web app, UI Common and the editor share one copy.

Change a dependency in the package that uses it, then run `pnpm install` at the root. Don't delete and regenerate the lockfile: that silently upgrades everything.
