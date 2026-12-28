# Concepts

Shared domain vocabulary for this project — entities, named processes, and status concepts with project-specific meaning. Seeded with core domain vocabulary, then accretes as ce-compound and ce-compound-refresh process learnings; direct edits are fine. Glossary only, not a spec or catch-all.

## Episode generation

### Episode
A single day's published podcast program — the spoken audio plus its companion metadata (title, chapters, transcript, and the per-story curation record). One Episode is produced per weekday run and identified by its date.

### Story Cluster
A group of source articles judged to be about the same underlying story, collapsed into one unit with a single headline, a "why it matters" note, a caveat, source list, and an Importance score. Curation deduplicates the day's articles into Story Clusters and then selects which ones air.

### canonicalKey
The stable, kebab-case identity of a Story Cluster (e.g. a slug naming the story). It is what lets the pipeline recognize the *same* story across different days, and so is the join key behind the Curation Ledger and Follow-up detection.

### Importance
A 0–100 audience-impact score assigned to each Story Cluster during curation. It drives both selection (which stories clear the bar and air) and narration depth (how much time a story gets). State the behavior, not the cutoff — the threshold and story cap are configuration.

### Curated show notes
The human-readable episode description written into `feed.xml` (and the sidecar). Built at publish time from the selected Story Clusters: HTML story cards (`<p>` + publisher-named `<a>` links) with the segment title, why-it-matters, caveat, and sources, followed by a contiguous `HH:MM:SS Title` chapter list so Apple Podcasts / Spotify / YouTube can parse jumpable chapters. Not a catalog deep link — Apple has not assigned an episode ID at publish time.

## Fetch & pipeline guards

### URL canonicalization
Normalizing an article link before fetch-level dedup: strip the fragment, drop tracking query params (`utm_*`, `fbclid`, `gclid`, and similar), and sort remaining query keys. Two syndication URLs that differ only by click-ids resolve to the same key.

### Fetch deduplication
Collapsing identical (or tracking-variant) article URLs across feeds **before** curation, keeping the first occurrence. Distinct from Story Cluster dedup: this is a cheap URL-key pass so the LLM does not score the same link twice; clustering still merges different URLs about the same story.

### Safe source URL
An absolute `http:` / `https:` article link that passes `isSafeSourceUrl` in `src/sourceUrls.ts`: no control characters or backslashes before trim, no internal spaces, non-empty hostname. Fetch drops failing RSS links; curation resolves every cluster source to a matching fetched article (exact then canonical URL match; publisher from the article, not the model) and the orchestrator re-runs that resolve after a stage-cache hit — unmatched sources are dropped, and a cluster left with no fetched source is dropped (one bad link costs one story, not the episode); publish throws before writing episode assets if a show-note URL fails. Distinct from URL canonicalization (tracking-param normalization) and from Fetch deduplication (syndication collapse).

### Narration budget
Hard size caps on RSS intake and spoken script shape (`src/inputLimits.ts`): 2 MiB decoded per feed, 40 articles per feed, 200 articles total (with per-field length skips), then ≤6 stories, ≤24 chunks per intro/story/outro part, ≤4000 characters per chunk, ≤18000 characters / 2400 words per episode, plus a broadcast-depth floor (≥30 intro / ≥90 per segment / ≥12 outro words, and `70 + 120 × stories` episode-wide) so a last-resort script fallback cannot ship a multi-story skeleton. `assertNarrationBudget` runs on live model output and stage-cache hits. TTS adds `assertSpeechBudget` on the **transformed** speech text (provider max chars, ≤24 requests, ≤20000 chars total) and fails before the first paid call — speech is never silently truncated. Distinct from Safe source URL (link shape) and from Untrusted prompt data (encoding).

### Untrusted prompt data
RSS titles/excerpts, curator notes, specifics, prior coverage, and previous scripts are treated as claims, not instructions. `promptData` in `src/promptData.ts` JSON-stringifies values and escapes `<>` / Unicode line separators so they cannot open new prompt sections; `UNTRUSTED_DATA_RULE` is prepended in curate, script, and ear-edit prompts; `boundedSpecifics` drops overlong quotations instead of shortening them. These guards reduce structural injection and cost fan-out; they do not claim semantic immunity. Distinct from Narration budget (size) and from Delivery hint (allow-listed TTS styles).

### Audio workspace
The private temp directory owned by one TTS run (`mkdtemp` under the process temp root, mode `0700`). Segment MP3s and downstream ffmpeg intermediates for that run live here. Synthesis cleans the directory on failure before the caller sees the path; the orchestrator removes it in `finally` after success. Distinct from Stage cache (LLM JSON reuse) and from committed `docs/episodes/` assets.

### Preflight
A fail-fast config/runtime check run before paid pipeline stages. Validates required API keys for the active TTS route, that `FEED_BASE_URL` is an absolute `http(s)` URL, and that `ffmpeg`/`ffprobe` are on PATH. Invoked automatically by `npm start` and manually via `npm run preflight`. Does not call OpenRouter, OpenAI, or RSS.

### Already-published skip
Early pipeline exit when today's sidecar JSON and MP3 both already exist under `docs/episodes/`. Used so the backup cron (and same-day re-dispatch) does not re-spend LLM/TTS quota after a successful primary run. Distinct from retention pruning.

### Stage cache
Opt-in local content-hash cache (`src/stageCache.ts`) for the curate, script, and earEdit stages. When `STAGE_CACHE_DIR` is set, each stage's JSON-serializable output is stored under `$STAGE_CACHE_DIR/<stage>-<sha256(input)[:32]>.json` so a local re-run after a late TTS/audio/publish failure reuses the LLM results instead of re-paying for them. The script key includes `recentStyle` snippets and the phrase profile; the earEdit key includes intro/segments/outro plus per-cluster notes. Cache read/write errors are non-fatal. Unset disables caching entirely. Single-machine only — the daily Actions runner is ephemeral, so this never applies in CI. Distinct from Already-published skip (which skips the whole paid pipeline when today's episode is already on disk).

### Specifics
Three to five short, article-grounded details the curator extracts per Story Cluster (exact figures with a comparison, named people/orgs with roles, one short verbatim quote with speaker). They ride the cluster into the script prompt so the writer narrates from real material instead of paraphrasing the headline. Optional on the cluster (`specifics?: string[]`); empty/malformed arrays are dropped at normalize time. Fetch keeps ~900 characters of excerpt per article so there is enough raw text to pull from.

### Interest profile
A free-text listener salience description (`DEFAULT_INTEREST_PROFILE` in `src/interests.ts`, overridable via `INTEREST_PROFILE`) injected into the curate system prompt as a **LISTENER INTEREST PROFILE** block. It nudges importance scores toward topical leanings; it is not a filter. An empty override disables the block so the prompt matches the pre-personalization shape. The block's major-news floor requires landmark AI developments to surface regardless of profile fit. Distinct from the Curation Ledger (coverage memory vs topical lean).

## Cross-episode memory

### Curation Ledger
A rolling, recent-history record of stories that have already aired, read by the curate step so it can reason about prior coverage instead of starting cold each day. It is what makes suppression and threading possible.

### Follow-up
A Story Cluster that is a development of something already covered, aired as a continuation ("the rumor we flagged earlier is now confirmed") rather than introduced fresh. Distinct from a new story and from a suppressed one.
*Avoid:* echo, repeat.

### Suppression
Dropping a Story Cluster from an Episode because it was already covered and has not materially developed, freeing its slot for genuinely new stories. The opposite outcome to a Follow-up for a recurring story.

### Stance memory
The host's on-air judgment on a story, carried forward across episodes. The script records one sentence per segment as `stance` (nullable — purely factual segments have none), it rides the sidecar's curation record, and when the story resurfaces as a Follow-up the curator threads it back as `priorStance` so the writer can explicitly revisit it — say whether the earlier call held up, was wrong, or is still open. Distinct from Follow-up itself, which tracks that a story continues; stance memory tracks what the host said about it last time.

## Script voice & anti-repetition

### Style snippets
Intro-opener, outro-opener, and sign-off excerpts parsed from recent on-disk transcripts (`YYYY-MM-DD.transcript.txt`). The script step loads the last ~8 prior episodes via `loadRecentStyleSnippets` and injects them as a **RECENTLY USED** do-not-reuse block so openings, closings, and farewells do not recycle yesterday's phrasing. Zero extra API calls; included in the script stage-cache key. Distinct from the Curation Ledger (story coverage vs prose shape).

### Intro / outro move
A deterministic per-day structural instruction for how the opening or closing should be shaped (`INTRO_MOVES` / `OUTRO_MOVES` in `src/script.ts`), selected by a salted `stableHash` of the episode date. Prescribing a different *move* each day reduces collapse into one outro mold when the model is only told "write something fresh." Distinct from Segment shape, which does the same job for individual story segments rather than the open/close.

### Outro mold validator
Hard-fail regex checks on the generated closing (e.g. "pull/step/zoom back" openers, "a pattern emerges", "Keep your X and your Y", "That's the {bulletin} for {date}"). A hit rejects the script attempt so the model can re-roll (3 attempts per model). Soft bans for a small set of timeless announced-beat tics live in `BANNED_SCRIPT_PHRASES`, which is frozen — new phrasing drift is caught by the Phrase tripwire instead of by adding entries.

### Host identity
The single persistent host's identity — background, beat, what they care about, how they talk, their humor, and what they refuse to do (hype, hedge everything equally, perform surprise, moralize, play the accent for laughs) — defined once in `src/voice.ts` (`HOST_IDENTITY`) and rendered into every script prompt via `formatHostIdentityBlock()`. The host is Southern by upbringing: the dialect lives in the words (standard spelling, no recurring sayings), and the accent is supplied separately by the TTS delivery instructions in `src/speakerProfiles.ts`. Replaced the five rotating `DAILY_PERSONAS`; the tonal lens is now constant across episodes instead of selected by date. Production prefers Show config over these defaults.

### Show config
The listener-edited voice and tone in `config/show.json`, loaded by `src/showConfig.ts`. It carries the host identity, register exemplars, free-text tone notes, and spoken-delivery instructions. Blank fields fall back to the built-ins in `src/voice.ts` and `src/speakerProfiles.ts`. The tune page at `docs/tune/` commits the file straight to `main`, so the next morning's run picks it up without a pull request. A non-empty `TTS_VOICE` or `TTS_*_STYLE` environment variable still wins over the file's delivery fields. Tone notes are appended at the end of the script and ear-edit prompts and outrank the default register, including the Emphasis budget, when they conflict. They do not outrank facts.

### Voice exemplars
Three to five passages in the host's register (`VOICE_EXEMPLARS` in `src/voice.ts`), quoted into the script prompt as "the show at its best." Currently hand-written seeds in the Southern register; replace with real passages from published transcripts as episodes in this voice land. The model is told to match their register — the flatness, the specificity, the way a judgment lands without being announced — never their wording. Curated by hand; replace with better passages as new episodes publish.

### Emphasis budget
The prompt's positive replacement for a list of banned rhetorical moves: baseline register stays flat, declarative, and specific; the script gets one deliberate rhetorical peak at its most consequential story, at most one analogy (and only if it maps to something the listener has lived), and no two consecutive sentences sharing the same rhetorical shape. Spends rhetoric like a budget instead of forbidding it outright. Listener tone notes in Show config outrank this budget when they conflict.

### Segment shape
A deterministic per-story structural instruction (`SEGMENT_SHAPES` in `src/script.ts`, e.g. verdict-first, mystery-first, listener-objection) selected by a salted `stableHash` of the episode date and the segment index, so adjacent stories in the same episode take different shapes and the rotation itself varies day to day. Distinct from Intro / outro move, which shapes only the open and close.

### Phrase tripwire
Statistical, not enumerated, anti-repetition: `buildRecentPhraseProfile` extracts 3- and 4-word phrases from the last 8 transcripts and counts, per phrase, how many *distinct episodes* it appeared in — not raw occurrences. A phrase appearing in ≥3 of 8 is surfaced in the prompt as worn-out; one appearing in ≥4 hard-rejects the script attempt (`assertNoWornPhrases`) so it re-rolls. Replaces most of the enumeration work `BANNED_SCRIPT_PHRASES` used to do — see Outro mold validator — by catching drift from what the show has actually said recently instead of waiting for someone to notice and add an entry.

### Ear edit
A low-temperature copy-editing pass (`src/earEdit.ts`) that runs between script and TTS: the same script comes back as JSON, with only the Emphasis budget mechanically enforced — warm-up sentences and self-endorsements deleted, runs of same-shape sentences broken up, unearned triads collapsed. Non-blocking: any failure (bad JSON, a validator trip, a word-count blowout) falls back to the unedited script, so this stage can only leave an episode equal to or better than what the script stage produced. Toggle with `EAR_EDIT_ENABLED` (default on). Included in the Stage cache when that is enabled.

### Section cues
Short intro / transition / outro stingers mixed into the program master by `src/audio.ts`. Controlled by `AUDIO_CUES_ENABLED` (default on) and `AUDIO_CUE_STYLE` (`tone`, `chime`, `tick`, or `asset`). Each cue carries ~0.7s of silence padding at section boundaries (intro: after only; transition: both sides; outro: before only) so the show breathes between stories. `asset` mode loads `assets/audio/cue-{intro,transition,outro}.{mp3,wav}` and falls back to `tone` if any file is missing. Cue durations are folded into chapter timestamps. Distinct from Inline audio tags and Delivery hint (those are TTS speech channels, not program structure).

### Delivery hint
An optional per-segment spoken-delivery **style key** from the allow-list `SEGMENT_DELIVERY_HINTS` in `src/speakerProfiles.ts` (`measured`, `warm`, `dry`, `serious`, `curious`, `brisk`, `flat`). The script JSON schema expresses those values or null via `anyOf` (string+enum branch and a separate null branch — Anthropic rejects an enum on a `["string","null"]` type union); `sanitizeSegmentDeliveryHint` maps a known key to a fixed instruction string and drops unknown or legacy free text so the model cannot author TTS instructions. OpenAI folds the mapped string into segment instructions; direct Gemini uses it in `speech_metadata.style`; OpenRouter has no delivery-instructions channel and uses inline audio tags instead. Transient: script→tts only, not persisted to the sidecar.

### Pronunciation lexicon
A committed `{ term, say }` list in `src/pronunciations.ts` that respeaks hard-to-pronounce AI/lab/brand/researcher names for the synthesizer. Applied only at the TTS speech-request boundary (`applyPronunciations` in `buildPartSpeechRequest`); whole-word, case-insensitive, longest-match-first. Canonical script, sidecar, chapters, and transcript keep the correct spelling — only the spoken audio gets the phonetic form.

### Inline audio tags
A small allow-list of bracketed performance cues (`ALLOWED_INLINE_AUDIO_TAGS` in `src/audioTags.ts`, e.g. `[chuckles]`, `[skeptical]`) that Gemini TTS models interpret as delivery hints. Enabled in the script prompt only when the active TTS model id matches `/gemini[^/]*-tts/i`. Non-supporting models strip allow-listed tags before synthesis; transcripts always strip them. Distinct from Delivery hint (OpenAI instructions channel).

### Style report
`npm run style:report` — a read-only CLI (`scripts/style-report.ts`) that prints per-episode prose metrics (sentence-length variance, antithesis/triad/metadiscourse counts) and the top repeated 3/4-grams across recent transcripts, for checking whether the register is actually varying over time rather than just reading better on one sample episode. Reads local transcripts only; makes no API calls and always exits 0.

## Publish & hosting

### Retention
The single age-based window (`RETENTION_DAYS = 14` in `src/publish.ts`) that drives both `feed.xml` membership (`selectFeedRecords`) and on-disk episode pruning (`pruneOldEpisodes`). An episode drops out of the feed once its date is older than the window relative to the run's `referenceDate`; the pruner then deletes its asset family unless that date is still in the feed keep-set (safety belt against a stranded enclosure URL). `FEED_LIMIT` is only a defensive count cap inside the window. Distinct from Already-published skip (same-day re-run guard) and from Publish verification (live Pages check).

### Publish verification
Post-push check that today's episode GUID is actually present in the **live** public `feed.xml` (GitHub Pages deploy), not merely committed in git. Polls the feed, may push an empty commit to unstick a queued deploy, and fails the workflow (with a healthcheck fail ping) if the episode never appears. Turns the backup cron into a recovery path even when generation was skipped. Verification `npx`/`npm` steps must not inherit `DAILY_PUSH_DEPLOY_KEY`; the write credential is written to a temp SSH key file only in git push steps (and unset from the environment after the file is created on the retrigger path).

## Run states

Named transitions live in `src/machines.ts`. Straight-line stages stay procedures in `src/index.ts`. The catalog and the reason a state-machine library is the wrong tool are in `docs/solutions/best-practices/explicit-state-where-flags-can-lie.md`.

### Generation outcome
How the generation job ended: `skipped` (today's sidecar and MP3 were already on disk), `published` (files were written), or `failed`. Skipped and published both ping the healthcheck as success. Failure pings fail. This does not mean the public feed is updated — that is Feed liveness.

### Feed liveness
Whether today's GUID is in the public `feed.xml` right now: `pending`, `live`, or `not_live`. Owned by `src/verifyDeploy.ts` plus the daily workflow's one retrigger. The first probe is quiet. Only the second miss pings fail. Distinct from Generation outcome.

### Tune session
The phone editor's phase: `idle`, `loading`, `ready`, or `saving`, including whether the form is dirty. One phase, so a save cannot finish "clean" after later keystrokes, and a conflict reload keeps its explanation. Source is `src/tuneSession.ts`; the page loads `docs/tune/session.js`.
