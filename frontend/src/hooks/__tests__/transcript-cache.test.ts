import { describe, expect, it } from 'vitest';
import type { SessionSnapshotMessage } from '../../api/client';
import {
    DEFAULT_TRANSCRIPT_CACHE_LIMIT,
    deleteCachedTranscripts,
    setCachedTranscript,
    touchCachedTranscript,
} from '../transcript-cache';

const msg = (id: string): SessionSnapshotMessage[] => [{ id, role: 'user', content: id }];

describe('transcript-cache LRU', () => {
    it('defaults to 10 cached sessions', () => {
        expect(DEFAULT_TRANSCRIPT_CACHE_LIMIT).toBe(10);
    });

    it('evicts the least recently used inactive session when exceeding the limit', () => {
        let cache = new Map<string, SessionSnapshotMessage[]>();
        cache = setCachedTranscript(cache, 's1', msg('m1'), 's1', 3);
        cache = setCachedTranscript(cache, 's2', msg('m2'), 's2', 3);
        cache = setCachedTranscript(cache, 's3', msg('m3'), 's3', 3);
        expect([...cache.keys()]).toEqual(['s1', 's2', 's3']);

        // Visiting s4 evicts s1 (oldest inactive).
        cache = setCachedTranscript(cache, 's4', msg('m4'), 's4', 3);
        expect([...cache.keys()]).toEqual(['s2', 's3', 's4']);
    });

    it('promotes touched sessions to most-recently-used so they are not evicted first', () => {
        let cache = new Map<string, SessionSnapshotMessage[]>();
        cache = setCachedTranscript(cache, 's1', msg('m1'), 's1', 3);
        cache = setCachedTranscript(cache, 's2', msg('m2'), 's2', 3);
        cache = setCachedTranscript(cache, 's3', msg('m3'), 's3', 3);

        // Touch s1 -> order becomes s2, s3, s1.
        cache = touchCachedTranscript(cache, 's1', 's1', 3);
        expect([...cache.keys()]).toEqual(['s2', 's3', 's1']);

        // Adding s4 evicts s2, keeping s1.
        cache = setCachedTranscript(cache, 's4', msg('m4'), 's4', 3);
        expect([...cache.keys()]).toEqual(['s3', 's1', 's4']);
    });

    it('never evicts the currently active session even when it is the oldest entry', () => {
        let cache = new Map<string, SessionSnapshotMessage[]>();
        cache = setCachedTranscript(cache, 'active', msg('active'), 'active', 2);
        cache = setCachedTranscript(cache, 'bg-1', msg('bg-1'), 'active', 2);
        // Inserting bg-2 while 'active' is still the active session must evict bg-1, not 'active'.
        cache = setCachedTranscript(cache, 'bg-2', msg('bg-2'), 'active', 2);
        expect([...cache.keys()]).toEqual(['active', 'bg-2']);
        expect(cache.get('active')).toEqual(msg('active'));
    });

    it('deletes specified sessions and returns the same map reference when nothing matched', () => {
        let cache = new Map<string, SessionSnapshotMessage[]>();
        cache = setCachedTranscript(cache, 's1', msg('m1'), 's1', 3);
        const unchanged = deleteCachedTranscripts(cache, ['missing']);
        expect(unchanged).toBe(cache);

        const removed = deleteCachedTranscripts(cache, ['s1']);
        expect(removed.has('s1')).toBe(false);
    });
});
