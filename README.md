# Desktop Helper

A lightweight, modular desktop automation app. Activate via global hotkey, extend with installable modules.

Built with **Tauri** (Rust + WebView), **React + TypeScript**, and **Tailwind CSS**.

## Architecture

```
TRIGGERS (hotkey, clipboard watcher, cron, webhooks)
    │
    ▼
CORE (Tauri main process)
    ├── Event Bus       — routes events to module listeners
    ├── Module Loader   — install, register, sandbox, IPC
    └── UI Shell        — popup window, toasts, command bar
    │
    ▼
MODULES (sandboxed subprocesses)
    ├── Widget modules      — dashboard tiles
    ├── Workflow modules     — automation pipelines
    └── Background services  — watchers, schedulers
```

## Quick Start

### Prerequisites

- [Rust](https://rustup.rs/) (1.77+)
- [Node.js](https://nodejs.org/) (18+)
- [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS

### Development

```bash
cd app-core
npm install
npm run tauri:dev
```

The popup opens/closes with **Ctrl+Space**.

### Production Build

```bash
npm run tauri:build
```

## Project Structure

```
app-core/
├── src-tauri/              # Rust backend
│   └── src/
│       ├── lib.rs          # App setup, global hotkey
│       ├── clipboard.rs    # Clipboard watcher + pattern matching
│       ├── event_bus.rs    # Core event routing
│       └── module_host.rs  # Module loading + manifest parsing
├── src/                    # React frontend
│   ├── shell/              # Popup UI components
│   │   ├── CommandBar.tsx  # Search + command input
│   │   ├── ModuleGrid.tsx  # Module tile grid
│   │   ├── WorkflowStrip.tsx # Active workflow indicators
│   │   └── ToastManager.tsx  # Notification toasts
│   ├── sdk/                # Module SDK (@app/sdk)
│   │   ├── events.ts       # Event bus (on/emit)
│   │   ├── llm.ts          # LLM abstraction (Ollama/OpenAI/Anthropic/Gemini)
│   │   ├── notify.ts       # Toast notifications
│   │   ├── settings.ts     # Module settings API
│   │   └── keychain.ts     # Credential storage
│   ├── settings/           # Settings panel (auto-generated from manifest)
│   ├── hooks/              # React hooks
│   └── types/              # TypeScript type definitions
└── modules/                # Reference modules
    ├── clipboard-router/   # Routes clipboard content by pattern
    └── quick-llm/          # Inline LLM chat with templates
```

## Module Format

Every module is a directory with a `manifest.json`:

```json
{
  "id": "my-module",
  "name": "My Module",
  "version": "1.0.0",
  "triggers": [
    { "type": "clipboard", "pattern": "example\\.com", "event": "clipboard:example" }
  ],
  "permissions": ["network", "notifications"],
  "settings": {
    "apiUrl": { "type": "string", "label": "API URL", "required": true }
  },
  "widget": { "size": "2x1" }
}
```

Module entry point (`index.js`):

```js
import { on, emit, llm, notify, settings } from '@app/sdk'

on('clipboard:example', async ({ content }) => {
  const result = await llm.complete({ prompt: `Process: ${content}` })
  notify.success('Done', result.text)
})
```

## SDK API

| Function | Description |
|---|---|
| `on(event, handler)` | Subscribe to events |
| `emit(event, payload)` | Emit events to the bus |
| `llm.complete(request)` | LLM completion (routed to configured provider) |
| `notify.info/success/warning/error(title, message)` | Toast notifications |
| `notify.confirm(title, message)` | Yes/No confirmation toast |
| `settings.get(moduleId)` | Read module settings |
| `settings.save(moduleId, values)` | Write module settings |
| `keychain.get/set/remove(key)` | Credential storage |

## LLM Providers

Configure once in Settings. Modules call `llm.complete()` — the SDK handles provider differences.

| Provider | Setup |
|---|---|
| **Ollama** (default) | Local, no API key needed. Set model name. |
| **OpenAI** | API key in settings |
| **Anthropic** | API key in settings |
| **Gemini** | API key in settings |

## Hotkeys

| Hotkey | Action |
|---|---|
| `Ctrl+Space` | Toggle popup |
| `Escape` | Close popup / back from settings |

## License

MIT
