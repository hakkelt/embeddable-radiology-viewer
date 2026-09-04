import { type LoopMode, type MotionTrack, wrapFrame } from "./tracks";

/**
 * The one clock. A single scheduled loop drives whatever {@link MotionTrack}
 * is loaded — there is deliberately not one timer per track, because the
 * recorder needs deterministic frames and gets them by bypassing this class
 * entirely (it walks the track by index). Live playback is the only caller of
 * the clock.
 */
export interface DriverClock {
	now(): number;
	/** Schedule `cb` roughly one display frame from now; returns a cancel handle. */
	schedule(cb: () => void): number;
	cancel(handle: number): void;
}

function defaultClock(): DriverClock {
	return {
		now: () =>
			typeof performance !== "undefined" ? performance.now() : Date.now(),
		schedule: (cb) =>
			typeof requestAnimationFrame !== "undefined"
				? requestAnimationFrame(() => cb())
				: (setTimeout(cb, 16) as unknown as number),
		cancel: (h) => {
			if (typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(h);
			else clearTimeout(h);
		},
	};
}

export interface DriverConfig {
	fps: number;
	loop: LoopMode;
	/** How many frames ahead to ask the track to prefetch. Default 3. */
	prefetch: number;
}

const DEFAULT_CONFIG: DriverConfig = { fps: 10, loop: "wrap", prefetch: 3 };

export class AnimationDriver {
	private track: MotionTrack | null = null;
	private cfg: DriverConfig = { ...DEFAULT_CONFIG };
	private _frame = 0;
	private dir: 1 | -1 = 1;
	private running = false;
	private handle: number | null = null;
	private lastStep = 0;

	/** Fired every time the displayed frame changes (play tick or `seek`). */
	onFrame: ((frame: number, length: number) => void) | null = null;
	/** Fired when playback stops for any reason, including a `once` sweep finishing. */
	onStop: (() => void) | null = null;
	/**
	 * Optional residency gate (spec §9 stall-don't-skip). When it returns false
	 * for the frame the clock wants to show next, the driver holds the current
	 * frame — it never jumps past an unloaded position — and fires `onStall`.
	 */
	canAdvanceTo: ((frame: number) => boolean) | null = null;
	/** Fired on each tick the gate blocks advancing; the arg is the awaited frame. */
	onStall: ((frame: number) => void) | null = null;

	constructor(private readonly clock: DriverClock = defaultClock()) {}

	load(track: MotionTrack, cfg?: Partial<DriverConfig>): void {
		this.track = track;
		this.dir = 1;
		this.cfg = { ...this.cfg, ...cfg };
		if (this._frame >= track.length) this._frame = 0;
	}

	configure(cfg: Partial<DriverConfig>): void {
		this.cfg = { ...this.cfg, ...cfg };
	}

	get playing(): boolean {
		return this.running;
	}
	get frame(): number {
		return this._frame;
	}
	get length(): number {
		return this.track?.length ?? 0;
	}

	play(): void {
		if (this.running || !this.track) return;
		this.running = true;
		this.lastStep = this.clock.now();
		this.emit();
		this.tick();
	}

	pause(): void {
		if (!this.running) return;
		this.running = false;
		if (this.handle !== null) {
			this.clock.cancel(this.handle);
			this.handle = null;
		}
		this.onStop?.();
	}

	stop(): void {
		this.pause();
		this.seek(0);
	}

	/** Jump to a frame without starting playback. */
	seek(frame: number): void {
		if (!this.track) return;
		this._frame = wrapFrame(frame, this.track.length);
		this.emit();
	}

	private tick(): void {
		if (!this.running || !this.track) return;
		const now = this.clock.now();
		if (now - this.lastStep >= 1000 / this.cfg.fps) {
			this.lastStep = now;
			this.advance();
		}
		if (this.running) this.handle = this.clock.schedule(() => this.tick());
	}

	private advance(): void {
		const len = this.track!.length;
		if (len <= 1) {
			this.emit();
			return;
		}
		let next = this._frame + this.dir;
		let dir = this.dir;
		switch (this.cfg.loop) {
			case "wrap":
				next = wrapFrame(next, len);
				break;
			case "pingpong":
				if (next >= len) {
					next = len - 2;
					dir = -1;
				} else if (next < 0) {
					next = 1;
					dir = 1;
				}
				break;
			case "once":
				if (next >= len) {
					// already sitting on the last frame (emitted when we reached it)
					this.pause();
					return;
				}
				break;
		}
		// Stall rather than skip: never step onto a frame that is not resident.
		if (this.canAdvanceTo && !this.canAdvanceTo(next)) {
			this.onStall?.(next);
			return;
		}
		this.dir = dir;
		this._frame = next;
		this.emit();
	}

	private emit(): void {
		if (!this.track) return;
		void this.track.seek(this._frame);
		this.onFrame?.(this._frame, this.track.length);
		if (this.track.upcoming)
			this.track.upcoming(this._frame, this.cfg.prefetch);
	}
}
