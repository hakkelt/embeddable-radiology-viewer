import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnimationDriver, type DriverClock } from "./AnimationDriver";
import { axisTrack, type MotionTrack } from "./tracks";

/** A clock the test steps by hand: `tick(ms)` advances time and runs due callbacks. */
class FakeClock implements DriverClock {
	private t = 0;
	private queue: Array<{ id: number; cb: () => void }> = [];
	private seq = 0;
	now() {
		return this.t;
	}
	schedule(cb: () => void) {
		const id = ++this.seq;
		this.queue.push({ id, cb });
		return id;
	}
	cancel(id: number) {
		this.queue = this.queue.filter((q) => q.id !== id);
	}
	/** Advance time and flush one round of scheduled callbacks. */
	tick(ms: number) {
		this.t += ms;
		const due = this.queue;
		this.queue = [];
		for (const q of due) q.cb();
	}
}

describe("AnimationDriver", () => {
	let clock: FakeClock;
	let frames: number[];
	let track: MotionTrack;

	beforeEach(() => {
		clock = new FakeClock();
		frames = [];
		track = axisTrack("time", {
			size: 4,
			apply: (i) => {
				frames.push(i);
			},
		});
	});

	it("emits the current frame on play before advancing", () => {
		const d = new AnimationDriver(clock);
		d.load(track, { fps: 10, loop: "wrap" });
		d.play();
		expect(frames).toEqual([0]);
	});

	it("advances one frame per 1000/fps of clock time", () => {
		const d = new AnimationDriver(clock);
		d.load(track, { fps: 10, loop: "wrap" }); // 100ms/frame
		d.play();
		clock.tick(100);
		clock.tick(100);
		clock.tick(100);
		expect(frames).toEqual([0, 1, 2, 3]);
	});

	it("wrap loops back to 0", () => {
		const d = new AnimationDriver(clock);
		d.load(track, { fps: 10, loop: "wrap" });
		d.play();
		for (let i = 0; i < 5; i++) clock.tick(100);
		expect(frames).toEqual([0, 1, 2, 3, 0, 1]);
	});

	it("pingpong reverses at the ends", () => {
		const d = new AnimationDriver(clock);
		d.load(track, { fps: 10, loop: "pingpong" });
		d.play();
		for (let i = 0; i < 6; i++) clock.tick(100);
		expect(frames).toEqual([0, 1, 2, 3, 2, 1, 0]);
	});

	it("once stops at the last frame and fires onStop", () => {
		const d = new AnimationDriver(clock);
		const onStop = vi.fn();
		d.onStop = onStop;
		d.load(track, { fps: 10, loop: "once" });
		d.play();
		for (let i = 0; i < 10; i++) clock.tick(100);
		expect(frames).toEqual([0, 1, 2, 3]);
		expect(d.playing).toBe(false);
		expect(onStop).toHaveBeenCalledOnce();
	});

	it("pause halts advancement; configure changes cadence", () => {
		const d = new AnimationDriver(clock);
		d.load(track, { fps: 10, loop: "wrap" });
		d.play();
		clock.tick(100); // -> 1
		d.pause();
		clock.tick(1000);
		expect(frames).toEqual([0, 1]);
		d.configure({ fps: 5 }); // 200ms/frame
		d.play(); // re-emits current
		clock.tick(100);
		expect(frames).toEqual([0, 1, 1]); // not enough time to advance
		clock.tick(100);
		expect(frames).toEqual([0, 1, 1, 2]);
	});

	it("asks the track to prefetch frames ahead on every step", () => {
		const prefetch = vi.fn();
		const t = axisTrack("time", { size: 8, apply: () => {}, prefetch });
		const d = new AnimationDriver(clock);
		d.load(t, { fps: 10, loop: "wrap", prefetch: 2 });
		d.play();
		expect(prefetch).toHaveBeenLastCalledWith([1, 2]);
		clock.tick(100);
		expect(prefetch).toHaveBeenLastCalledWith([2, 3]);
	});
});
