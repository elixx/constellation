# Noteworthy findings

A bounded starting point for exploration, not a clinical ranking or an alerting service. No model integration or new data source. Historical observations and derived values come from the existing server snapshots; candidate selection runs on demand in Review. It does not modify source data or logbook events.

## Rules: `noteworthy-v1`

The pure `prototype/noteworthy.js` engine is separate from DOM and persistence. It examines the newest **30 calendar days ending at the cached review snapshot's last night**. It is not a live prediction or a representation of the selected rail date. Refresh the source snapshot through the existing Refresh workflow when data is backfilled or edited, then regenerate findings.

- **Unusual values:** finite derived observations with `|robust z| >= 3`. The baseline is the strictly preceding 28 calendar days, excluding the observation, with **at least 14 measured days**. Median and `1.4826 * MAD` are used. Sparse or zero-MAD baselines are withheld; missing/non-finite/string/bool values do not become zero. This feed's coverage requirement is intentionally stricter than the inspector's seven-day minimum. The inspector can still show the matching numerical baseline.
- **Sustained deviations:** at least **three consecutive calendar days in the same direction** with `|robust z| >= 2`, each using its own eligible prior baseline. Gaps, missing baselines, in-range days and direction reversals break a run. These are descriptive deviations, not statistical proof of a new regime. A single run replaces its constituent unusual-value cards to avoid duplicates. Runs beginning at the 30-day scan boundary are explicitly marked window-limited: the duration counts only the scanned interval and the run may have started earlier.
- **Associations:** use **one explicitly selected outcome** and the existing Correlate scan (exposures, lags 0/1/2, mechanical-family exclusions, minimum 20 pairs and BH across the original family). Only rows with `status=ok`, finite available p/q, **q < 0.10**, and **n_eff >= 8** become cards. The effective-N minimum is a conservative feed-selection rule; the underlying scan and its q-values are unchanged. Never re-run BH on a filtered subset. Carry the original family size, excluded/skipped counts, exact rho/n/n_eff/p/q, actual paired-data period, lag, values mode and history window. Inference with unavailable autocorrelation or missing paired evidence is suppressed, even if a placeholder q is small.
- **Coverage changes:** compare the newest 7 calendar days to the preceding 28. A large drop is <=3/7 measured versus >=14/28; a large increase is >=6/7 versus <=3/28. A recorded numeric zero counts as measured. Coverage measures availability of the derived daily value, **not sensor wear time, symptom absence or recovery**. No symptom-log coverage comparison is fabricated from missing days.

Circular clock metrics (`onset_h`, `midpoint_h`, `hr_acro_h`), binary `0/1` flags and reference-band endpoints are not fed into linear median/MAD or coverage rules. Their semantics need different rules. The same goes for the three metrics that exist only on days with a nap (`nap_end_h`, `nap_stress`, `nap_bb`): a gap there means no nap, not missing data, so a coverage rule would misread it. `nap_min` and `nap_n` are defined on every recorded day and carry the nap signal. Other derived definitions retain their own upstream eligibility and provenance. Logged-event association vectors continue to use the existing confirmed-only numeric-event path; unconfirmed assistant drafts remain excluded.

Anomaly-mode associations use the existing **retrospective centered +/-14-day median**, not the prior-only baseline used for unusual values. Raw associations can share seasonal drift and instrument-era boundaries. BH only applies to the one scanned outcome/mode/window family, not to repeatedly trying outcomes. Cards state that association is not causation.

## Evidence, grouping and identity

Every candidate includes a rule version, stable semantic ID, category, metric(s), source/method metadata (unknown stays unknown), observed period, exact evidence, selection reason and limitations. Cards lead with a plain-language comparison; technical evidence, selection rules and limitations are expandable. Notes are explicitly shared on this server, not per-user private. There are explicit category-level no-results/insufficient-data reasons and counted exclusions.

Grouping is by observation type, then newest observed period, then deviation magnitude/association strength and stable ID. This is **not medical importance**. The initial selection caps repeated variants of one metric per category; an expanded view can show others. No source rows are deleted by grouping.

IDs incorporate the rule version, category, metric and period; associations also incorporate the outcome, lag, mode and history-window setting. Snapshot day alone is not an association identity change: identical paired evidence and scan results retain their annotation. Each evidence revision has a canonical `evidence_key` carrying exact computed evidence and a SHA-256 digest of its calculation inputs. It stays bounded even for long paired histories. The synchronous UTF-8 SHA-256 path works on the trusted-LAN HTTP origin without SubtleCrypto and is independently checked against Node's crypto implementation. It is a revision fingerprint, not an authentication credential.

Unchanged calculations retain identity across reload/regeneration. A changed input, result, method, rule or window cannot silently inherit an old note. Source values changing without changing the median or MAD still change the evidence revision. Superseded or absent findings retain annotations in a **stale** group; they are never represented as newly verified evidence.

## Annotations

Bookmarks, dismissals and user notes are **shared server metadata**, not clinical events. They live in a separate `finding_annotations` Mongo collection, through `/api/finding_annotations`, with exact evidence identity, required revision guards and explicit saved/error/conflict states. They do not change `events`, `observations` or a source extract. They are not per-browser or per-user private: the service retains its existing unauthenticated trusted-LAN access boundary. Do not expose it to the public Internet.

No executable rules, plugin/editor infrastructure or wider API migration is introduced. Those remain separately gated. See `docs/api.md` for persistence validation, pagination and Host/Origin/header requirements.

## Verification

From the repository root:

- `node --test prototype/test_noteworthy.cjs`: deterministic candidate eligibility, exact prior baseline, sustained-run/gap semantics, coverage, lag/window/inference fidelity, grouping, input fingerprints and stale annotation behavior, using synthetic data only.
- `node --test prototype/test_review_links.cjs`: boot accepts only valid date, mode, window, direction, keys and lag parameters.
- `node --test prototype/test_inspector_nav.cjs`: inspector handoff restores the finding's own evidence date, mode, window and scan direction.
- `python -m unittest tests.test_noteworthy -v`: runs JS rules and deep-link suites, plus an independent Python median/MAD/calendar-period reference against synthetic gapped data.
- `node --test prototype/test_noteworthy_ui.cjs`: UI contracts, redraw/listener safety, XSS escaping, filters, persistence failures, exact-content readback and a real Correlate scan → adapter → candidate integration. Included by the ordinary unittest path when Node is present.
- `CONSTELLATION_TEST_MONGO=1 python -m unittest tests.test_finding_annotations -v`: API validation and revision/identity/pagination round-trips, only in a disposable test database.
- `python prototype/verify_noteworthy.py`: full served browser acceptance on entirely synthetic snapshots and a disposable Mongo database. Exercises all four categories, inspection, bookmark/note/dismiss across reload/refresh, stale input changes, 390px, focus return and source-store isolation. Also runs a deterministic streamed-HTML regression for the loader’s fast-response race (`--loader-only` narrows to it). TMPDIR must point to the managed scratch directory.
- CI currently lacks Node: JS checks skip there; local Node/browser and opt-in Mongo verification remain required.

Real-data verification must remain local and read-only. Do not post personal values, notes, screenshots or paired arrays to the public repository. A temporary verification service must not accept production annotation/event writes; persistence round-trips belong in a disposable test database.
