<div align="center">

  <img src="public/prism.svg" alt="Kiln logo" width="88" />

  <h1>Kiln</h1>
  <p><strong>Your AI studio. Your machine.</strong></p>
  <p>A local-first desktop workspace for thinking, building, and creating with AI.</p>

  <p>
    <code>v0.2.0</code> &nbsp;·&nbsp;
    <code>Windows</code> &nbsp;·&nbsp;
    <code>Tauri 2 + Rust</code> &nbsp;·&nbsp;
    <code>React + TypeScript</code>
  </p>

  <p>
    <a href="#overview">Overview</a> ·
    <a href="#workspaces">Workspaces</a> ·
    <a href="#gallery">Gallery</a> ·
    <a href="#getting-started">Getting started</a> ·
    <a href="#architecture">Architecture</a>
  </p>

  <img src="docs/screenshots/chat.jpg" alt="Kiln Chat workspace and quick creative actions" width="100%" />

</div>

## Overview

Kiln brings AI chat, a coding environment, creative media tools, and model management together in one desktop application. Its local-first design gives you the choice to run compatible models on your own hardware, configure external backends when needed, and keep your workflow in one place.

The current development snapshot is **v0.2.0**. Local engines, model downloads, API access, and native capabilities depend on your setup.

## Workspaces

| Workspace | What you can do |
| :--- | :--- |
| **Chat** | Multimodal conversations, attachments, project organization, personas, memory, context controls, and agent-assisted workflows. |
| **Code** | Explore a local workspace, edit files, review diffs, use an integrated terminal, and work with an AI coding agent in Ask, Plan, or Agent mode. |
| **Studio** | Create with text and images, plan storyboards, configure video generation, and organize generated media. |
| **Voice** | Work with speech and voice controls through supported engines. |
| **Compare** | Compare model responses within a shared workspace. |
| **Benchmark** | Evaluate model and hardware performance. |
| **Models** | Discover and manage compatible models, browse Hugging Face, import GGUF files, and configure local or external AI backends. |
| **Pandu** | Desktop interaction adapter built on DeskDive, with permission-aware controls for supported native actions. |

> [!NOTE]
> Features that require Tauri, an inference engine, or media backend need the relevant runtime and models. Cloud-backed features may require an internet connection and credentials.

## Gallery

The images below are real captures of the **v0.2.0 frontend build** in its clean browser-preview mode. No personal chats, local files, or AI model credentials were used.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/code.jpg" width="100%" alt="Kiln IDE with file explorer, integrated terminal, and coding agent" />
      <br /><strong>Code Workspace</strong><br />
      <sub>Explorer · editor · terminal · AI agent</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/studio.jpg" width="100%" alt="Kiln video Studio with prompt, aspect ratio, duration, and gallery controls" />
      <br /><strong>Creative Studio</strong><br />
      <sub>Image and video workflows · media collection</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="docs/screenshots/models.jpg" width="100%" alt="Kiln Model Hub with categories, search, filters, and model import" />
      <br /><strong>Model Hub</strong><br />
      <sub>Discovery · local models · Hugging Face integration · GGUF import</sub>
    </td>
  </tr>
</table>

## Getting started

### Prerequisites

- Windows development environment
- Node.js and npm
- Rust toolchain and Visual Studio C++ Build Tools (MSVC)
- Tauri 2 desktop prerequisites
- Sufficient hardware and storage for the models and media engines you choose

### Install and run

```bash
git clone https://github.com/kenzyel/kiln.git
cd kiln
npm ci
npm run tauri dev
```

The repository is private, so cloning requires authorized GitHub access.

For a UI-only preview without the Tauri backend:

```bash
npm run dev
```

For Windows development of the Pandu adapter, the project uses a locked Rust dependency set. Once its Cargo dependencies are available locally, run:

```bash
npm run build:pandu
```

### Quality checks

```bash
npm run build
npm test
npm run test:rust
```

The frontend production build and **143 frontend tests** were verified for the v0.2.0 snapshot. The Rust/native test suite is listed separately; its results are not implied by the frontend checks.

## Architecture

```text
                     KILN DESKTOP APPLICATION
  ┌─────────────────────────────────────────────────────┐
  │ React + TypeScript UI · Vite                       │
  │ Chat · Code · Studio · Voice · Models              │
  └─────────────────────────┬───────────────────────────┘
                            │ Tauri IPC
  ┌─────────────────────────▼───────────────────────────┐
  │ Rust application backend                            │
  │ Engine management · storage · media · voice        │
  │ Workspace operations · permissions                │
  └────────────┬────────────────────────────┬───────────┘
               │                            │
       AI / media backends                Pandu
    Local engines or API providers        DeskDive adapter
```

| Directory | Purpose |
| :--- | :--- |
| `src/` | React interface, workspaces, state, and styling |
| `src-tauri/` | Tauri application and Rust backend |
| `pandu-engine/` | Kiln's Windows desktop interaction adapter |
| `vendor/deskdive/` | Vendored upstream DeskDive source and notices |
| `public/` | Application branding and UI assets |
| `scripts/` | Build, update, and test utilities |
| `docs/screenshots/` | Product screenshots |

## Local-first by design

Downloaded models, application databases, private configuration, credentials, user media, and build outputs are not part of this repository. Set up the required engines and models separately. External providers are optional and require their own configuration.

## Credits & license

Kiln includes **DeskDive 0.4.2**, licensed under **MIT OR Apache-2.0**. The upstream source, license texts, notices, and third-party attribution are retained in [`vendor/deskdive`](vendor/deskdive/). See [integration notes](vendor/deskdive/KILN.md).

Kiln itself does not currently have a public license declaration. Third-party components retain their respective licenses.

<div align="center">
  <sub>Built by <a href="https://github.com/kenzyel">kenzyel</a> · Kiln v0.2.0</sub>
</div>

