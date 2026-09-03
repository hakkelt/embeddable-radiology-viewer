/**
 * Owns loading order end to end, per the `lazy-priority` spike:
 *
 * - Tier 1 (displayed slab) is enqueued first and is never cancelled — the
 *   pool starts draining on the first enqueue, so priority alone cannot
 *   overtake work already released.
 * - Tier 2 (neighbours along the active axis, +/-1 outward) runs next.
 * - Tier 3 (everything else, declared axis order) runs last.
 * - A selection change cancels in-flight tier 2/3 jobs for the *abandoned*
 *   position; tier 1 is never cancelled.
 * - A cancelled job settles (resolves) rather than rejects — an aborted
 *   promise living in a cache without a `.catch` surfaces as an unhandled
 *   rejection otherwise.
 *
 * This queue is deliberately not cornerstone's `imageLoadPoolManager`: that
 * pool keeps one queue per `RequestType` and drains them concurrently, so
 * priority only totally orders requests that share a type, and it starts
 * draining before a caller has finished enqueueing a whole tier. Owning the
 * queue here sidesteps both.
 */

export type PrefetchTier = 1 | 2 | 3;

export interface PrefetchJob {
	/** Stable id, e.g. the selectionKey/z this job loads — used for cancellation. */
	id: string;
	tier: PrefetchTier;
	run: (signal: AbortSignal) => Promise<void>;
}

interface QueuedJob extends PrefetchJob {
	controller: AbortController;
	settled: boolean;
}

export class Prefetcher {
	private readonly queue: QueuedJob[] = [];
	private readonly inFlight = new Map<string, QueuedJob>();
	private active = 0;

	private drainScheduled = false;

	constructor(private readonly concurrency = 4) {}

	/**
	 * Enqueue a job. Tier 1 jobs run before any queued tier 2/3 job, regardless
	 * of enqueue order. Draining is deferred to a microtask rather than run
	 * inline: cornerstone's own `imageLoadPoolManager` starts draining on the
	 * very first `addRequest`, so a caller's later, higher-priority requests
	 * can never overtake work already released (the `lazy-priority` spike's
	 * "releasedBeforeSlabStarted" finding). Deferring lets a synchronous burst
	 * of `enqueue()` calls — the normal way a caller submits a whole tier —
	 * land fully before the first job starts, so tier order actually holds.
	 */
	/** True when a job with this id is queued or in flight — lets a caller skip re-enqueueing look-ahead work every frame. */
	hasPending(id: string): boolean {
		return (
			this.inFlight.has(id) || this.queue.some((q) => q.id === id)
		);
	}

	enqueue(job: PrefetchJob): void {
		const controller = new AbortController();
		const queued: QueuedJob = { ...job, controller, settled: false };
		if (job.tier === 1) {
			// Tier 1 jumps the queue but still respects other tier-1 FIFO order.
			const firstNonTier1 = this.queue.findIndex((q) => q.tier !== 1);
			if (firstNonTier1 === -1) this.queue.push(queued);
			else this.queue.splice(firstNonTier1, 0, queued);
		} else {
			this.queue.push(queued);
		}
		this.scheduleDrain();
	}

	private scheduleDrain(): void {
		if (this.drainScheduled) return;
		this.drainScheduled = true;
		queueMicrotask(() => {
			this.drainScheduled = false;
			this.drain();
		});
	}

	/** Cancel every queued or in-flight tier 2/3 job whose id passes `shouldCancel`. Tier 1 is never touched. */
	cancelAbandoned(shouldCancel: (id: string) => boolean): void {
		for (let i = this.queue.length - 1; i >= 0; i--) {
			const job = this.queue[i];
			if (job.tier !== 1 && shouldCancel(job.id)) {
				this.queue.splice(i, 1);
			}
		}
		for (const job of this.inFlight.values()) {
			if (
				job.tier !== 1 &&
				shouldCancel(job.id) &&
				!job.controller.signal.aborted
			) {
				job.controller.abort();
			}
		}
	}

	private drain(): void {
		// Sort by tier only — within a tier, FIFO (stable sort keeps insertion order).
		this.queue.sort((a, b) => a.tier - b.tier);
		while (this.active < this.concurrency && this.queue.length > 0) {
			const job = this.queue.shift()!;
			this.active++;
			this.inFlight.set(job.id, job);
			job
				.run(job.controller.signal)
				.catch(() => {
					// Aborted or failed jobs settle here rather than propagating —
					// an aborted prefetch is expected, not an error.
				})
				.finally(() => {
					job.settled = true;
					this.inFlight.delete(job.id);
					this.active--;
					this.drain();
				});
		}
	}

	get pendingCount(): number {
		return this.queue.length + this.inFlight.size;
	}

	destroy(): void {
		for (const job of this.inFlight.values()) job.controller.abort();
		this.queue.length = 0;
	}
}
