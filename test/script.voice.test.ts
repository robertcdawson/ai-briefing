import assert from "node:assert/strict";
import test from "node:test";
import { ALLOWED_INLINE_AUDIO_TAGS } from "../src/audioTags.js";
import { SEGMENT_DELIVERY_HINTS } from "../src/speakerProfiles.js";
import {
  BANNED_SCRIPT_PHRASES,
  SCRIPT_RESPONSE_SCHEMA,
  buildDirectOpenAICompletionParams,
  buildScriptCompletionParams,
  buildSystemPrompt,
  buildUserPrompt,
  normalizeScriptResponse,
  resolveScriptModel,
  resolveScriptModels,
  resolveScriptTimeoutMs,
  reconcileScriptSourceUrls,
  validateScriptResponse,
  writeScript,
} from "../src/script.js";
import type { ScriptCompletionClient, ScriptCompletionParams, ScriptResponse } from "../src/script.js";
import type { StoryCluster } from "../src/types.js";
import { HOST_IDENTITY, VOICE_EXEMPLARS } from "../src/voice.js";
import { withBroadcastDepth } from "./helpers/depth.js";

test("resolveScriptModels defaults to Sonnet for prose quality with cheaper fallbacks", () => {
  const expectedDefaults = [
    "anthropic/claude-sonnet-4.6",
    "google/gemini-3.1-pro-preview",
    "openai/gpt-4o-mini",
  ];
  assert.deepEqual(resolveScriptModels(undefined), expectedDefaults);
  assert.deepEqual(resolveScriptModels(""), expectedDefaults);
  assert.deepEqual(resolveScriptModels("   "), expectedDefaults);
});

test("resolveScriptModels accepts single and comma-separated configured models", () => {
  assert.deepEqual(
    resolveScriptModels(" anthropic/claude-sonnet-4.6 "),
    ["anthropic/claude-sonnet-4.6"],
  );
  assert.deepEqual(
    resolveScriptModels(" primary/model, fallback/model ,  "),
    ["primary/model", "fallback/model"],
  );
});

test("resolveScriptModel preserves single-model compatibility", () => {
  assert.equal(resolveScriptModel(undefined), "anthropic/claude-sonnet-4.6");
  assert.equal(resolveScriptModel(""), "anthropic/claude-sonnet-4.6");
  assert.equal(resolveScriptModel("   "), "anthropic/claude-sonnet-4.6");
  assert.equal(
    resolveScriptModel(" anthropic/claude-sonnet-4.6 "),
    "anthropic/claude-sonnet-4.6",
  );
  assert.equal(resolveScriptModel(" primary/model, fallback/model "), "primary/model");
});

test("buildDirectOpenAICompletionParams strips OpenRouter provider routing", () => {
  const params = buildScriptCompletionParams(
    "openai/gpt-4o-mini",
    "2026-05-16",
    [
      {
        canonicalKey: "test-story",
        category: "product-tools",
        headline: "A model ships a useful feature",
        whyItMatters: "Builders get a simpler path to production.",
        caveat: "Benchmarks are still early.",
        sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
      },
    ],
  );

  const directParams = buildDirectOpenAICompletionParams(params);

  assert.equal(directParams.model, "gpt-4o-mini");
  assert.equal("provider" in directParams, false);
  assert.deepEqual(directParams.response_format, params.response_format);
});

test("resolveScriptTimeoutMs uses a realistic default and accepts valid overrides", () => {
  assert.equal(resolveScriptTimeoutMs(undefined), 360_000);
  assert.equal(resolveScriptTimeoutMs(""), 360_000);
  assert.equal(resolveScriptTimeoutMs(" 240000 "), 240_000);
  assert.equal(resolveScriptTimeoutMs("59999"), 360_000);
  assert.equal(resolveScriptTimeoutMs("600001"), 600_001);
  assert.equal(resolveScriptTimeoutMs("900000"), 900_000);
  assert.equal(resolveScriptTimeoutMs("900001"), 360_000);
  assert.equal(resolveScriptTimeoutMs("not-a-number"), 360_000);
});

test("buildSystemPrompt describes a persistent host bounded by factual constraints", () => {
  const prompt = buildSystemPrompt();

  assert.match(prompt, /THE HOST/);
  assert.ok(prompt.includes(HOST_IDENTITY.refusals), "the host's refusals must appear verbatim");
  assert.match(prompt, /REGISTER EXEMPLARS/);
  assert.match(prompt, /match their register/i);
  assert.ok(VOICE_EXEMPLARS.length > 0, "at least one voice exemplar must be configured");
  assert.ok(
    prompt.includes(VOICE_EXEMPLARS[0] as string),
    "the first exemplar must appear in the prompt",
  );
  assert.match(prompt, /EMPHASIS BUDGET/);
  assert.match(prompt, /ONE deliberate rhetorical peak/i);
  assert.match(prompt, /one analogy per episode/i);
  assert.match(prompt, /two sentences in a row share a shape/);
  assert.match(prompt, /never invent facts/i);
  assert.match(prompt, /sourceUrls MUST be exactly the urls provided/);
  assert.match(prompt, /single host speaking solo/);
  assert.match(prompt, /solo show/);
  assert.match(prompt, /Do not include speaker labels/);
});

test("buildSystemPrompt renders how the host talks and keeps the accent out of the spelling", () => {
  const prompt = buildSystemPrompt();

  assert.match(prompt, /How they talk:/);
  assert.ok(prompt.includes(HOST_IDENTITY.speech), "the host's speech description must appear verbatim");
  assert.match(prompt, /Standard spelling throughout/);
  assert.match(prompt, /voice engine supplies the accent/);
  assert.match(prompt, /drop the phrase, not the voice/);
});

test("VOICE_EXEMPLARS model the Southern register without banned filler or phonetic dialect", () => {
  assert.ok(VOICE_EXEMPLARS.some((exemplar) => /\by'all\b/.test(exemplar)), "at least one exemplar should talk to the listener as y'all");
  for (const exemplar of VOICE_EXEMPLARS) {
    for (const phrase of BANNED_SCRIPT_PHRASES) {
      assert.ok(!exemplar.toLowerCase().includes(phrase), `exemplar contains banned phrase "${phrase}"`);
    }
    assert.doesNotMatch(exemplar, /\b(?:gonna|wanna|gotta|fixin'|ya'?ll)\b/i, "exemplars must use standard spelling");
    assert.doesNotMatch(exemplar, /\b(?:that|this|it)(?:'s| is) not (?:a|an|the|just|about)\b[^.!?]*[.!?]\s+(?:it|that|this)(?:'s| is)/i, "exemplars must not model the split-contrast mold");
  }
});

test("buildUserPrompt preserves source publisher, URL, and importance context", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      importance: 72,
      sources: [
        { publisher: "Example News", url: "https://example.com/model-feature" },
      ],
    },
  ];

  const prompt = buildUserPrompt("2026-05-11", clusters);

  assert.match(prompt, /Today is 2026-05-11/);
  assert.match(prompt, /STORY 1: "A model ships a useful feature"/);
  assert.match(prompt, /Category: Product & Tool Watch \(product-tools\)/);
  assert.match(prompt, /Importance: 72\/100/);
  assert.ok(prompt.includes(JSON.stringify({publisher: "Example News", url: "https://example.com/model-feature"})));
});

test("buildUserPrompt renders Specifics as a sub-list and reframes whyItMatters/caveat as an Editor's note", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      importance: 72,
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
      specifics: ["Revenue grew 40% year over year.", 'CEO said: "we shipped early."'],
    },
  ];

  const prompt = buildUserPrompt("2026-05-11", clusters);

  assert.match(prompt, /Specifics:/);
  assert.ok(prompt.includes("- " + JSON.stringify("Revenue grew 40% year over year.")));
  assert.ok(prompt.includes("- " + JSON.stringify('CEO said: "we shipped early."')));
  assert.ok(
    prompt.includes(
      'Editor\'s note (context only — never echo its wording): "Builders get a simpler path to production." "Benchmarks are still early."',
    ),
  );
  // The old "Why it matters:" / "Caveat:" labels must be gone entirely.
  assert.equal(prompt.includes("Why it matters:"), false);
  assert.equal(prompt.includes("Caveat:"), false);
});

test("buildUserPrompt omits the Specifics sub-list when a cluster has none", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
    },
  ];

  const prompt = buildUserPrompt("2026-05-11", clusters);
  assert.equal(prompt.includes("Specifics:"), false);
  assert.match(prompt, /Editor's note \(context only — never echo its wording\):/);
});

test("buildSystemPrompt instructs building sentences from Specifics, not the Editor's note", () => {
  const prompt = buildSystemPrompt();
  assert.match(prompt, /Build your sentences from each story's Specifics/);
  assert.match(prompt, /never repeat or lightly rephrase the Editor's note's wording/);
});

test("buildSystemPrompt enforces hook, labels, concise transitions, and explainers", () => {
  const prompt = buildSystemPrompt();

  assert.match(prompt, /Begin with an engaging hook/);
  assert.match(prompt, /exactly one segment per provided story cluster/);
  assert.match(prompt, /Let the news set the length/);
  assert.match(prompt, /Scale depth to each story's importance/);
  assert.match(prompt, /under about ten minutes/);
  assert.match(prompt, /never ship a stub/);
  assert.match(prompt, /three-sentence skim is a failed segment/);
  assert.match(prompt, /potential impact both good and bad/);
  assert.match(prompt, /first segment title MUST begin "Top Story:/);
  assert.match(prompt, /Product & Tool Watch: \{headline\}/);
  assert.match(prompt, /assigned shape/);
  assert.match(prompt, /smooth, short, specific transition/);
  assert.match(prompt, /under about 12 words/);
  assert.match(prompt, /define specialized terms in 8-14 plain words/);
  assert.match(prompt, /never announcer-y or fake-enthusiastic/);
});

test("buildSystemPrompt bans worn-out podcast filler and demands fresh sign-offs", () => {
  const prompt = buildSystemPrompt();

  assert.match(prompt, /BANNED PHRASES/);
  for (const phrase of BANNED_SCRIPT_PHRASES) {
    assert.ok(prompt.includes(`"${phrase}"`), `prompt must ban "${phrase}"`);
  }
  assert.match(prompt, /sign-off must be one short line in the host's voice/);
  assert.match(prompt, /Never build it as "Keep your X and your Y"/);
  assert.match(prompt, /Never a stock farewell/);
});

test("buildSystemPrompt discourages split contrast reversals", () => {
  const prompt = buildSystemPrompt();

  assert.match(prompt, /Avoid split contrast reversals/);
  assert.match(prompt, /That's not X\. It's Y\./);
  assert.match(prompt, /This isn't X\. It's Y\./);
  assert.match(prompt, /one precise sentence or choose a different rhetorical turn/);
});

test("buildSystemPrompt demands concrete specifics", () => {
  const prompt = buildSystemPrompt();

  assert.match(prompt, /at least one specific number, named person or organization, or short direct quote/);
  assert.match(prompt, /Specifics beat adjectives/);
});

test("buildSystemPrompt gates inline delivery tags on the TTS model capability", () => {
  const plainPrompt = buildSystemPrompt();
  assert.equal(plainPrompt.includes("Inline delivery tags"), false);
  assert.match(plainPrompt, /audio cues, or bracketed pauses/);

  const taggedPrompt = buildSystemPrompt({ allowAudioTags: true });
  assert.match(taggedPrompt, /Inline delivery tags:/);
  for (const tag of ALLOWED_INLINE_AUDIO_TAGS) {
    assert.ok(taggedPrompt.includes(tag), `tagged prompt must allow ${tag}`);
  }
  assert.match(taggedPrompt, /at most one tag per story segment/i);
  assert.match(taggedPrompt, /ONLY bracketed text allowed is the approved inline delivery tags/);
});

test("SCRIPT_RESPONSE_SCHEMA requires string narration chunks", () => {
  const schema = SCRIPT_RESPONSE_SCHEMA;
  assert.equal(schema.properties.intro.type, "array");
  assert.equal(schema.properties.intro.items.type, "string");
  assert.equal(schema.properties.outro.type, "array");
  assert.equal(schema.properties.segments.items.properties.chunks.type, "array");
  assert.equal(schema.properties.segments.items.properties.chunks.items.type, "string");
  assertNoArrayMinItemsAboveOne(schema);
  assert.equal("minLength" in schema.properties.segments.items.properties.title, false);
  assert.equal("pattern" in schema.properties.segments.items.properties.title, false);
  assert.equal(
    "minLength" in schema.properties.segments.items.properties.chunks.items,
    false,
  );
  assert.equal(
    "pattern" in schema.properties.segments.items.properties.chunks.items,
    false,
  );
});

test("SCRIPT_RESPONSE_SCHEMA requires a nullable stance field with no length constraints", () => {
  const stanceSchema = SCRIPT_RESPONSE_SCHEMA.properties.segments.items.properties.stance;
  assert.deepEqual(stanceSchema.type, ["string", "null"]);
  assert.ok(
    SCRIPT_RESPONSE_SCHEMA.properties.segments.items.required.includes("stance"),
    "stance must be required (strict-mode: optionality is expressed via nullable type, not omission)",
  );
  assert.equal("minLength" in stanceSchema, false);
  assert.equal("pattern" in stanceSchema, false);
});

test("SCRIPT_RESPONSE_SCHEMA requires a nullable delivery field with no length constraints", () => {
  const deliverySchema = SCRIPT_RESPONSE_SCHEMA.properties.segments.items.properties.delivery;
  // Anthropic rejects an enum on a type union, so null is its own anyOf branch.
  assert.equal("type" in deliverySchema, false);
  assert.equal("enum" in deliverySchema, false);
  assert.deepEqual(deliverySchema.anyOf, [
    { type: "string", enum: [...SEGMENT_DELIVERY_HINTS] },
    { type: "null" },
  ]);
  assert.ok(
    SCRIPT_RESPONSE_SCHEMA.properties.segments.items.required.includes("delivery"),
    "delivery must be required (strict-mode: optionality is expressed via nullable type, not omission)",
  );
  assert.equal("minLength" in deliverySchema, false);
  assert.equal("pattern" in deliverySchema, false);
});

test("normalizeScriptResponse strips null/blank stance and delivery independently and trims real values", () => {
  const response: ScriptResponse = {
    intro: ["Setup."],
    segments: [
      { title: "Top Story: A", chunks: ["A."], sourceUrls: [], stance: null, delivery: null },
      { title: "Top Story: B", chunks: ["B."], sourceUrls: [], stance: "   ", delivery: "   " },
      {
        title: "Top Story: C",
        chunks: ["C."],
        sourceUrls: [],
        stance: "  I called this correctly.  ",
        delivery: "  flat — let the number speak  ",
      },
      { title: "Top Story: D", chunks: ["D."], sourceUrls: [], stance: null, delivery: "quickening" },
    ],
    outro: ["Close."],
  };

  normalizeScriptResponse(response);

  assert.equal("stance" in (response.segments[0] as object), false);
  assert.equal("delivery" in (response.segments[0] as object), false);
  assert.equal("stance" in (response.segments[1] as object), false);
  assert.equal("delivery" in (response.segments[1] as object), false);
  assert.equal(response.segments[2]?.stance, "I called this correctly.");
  assert.equal(response.segments[2]?.delivery, "flat — let the number speak");
  // A field normalizing to absent must not affect the other on the same segment.
  assert.equal("stance" in (response.segments[3] as object), false);
  assert.equal(response.segments[3]?.delivery, "quickening");
});

test("validateScriptResponse tolerates absent, null, or string stance but rejects other types", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
    },
  ];
  const base = withBroadcastDepth({
    intro: ["Here is the setup."],
    segments: [{ title: "Top Story: A model ships a useful feature", chunks: ["A."], sourceUrls: ["https://example.com/model-feature"] }],
    outro: ["That is the close."],
  });

  // Absent stance: fine.
  validateScriptResponse(base, clusters);

  // Explicit string stance: fine.
  validateScriptResponse(
    {
      ...base,
      segments: [
        {
          ...base.segments[0]!,
          stance: "This will ship on time.",
        },
      ],
    },
    clusters,
  );

  // A non-string, non-null stance (malformed API output) must be rejected.
  assert.throws(
    () =>
      validateScriptResponse(
        {
          ...base,
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: ["A."],
              sourceUrls: ["https://example.com/model-feature"],
              stance: 42,
            },
          ],
        } as unknown as ScriptResponse,
        clusters,
      ),
    /stance must be a string/,
  );
});

test("validateScriptResponse tolerates absent, null, or string delivery but rejects other types", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
    },
  ];
  const base = withBroadcastDepth({
    intro: ["Here is the setup."],
    segments: [{ title: "Top Story: A model ships a useful feature", chunks: ["A."], sourceUrls: ["https://example.com/model-feature"] }],
    outro: ["That is the close."],
  });

  // Explicit string delivery: fine.
  validateScriptResponse(
    {
      ...base,
      segments: [
        {
          ...base.segments[0]!,
          delivery: "flat — let the number speak",
        },
      ],
    },
    clusters,
  );

  // A non-string, non-null delivery (malformed API output) must be rejected.
  assert.throws(
    () =>
      validateScriptResponse(
        {
          ...base,
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: ["A."],
              sourceUrls: ["https://example.com/model-feature"],
              delivery: ["not", "a", "string"],
            },
          ],
        } as unknown as ScriptResponse,
        clusters,
      ),
    /delivery must be a string/,
  );
});

test("buildSystemPrompt describes the optional per-segment delivery hint", () => {
  const prompt = buildSystemPrompt();
  assert.match(prompt, /"delivery" field/);
  assert.match(prompt, /one of measured, warm, dry, serious, curious, brisk, flat/);
});

test("buildUserPrompt tells the model not to pad fewer-than-three clusters", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "research-story",
      category: "research",
      headline: "A benchmark exposes model planning gaps",
      whyItMatters: "Researchers get a clearer evaluation target.",
      caveat: "The benchmark may not match production tasks.",
      sources: [{ publisher: "Example Lab", url: "https://example.com/benchmark" }],
    },
    {
      canonicalKey: "policy-story",
      category: "policy-regulation",
      headline: "A regulator clarifies model audit rules",
      whyItMatters: "Builders get a better compliance map.",
      caveat: "The rules may still change after consultation.",
      sources: [{ publisher: "Example Policy", url: "https://example.com/rules" }],
    },
  ];

  const prompt = buildUserPrompt("2026-05-11", clusters);

  assert.match(prompt, /following 2 story clusters/);
  assert.match(prompt, /Return exactly 2 segment objects; never invent or pad/);
});

test("validateScriptResponse preserves segment count and source URLs", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [
        { publisher: "Example News", url: "https://example.com/model-feature" },
        { publisher: "Example Blog", url: "https://example.com/model-feature-details" },
      ],
    },
  ];

  validateScriptResponse(
    withBroadcastDepth({
      intro: ["Here is the setup.", "And here is why it matters."],
      segments: [
        {
          title: "Top Story: A model ships a useful feature",
          chunks: ["A concise segment.", "The practical takeaway is simple."],
          sourceUrls: [
            " https://example.com/model-feature-details ",
            "https://example.com/model-feature",
          ],
        },
      ],
      outro: ["That is the pattern.", "And that is the useful lens."],
    }),
    clusters,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [],
          outro: ["That is the pattern.", "That is the lens."],
        },
        clusters,
      ),
    /expected 1/,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: ["A concise segment.", "The practical takeaway is simple."],
              sourceUrls: ["https://example.com/changed"],
            },
          ],
          outro: ["That is the pattern.", "That is the lens."],
        },
        clusters,
      ),
    /sourceUrls do not match.*missing=.*model-feature.*extra=.*changed/,
  );

  const omittedSourceResponse = withBroadcastDepth({
    intro: ["Here is the setup.", "And here is why it matters."],
    segments: [
      {
        title: "Top Story: A model ships a useful feature",
        chunks: ["A concise segment.", "The practical takeaway is simple."],
        sourceUrls: ["https://example.com/model-feature"],
      },
    ],
    outro: ["That is the pattern.", "And that is the useful lens."],
  });

  assert.equal(reconcileScriptSourceUrls(omittedSourceResponse, clusters), 1);
  assert.deepEqual(omittedSourceResponse.segments[0]?.sourceUrls, [
    "https://example.com/model-feature",
    "https://example.com/model-feature-details",
  ]);
  validateScriptResponse(omittedSourceResponse, clusters);

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          outro: ["That is the pattern.", "That is the lens."],
        } as unknown as Parameters<typeof validateScriptResponse>[0],
        clusters,
      ),
    /segments must be an array/,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: ["A concise segment.", "The practical takeaway is simple."],
            },
          ],
          outro: ["That is the pattern.", "That is the lens."],
        } as unknown as Parameters<typeof validateScriptResponse>[0],
        clusters,
      ),
    /sourceUrls must be an array/,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [
            {
              title: " ",
              chunks: ["A concise segment.", "The practical takeaway is simple."],
              sourceUrls: ["https://example.com/model-feature"],
            },
          ],
          outro: ["That is the pattern.", "That is the lens."],
        },
        clusters,
      ),
    /title must be a non-empty string/,
  );
});

test("validateScriptResponse rejects split contrast phrasing variants across read-aloud chunks", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
    },
  ];

  const validSegment = {
    title: "Top Story: A model ships a useful feature",
    chunks: ["A concise segment.", "The practical takeaway is simple."],
    sourceUrls: ["https://example.com/model-feature"],
  };

  const cases: ScriptResponse[] = [
    {
      intro: ["Here is the setup.", "Here is why it matters."],
      segments: [
        {
          ...validSegment,
          chunks: ["That's not just a benchmark.", "It's a procurement signal."],
        },
      ],
      outro: ["The pattern is practical.", "Keep the signal clean."],
    },
    {
      intro: ["This isn't a routine model release.", "That is a pricing signal."],
      segments: [validSegment],
      outro: ["The pattern is practical.", "Keep the signal clean."],
    },
    {
      intro: ["Here is the setup.", "Here is why it matters."],
      segments: [validSegment],
      outro: ["It is not only a research story.", "This is an infrastructure bet."],
    },
  ];

  for (const response of cases) {
    assert.throws(
      () => validateScriptResponse(response, clusters),
      /discouraged split contrast phrasing/,
    );
  }
});

test("validateScriptResponse allows tentative sourcing calibration", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
    },
  ];

  const cases: string[][] = [
    ["This isn't confirmed yet.", "It is still worth watching."],
    ["This isn't verified yet.", "It is an unconfirmed report worth watching."],
    ["That isn't official yet.", "This is a rumor builders should treat carefully."],
  ];

  for (const chunks of cases) {
    validateScriptResponse(
      withBroadcastDepth({
        intro: ["Here is the setup.", "Here is why it matters."],
        segments: [
          {
            title: "Top Story: A model ships a useful feature",
            chunks,
            sourceUrls: ["https://example.com/model-feature"],
          },
        ],
        outro: ["The pattern is practical.", "Keep the signal clean."],
      }),
      clusters,
    );
  }
});

test("validateScriptResponse rejects malformed narration chunks", () => {
  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
    },
  ];

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: [],
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: ["A concise segment.", "The practical takeaway is simple."],
              sourceUrls: ["https://example.com/model-feature"],
            },
          ],
          outro: ["That is the pattern.", "That is the lens."],
        },
        clusters,
      ),
    /intro chunks must include at least 1 chunk/,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: [{ speaker: "anchor", text: "A concise segment." }],
              sourceUrls: ["https://example.com/model-feature"],
            },
          ],
          outro: ["That is the pattern.", "That is the lens."],
        } as unknown as Parameters<typeof validateScriptResponse>[0],
        clusters,
      ),
    /chunk 1 must be a non-empty string/,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: [],
              sourceUrls: ["https://example.com/model-feature"],
            },
          ],
          outro: ["That is the pattern.", "That is the lens."],
        },
        clusters,
      ),
    /segment 1 chunks must include at least 1 chunk/,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: ["A concise segment.", "The practical takeaway is simple."],
              sourceUrls: ["https://example.com/model-feature"],
            },
          ],
          outro: [],
        },
        clusters,
      ),
    /outro chunks must include at least 1 chunk/,
  );

  assert.throws(
    () =>
      validateScriptResponse(
        {
          intro: ["Here is the setup.", "Here is the so what."],
          segments: [
            {
              title: "Top Story: A model ships a useful feature",
              chunks: ["A concise segment.", " "],
              sourceUrls: ["https://example.com/model-feature"],
            },
          ],
          outro: ["That is the pattern.", "That is the lens."],
        },
        clusters,
      ),
    /chunk 2 must be a non-empty string/,
  );
});

test("writeScript falls back to the next configured model after empty choices", async (t) => {
  const originalModel = process.env.OPENROUTER_SCRIPT_MODEL;
  const originalTimeout = process.env.OPENROUTER_SCRIPT_TIMEOUT_MS;
  const originalApiKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_SCRIPT_MODEL = "primary/model, fallback/model";
  process.env.OPENROUTER_SCRIPT_TIMEOUT_MS = "60000";
  delete process.env.OPENROUTER_API_KEY;
  t.after(() => {
    restoreEnv("OPENROUTER_SCRIPT_MODEL", originalModel);
    restoreEnv("OPENROUTER_SCRIPT_TIMEOUT_MS", originalTimeout);
    restoreEnv("OPENROUTER_API_KEY", originalApiKey);
  });

  const clusters: StoryCluster[] = [
    {
      canonicalKey: "test-story",
      category: "product-tools",
      headline: "A model ships a useful feature",
      whyItMatters: "Builders get a simpler path to production.",
      caveat: "Benchmarks are still early.",
      sources: [{ publisher: "Example News", url: "https://example.com/model-feature" }],
    },
  ];
  const requests: ScriptCompletionParams[] = [];
  const completionClient: ScriptCompletionClient = {
    async create(params) {
      requests.push(params);
      if (params.model === "primary/model") {
        return {
          id: "primary-empty",
          object: "chat.completion",
          model: params.model,
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
        };
      }
      return {
        id: "fallback-ok",
        object: "chat.completion",
        model: params.model,
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify(withBroadcastDepth({
                intro: ["Here is the setup.", "Here is why it matters."],
                segments: [
                  {
                    title: "Top Story: A model ships a useful feature",
                    chunks: ["A concise segment.", "The practical takeaway is simple."],
                    sourceUrls: ["https://example.com/model-feature"],
                  },
                ],
                outro: ["That is the pattern.", "That is the useful lens."],
              })),
            },
          },
        ],
      };
    },
  };

  const episode = await writeScript("2026-05-16", clusters, {
    completionClient,
    retryBaseMs: 0,
  });

  assert.equal(episode.segments.length, 1);
  assert.deepEqual(
    requests.map((request) => request.model),
    ["primary/model", "primary/model", "primary/model", "fallback/model"],
  );
  for (const request of requests) {
    assert.equal(request.max_tokens, 8000);
    assert.equal(request.stream, false);
    assert.deepEqual(request.provider, { require_parameters: true });
  }
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function assertNoArrayMinItemsAboveOne(schema: unknown, path = "schema"): void {
  if (!schema || typeof schema !== "object") return;

  const node = schema as Record<string, unknown>;
  if (node.type === "array" && typeof node.minItems === "number") {
    assert.ok(
      node.minItems <= 1,
      `${path}.minItems must be 0, 1, or omitted for Bedrock structured output compatibility`,
    );
  }

  for (const [key, value] of Object.entries(node)) {
    assertNoArrayMinItemsAboveOne(value, `${path}.${key}`);
  }
}
