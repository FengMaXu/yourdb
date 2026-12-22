import {
  clone,
  type AnswerRevisionRecord,
  type BusinessContext,
  type CandidateId,
  type QueryAttemptRecord,
  type Evidence,
  type EvidenceId,
  type PublicationId,
  type PublicationReceipt,
  type QueryTaskRecord,
  type ResultCandidateRecord,
  type RevisionId,
  type TaskId,
} from "./model.js";
import { AnsweringError } from "./errors.js";
import { assertContext } from "./support.js";

export interface AnsweringTransaction {
  getTask(taskId: TaskId): QueryTaskRecord | undefined;
  findTaskByRequest(sessionId: string, requestId: string): QueryTaskRecord | undefined;
  /** The chart queries created under a Report Task (read-only records, not copies). */
  listChartQueries(parentTaskId: TaskId): readonly QueryTaskRecord[];
  putTask(task: QueryTaskRecord): void;
  getRevision(revisionId: RevisionId): AnswerRevisionRecord | undefined;
  getCurrentRevision(taskId: TaskId): AnswerRevisionRecord | undefined;
  putRevision(revision: AnswerRevisionRecord): void;
  getEvidence(taskId: TaskId, evidenceId: EvidenceId): Evidence | undefined;
  listEvidence(taskId: TaskId): readonly Evidence[];
  appendEvidence(taskId: TaskId, evidence: Evidence): void;
  findObservationByInvocation(taskId: TaskId, invocationId: string): Evidence | undefined;
  findAttemptByInvocation(taskId: TaskId, invocationId: string, kind?: QueryAttemptRecord["kind"]): QueryAttemptRecord | undefined;
  findAttemptByQuery(taskId: TaskId, revisionId: RevisionId, queryHash: string, kind: QueryAttemptRecord["kind"]): QueryAttemptRecord | undefined;
  listAttempts(taskId: TaskId): readonly QueryAttemptRecord[];
  putAttempt(attempt: QueryAttemptRecord): void;
  getCandidate(candidateId: CandidateId): ResultCandidateRecord | undefined;
  findCandidateByInvocation(taskId: TaskId, invocationId: string): ResultCandidateRecord | undefined;
  findCandidateByQuery(taskId: TaskId, revisionId: RevisionId, queryHash: string): ResultCandidateRecord | undefined;
  putCandidate(candidate: ResultCandidateRecord): void;
  getReceipt(publicationId: PublicationId): PublicationReceipt | undefined;
  findReceiptByRequest(taskId: TaskId, requestId: string): PublicationReceipt | undefined;
  findReceiptByCandidate(taskId: TaskId, candidateId: CandidateId): PublicationReceipt | undefined;
  putReceipt(receipt: PublicationReceipt): void;
}

/** The stored records of one task, as stored; projections such as open or undeclared paths belong to the domain. */
export interface TaskBundle {
  readonly task: QueryTaskRecord;
  readonly currentRevision: AnswerRevisionRecord;
  readonly attempts: readonly QueryAttemptRecord[];
  readonly candidate?: ResultCandidateRecord;
  readonly publication?: PublicationReceipt;
}

export interface AnsweringStore {
  transact<T>(command: (state: AnsweringTransaction) => T | Promise<T>, context: BusinessContext): Promise<T>;
  /** A read-only copy of one visible task's records, or undefined when the task is not visible. */
  readTaskBundle(taskId: TaskId, context: BusinessContext): Promise<TaskBundle | undefined>;
  list(context: BusinessContext): Promise<readonly QueryTaskRecord[]>;
  listReferencedResultRefs(context: BusinessContext): Promise<readonly ResultCandidateRecord[]>;
}

type StoreState = {
  tasks: Map<TaskId, QueryTaskRecord>;
  revisions: Map<RevisionId, AnswerRevisionRecord>;
  evidence: Map<TaskId, Map<EvidenceId, Evidence>>;
  attempts: Map<TaskId, Map<string, QueryAttemptRecord>>;
  candidates: Map<CandidateId, ResultCandidateRecord>;
  receipts: Map<PublicationId, PublicationReceipt>;
  tasksByRequest: Map<string, readonly TaskId[]>;
  candidatesByInvocation: Map<string, readonly CandidateId[]>;
  candidatesByQuery: Map<string, readonly CandidateId[]>;
  attemptsByInvocation: Map<string, readonly string[]>;
  attemptsByQuery: Map<string, readonly string[]>;
  receiptsByRequest: Map<string, readonly PublicationId[]>;
  receiptsByCandidate: Map<string, readonly PublicationId[]>;
};

/**
 * Version of the persisted records. Version 2 holds Answer Spec fields
 * (ADR-0007); version 3 makes measure.countGrain and population.eligibility
 * structured (plan T5.4). A snapshot of any other version is not read.
 */
export const ANSWERING_SNAPSHOT_VERSION = 3;

export interface AnsweringStoreSnapshot {
  readonly version: typeof ANSWERING_SNAPSHOT_VERSION;
  readonly tasks: readonly QueryTaskRecord[];
  readonly revisions: readonly AnswerRevisionRecord[];
  readonly evidence: readonly { readonly taskId: TaskId; readonly items: readonly Evidence[] }[];
  readonly attempts?: readonly { readonly taskId: TaskId; readonly items: readonly QueryAttemptRecord[] }[];
  readonly candidates: readonly ResultCandidateRecord[];
  readonly receipts: readonly PublicationReceipt[];
}

function emptyState(): StoreState {
  return {
    tasks: new Map(),
    revisions: new Map(),
    evidence: new Map(),
    attempts: new Map(),
    candidates: new Map(),
    receipts: new Map(),
    tasksByRequest: new Map(),
    candidatesByInvocation: new Map(),
    candidatesByQuery: new Map(),
    attemptsByInvocation: new Map(),
    attemptsByQuery: new Map(),
    receiptsByRequest: new Map(),
    receiptsByCandidate: new Map(),
  };
}

/** Length-prefixed composite keys so arbitrary strings (including "/" and "\0") can never collide. */
function key2(a: string, b: string): string {
  return `${a.length}:${a}\0${b}`;
}

function key3(a: string, b: string, c: string): string {
  return `${a.length}:${a}\0${b.length}:${b}\0${c}`;
}

function key4(a: string, b: string, c: string, d: string): string {
  return `${a.length}:${a}\0${b.length}:${b}\0${c.length}:${c}\0${d}`;
}

function taskRequestKey(task: QueryTaskRecord | undefined): string | undefined {
  return task && typeof task.sessionId === "string" && typeof task.requestId === "string"
    ? key2(task.sessionId, task.requestId)
    : undefined;
}

function candidateInvocationKey(candidate: ResultCandidateRecord | undefined): string | undefined {
  return candidate && typeof candidate.taskId === "string" && typeof candidate.createdByInvocationId === "string"
    ? key2(candidate.taskId, candidate.createdByInvocationId)
    : undefined;
}

function candidateQueryKey(candidate: ResultCandidateRecord | undefined): string | undefined {
  return candidate && typeof candidate.taskId === "string" && typeof candidate.revisionId === "string" && typeof candidate.queryHash === "string"
    ? key3(candidate.taskId, candidate.revisionId, candidate.queryHash)
    : undefined;
}

function attemptInvocationKey(attempt: QueryAttemptRecord | undefined): string | undefined {
  return attempt && typeof attempt.taskId === "string" && typeof attempt.invocationId === "string"
    ? key2(attempt.taskId, attempt.invocationId)
    : undefined;
}

function attemptQueryKey(attempt: QueryAttemptRecord | undefined): string | undefined {
  return attempt && typeof attempt.taskId === "string" && typeof attempt.revisionId === "string" && typeof attempt.queryHash === "string" && typeof attempt.kind === "string"
    ? key4(attempt.taskId, attempt.revisionId, attempt.queryHash, attempt.kind)
    : undefined;
}

function receiptRequestKey(receipt: PublicationReceipt | undefined): string | undefined {
  return receipt && typeof receipt.taskId === "string" && typeof receipt.requestId === "string"
    ? key2(receipt.taskId, receipt.requestId)
    : undefined;
}

function receiptCandidateKey(receipt: PublicationReceipt | undefined): string | undefined {
  return receipt && typeof receipt.taskId === "string" && typeof receipt.candidateId === "string"
    ? key2(receipt.taskId, receipt.candidateId)
    : undefined;
}

/** The Map operations a transaction uses; a transaction sees an Overlay, the store holds plain Maps. */
interface MapView<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): unknown;
  keys(): IterableIterator<K>;
  values(): IterableIterator<V>;
}

function addToIndex<Id>(index: MapView<string, readonly Id[]>, key: string, id: Id, order?: Pick<MapView<Id, unknown>, "keys">): void {
  const bucket = index.get(key);
  if (!bucket || bucket.length === 0) {
    index.set(key, [id]);
    return;
  }
  if (bucket.includes(id)) return;
  if (!order) {
    index.set(key, [...bucket, id]);
    return;
  }
  // Preserve primary Map insertion order when re-indexing an existing record into a non-empty bucket.
  const members = new Set<Id>(bucket);
  members.add(id);
  const ordered: Id[] = [];
  for (const keyId of order.keys()) {
    if (members.has(keyId)) {
      ordered.push(keyId);
      if (ordered.length === members.size) break;
    }
  }
  index.set(key, ordered);
}

function removeFromIndex<Id>(index: MapView<string, readonly Id[]>, key: string, id: Id): void {
  const bucket = index.get(key);
  if (!bucket || bucket.length === 0) return;
  const next = bucket.filter((item) => item !== id);
  if (next.length !== bucket.length) index.set(key, next);
}

function updateIndex<Id>(index: MapView<string, readonly Id[]>, oldKey: string | undefined, newKey: string | undefined, id: Id, order?: Pick<MapView<Id, unknown>, "keys">): void {
  if (oldKey === newKey) return;
  if (oldKey !== undefined) removeFromIndex(index, oldKey, id);
  if (newKey !== undefined) addToIndex(index, newKey, id, order);
}

type StateView = { [Kind in keyof StoreState]: StoreState[Kind] extends Map<infer K, infer V> ? MapView<K, V> : never };

/**
 * Copy-on-write view over one committed Map: writes stay in the overlay until
 * commit, so a failed transaction leaves the store untouched without copying
 * every record first. Iteration follows Map order: an updated key keeps its
 * place, a new key comes last.
 */
class Overlay<K, V> implements MapView<K, V> {
  private readonly writes = new Map<K, V>();
  constructor(private readonly base: Map<K, V>) {}
  get(key: K): V | undefined { return this.writes.has(key) ? this.writes.get(key) : this.base.get(key); }
  set(key: K, value: V): this { this.writes.set(key, value); return this; }
  *keys(): IterableIterator<K> {
    for (const key of this.base.keys()) yield key;
    for (const key of this.writes.keys()) if (!this.base.has(key)) yield key;
  }
  *values(): IterableIterator<V> {
    for (const [key, value] of this.base) yield this.writes.has(key) ? this.writes.get(key)! : value;
    for (const [key, value] of this.writes) if (!this.base.has(key)) yield value;
  }
  commit(): void { for (const [key, value] of this.writes) this.base.set(key, value); }
}

function overlayState(state: StoreState): { readonly view: StateView; readonly commit: () => void } {
  const layers = {
    tasks: new Overlay(state.tasks),
    revisions: new Overlay(state.revisions),
    evidence: new Overlay(state.evidence),
    attempts: new Overlay(state.attempts),
    candidates: new Overlay(state.candidates),
    receipts: new Overlay(state.receipts),
    tasksByRequest: new Overlay(state.tasksByRequest),
    candidatesByInvocation: new Overlay(state.candidatesByInvocation),
    candidatesByQuery: new Overlay(state.candidatesByQuery),
    attemptsByInvocation: new Overlay(state.attemptsByInvocation),
    attemptsByQuery: new Overlay(state.attemptsByQuery),
    receiptsByRequest: new Overlay(state.receiptsByRequest),
    receiptsByCandidate: new Overlay(state.receiptsByCandidate),
  };
  return { view: layers, commit: () => { for (const layer of Object.values(layers)) layer.commit(); } };
}

function taskVisible(task: QueryTaskRecord, context: BusinessContext): boolean {
  return task.sessionId === context.sessionId && task.principalId === context.principal.id;
}

function createTransaction(state: StateView): AnsweringTransaction {
  return {
    getTask: (taskId) => state.tasks.get(taskId),
    findTaskByRequest: (sessionId, requestId) => {
      const id = state.tasksByRequest.get(key2(sessionId, requestId))?.[0];
      return id === undefined ? undefined : state.tasks.get(id);
    },
    listChartQueries: (parentTaskId) => [...state.tasks.values()].filter((task) => task.parent?.taskId === parentTaskId),
    putTask: (task) => {
      const previous = state.tasks.get(task.taskId);
      const stored = clone(task);
      state.tasks.set(stored.taskId, stored);
      updateIndex(state.tasksByRequest, taskRequestKey(previous), taskRequestKey(stored), stored.taskId, previous ? state.tasks : undefined);
    },
    getRevision: (revisionId) => state.revisions.get(revisionId),
    getCurrentRevision: (taskId) => {
      const task = state.tasks.get(taskId);
      return task ? state.revisions.get(task.currentRevisionId) : undefined;
    },
    putRevision: (revision) => { state.revisions.set(revision.revisionId, clone(revision)); },
    getEvidence: (taskId, evidenceId) => state.evidence.get(taskId)?.get(evidenceId),
    listEvidence: (taskId) => [...(state.evidence.get(taskId)?.values() ?? [])].map(clone),
    appendEvidence: (taskId, evidence) => {
      const current = state.evidence.get(taskId);
      if (current?.has(evidence.id)) return;
      // The committed inner Map is never written; the task's items are copied once per write.
      const values = new Map<EvidenceId, Evidence>(current ?? []);
      values.set(evidence.id, clone(evidence));
      state.evidence.set(taskId, values);
    },
    findObservationByInvocation: (taskId, invocationId) => [...(state.evidence.get(taskId)?.values() ?? [])].find((evidence) => evidence.kind === "query_observation" && evidence.sourceRef === invocationId),
    findAttemptByInvocation: (taskId, invocationId, kind) => {
      const ids = state.attemptsByInvocation.get(key2(taskId, invocationId));
      if (!ids || ids.length === 0) return undefined;
      const attempts = state.attempts.get(taskId);
      if (!attempts) return undefined;
      for (const id of ids) {
        const attempt = attempts.get(id);
        if (attempt && (kind === undefined || attempt.kind === kind)) return attempt;
      }
      return undefined;
    },
    findAttemptByQuery: (taskId, revisionId, queryHash, kind) => {
      const ids = state.attemptsByQuery.get(key4(taskId, revisionId, queryHash, kind));
      if (!ids || ids.length === 0) return undefined;
      return state.attempts.get(taskId)?.get(ids[ids.length - 1]!);
    },
    listAttempts: (taskId) => [...(state.attempts.get(taskId)?.values() ?? [])].map(clone),
    putAttempt: (attempt) => {
      const current = state.attempts.get(attempt.taskId);
      const previous = current?.get(attempt.attemptId);
      const stored = clone(attempt);
      const values = new Map<string, QueryAttemptRecord>(current ?? []);
      values.set(stored.attemptId, stored);
      state.attempts.set(stored.taskId, values);
      const order = previous ? values : undefined;
      updateIndex(state.attemptsByInvocation, attemptInvocationKey(previous), attemptInvocationKey(stored), stored.attemptId, order);
      updateIndex(state.attemptsByQuery, attemptQueryKey(previous), attemptQueryKey(stored), stored.attemptId, order);
    },
    getCandidate: (candidateId) => state.candidates.get(candidateId),
    findCandidateByInvocation: (taskId, invocationId) => {
      const id = state.candidatesByInvocation.get(key2(taskId, invocationId))?.[0];
      return id === undefined ? undefined : state.candidates.get(id);
    },
    findCandidateByQuery: (taskId, revisionId, queryHash) => {
      const id = state.candidatesByQuery.get(key3(taskId, revisionId, queryHash))?.[0];
      return id === undefined ? undefined : state.candidates.get(id);
    },
    putCandidate: (candidate) => {
      const previous = state.candidates.get(candidate.candidateId);
      const stored = clone(candidate);
      state.candidates.set(stored.candidateId, stored);
      const order = previous ? state.candidates : undefined;
      updateIndex(state.candidatesByInvocation, candidateInvocationKey(previous), candidateInvocationKey(stored), stored.candidateId, order);
      updateIndex(state.candidatesByQuery, candidateQueryKey(previous), candidateQueryKey(stored), stored.candidateId, order);
    },
    getReceipt: (publicationId) => state.receipts.get(publicationId),
    findReceiptByRequest: (taskId, requestId) => {
      const id = state.receiptsByRequest.get(key2(taskId, requestId))?.[0];
      return id === undefined ? undefined : state.receipts.get(id);
    },
    findReceiptByCandidate: (taskId, candidateId) => {
      const id = state.receiptsByCandidate.get(key2(taskId, candidateId))?.[0];
      return id === undefined ? undefined : state.receipts.get(id);
    },
    putReceipt: (receipt) => {
      const previous = state.receipts.get(receipt.receiptId);
      const stored = clone(receipt);
      state.receipts.set(stored.receiptId, stored);
      const order = previous ? state.receipts : undefined;
      updateIndex(state.receiptsByRequest, receiptRequestKey(previous), receiptRequestKey(stored), stored.receiptId, order);
      updateIndex(state.receiptsByCandidate, receiptCandidateKey(previous), receiptCandidateKey(stored), stored.receiptId, order);
    },
  };
}

/**
 * In-memory Answering store used by isolated composition and focused tests. A
 * transaction writes into a copy-on-write overlay that becomes visible only
 * after the callback succeeds, so failed multi-record commands cannot leave
 * half a task. Records are cloned on write and on the way out of the store.
 */
export class InMemoryAnsweringStore implements AnsweringStore {
  private state: StoreState;
  private tail: Promise<void> = Promise.resolve();

  /** A store that takes ownership of freshly decoded records instead of cloning them. */
  static adopt(snapshot: AnsweringStoreSnapshot): InMemoryAnsweringStore {
    return new InMemoryAnsweringStore(snapshot, true);
  }

  constructor(snapshot?: AnsweringStoreSnapshot, owned = false) {
    this.state = emptyState();
    if (snapshot && snapshot.version !== ANSWERING_SNAPSHOT_VERSION) throw new Error(`ANSWERING_SNAPSHOT_VERSION_UNSUPPORTED: ${String(snapshot.version)}`);
    const copy = owned ? <T>(value: T): T => value : clone;
    if (snapshot) {
      for (const task of snapshot.tasks) {
        const stored = copy(task);
        const previous = this.state.tasks.get(stored.taskId);
        this.state.tasks.set(stored.taskId, stored);
        updateIndex(this.state.tasksByRequest, taskRequestKey(previous), taskRequestKey(stored), stored.taskId, previous ? this.state.tasks : undefined);
      }
      for (const revision of snapshot.revisions) this.state.revisions.set(revision.revisionId, copy(revision));
      for (const group of snapshot.evidence) this.state.evidence.set(group.taskId, new Map(group.items.map((item) => [item.id, copy(item)])));
      for (const group of snapshot.attempts ?? []) {
        const items = new Map<string, QueryAttemptRecord>();
        for (const item of group.items) {
          const stored = copy(item);
          const previous = items.get(stored.attemptId);
          items.set(stored.attemptId, stored);
          const order = previous ? items : undefined;
          updateIndex(this.state.attemptsByInvocation, attemptInvocationKey(previous), attemptInvocationKey(stored), stored.attemptId, order);
          updateIndex(this.state.attemptsByQuery, attemptQueryKey(previous), attemptQueryKey(stored), stored.attemptId, order);
        }
        this.state.attempts.set(group.taskId, items);
      }
      for (const candidate of snapshot.candidates) {
        const stored = copy(candidate);
        const previous = this.state.candidates.get(stored.candidateId);
        this.state.candidates.set(stored.candidateId, stored);
        const order = previous ? this.state.candidates : undefined;
        updateIndex(this.state.candidatesByInvocation, candidateInvocationKey(previous), candidateInvocationKey(stored), stored.candidateId, order);
        updateIndex(this.state.candidatesByQuery, candidateQueryKey(previous), candidateQueryKey(stored), stored.candidateId, order);
      }
      for (const receipt of snapshot.receipts) {
        const stored = copy(receipt);
        const previous = this.state.receipts.get(stored.receiptId);
        this.state.receipts.set(stored.receiptId, stored);
        const order = previous ? this.state.receipts : undefined;
        updateIndex(this.state.receiptsByRequest, receiptRequestKey(previous), receiptRequestKey(stored), stored.receiptId, order);
        updateIndex(this.state.receiptsByCandidate, receiptCandidateKey(previous), receiptCandidateKey(stored), stored.receiptId, order);
      }
    }
  }

  async transact<T>(command: (state: AnsweringTransaction) => T | Promise<T>, context: BusinessContext): Promise<T> {
    assertContext(context);
    const run = async (): Promise<T> => {
      assertContext(context);
      const next = overlayState(this.state);
      const result = await command(createTransaction(next.view));
      assertContext(context);
      next.commit();
      return result;
    };
    const result = this.tail.then(run, run);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async readTaskBundle(taskId: TaskId, context: BusinessContext): Promise<TaskBundle | undefined> {
    assertContext(context);
    await this.tail;
    const task = this.state.tasks.get(taskId);
    if (!task || !taskVisible(task, context)) return undefined;
    const currentRevision = this.state.revisions.get(task.currentRevisionId);
    if (!currentRevision) throw new Error("ANSWERING_REVISION_MISSING");
    const attempts = [...(this.state.attempts.get(taskId)?.values() ?? [])];
    const candidate = task.latestCandidateId ? this.state.candidates.get(task.latestCandidateId) : undefined;
    const publication = task.publicationId ? this.state.receipts.get(task.publicationId) : undefined;
    return clone({ task, currentRevision, attempts, ...(candidate ? { candidate } : {}), ...(publication ? { publication } : {}) });
  }

  async list(context: BusinessContext): Promise<readonly QueryTaskRecord[]> {
    assertContext(context);
    await this.tail;
    return clone([...this.state.tasks.values()].filter((task) => taskVisible(task, context)));
  }

  async listReferencedResultRefs(context: BusinessContext): Promise<readonly ResultCandidateRecord[]> {
    assertContext(context);
    await this.tail;
    const visibleTaskIds = new Set([...this.state.tasks.values()].filter((task) => taskVisible(task, context)).map((task) => task.taskId));
    return clone([...this.state.candidates.values()].filter((candidate) => visibleTaskIds.has(candidate.taskId)));
  }

  /** Serialize the same domain records for a Session adapter. */
  snapshot(): AnsweringStoreSnapshot {
    return {
      version: ANSWERING_SNAPSHOT_VERSION,
      tasks: [...this.state.tasks.values()].map(clone),
      revisions: [...this.state.revisions.values()].map(clone),
      evidence: [...this.state.evidence.entries()].map(([taskId, items]) => ({ taskId, items: [...items.values()].map(clone) })),
      attempts: [...this.state.attempts.entries()].map(([taskId, items]) => ({ taskId, items: [...items.values()].map(clone) })),
      candidates: [...this.state.candidates.values()].map(clone),
      receipts: [...this.state.receipts.values()].map(clone),
    };
  }
}

export function assertTaskAccess(task: QueryTaskRecord | undefined, context: BusinessContext): asserts task is QueryTaskRecord {
  assertContext(context);
  if (!task || !taskVisible(task, context)) throw new AnsweringError("TASK_NOT_FOUND", "ANSWERING_TASK_NOT_FOUND");
}
