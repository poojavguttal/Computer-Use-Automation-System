# Computer-Use Automation System

An LLM-driven "computer use" agent that learns a task once against a real legacy-style banking surface
([ParaBank](https://parabank.parasoft.com), Parasoft's automation-testing sandbox), records it as a typed,
versioned, reusable **capability**, and replays it deterministically afterward with no LLM in the decision
loop — including business-outcome detection, safety guardrails, and human-in-the-loop escalation.

See [`REPORT.md`](./REPORT.md) for the full design write-up.

## Setup

**Requirements:** Node 20+, npm.

```bash
npm install
npx playwright install chromium
```

**Discovery** needs an LLM. Two options, either works:

- **Local (default, free)**: install [Ollama](https://ollama.com), then:
  ```bash
  ollama pull qwen3-vl:8b
  ```
  16GB+ unified memory recommended. `ollama serve` must be running (it usually auto-starts; if a
  discovery run fails with `fetch failed`, run `ollama serve` in another terminal first).
- **Hosted (faster, optional)**: get a Gemini API key and put it in a `.env` file at the repo root:
  ```
  GEMINI_API_KEY=your_key_here
  ```
  Pass `--gemini` to `invoke`/`discover` entry points that support it to use it instead of Ollama.

Nothing else needs a key — **replay is fully LLM-free** by design (see `REPORT.md` §3), it only needs a
live connection to ParaBank itself. There's no offline/mocked mode for the target site, since it's a real
third-party surface; see `REPORT.md` §7 ("Cuts") for why that's an accepted, deliberate limitation.

## Demo path

**1. Discovery** — runs the real, genuine LLM-driven agent twice (register a customer, then open a new
account funded from it), each producing a recorded capability artifact under `/artifacts`:

```bash
npm run discover
```

This opens a real, visible Chrome window and drives ParaBank live. Evidence (structured logs + screenshots)
lands in `/evidence/discovery/<runId>/`. On success, artifacts are written to `/artifacts/register-customer.v1.json`
and `/artifacts/open-new-account.v1.json`.

**2. Replay** — re-runs a saved artifact deterministically, no LLM involved:

```bash
# Interactive: prompts you for each required input
npm run replay artifacts/open-new-account.v1.json

# Or non-interactive, params inline:
npm run replay artifacts/open-new-account.v1.json '{"username":"...","password":"...","fromAccountId":"..."}'

# Headed (visible browser) instead of the default headless:
npm run replay artifacts/open-new-account.v1.json --headed
```

Evidence lands in `/evidence/replay/<runId>/`. A result is always one of three shapes: `success` (with
outputs), `business_outcome` (a named, expected result like `USERNAME_TAKEN` — see `REPORT.md` §3), or
`failure` (a typed reason with step/expected/observed detail).

**3. Natural-language front door** — one free-form request instead of picking an artifact/params by hand;
an LLM matches it to the right capability and extracts whatever it can (sensitive fields are always asked
for directly, never sent to the model):

```bash
npm run invoke "Register a new customer named Jane Doe at 123 Main St, Beverly Hills, CA 90210, phone 555-123-4567, username janedoe99"
```

**4. Operator console (UI)** — a small local chat-style web console for the same natural-language flow,
with interruption prompts (escalations, confirmations, missing fields) rendered inline instead of a CLI
prompt. The actual ParaBank automation still runs in its own separate, real browser window:

```bash
npm run ui
```

Opens `http://localhost:3939` in your default browser automatically.

## Configuration

- `config/allowlist.json` — the safety allowlist (permitted domains, action types, and blocked routes).
  Edit this to change what the agent/replay is allowed to touch. ParaBank's own Admin Page is blocked by
  default (see `REPORT.md` §6).
- `.env` (optional) — only needed for `GEMINI_API_KEY` if you want the hosted LLM path.

## Project layout

```
src/
  agent/       discovery loop (LLM-driven observe -> decide -> act)
  artifact/    Capability schema + recorder (log -> artifact)
  replay/      deterministic execution engine + natural-language front door
  safety/      allowlist policy + redaction
  escalation/  human-in-the-loop intervention records + prompts
  evidence/    structured JSONL logging + screenshots
  ui/          InputChannel abstraction (CLI + web console)
config/        allowlist.json
artifacts/     recorded capability JSON files
evidence/      discovery/replay/intervention logs from real runs
```
