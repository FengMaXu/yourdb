import type { SessionSnapshotMessage } from '../api/client';

/** Default maximum number of session transcripts kept in browser memory. */
export const DEFAULT_TRANSCRIPT_CACHE_LIMIT = 10;

export type TranscriptCache = ReadonlyMap<string, SessionSnapshotMessage[]>;

function evictTranscriptCache(
    cache: Map<string, SessionSnapshotMessage[]>,
    activeSessionId: string | undefined,
    limit: number,
): Map<string, SessionSnapshotMessage[]> {
    const maxEntries = Math.max(1, Math.floor(limit));
    if (cache.size <= maxEntries) return cache;
    for (const key of cache.keys()) {
        if (cache.size <= maxEntries) break;
        if (key === activeSessionId) continue;
        cache.delete(key);
    }
    return cache;
}

/**
 * Inserts or updates a session transcript as most-recently-used and evicts
 * the least-recently-used inactive transcripts when the cache exceeds `limit`.
 */
export function setCachedTranscript(
    cache: TranscriptCache,
    sessionId: string,
    messages: SessionSnapshotMessage[],
    activeSessionId?: string,
    limit = DEFAULT_TRANSCRIPT_CACHE_LIMIT,
): Map<string, SessionSnapshotMessage[]> {
    const next = new Map(cache);
    next.delete(sessionId);
    next.set(sessionId, messages);
    return evictTranscriptCache(next, activeSessionId, limit);
}

/** Marks an existing cached transcript as most-recently-used without changing its messages. */
export function touchCachedTranscript(
    cache: TranscriptCache,
    sessionId: string,
    activeSessionId?: string,
    limit = DEFAULT_TRANSCRIPT_CACHE_LIMIT,
): Map<string, SessionSnapshotMessage[]> {
    const existing = cache.get(sessionId);
    if (existing === undefined) return cache instanceof Map ? cache : new Map(cache);
    const next = new Map(cache);
    next.delete(sessionId);
    next.set(sessionId, existing);
    return evictTranscriptCache(next, activeSessionId, limit);
}

/** Removes one or more session transcripts from the cache, returning the original map if unchanged. */
export function deleteCachedTranscripts(
    cache: TranscriptCache,
    sessionIds: Iterable<string>,
): Map<string, SessionSnapshotMessage[]> {
    let changed = false;
    for (const id of sessionIds) {
        if (cache.has(id)) {
            changed = true;
            break;
        }
    }
    if (!changed) return cache instanceof Map ? cache : new Map(cache);
    const next = new Map(cache);
    for (const id of sessionIds) {
        next.delete(id);
    }
    return next;
}
