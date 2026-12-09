import {
  MIN_INTRO_WORDS,
  MIN_OUTRO_WORDS,
  MIN_SEGMENT_WORDS,
  minEpisodeWords,
} from "../../src/inputLimits.js";
import type { ScriptResponse } from "../../src/script.js";

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Append filler words so a part clears the broadcast-depth floor. */
export function depthSafeChunks(chunks: string[], minWords: number): string[] {
  const count = wordCount(chunks.join(" "));
  if (count >= minWords) return chunks;
  return [...chunks, Array.from({ length: minWords - count }, () => "detail").join(" ")];
}

/**
 * Lift a script-shaped object above intro/segment/outro and episode floors
 * without changing the caller's meaningful prose (filler is appended).
 */
export function withBroadcastDepth<T extends ScriptResponse>(response: T): T {
  const intro = depthSafeChunks(response.intro, MIN_INTRO_WORDS);
  const segments = response.segments.map((segment) => ({
    ...segment,
    chunks: depthSafeChunks(segment.chunks, MIN_SEGMENT_WORDS),
  }));
  let outro = depthSafeChunks(response.outro, MIN_OUTRO_WORDS);

  const totalWords = () =>
    wordCount([...intro, ...segments.flatMap((s) => s.chunks), ...outro].join(" "));

  const floor = minEpisodeWords(segments.length);
  const shortfall = floor - totalWords();
  if (shortfall > 0) {
    outro = depthSafeChunks(outro, wordCount(outro.join(" ")) + shortfall);
  }

  return { ...response, intro, segments, outro } as T;
}
