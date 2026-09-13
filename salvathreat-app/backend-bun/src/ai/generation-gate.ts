/**
 * Process-wide admission control for AI generations.
 *
 * Without this, every chat message fired its own generation at the provider
 * the moment it arrived. Against a cloud API that's fine; against a single
 * local model (LM Studio / Ollama on one GPU) two or three concurrent
 * generations don't run in parallel — they time-slice the same compute, so
 * every one of them takes several times longer and the user, seeing nothing
 * happen, re-sends and makes it worse.
 *
 * `acquire()` admits a generation immediately while fewer than `limit` are
 * running, parks it in a FIFO queue (up to `maxQueue` deep) otherwise, and
 * refuses outright when the queue is full so a stalled model never turns
 * into an ever-growing pile of silent waits. A queued caller can bail via
 * `signal` (client closed the tab) and is dropped from the line at once.
 *
 * Limits are passed per call rather than fixed at construction so an admin
 * changing them in Settings takes effect on the next request without a
 * restart — each waiter remembers the limit it was admitted under.
 */

export class GenerationQueueFullError extends Error {
	constructor(
		public readonly queued: number,
		public readonly running: number,
	) {
		super(
			`The AI model is busy (${running} running, ${queued} waiting) and the queue is full. Please try again in a few minutes.`,
		);
		this.name = "GenerationQueueFullError";
	}
}

/** Thrown to a generation whose client went away — never shown to a user. */
export class GenerationAbortedError extends Error {
	constructor() {
		super("Generation cancelled by the client");
		this.name = "GenerationAbortedError";
	}
}

export interface AcquireOptions {
	/** Max generations running at once. */
	limit: number;
	/** Max generations allowed to wait for a slot; 0 = never queue, fail fast. */
	maxQueue: number;
	/** Aborting drops the caller from the queue (no effect once running). */
	signal?: AbortSignal;
	/** Called with the caller's 1-based place in line whenever it changes. */
	onPosition?: (position: number) => void;
}

interface Waiter {
	limit: number;
	admit: () => void;
	reject: (err: Error) => void;
	onPosition?: (position: number) => void;
}

export class GenerationGate {
	private running = 0;
	private readonly waiters: Waiter[] = [];

	get stats() {
		return { running: this.running, queued: this.waiters.length };
	}

	/**
	 * Synchronously either admits, enqueues, or throws — so a caller can
	 * reject an over-capacity request before doing any persistent work.
	 * Resolves with a `release` function that must be called exactly once
	 * when the generation ends, however it ends.
	 */
	acquire(opts: AcquireOptions): Promise<() => void> {
		const { limit, maxQueue, signal, onPosition } = opts;
		if (signal?.aborted) throw new GenerationAbortedError();

		if (this.running < limit) {
			this.running++;
			return Promise.resolve(this.makeRelease());
		}

		if (this.waiters.length >= maxQueue) {
			throw new GenerationQueueFullError(this.waiters.length, this.running);
		}

		return new Promise<() => void>((resolve, reject) => {
			const waiter: Waiter = {
				limit,
				admit: () => {
					signal?.removeEventListener("abort", onAbort);
					resolve(this.makeRelease());
				},
				reject: (err) => {
					signal?.removeEventListener("abort", onAbort);
					reject(err);
				},
				onPosition,
			};
			const onAbort = () => {
				const idx = this.waiters.indexOf(waiter);
				if (idx === -1) return;
				this.waiters.splice(idx, 1);
				waiter.reject(new GenerationAbortedError());
				this.notifyPositions();
			};
			this.waiters.push(waiter);
			signal?.addEventListener("abort", onAbort, { once: true });
			onPosition?.(this.waiters.length);
		});
	}

	private makeRelease(): () => void {
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.running--;
			this.drain();
		};
	}

	private drain(): void {
		while (this.waiters.length > 0) {
			const head = this.waiters[0];
			if (!head || this.running >= head.limit) break;
			this.waiters.shift();
			this.running++;
			head.admit();
		}
		this.notifyPositions();
	}

	private notifyPositions(): void {
		this.waiters.forEach((w, i) => {
			w.onPosition?.(i + 1);
		});
	}
}

/** The single gate every AI generation in this process goes through. */
export const generationGate = new GenerationGate();

// Defaults when the admin leaves the Settings fields blank. A local
// OpenAI-compatible server is assumed to be one model on one machine; cloud
// providers parallelise fine and are only capped to keep a runaway UI from
// burning credits.
export const DEFAULT_LOCAL_CONCURRENCY = 1;
export const DEFAULT_CLOUD_CONCURRENCY = 8;
export const DEFAULT_MAX_QUEUE = 3;

export function defaultConcurrencyFor(provider: string): number {
	return provider === "openai_compatible"
		? DEFAULT_LOCAL_CONCURRENCY
		: DEFAULT_CLOUD_CONCURRENCY;
}

export function effectiveGenerationLimits(cfg: {
	provider: string;
	max_concurrency: number | null;
	max_queue: number | null;
}): { limit: number; maxQueue: number } {
	return {
		limit: cfg.max_concurrency ?? defaultConcurrencyFor(cfg.provider),
		maxQueue: cfg.max_queue ?? DEFAULT_MAX_QUEUE,
	};
}
