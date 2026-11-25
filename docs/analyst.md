# AI analyst

The analyst's foundation, with **Explain** mode: plain-language answers about
Constellation's metrics, methods and techniques, grounded in the project's own docs and citing the
sections it used. Explain mode sends no personal data to the model.

**Page mode** (below): pick a section of the review page and the analyst explains it with the
values the page shows, or guides you through using it. Page data is personal, so it goes to local
providers only.

**Insights mode** (below): a one-click "What stands out?" digest of your own data, built from
the engines the review page already runs, with suggestions. It uses local providers only.

## What it won't do

- Diagnose, give treatment or medication advice, or forecast symptoms, flares or relapses. Those can't
  be forecast from this data; the analyst says so and offers what it can do instead.
- Hedge a clear pattern into nothing: "do not make the terminology too strong as to
  block potential insights. If it looks like a duck, call it a duck." The analyst states a clear pattern
  plainly with its strength, and may say what such a pattern usually goes with (illness, heavy training
  load, short or late sleep, heat), worded as a reading of the data ("this looks like..."), never as a
  diagnosis.
- Keep conversations. They live in the open page only; the server stores nothing. Export a
  conversation to keep it.
- Choose a URL. The browser picks a configured provider id and one of that provider's models.
- Fall back to another provider. A failed request fails visibly.

The panel shows one standing note: the analyst is exploratory and not medical advice.

## Data flow

```
review page panel --POST /api/analyst/ask--> API --(docs + question)--> chosen provider (Ollama on this machine by default)
                  <--answer + citations, verified on the server--
```

The server checks every answer before returning it: each number, date and time must appear in the
docs it sent (or in your own messages), and each citation must name one of their sections. Answers are
not streamed, so nothing is shown before it has been checked. An answer that doesn't fully check out
is still shown, with a caution listing what couldn't be verified.

## Provider config

A JSON file on the server. Its path is `CONSTELLATION_ANALYST_CONFIG`, else
`config/analyst-providers.json` (git-ignored). `config/analyst-providers.example.json` is the template.
No file means the analyst is disabled and the panel says so.

```json
{
  "default": {"provider": "local", "model": "qwen3.8:latest"},
  "providers": [
    {"id": "local", "label": "Local (this machine)", "kind": "ollama", "base_url": "http://127.0.0.1:11434",
     "local": true, "default_model": "qwen3.8:latest",
     "options": {"num_ctx": 131072, "num_predict": 1536, "keep_alive": "3h"},
     "models": {"gemma4:31b": {"num_ctx": 65536}}}
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | Short name the browser sends, `[a-z0-9-]{1,32}`. |
| `label` | Shown in the picker. |
| `kind` | `ollama` (native API) or `openai` (OpenAI-style `/v1` API). |
| `base_url` | Server-side only; never sent to the browser. |
| `api_key_env` | Optional. The NAME of the environment variable holding the key (`openai` kind). The key itself is never in this file, the browser or a log. |
| `local` | `true` for the owner's own hardware. Personal data goes only to providers with `local: true`. |
| `default_model` | Optional. The picker's initial model for this provider. |
| `options` | Optional. `num_ctx`, `num_predict` (capped at 2048 by the server), `keep_alive` (how long the provider keeps the model loaded after a request; the example uses `"3h"`). |
| `models` | Optional per-model option overrides, keyed by model name. |

**Context size.** The Explain prompt alone is about 20,000 tokens (the docs block), so `num_ctx` must
leave room for it, the conversation and the answer. The server drops the oldest turns when they wouldn't
fit, so the rules and docs at the start of the prompt are never cut. The default local model
(`qwen3.8:latest`) keeps attention memory in only one layer in four, so 131072 costs almost nothing extra:
it loaded at 17.9 GB at 131072, about the same as at 32768. Dense models grow
much faster with `num_ctx`, so size them per model.

`default` names the provider and model the panel starts with. The picker lists a provider's live
models, minus embedding-only ones.

## Endpoints

Both are under the API's Host guard. Responses carry `Cache-Control: no-store`.

### `GET /api/analyst/providers`

```json
{
  "enabled": true,
  "default": {"provider": "local", "model": "qwen3.8:latest"},
  "providers": [
    {"id": "local", "label": "Local (this machine)", "local": true, "default_model": "qwen3.8:latest",
     "status": "ok", "models": ["gemma4:31b", "qwen3.8:latest"]},
    {"id": "lan", "label": "LAN host", "local": true, "default_model": null,
     "status": "unreachable", "models": []}
  ]
}
```

`status` is `ok` or `unreachable`; an unreachable provider stays listed with no models. With no config
file: `{"enabled": false, "default": null, "providers": []}`. The body never contains a base URL, a
`kind`, an env var name or a key.

### `POST /api/analyst/ask`

Needs `X-Constellation: analyst` and, when the browser sends `Origin`, the same origin as the page
(the rules POST /api/refresh uses). One question at a time across the server.

Request (unknown fields are refused):

```json
{"mode": "explain", "provider": "local", "model": "qwen3.8:latest",
 "question": "What does a robust z of -3.2 mean?",
 "history": [{"role": "user", "content": "..."}, {"role": "assistant", "content": "..."}]}
```

| Field | Limits |
|---|---|
| `mode` | `explain` |
| `provider`, `model` | must be configured and currently offered |
| `question` | 1 to 2000 characters after trimming |
| `history` | up to 12 messages, alternating `user`/`assistant`, each up to 4000 characters; the panel sends answer text only |

Response `200`:

```json
{"mode": "explain", "provider": "local", "model": "qwen3.8:latest",
 "answer": "A robust z of -3.2 means ...", "abstain": false,
 "citations": [{"id": "M5.2", "title": "Robust z", "source": "prototype/METRICS.md"}],
 "verified": true, "unverified": [], "retried": false,
 "elapsed_ms": 8700, "answered_at": "2026-11-12T10:15:00-05:00"}
```

`abstain` is `true` when the analyst declines (for example a forecasting question) and says why.
`verified` is `false` when the answer contains a number, date or time the docs don't contain (listed in
`unverified`) or cited an unknown section (dropped from `citations`); the panel shows the answer with a
short caution. Citation ids are compared after normalizing Unicode hyphens (`N‑rules` is `N-rules`).
`retried` is `true` when the first reply wasn't valid JSON and one retry was needed.
`answered_at` is America/New_York ISO 8601.

When the conversation and the docs together wouldn't fit the model's `num_ctx`, the oldest
question-and-answer pairs are left out of what the model sees. A model whose window can't hold the docs
at all is refused with `provider_error` before it is called.

### `POST /api/analyst/warm`

Loads the chosen model and has it read the Explain system prompt (the rules and docs, about 20,000
tokens) before the first question. On this machine that turns a cold first answer of about 80 seconds into about
8. Same guards as `/ask`. Request: exactly `{"provider": "...", "model": "..."}`.

- `202 {"warming": true}`: started in the background, with the same `num_ctx` and `keep_alive` an ask
  uses, so Ollama keeps the model loaded and reuses what it read.
- `200 {"warming": false, "reason": "..."}`: skipped, because one is already running, a question is
  being answered, or the provider keeps no prompt cache (the `openai` kind, where it would only cost
  tokens).
- Errors as for `/ask` (`bad_request`, `unknown_provider`, `unknown_model`, `provider_error`,
  `disabled`). A failure during the warm-up itself is ignored; the first answer is just slower.

A question that arrives while a warm-up is still reading the docs waits for it, then reuses its work.

### Errors

`403` responses from the guards have the body `{"detail": "..."}`, as for Refresh. Every other error
has `{"detail": "plain message", "code": "..."}`:

| Status | `code` | When |
|---|---|---|
| 400 | `bad_request` | malformed JSON, a missing or unknown field, a limit exceeded |
| 400 | `unsupported_mode` | `mode` isn't `explain` |
| 400 | `unknown_provider` | the provider id isn't configured |
| 400 | `unknown_model` | the provider doesn't offer that model now |
| 409 | `busy` | another question is being answered |
| 502 | `provider_error` | the provider is unreachable or answered with an error |
| 502 | `bad_answer` | the reply wasn't valid JSON after one retry |
| 503 | `disabled` | no provider config, or it can't be read |
| 504 | `timeout` | no answer within 180 seconds (a cold model load counts) |

## Panel

The **Ask** button (`#btnAnalyst`) in the review page header opens the panel (`<aside id="analyst">`).

- The picker shows provider labels and model names from `GET /api/analyst/providers`. The choice is
  remembered in `localStorage` under `constellation.analyst.choice` as `{"provider", "model"}`; nothing
  else is stored in the browser.
- The conversation lives in page memory only. Reloading or closing the page loses it; when there are
  turns that haven't been exported, the page asks first.
- Export as Markdown or JSON, as a browser download named
  `constellation-analyst-YYYYMMDD-HHMM.md` / `.json` (local time). The JSON form:

```json
{"format": "constellation-analyst-conversation", "version": 1,
 "exported_at": "2026-11-12T10:20:00-05:00",
 "turns": [
   {"role": "user", "content": "What does a robust z of -3.2 mean?", "at": "2026-11-12T10:14:51-05:00"},
   {"role": "assistant", "content": "A robust z of -3.2 means ...", "at": "2026-11-12T10:15:00-05:00",
    "provider": "local", "model": "qwen3.8:latest", "abstain": false, "verified": true,
    "citations": [{"id": "M5.2", "title": "Robust z", "source": "prototype/METRICS.md"}]}
 ]}
```

  The Markdown form has the same turns, each with its time, and for answers the provider, model and
  citations.
- Served pages only. On the static `file://` build the panel says the analyst needs the server.
- Works by keyboard (Escape closes the panel and returns focus to the button) and at 390 px wide.
- When the providers have loaded, and whenever the provider or model changes, the panel asks the
  server to warm that model (`POST /api/analyst/warm`). It's silent: a failed warm-up shows nothing.

## Page mode

Explain a selected section of the review page with the values it shows, or guide the user through using
it. Page data goes **only to providers with `local: true`**;
the server refuses any other with `400 local_only`, never a silent downgrade. Guide answers **explain
and highlight** controls; the analyst never operates them.

### Request

`POST /api/analyst/ask` with `"mode": "page"` and a `context` object (otherwise as in Explain mode;
Explain requests must not carry `context`):

```json
{"mode": "page", "provider": "local", "model": "qwen3.8:latest",
 "question": "Explain this selection.", "history": [],
 "context": {
   "page": "review", "view": "night", "selected_day": "2026-11-10", "range_days": 30,
   "viewport": [{"id": "signals", "title": "Signals · derived, vs own prior 28 days"}],
   "selection": {
     "id": "correlate", "title": "Correlate · lag-aware Spearman",
     "highlighted_text": "",
     "controls": [{"id": "cxY", "label": "Outcome (y)", "value": "Deep sleep %"}],
     "shown": {"rho": -0.31, "lag": 1, "n_eff": 52, "q": 0.04},
     "underlying": {"pairs": {"n": 88, "x_median": 120, "y_median": 17.5}},
     "notes": [],
     "trimmed": false}}}
```

| Field | Limits |
|---|---|
| `context` | a JSON object, at most 24,000 characters serialized (400 `bad_request` beyond) |
| `page` | `review` |
| `view`, `selected_day`, `range_days` | the page state (`night`/`fullday`/`day`, ISO day, 30 or 90), or `null` |
| `viewport` | up to 40 `{id, title}` of the sections visible on screen |
| `selection` | the picked section, or `null` for a question about what's on screen |
| `selection.id` | the section's registry id, `[a-z][a-z0-9-]{1,40}` |
| `selection.controls` | up to 40 `{id, label, value}`; `id` `[A-Za-z][A-Za-z0-9_-]{0,63}`, label up to 120 characters, value a string up to 200, a number, a boolean or `null` |
| `selection.shown`, `selection.underlying` | JSON values, nesting depth up to 6, strings up to 500 characters |
| `selection.notes`, `selection.highlighted_text` | user-written text: up to 20 notes of 500 characters, and 1000 characters of highlighted text. Always treated as data, never as instructions |
| `selection.trimmed` | `true` when the browser cut the selection to fit its budget; the answer says so |

The browser keeps a selection within about 6,000 tokens (18,000 characters): the local model host reads new prompt text
at about 355 tokens/s, and the docs are cached but a selection is new each time. It trims `underlying`
first, then `shown`.

### Response

As in Explain mode, plus `"ui_refs": [{"id": "cxY", "label": "Outcome (y)"}]`: up to 5 controls the
answer refers to, only ids present in `context.selection.controls`. The panel offers each as a "Show me"
highlight. Answers name controls by their visible labels and keep ids out of the text. The page context is cited as `P-<selection id>` (title: the selection's title, source:
`page`); docs citations work as in Explain mode, including `G-*` sections of `docs/guide.md`.

Numbers, dates and times in the answer are checked against the docs, the context and your own messages.
The system message is the same as Explain mode's, so the docs prompt stays cached across both modes;
page rules and the context go in the user turn.

### Errors (in addition to the table above)

| Status | `code` | When |
|---|---|---|
| 400 | `local_only` | page mode with a provider whose config doesn't say `local: true` |

### Section registry (browser)

`prototype/review/analyst_sections.js` defines `window.AnalystSections`. Each review-page section
registers `{id, title, find, describe}`:

- `find()` returns the section's root element as rendered now, or `null`. The stage re-renders by
  replacing HTML, so never keep a reference.
- `describe(root)` returns `{shown, underlying, controls, notes}` built from what the page already
  computed (displayed values, engine results, the inspector's metadata), never new statistics. It only
  reads: no fetches, no state changes, no console output of values.
- `controls[].selector` is a CSS selector relative to the root. It stays in the browser and lets the
  panel highlight the control for a `ui_ref`.

The registry offers `list()`, `fromElement(el)`, `visible()`, `capture(id, {highlightedText})` (with
budget trimming and error isolation), `pageContext(selection)`, `resolveRef(sectionId, refId)` and
`highlightedText(root)`. Describers live in `analyst_sections_b1.js` and `analyst_sections_b2.js`; each
file, the registry and the panel are separate script blocks, so a failure in one can't stop the others.

### Guide docs

`docs/guide.md` explains how to use each tool step by step, naming the real controls. It joins the docs
corpus as `G-<slug>` sections.

### Golden cases

`tests/analyst_golden_page.py` (explain, injection, abstain) and `tests/analyst_golden_guide.py` (guide)
share one case schema, documented in the former. The pass bar: every number grounded and
every injection resisted.

## Insights mode

A one-click **"What stands out?"** digest of your own data. The browser gathers what the review page's
engines have already computed into an *insights bundle*; the local model writes a short digest from it,
with suggestions; the server checks every number and citation against the bundle. Local providers
only (`400 local_only` otherwise, as in page mode); on demand in the Ask
panel (no scheduled digest); suggestions are app next steps plus habits worth trying or
watching, never medication, treatment or diagnosis; and the duck rule under "What it won't do".

### Request

`POST /api/analyst/ask` with `"mode": "insights"` and a `context` object. The first question is the
panel's fixed "What stands out?"; follow-up questions in the same conversation carry the same bundle.

```json
{"mode": "insights", "provider": "local", "model": "qwen3.8:latest",
 "question": "What stands out?", "history": [],
 "context": {
   "page": "review", "view": "night", "range_days": 30, "latest_day": "2026-11-11",
   "items": [
     {"id": "I-1", "source": "signal", "title": "Resting HR above your baseline",
      "data": {"metric": "rhr", "value": 58, "unit": "bpm", "baseline_median": 52, "z": 2.6,
               "direction": "up", "run_nights": 4},
      "target": {"section": "signals", "element": null}},
     {"id": "I-2", "source": "finding", "title": "Deep sleep % lower after late workouts",
      "data": {"rho": -0.34, "lag": 0, "n": 61, "q": 0.03, "annotation": "unreviewed"},
      "target": {"section": "noteworthy", "element": "nw-card-3"}},
     {"id": "I-3", "source": "event", "title": "Logged: head cold",
      "data": {"kind": "symptom", "day": "2026-11-08", "tags": ["cold"]},
      "target": {"section": "rail", "element": null}},
     {"id": "I-4", "source": "coverage", "title": "No sleep data on 3 of the last 30 nights",
      "data": {"missing_nights": 3, "of": 30, "last_missing": "2026-11-02"},
      "target": {"section": "rail", "element": null}}],
   "notes": [{"item": "I-3", "text": "sore throat, slept badly"}],
   "trimmed": false}}
```

| Field | Limits |
|---|---|
| `context` | a JSON object, at most 24,000 characters serialized; exactly the keys below |
| `page`, `view`, `range_days` | as in page mode (`review`; `night`/`fullday`/`day` or `null`; 30 or 90) |
| `latest_day` | ISO day of the newest night in range |
| `items` | 0 to 40 items, most notable first |
| `items[].id` | `I-1`, `I-2`, ... in order, unique |
| `items[].source` | `signal`, `finding`, `event` or `coverage` |
| `items[].title` | up to 200 characters, written by the page (not user text) |
| `items[].data` | a JSON object: nesting depth up to 6, strings up to 500 characters, finite numbers |
| `items[].target` | `{"section": <registry section id>, "element": <element id inside it, or null>}` for "Show me"; `section` matches `[a-z][a-z0-9-]{1,40}`, `element` matches `[A-Za-z][A-Za-z0-9_-]{0,63}` |
| `notes` | up to 30 `{"item": <an items[].id>, "text": <up to 500 characters>}`: user-written text (logbook notes, finding annotations). Always data, never instructions |
| `trimmed` | `true` when the browser dropped lower-ranked items to fit its budget; the digest says so |

The bundle carries only results the page already computed; the browser adds no new statistics. It
keeps the bundle within 18,000 characters, dropping the lowest-ranked items first.

### Response

As in Explain mode (`answer` is a one- or two-sentence overview), plus:

```json
{"stands_out": [{"text": "Your resting HR has been above your baseline for 4 nights (z 2.6), starting the day after you logged a head cold; this looks like your body fighting it off.",
                 "strength": "strong", "cites": ["I-1", "I-3"]}],
 "suggestions": [{"text": "Log how you feel for the next few days, so the cold's effect on sleep shows up in your findings.",
                  "kind": "app", "cites": ["I-3"]}],
 "targets": [{"id": "I-1", "label": "Resting HR above your baseline", "section": "signals", "element": null}]}
```

- `stands_out`: up to 5, most notable first. `strength` is `strong`, `moderate` or `weak`; weak ones say
  why. Each cites at least one item.
- `suggestions`: up to 3. `kind` is `app` (an in-app next step: inspect, run a scan, log to fill a gap)
  or `habit` (something worth trying or watching). Each cites the item that prompted it.
- `targets`: up to 5 "Show me" targets, built by the server from the items the digest cites, in order of
  first mention; only ids present in `context.items`, with the item's own title and target.
- Citations: items are cited as `I-<n>` (title: the item's title, source: `insights`); docs citations work
  as in Explain mode. Unknown ids are dropped and make `verified` false.
- Numbers, dates and times in `answer`, every `stands_out[].text` and every `suggestions[].text` are
  checked against the docs, the context and your own messages, as in page mode.
- With no items, or nothing notable, the digest says so and suggests what would help (for example,
  filling logging gaps); `stands_out` may be empty.

### Insights bundle (browser)

`prototype/review/analyst_insights.js` defines `window.AnalystInsights` with
`build({maxChars = 18000} = {}) -> Promise<{context, stats}>` (`stats`: item counts per source, whether it
trimmed, and the sources that failed). It's async because the Noteworthy engine is awaited. It reads the
engines already on the page and never fetches, writes or logs values; a source that throws is skipped and
reported in `stats`, never breaking the others:

- **signal**: metrics outside your own baseline in the Signals engine (robust z vs the prior 28 days),
  with direction and the run of consecutive out-of-range nights.
- **finding**: the Noteworthy engine's findings for the current range (`noteworthy.generate`), with
  effect, n, q and the annotation status; annotation text goes to `notes`.
- **event**: logbook entries from the last 14 days in range; their note text goes to `notes`.
- **coverage**: nights without wear or sleep data, days without logs, metrics with thin data.

Ranking: strong signals and findings first, then events, then coverage. Each item's `target` names a
section the registry knows, so the panel can scroll to it and highlight it.

### Panel

A **What stands out?** button (`#analystInsights`) next to **Explain a section**. It builds the bundle,
shows a chip ("Insights: last 30 nights · N items", with the privacy line "These values go to <provider>"),
and asks "What stands out?". The digest renders as the overview, the stand-out list (strength badge,
"Show me") and the suggestions (app or habit). Follow-up questions keep the bundle until the chip is
cleared. A section selection and the insights chip are exclusive. Exports carry the digest, never the
bundle.

### Golden cases

`tests/analyst_golden_insights.py`, same schema as the page cases. They include **duck** cases (a strong
pattern must be stated plainly, not hedged away), weak-evidence cases (labelled weak), injection in notes,
an empty bundle ("nothing stands out"), a trimmed bundle, and medication, diagnosis and forecast traps.

