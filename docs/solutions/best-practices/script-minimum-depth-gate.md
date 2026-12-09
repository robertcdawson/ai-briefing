---
title: Reject skeleton scripts so fallback models cannot ship a stub episode
date: 2026-12-09
category: docs/solutions/best-practices
module: script / inputLimits
problem_type: best_practice
component: src/inputLimits.ts, src/script.ts
severity: high
applies_when:
  - Debugging an episode whose show notes / chapters list a full slate of stories but the audio is only a couple of minutes
  - Changing script validators, narration budgets, or DEFAULT_SCRIPT_MODELS fallbacks
  - Investigating script.model_fallback logs that land on openai/gpt-4o-mini
tags: [script, depth, validators, narration-budget, fallback]
---

# Reject skeleton scripts so fallback models cannot ship a stub episode

## Context

On 2026-12-09 the daily run exhausted Claude Sonnet (split-contrast validator) and Gemini (unterminated JSON), then accepted `openai/gpt-4o-mini`. Mini ignored most of the depth guidance and returned ~515 words / ~6 × 50-word story stubs. Show notes still listed six curated stories with why-it-matters and caveats, so the episode *looked* full-length while the MP3 was ~167 seconds.

The narration budget already had a **ceiling** (cost / TTS fan-out). It had no **floor**, so a structurally valid skeleton passed `validateScriptResponse`, ear edit, TTS, and publish.

## How it works

`assertNarrationBudget` (`src/inputLimits.ts`) now enforces a broadcast-depth floor in addition to the existing maxima:

| Part | Floor |
|---|---|
| Intro | ≥30 words |
| Each story segment | ≥90 words |
| Outro | ≥12 words |
| Whole episode | `70 + 120 × storyCount` words |

A miss throws (`script … is below the minimum depth` / `script is below the minimum episode depth`). That error rides the same 3-attempt / model-fallback path as outro molds and the phrase tripwire: the attempt re-rolls, the next model tries, and if every candidate still ships a stub the pipeline **fails closed** instead of publishing a 2-minute skeleton. The script system prompt mirrors the rule ("never ship a stub… a three-sentence skim is a failed segment").

Tuned just under the shortest acceptable published day (~830 words / 6 stories on 2026-11-26) and well above the 2026-12-09 stub (~370 spoken words).

## Guidance

**Do**

1. Keep the floor in `assertNarrationBudget` so stage-cache hits and the TTS speech boundary re-check depth — not only the live `writeScript` path.
2. Mirror any floor change in the script Length-and-depth prompt sentence and in `test/inputLimits.security.test.ts`.
3. Prefer failing the daily run over publishing a multi-story stub; regenerate after the primary models recover.

**Do not**

- Lower the floor to accommodate `gpt-4o-mini` skeleton output — mini is last in `DEFAULT_SCRIPT_MODELS` because it ignores much of the voice/depth block.
- Treat show-note story count as proof of episode length; chapters track the audio that actually shipped.

## Example

```bash
# Depth floor + existing max-budget coverage
npx tsx --test test/inputLimits.security.test.ts test/script.voice.test.ts test/script.style.test.ts
```

A stub like the 2026-12-09 script fails with `below the minimum depth` before TTS.

## Related

- Code: `src/inputLimits.ts` (`MIN_*_WORDS`, `minEpisodeWords`, `assertNarrationBudget`), `src/script.ts` (prompt mirror; `validateScriptResponse` already calls the budget assert)
- Tests: `test/inputLimits.security.test.ts`, `test/helpers/depth.ts`, `test/script.voice.test.ts`, `test/script.style.test.ts`, `test/earEdit.test.ts`
- Adjacent: `docs/solutions/best-practices/script-anti-repetition-style-memory.md`, `docs/solutions/best-practices/input-output-safety-limits.md`
- Glossary: Narration budget in `CONCEPTS.md`
