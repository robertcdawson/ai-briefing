import type { Article } from "./types.js";

export const MAX_FEED_BYTES = 2 * 1024 * 1024;
export const MAX_ARTICLES_PER_FEED = 40;
export const MAX_ARTICLES = 200;
export const MAX_STORIES = 6;
export const MAX_CHUNKS_PER_PART = 24;
export const MAX_CHUNK_CHARS = 4000;
export const MAX_EPISODE_CHARS = 18000;
export const MAX_EPISODE_WORDS = 2400;
export const MAX_TTS_REQUESTS = 24;

// Broadcast-depth floor. Ceiling (~10 min / 2400 words) already lives above;
// without a floor, a last-resort script fallback can ship a multi-story
// skeleton that still looks complete in show notes / chapters. Tuned just
// under the shortest acceptable published day (~830 words / 6 stories) and
// well above the 2026-12-09 gpt-4o-mini stub (~370 spoken words).
export const MIN_INTRO_WORDS = 30;
export const MIN_OUTRO_WORDS = 12;
export const MIN_SEGMENT_WORDS = 90;
export const MIN_EPISODE_BASE_WORDS = 70;
export const MIN_WORDS_PER_STORY = 120;

/** Episode-wide floor that scales with how many stories curation selected. */
export function minEpisodeWords(segmentCount: number): number {
  return MIN_EPISODE_BASE_WORDS + MIN_WORDS_PER_STORY * Math.max(0, segmentCount);
}

/** Bound decoded bytes before RSS parsing, even without a Content-Length header. */
export async function readFeedText(response: Response, limit = MAX_FEED_BYTES): Promise<string> {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("RSS response exceeds byte limit");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error("RSS response exceeds byte limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function boundedArticles(articles: readonly Article[]): Article[] {
  return articles.filter(a =>
    typeof a.title === "string" && a.title.length <= 300 &&
    typeof a.source === "string" && a.source.length <= 100 &&
    typeof a.url === "string" && a.url.length <= 2048 &&
    typeof a.excerpt === "string" && a.excerpt.length <= 900,
  ).slice(0, MAX_ARTICLES);
}

/** Applied to live model output AND cache results at the final speech boundary. */
export function assertNarrationBudget(episode: { intro: string[]; outro: string[]; segments: { chunks: string[] }[] }): void {
  if (!Array.isArray(episode.segments) || episode.segments.length > MAX_STORIES) {
    throw new Error("script exceeds segment budget");
  }
  let chars = 0;
  let words = 0;
  const parts: { label: string; minWords: number; chunks: string[] }[] = [
    { label: "intro", minWords: MIN_INTRO_WORDS, chunks: episode.intro },
    ...episode.segments.map((segment, index) => ({
      label: `segment ${index + 1}`,
      minWords: MIN_SEGMENT_WORDS,
      chunks: segment.chunks,
    })),
    { label: "outro", minWords: MIN_OUTRO_WORDS, chunks: episode.outro },
  ];
  for (const { label, minWords, chunks } of parts) {
    if (!Array.isArray(chunks) || chunks.length === 0) throw new Error("no narration chunks provided");
    if (chunks.length > MAX_CHUNKS_PER_PART) throw new Error("script exceeds chunk count budget");
    let partWords = 0;
    for (const chunk of chunks) {
      if (typeof chunk !== "string" || !chunk.trim()) throw new Error("narration chunk must be a non-empty string");
      if (chunk.length > MAX_CHUNK_CHARS) throw new Error("script exceeds chunk character budget");
      chars += chunk.length;
      const chunkWords = chunk.trim().split(/\s+/).length;
      words += chunkWords;
      partWords += chunkWords;
    }
    if (partWords < minWords) {
      throw new Error(
        `script ${label} is below the minimum depth (${partWords} < ${minWords} words)`,
      );
    }
  }
  if (chars > MAX_EPISODE_CHARS || words > MAX_EPISODE_WORDS) throw new Error("script exceeds episode budget");
  const episodeFloor = minEpisodeWords(episode.segments.length);
  if (words < episodeFloor) {
    throw new Error(
      `script is below the minimum episode depth (${words} < ${episodeFloor} words for ${episode.segments.length} stories)`,
    );
  }
}
