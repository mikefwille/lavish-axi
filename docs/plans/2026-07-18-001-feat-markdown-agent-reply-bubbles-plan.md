---
title: Markdown Agent-Reply Bubbles - Plan
type: feat
date: 2026-07-18
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
origin: firstmate scout report lavish-md-reply-s1 (external path; not in-repo)
---

# Markdown Agent-Reply Bubbles - Plan

## Goal Capsule

- **Objective:** Render Markdown already present in `--agent-reply` chat text as safe, readable formatting inside agent bubbles in the Lavish chrome Conversation panel, without changing the poll protocol, storage schema, or authoring format.
- **Authority:** This plan > scout report recommendation (Option A) > existing chrome XSS boundary (`escapeHtml` today).
- **Execution profile:** code; small client-only presentation feature; TDD on the markdown/security module first.
- **Stop conditions:** Any design that stores generated HTML, changes `/api/:key/agent-reply` or chat schema, adds a structured rich-reply protocol, or fails open to unsanitized `innerHTML` is out of scope — stop and re-plan.
- **Tail ownership:** Implementer lands units in dependency order; firstmate owns review/shipping after plan commit.

---

## Product Contract

### Summary

Agent replies already travel end-to-end as raw strings (`--agent-reply` → POST → `session.chat[]` → SSE `agent-reply` / `chat-sync` / `initialChat` → `addChat`). Display currently escapes them to plain text, so `**bold**`, lists, and newlines collapse or show literally. This work adds client-side Markdown rendering at display time for `role === "agent"` only, keeping raw Markdown canonical in storage.

### Problem Frame

Reviewers read multi-line agent replies with emphasis and structure as dense escaped text. The data path already preserves newlines and Markdown characters; only the final DOM insertion strips meaning. Security must stay at least as strong as today's escape-everything path because replies land in the privileged chrome page, not the sandboxed artifact iframe.

### Requirements

**Rendering**

- R1. Agent bubbles render common Markdown already present in `chat[].text`: bold, italic, inline code, links, paragraphs, newline-as-break behavior, ordered/unordered lists, and unhighlighted fenced code blocks.
- R2. Headings are not given document-scale heading treatment in v1; heading text remains readable without large heading chrome.
- R3. Live SSE `agent-reply`, reconnect `chat-sync`, and bootstrap `initialChat` all produce the same formatted agent DOM because they already converge on `addChat`.
- R4. Historical agent replies in persisted `session.chat` become formatted automatically on next open (no migration).

**Safety**

- R5. Raw HTML, dangerous link schemes, event handlers, and disallowed tags/attributes never execute or persist as active DOM in the chrome.
- R6. If parsing or sanitization cannot produce a safe rich result, fall back to the current escaped plain-text renderer — never fail open to unsanitized HTML.
- R7. User bubbles remain escaped plain text in v1.

**Non-goals as product constraints**

- R8. Do not store generated HTML. Do not change poll/agent-reply/session-store contracts. Do not introduce a structured rich-reply AST protocol.

### Actors

- A1. Human reviewer — reads agent replies in the Conversation panel.
- A2. Agent — continues sending plain `--agent-reply "..."` strings (may already include Markdown).
- A3. Implementer — lands the client presentation change behind tests.

### Key Flows

- F1. Live agent reply
  - **Trigger:** `lavish-axi poll … --agent-reply "…"` succeeds.
  - **Steps:** Server stores raw text; SSE `agent-reply` delivers `{ text }`; chrome `addChat("agent", text)` renders safe Markdown.
  - **Outcome:** Formatted agent bubble; storage still raw Markdown.
- F2. Reconnect / reload
  - **Trigger:** SSE reconnect (`chat-sync`) or full chrome load (`initialChat`).
  - **Steps:** Same `addChat` path with `role`/`text` from persisted chat.
  - **Outcome:** Identical formatting to F1 for the same text.
- F3. Hostile payload
  - **Trigger:** Agent or state file contains HTML/script or `javascript:` links in reply text.
  - **Steps:** Parse → sanitize → attach; disallowed content stripped or neutralized.
  - **Outcome:** No script execution; safe residual text or links only.

### Acceptance Examples

- AE1. Covers R1, F1. Given agent text `**bold** and \`code\``, when the bubble renders, bold and mono code appear (not literal asterisks/backticks as the only presentation).
- AE2. Covers R1. Given a multi-line reply with blank lines and single newlines, paragraphs and breaks remain readable (newlines are not collapsed to a single dense line).
- AE3. Covers R5, F3. Given text containing `<script>alert(1)</script>` or a Markdown link to `javascript:alert(1)`, when rendered, nothing executes and the dangerous href is not an active javascript navigation.
- AE4. Covers R3, R4, F2. Given the same agent text via live SSE, `chat-sync`, and `initialChat`, the visible formatting matches across paths.
- AE5. Covers R7. Given a user message containing `**not bold**`, the user bubble still shows literal asterisks as escaped text.

### Success Criteria

- Agent Markdown in the scout's real conversation examples (lists, bold, multi-paragraph) is readable in-bubble.
- XSS/HTML-injection regression tests for the markdown module pass.
- `pnpm run check` passes under Node 22+.
- No API, poll, or `state.json` chat-schema change.

### Scope Boundaries

**In scope**

- `src/chat-markdown.js` (new): parse, sanitize, safe-link policy, plain-text fallback.
- Thin agent-only branch in `src/chrome-client.js` `addChat`.
- Bundle chrome client so npm parser/sanitizer ship in the browser asset.
- Server path resolution so packaged and source runs serve the built chrome client.
- Compact `.bubble-content` typography in `src/chrome.css`.
- Focused unit + thin delivery-path integration tests.

**Deferred for later**

- Markdown for user bubbles.
- Syntax highlighting in fenced code.
- Images, blockquotes, tables, task lists, heading hierarchy styling.
- Opening links with forced `target="_blank"` product decision beyond safe `rel` defaults.

**Outside this product's identity**

- Server-side HTML generation or HTML persistence.
- Structured rich-reply protocol / JSON AST for agent messages.
- Artifact-iframe Markdown (artifacts already choose their own HTML).

**Deferred to follow-up work**

- README one-liner that agent replies may include Markdown (optional docs polish; behavior is display-only).

---

## Planning Contract

### Assumptions

- Scout Option A is authoritative: client-side display-time Markdown for agent role only.
- Direct runtime deps `marked` and `dompurify` (or the repo's chosen maintained equivalents with the same roles) are added explicitly; transitive Mermaid-graph copies are not a supported import surface.
- Pipeline mode locked the scout's recommended library path over a homegrown tokenizer.
- `target="_blank"` is optional; if used, it is applied only by trusted post-sanitize DOM code, never accepted from Markdown input.
- Relative/protocol-relative link hrefs are rejected in v1 (session URL base is ambiguous).

### Key Technical Decisions

- KTD1. **Canonical source stays raw Markdown in `chat[].text`.** Re-render on every display path. Rationale: no schema/versioning, old history upgrades automatically, sanitizer improvements apply retroactively.
- KTD2. **`src/chat-markdown.js` is the single policy owner.** Parser options, tag/attr allowlist, URL scheme rules, and escaped-text fallback live only there. `chrome-client` chooses the renderer by role and attaches the safe result — no Markdown/security policy in the chrome orchestrator.
- KTD3. **Parse then sanitize immediately before DOM use.** Disable/escape raw HTML in the parser as defense-in-depth; still sanitize parser output. Suggested v1 allowlist: tags `p`, `br`, `strong`, `em`, `code`, `pre`, `ul`, `ol`, `li`, `a`; attrs limited (e.g. `href`, `title` on `a` only). Links: `http:`, `https:`, optional `mailto:`; reject `javascript:`, `data:`, `file:`, unknown schemes, and relative/protocol-relative URLs. Add `rel="noopener noreferrer"` on allowed anchors via trusted code after sanitize.
- KTD4. **Headings: strip heading tags, keep text** (via sanitizer allowlist omission or equivalent), not full heading styling.
- KTD5. **Newlines: enable breaks-true (or equivalent)** so single newlines in agent replies remain readable near-Markdown, matching scout recommendation.
- KTD6. **Bundle `src/chrome-client.js` with esbuild to a browser IIFE** at `dist/chrome-client.js` (mirror whiteboard frame pattern in `scripts/build.js`), replacing the verbatim `copyFile` of the chrome client. CSS can remain a copy.
- KTD7. **Serve the built chrome client with packaged-vs-source resolution** analogous to `defaultWhiteboardAssetsDir`: next to the running module when present (packaged `dist/`), else repo `dist/chrome-client.js` for source runs after `pnpm run build`. Do not serve raw `src/chrome-client.js` once it has npm imports.
- KTD8. **Agent-only branch in `addChat`.** User path keeps `escapeHtml` into the content container. Prefer a stable content wrapper class (e.g. `.bubble-content`) for both roles so CSS and tests share one markup contract.
- KTD9. **Fail closed on renderer failure.** Any throw/unavailable sanitizer/window → escaped plain text content, same safety as today.

### High-Level Technical Design

```mermaid
flowchart LR
  CLI["CLI --agent-reply string"] --> API["POST /api/:key/agent-reply"]
  API --> Store["session.chat raw text"]
  Store --> SSE["SSE agent-reply / chat-sync"]
  Store --> Boot["initialChat bootstrap"]
  SSE --> AddChat["addChat(role, text)"]
  Boot --> AddChat
  AddChat -->|role agent| MD["chat-markdown parse+sanitize"]
  AddChat -->|role user| ESC["escapeHtml plain text"]
  MD -->|ok| Safe["safe HTML/DOM under .bubble-content"]
  MD -->|fail| ESC
  ESC --> Safe
```

Delivery paths stay protocol-identical; only the agent display branch changes.

### Sequencing

1. U1 markdown module + security/format tests (TDD).
2. U2 deps + chrome-client bundle + server serve path.
3. U3 `addChat` wiring + bubble CSS.
4. U4 delivery-path integration + build/serve contract assertions.

U2 may start once U1's public render API shape is stable; U3 depends on U1+U2; U4 depends on U3.

### Patterns to Follow

- Whiteboard browser bundle: `scripts/build.js` IIFE `platform: "browser"` entry (see whiteboard block).
- Packaged/source asset resolution: `defaultWhiteboardAssetsDir` in `src/server.js`.
- Chrome harness: `test/chrome-client-queue.test.js` vm stubs — extend only as needed for nested content attachment.
- Existing plain-text safety: `escapeHtml` in `src/chrome-client.js` remains the user path and fallback.
- Convergence point: `addChat` / `syncChat` / `initialChat.forEach` / SSE listeners in `src/chrome-client.js`.

### Risks

| Risk | Mitigation |
|---|---|
| XSS via Markdown raw HTML or dangerous hrefs | Strict allowlist + scheme checks + fail-closed fallback; dedicated XSS tests |
| Source runs serve unbundled imports and break chrome | Serve built asset only; document build prerequisite already true via `prepare` |
| chrome-client vm harness cannot load ESM imports | Load built IIFE in integration tests and/or unit-test `chat-markdown` as a Node-importable module with a DOM window for DOMPurify |
| Bundle size growth | marked + DOMPurify are small vs whiteboard; minify chrome IIFE like whiteboard |
| Nested markup breaks scroll/sync tests | Keep bubble root structure; only replace inner content node; re-run scroll test |

### Alternatives Considered

- **Server-side HTML on write** — rejected: schema/versioning, stale HTML, duplicated transform surfaces, needs server DOM sanitizer.
- **Homegrown no-dependency tokenizer** — rejected for v1 per scout: higher nesting/escape risk; libraries preferred with tight sanitize boundary.
- **Structured rich-reply AST** — rejected: rewrites CLI/storage/SSE for capabilities Markdown already provides.

---

## Implementation Units

### U1. Chat markdown module (parse, sanitize, fallback)

- **Goal:** Own all Markdown → safe HTML/DOM policy in one testable module.
- **Requirements:** R1, R2, R5, R6, R8
- **Dependencies:** none
- **Files:**
  - create: `src/chat-markdown.js`
  - create: `test/chat-markdown.test.js`
  - modify: `package.json`, `pnpm-lock.yaml` (direct runtime deps for parser + sanitizer)
- **Approach:**
  - Export a narrow API (name flexible) such as `renderAgentChatMarkdown(text, { document })` returning either a safe HTML string for a trusted container, a `DocumentFragment`, or a structured result the chrome can attach without re-interpreting policy.
  - Configure parser: breaks enabled; raw HTML disabled/escaped.
  - Sanitize with tight allowlist; enforce link scheme policy; set `rel="noopener noreferrer"` on anchors in trusted code.
  - Headings: do not allow `h1`–`h6` in sanitizer output; preserve text content.
  - On empty input, return empty/no-op consistent with `addChat`'s `if (!text) return`.
  - On any failure, return a signal or plain escaped string so the caller never assigns unsanitized HTML.
  - Prefer making the module unit-testable under Node 22 (inject `window`/`document` for DOMPurify if required) rather than browser-only E2E for security cases.
- **Execution note:** Implement test-first for formatting and XSS cases before wiring chrome.
- **Patterns to follow:** Single-purpose modules like `src/mermaid-node.js` / `src/whiteboard-core.js` — pure-ish helpers with focused tests.
- **Test scenarios:**
  - Happy: `**bold**`, `*italic*`, `` `code` ``, safe `https://` link text/href preserved.
  - Happy: blank-line paragraphs; single newlines become breaks under breaks-true.
  - Happy: unordered and ordered lists (including one level of nesting if parser emits it).
  - Happy: fenced block containing `<script>alert(1)</script>` shows as code text, not a script node.
  - Happy: `# Heading` text remains readable without an `H1`–`H6` element in output.
  - Security: raw `<script>`, `<img onerror>`, `<svg onload>`, iframe/form/style payloads produce no executable/active dangerous nodes.
  - Security: Markdown links with `javascript:`, mixed-case/encoded dangerous schemes, `data:`, `file:`, and protocol-relative URLs do not become navigable dangerous hrefs.
  - Security: injected `target`, `style`, `id`, `onclick`/event attrs, and `data-*` from input do not survive as attacker-controlled attributes on output nodes.
  - Fallback: when sanitizer/window is unavailable or parse throws, result is safe plain escaped text equivalent.
- **Verification:** `node --test test/chat-markdown.test.js` green; module has no dependency on chrome globals beyond an injected document/window when needed.

### U2. Bundle chrome client and serve built asset

- **Goal:** Ship parser/sanitizer inside `/chrome-client.js` for packaged and local source runs.
- **Requirements:** R3 (delivery continuum), R8
- **Dependencies:** U1 (stable import surface)
- **Files:**
  - modify: `scripts/build.js`
  - modify: `src/server.js` (chrome client path resolution + `/chrome-client.js` handler)
  - modify: `test/server.test.js` and/or `test/package-json.test.js` as needed for build/serve contract
- **Approach:**
  - Replace `copyFile("src/chrome-client.js", "dist/chrome-client.js")` with an esbuild browser IIFE (or equivalent single-file bundle) entry `src/chrome-client.js` → `dist/chrome-client.js`, bundling local imports + marked/DOMPurify. Keep `chrome.css` as a copy.
  - Resolve the file served at `/chrome-client.js` like whiteboard assets: prefer sibling of running module when the built file exists; else `../dist/chrome-client.js` from source layout. Fail clearly if missing (build not run) rather than serving broken ESM source.
  - Ensure `pnpm run build` / `prepare` still produce the asset; no hand-edited `dist/` reliance in source control beyond existing norms.
  - Confirm source-run path (`node bin/lavish-axi.js`) and packaged path (`dist/cli.mjs`) both find the same built filename.
- **Patterns to follow:** whiteboard esbuild block; `defaultWhiteboardAssetsDir`.
- **Test scenarios:**
  - Build script references bundling chrome-client (not only copy) and still copies chrome.css / design assets.
  - HTTP `GET /chrome-client.js` returns 200 JS that includes chrome session bootstrap markers and does not leave bare `from "marked"` imports unresolved for the browser.
  - Existing assertions on chrome script URL in HTML (`/chrome-client.js`) remain valid.
- **Verification:** `pnpm run build` writes `dist/chrome-client.js`; server test fetch still passes with stronger bundle smoke checks as needed.

### U3. Agent-only `addChat` wiring and bubble typography

- **Goal:** Use the markdown module for agent bubbles; keep user bubbles plain; style nested content compactly.
- **Requirements:** R1–R7, AE1–AE5
- **Dependencies:** U1, U2
- **Files:**
  - modify: `src/chrome-client.js` (`addChat` content attachment only; no policy duplication)
  - modify: `src/chrome.css` (`.bubble-content` and nested `p`/`ul`/`ol`/`pre`/`code`/`a` rules)
- **Approach:**
  - Keep label `<small>Agent|You</small>` structure.
  - Content node uses shared class (e.g. `.bubble-content`).
  - `role === "agent"`: attach `chat-markdown` safe output; on failure use `escapeHtml(text)`.
  - Else: `escapeHtml(text)` as today.
  - Do not put Markdown policy, allowlists, or scheme lists in `chrome-client.js`.
  - CSS: reset first/last block margins inside the bubble; list indentation visible; `pre`/`code` wrap or horizontal scroll without widening the panel; long links wrap; preserve light/dark contrast via existing CSS variables.
  - Leave `syncChat` and SSE listeners unchanged aside from benefiting through `addChat`.
- **Patterns to follow:** current `addChat` / `syncChat`; bubble shade rules already asserted in `test/server.test.js`.
- **Test scenarios:** covered primarily in U1 + U4; CSS smoke via existing bubble shade tests plus new selectors if the repo prefers source assertions for `.bubble-content`.
- **Verification:** Manual or harness render of a multi-paragraph agent reply shows lists/emphasis; user reply with `**x**` stays literal.

### U4. Delivery-path integration tests

- **Goal:** Prove live, sync, and bootstrap paths stay consistent and user path stays plain; preserve scroll/working-bubble behavior.
- **Requirements:** R3, R4, R7, AE4, AE5
- **Dependencies:** U3
- **Files:**
  - modify: `test/chrome-client-queue.test.js`
  - modify: other chrome/server tests only if harness must load the built IIFE or richer DOM stubs
- **Approach:**
  - Extend the chrome harness enough to observe agent content HTML/text structure (nested elements or innerHTML of `.bubble-content`) without re-testing the full XSS matrix (owned by U1).
  - If vm cannot evaluate ESM source, point the harness at the built IIFE after build, or transform — pick the smallest change consistent with U2.
  - Keep existing scroll-into-view test green (`agent-reply` still scrolls).
- **Execution note:** Prefer characterization of current scroll/working-bubble tests before changing harness globals.
- **Test scenarios:**
  - Live `agent-reply` with `**bold**` yields formatted agent content (e.g. `strong` or equivalent safe node), not only escaped asterisks.
  - `initialChat` / `chat-sync` with the same agent text yields the same content shape.
  - User bubble with Markdown markers remains escaped plain text.
  - `syncChat` still replaces prior user/agent bubbles without duplicating history; working bubble behavior unchanged.
  - Scroll-on-new-agent-reply still uses nearest block/inline as today.
- **Verification:** `node --test test/chrome-client-queue.test.js test/chat-markdown.test.js` and relevant `test/server.test.js` cases green.

---

## Verification Contract

| Gate | Command / check | Applies |
|---|---|---|
| Unit + integration | `node --test test/chat-markdown.test.js test/chrome-client-queue.test.js` | After U1–U4 |
| Build | `pnpm run build` — `dist/chrome-client.js` exists and is self-contained for browser | After U2+ |
| Full repo gate | `pnpm run check` (build, lint, format, typecheck, tests, skill freshness) | Before merge |
| Manual smoke (optional) | Open a session, `poll --agent-reply` with multi-line Markdown + a safe link + a fenced `<script>` sample; confirm format + no execution | Before ship |
| Browser layout | Long `pre`/links do not blow out the conversation panel width | U3 CSS |

Node engine: `>=22` per `package.json`.

---

## Definition of Done

- All units U1–U4 complete with their test scenarios addressed.
- Agent-only Markdown rendering works on live, sync, and bootstrap paths from the same raw `chat[].text`.
- XSS/fail-closed tests green; no unsanitized HTML assignment path remains in agent rendering.
- No poll protocol, agent-reply API, session-store schema, or artifact SDK changes.
- `pnpm run check` passes.
- Abandoned spikes (alternate parsers, server-side HTML experiments) are not left in the diff.
- Plan scope not expanded into user-bubble Markdown, highlighting, or rich-reply protocols.

---

## Sources and Research

- Scout report: Markdown in Lavish agent-reply bubbles (2026-07-18), inspected commit `55045850` — full path trace CLI → store → SSE → `addChat`; recommended Option A.
- Code anchors (implementer should re-read current lines):
  - `src/cli.js` — `--agent-reply` POST body `{ text }`
  - `src/server.js` — `POST /api/:key/agent-reply`, SSE `agent-reply` / `chat-sync`, `initialChat`, `/chrome-client.js` serve
  - `src/session-store.js` — `addAgentReply` `{ role: "agent", text, at }`
  - `src/chrome-client.js` — `escapeHtml`, `addChat`, `syncChat`, SSE listeners, `initialChat.forEach`
  - `src/chrome.css` — `.bubble` rules without prose typography
  - `scripts/build.js` — chrome copy vs whiteboard IIFE bundle
  - `test/chrome-client-queue.test.js` — chrome vm harness + scroll test
  - `test/server.test.js` — chrome asset and chat bootstrap contracts
- External (scout-cited): marked docs (unsanitized output warning; `breaks`); DOMPurify docs (sanitize before `innerHTML`; allowlists).
