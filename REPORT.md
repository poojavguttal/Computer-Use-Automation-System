# Computer-Use Automation System — Design Report

## 1. Architecture

The system is TypeScript/Node + Playwright + Zod, organized as independent layers with a single seam between them: the typed `Capability` artifact.

- **`agent/`** — the discovery loop. `perception.ts` builds an accessibility-tree-style snapshot (role + accessible name per interactive element, not screenshots/pixel coordinates), assigning each element a ref valid for one turn. `llmClient.ts` abstracts the model behind one two-method interface (`OllamaClient`, `GeminiClient`); `discover.ts` runs observe → decide → act, batching up to 4 tool calls per turn for efficiency. `actions.ts` executes tool calls against the live page and is gated by the same safety policy replay uses.
- **`artifact/`** — `schema.ts` (Zod) defines the `Capability` contract; `recorder.ts` converts a discovery run's evidence log into one, using genuine accessible-name/attribute data captured during the run rather than the model's ephemeral refs.
- **`replay/`** — `engine.ts` is the deterministic execution path: no LLM at all. `locator.ts` resolves a step's fallback chain; `outcomes.ts` matches declared business outcomes and a generic site-error detector; `invoke.ts` is the natural-language front door (see §5).
- **`safety/`** — `policy.ts` (allowlist + risk tiers) and `redact.ts` (centralized redaction), used by both discovery and replay.
- **`escalation/`** — `interventions.ts`: intervention records, retry/manual-control prompts, and a lightweight DOM-action capture for manual takeovers.
- **`ui/`** — a generic `InputChannel` interface with two implementations: a CLI (readline) and a small local web console (Express + SSE). Everything upstream of it (engine, invoke, interventions) is unaware of which is active.

**Key decisions:**
- **Local-first LLM** (Ollama, `qwen3-vl:8b`) as the default, with a hosted client (`GeminiClient`) behind the same interface as a documented fallback. This was a real, non-trivial engineering cost — see §7 — but keeps discovery free to run repeatedly.
- **Accessibility-tree grounding over screenshots**: more robust on the "no clean DOM" legacy surfaces the brief centers on, and it's what let the recorder build durable, replayable locators instead of ephemeral pixel coordinates.
- **Target surface**: ParaBank (parabank.parasoft.com), Parasoft's own automation-testing sandbox — safe to hit, and its shared, heavily-used nature turned out to be a genuine (if unplanned) source of realistic runtime flakiness, documented below rather than hidden.

## 2. Artifact schema

A `Capability` is: `id/name/description/version`, `target` (app/baseUrl/entryPath), `inputSchema`, `outputSchema`, `outcomes[]`, `steps[]`, a top-level `checkpoint`, and `provenance` (which discovery run/model produced it).

The two load-bearing design choices:

- **`LocatorCandidate` is a fallback chain, not a single selector.** Each candidate carries a `strategy` (`role`/`text`/`css`/`xpath`), a `confidence`, and a `rationale`. Replay tries each tier in order and logs which one resolved — brittleness becomes visible evidence instead of a silent time bomb. This caught a real bug during testing: a recorded `<select>` element's only candidate was `role=combobox name="15564"` (the *currently selected option's text* at record time, not a real accessible name) — it could never match a fresh run's different value. Fixed by (a) tracking whether a name is a genuine accessible name at all (`nameIsAccessibleName`), so the recorder only emits a role candidate when it's trustworthy, and (b) capturing `id` as an independent css fallback alongside `name`, since ParaBank's own `<select>` elements have an `id` but no `name` attribute at all.
- **`OutcomeDef[]` makes business outcomes first-class, not an afterthought.** Each outcome has a `kind` (`success`/`business`/`recoverable`/`failure`), a `detect` condition, and an optional `retryParam` — the input the artifact declares as correctable if this outcome fires. This is the direct schema-level answer to the brief's "no such member is a legitimate result, not a crash": `register-customer`'s `USERNAME_TAKEN` outcome was captured from a **real** occurrence during testing (ParaBank's registration endpoint throttling repeated automated attempts) and declared with `retryParam: "username"`, letting replay retry autonomously with a human-supplied correction instead of just failing.
- `TenantOverride` and `InputParam.sensitive` are typed now, unused by any live logic beyond redaction — see §4 and §6.

## 3. Determinism & error handling

Replay (`engine.ts`) takes an artifact + params and executes with **no model in the loop**: each step resolves its locator chain, executes, and only two generic checks stand between "not found" and "hard failure" — `matchOutcome()` (declared business outcomes) and `detectSiteError()` (a ParaBank-wide "internal error" banner, checked generically rather than per-artifact, since it's a site property, not a capability-specific one). Both were validated against **real occurrences**, not synthetic tests: `USERNAME_TAKEN` fired during genuine registration throttling; a real ParaBank "internal error" page was hit live and correctly classified as `SITE_ERROR` rather than a generic `locator_not_found`.

The result contract has exactly three shapes: `success` (with outputs), `business_outcome` (named, with an optional `retryParam`), and `failure` (a typed `failureType` — `locator_not_found` / `timeout` / `checkpoint_failed` / `session_expired` / `policy_blocked` / `site_error` / `unknown` — plus step/expected/observed detail for debugging). `simulateSessionExpired` deliberately clears cookies mid-run as an injected fault for controlled testing of the session-expiry path.

Secondary UI drift concern: locator resolution logs which fallback tier matched on every step, so a shift toward lower-confidence tiers across repeated replays is itself a visible drift signal, without needing a separate drift-detection subsystem.

## 4. Heterogeneity & multi-tenant

Not built (per the brief's own instruction not to reward premature scaling infrastructure), but the abstractions are deliberately shaped for it:

- **Surface abstraction seam**: `perception.ts`/`actions.ts` (how we perceive/act) are fully decoupled from `schema.ts`/`recorder.ts` (the recorded flow itself) via the `Observation`/`ObservedElement` types. A legacy web app just needs the same interactive-element enumeration adapted to framesets/table layouts; a desktop surface would implement the same `observe()`/`executeAction()` contract against an OS accessibility API instead of Playwright — the artifact schema itself (`LocatorCandidate`, `Step`) has no browser-specific assumptions baked in.
- **Multi-tenant reuse**: `Capability.overrides: TenantOverride[]` is typed and validated now — `{tenantId, stepOverrides: {stepId: {target?}}}` — so a capability recorded against one tenant's vendor-product instance could be replayed against another with per-step locator overrides, without re-recording the whole flow. Drift detection would reuse the same tier-confidence logging from §3: if a tenant's variant consistently falls back to the `css`/`text` tier instead of `role`, that's a signal the base recording no longer matches that variant well enough and needs an override.

## 5. Escalation & handoff

Two distinct mechanisms, because discovery and replay get stuck differently:

- **Discovery**: the model can call `escalate(reason)`; the loop pauses (same live page, never closed), asks a human via whichever `InputChannel` is active, and resumes the LLM loop with the human's answer folded into context.
- **Replay**: when a business outcome fires, the engine **keeps the same live browser/page open** (a real, not fresh, session) and offers three paths: auto-retry with a human-corrected value (bounded by `maxRetries`), full manual takeover, or abort. Manual takeover attaches a lightweight click/change listener (`attachManualActionCapture`, redacting password-type fields) so what the human did is recorded as evidence, then **resumes executing the remaining recorded steps** from where it paused — not just a one-shot recheck — via a shared `executeSteps()` used by both the initial run and the post-handoff resume. Every escalation is persisted as a durable `InterventionRequest` record under `evidence/interventions/`, independent of any single run's own folder.

The operator console (`src/ui/`) is the deliberately mocked piece per the brief's scope note: a bare local chat-style page (Express + SSE), not a full co-browsing console. The real, non-mocked part is that the ParaBank automation runs in its own genuine, separate headed browser window the whole time — the console only handles input/interruptions, never renders or proxies the live page itself.

## 6. Safety

- **Allowlist** (`config/allowlist.json`): explicit `allowedDomains`, `allowedActionTypes`, and `blockedRoutes`, enforced identically for discovery and replay via one `checkPolicy()` function. ParaBank's own **Admin Page** (`/parabank/admin.htm`) — whose `CLEAN`/`INITIALIZE` buttons can wipe the shared demo database for every other person using the site — is blocked by route, a genuinely destructive, not hypothetical, example. Verified live: a real navigation attempt to it was blocked end-to-end with the page confirmed never to have moved.
- **Risk tiers**: every recorded `Step` carries a `riskLevel` (`safe`/`confirm`/`blocked`); this field existed in the schema from early on but had no enforcement until §6's build — `confirm` now gates on a real yes/no prompt through the same `InputChannel`, `blocked` hard-stops.
- **Redaction**: `redactParams()` is the single shared utility masking any `sensitive`-flagged input before it reaches a log, evidence file, or intervention record. Secrets never reach the LLM at all in either direction: `fillSecret(ref, secretName)` in discovery resolves the value in our own code, never the model's context; `invoke.ts`'s natural-language extraction explicitly filters sensitive field names out of what it ever sends to or trusts from the model, even if a user's free-text query happened to mention one.

## 7. Cuts

- **No multi-tenant/desktop implementation** — design only, per §4 and the brief's explicit guidance not to build scaling infrastructure prematurely.
- **Operator console is intentionally bare** — a functional chat UI, not a co-browsing/video-streamed console.
- **Two capabilities, not a broad catalog** — `register-customer` and `open-new-account`, chained (the second consumes the first's output). Deep, not broad, per the brief's own priority.
- **Zero automated test coverage** — every validation in this project was a real, live run against Ollama/Gemini and ParaBank, not a unit/integration test suite. Given more time, `locator.ts`'s fallback resolution and `outcomes.ts`'s matching logic are the highest-value places to add `vitest` coverage, since they're pure functions over recorded fixtures.
- **Local LLM reliability cost more time than expected**, and is worth naming honestly: the model repeatedly wrote tool calls as plain JSON text instead of using structured `tool_calls`, and later began imitating our own feedback-message format instead of producing new calls — both diagnosed and fixed (a content-parsing fallback, and removing a self-reinforcing echo pattern from conversation history), but this is a real cost of choosing a smaller local model over a frontier hosted one, traded deliberately for being able to run discovery repeatedly at no cost.
- **ParaBank itself is a shared, flaky public demo** — registration throttling, a login session bug (every login briefly resolving to a "John Smith" account), and intermittent stale/cached error pages were all observed live during this project. These are documented as real evidence of exactly the kind of "runtime conditions you don't control" this system exists to survive, not smoothed over.
