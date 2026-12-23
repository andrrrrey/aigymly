'use client';

import { create } from 'zustand';
import type { Workout } from '@/types';
import { apiFetch } from '@/lib/apiFetch';
import { localCache } from '@/lib/localCache';

// Queue of workout changes not yet confirmed by the server. There is at most one
// entry per workout: later edits are merged into it, so requests for a workout
// can never overtake each other. Entries are written to the phone straight away
// and survive a restart. They are kept per user, even across sign-out.

export interface OutboxEntry {
  id: string;
  op: 'upsert' | 'patch' | 'delete';
  data?: Partial<Workout>;
  rev: number;
}

type SyncState = 'idle' | 'saving' | 'offline';
export const useSync = create<{ state: SyncState; pending: number; error: string | null }>(() => ({
  state: 'idle',
  pending: 0,
  error: null,
}));

const DEBOUNCE_MS = 600;
const RETRY_MS = [5000, 15000, 30000, 60000];
const ACK_TTL_MS = 5 * 60 * 1000;
const KEEPALIVE_LIMIT = 30_000; // characters; browsers cap keepalive bodies at 64 KB

const queue = new Map<string, OutboxEntry>();
// Confirmed entries, remembered briefly: a list requested before the server
// confirmed a change may arrive after it and must not roll that change back.
let acked: { entry: OutboxEntry; seq: number; at: number }[] = [];
let ackSeq = 0;
let rev = Date.now(); // unique across launches: stored entries carry it too
let owner: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let flushing: Promise<void> | null = null;

let onAuthProblem: () => void = () => {};
let onRejected: () => void = () => {};

export function mergeEntries(prev: OutboxEntry | undefined, next: OutboxEntry): OutboxEntry {
  if (!prev || next.op !== 'patch') return next;
  if (prev.op === 'delete') return { ...prev, rev: next.rev };
  return { ...next, op: prev.op, data: { ...prev.data, ...next.data } };
}

export function applyEntries(list: Workout[], entries: OutboxEntry[]): Workout[] {
  if (!entries.length) return list;
  const byId = new Map(list.map((w) => [w.id, w]));
  for (const { id, op, data } of entries) {
    const existing = byId.get(id);
    if (op === 'delete') byId.delete(id);
    else if (op === 'upsert') byId.set(id, data as Workout);
    else if (existing) byId.set(id, { ...existing, ...data });
  }
  return Array.from(byId.values());
}

const storageKey = (userId: string, id: string) => `outbox:${userId}:${id}`;

function publish(state?: SyncState) {
  useSync.setState((s) => ({
    pending: queue.size,
    state: queue.size === 0 ? 'idle' : state ?? s.state,
  }));
}

function schedule(ms: number) {
  clearTimeout(timer);
  timer = setTimeout(() => void outbox.flush(), ms);
}

function send(entry: OutboxEntry, userId: string): Promise<Response> {
  const headers = { 'Content-Type': 'application/json', 'X-Expected-User': userId };
  const url = `/api/workouts/${encodeURIComponent(entry.id)}`;
  if (entry.op === 'delete') return apiFetch(url, { method: 'DELETE', headers, keepalive: true });
  const body = JSON.stringify(entry.data);
  return apiFetch(entry.op === 'upsert' ? '/api/workouts' : url, {
    method: entry.op === 'upsert' ? 'POST' : 'PATCH',
    headers,
    body,
    keepalive: body.length < KEEPALIVE_LIMIT,
    timeoutMs: 15000,
  });
}

async function drain(userId: string): Promise<void> {
  let failed = false;
  let networkDown = false;

  for (const entry of Array.from(queue.values())) {
    if (owner !== userId) return;
    // Edited or removed since the snapshot: use the current version.
    const current = queue.get(entry.id);
    if (!current) continue;

    let res: Response;
    try {
      res = await send(current, userId);
    } catch {
      failed = networkDown = true;
      break;
    }
    if (owner !== userId) return;

    if (res.status === 401 || res.status === 409) {
      // Signed out, or the cookie now belongs to someone else. Keep the queue.
      publish('offline');
      onAuthProblem();
      return;
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      failed = true;
      continue;
    }

    const gone = res.status === 404 && current.op !== 'upsert';
    if (res.ok) {
      const now = Date.now();
      acked = acked.filter((a) => now - a.at < ACK_TTL_MS);
      acked.push({ entry: current, seq: ++ackSeq, at: now });
    }
    if (queue.get(current.id)?.rev === current.rev) {
      queue.delete(current.id);
      void localCache.del(storageKey(userId, current.id));
    }
    if (!res.ok && !(gone && current.op === 'delete')) {
      useSync.setState({
        error: gone
          ? 'Тренировка уже удалена на другом устройстве'
          : 'Не удалось сохранить изменение тренировки',
      });
      onRejected();
    }
    publish();
  }

  if (failed) {
    publish(networkDown ? 'offline' : 'saving');
    schedule(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
  } else {
    failures = 0;
    publish();
    if (queue.size) schedule(DEBOUNCE_MS); // edited while being sent
  }
}

export const outbox = {
  configure(handlers: { onAuthProblem: () => void; onRejected: () => void }) {
    onAuthProblem = handlers.onAuthProblem;
    onRejected = handlers.onRejected;
  },

  /** Attaches the queue to a user and restores what is stored on the phone. */
  async bind(userId: string): Promise<void> {
    if (owner && owner !== userId) this.unbind();
    owner = userId;
    const stored = await localCache.values<OutboxEntry>(`outbox:${userId}:`);
    if (owner !== userId) return;
    // Changes made before the user was known, or while reading, go on top.
    stored.forEach((old) => {
      const newer = queue.get(old.id);
      queue.set(old.id, newer ? mergeEntries(old, newer) : old);
    });
    queue.forEach((e) => void localCache.set(storageKey(userId, e.id), e));
    publish('saving');
    if (queue.size) schedule(0);
  },

  /** Forgets the in-memory queue; unsent entries stay stored for their owner. */
  unbind() {
    clearTimeout(timer);
    owner = null;
    queue.clear();
    acked = [];
    failures = 0;
    useSync.setState({ state: 'idle', pending: 0, error: null });
  },

  push(change: Omit<OutboxEntry, 'rev'>) {
    const entry = mergeEntries(queue.get(change.id), { ...change, rev: ++rev });
    queue.set(change.id, entry);
    if (owner) {
      void localCache.set(storageKey(owner, change.id), entry);
      schedule(DEBOUNCE_MS);
    }
    publish('saving');
  },

  flush(): Promise<void> {
    if (flushing) return flushing;
    if (!owner || !queue.size) return Promise.resolve();
    clearTimeout(timer);
    flushing = drain(owner).finally(() => {
      flushing = null;
      // The user changed while a request was in flight.
      if (owner && queue.size && !failures) schedule(DEBOUNCE_MS);
    });
    return flushing;
  },

  /** Take before requesting a list, then pass to apply(). */
  mark: () => ackSeq,

  /** Puts local changes on top of a server (or cached) list. */
  apply(list: Workout[], since: number): Workout[] {
    const confirmed = acked.filter((a) => a.seq > since).map((a) => a.entry);
    return applyEntries(list, [...confirmed, ...Array.from(queue.values())]);
  },
};
