import { describe, expect, it } from "vitest";
import { Prefetcher } from "./Prefetcher.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Prefetcher", () => {
	it("reports a job id as pending while queued or in flight, not after", async () => {
		const prefetcher = new Prefetcher(1);
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		prefetcher.enqueue({ id: "a", tier: 2, run: async () => gate });
		prefetcher.enqueue({ id: "b", tier: 2, run: async () => {} });

		expect(prefetcher.hasPending("a")).toBe(true);
		expect(prefetcher.hasPending("b")).toBe(true);
		expect(prefetcher.hasPending("c")).toBe(false);

		release();
		while (prefetcher.pendingCount > 0) await sleep(2);
		expect(prefetcher.hasPending("a")).toBe(false);
		expect(prefetcher.hasPending("b")).toBe(false);
	});

	it("runs the displayed slab (tier 1) before neighbours (tier 2) and the tail (tier 3)", async () => {
		const prefetcher = new Prefetcher(2);
		const order: string[] = [];
		const job = (id: string, tier: 1 | 2 | 3) => ({
			id,
			tier,
			run: async () => {
				await sleep(5);
				order.push(id);
			},
		});

		// Enqueue worst-tier-first, so a correct order can only be the Prefetcher's doing.
		prefetcher.enqueue(job("tail-a", 3));
		prefetcher.enqueue(job("tail-b", 3));
		prefetcher.enqueue(job("neighbour-a", 2));
		prefetcher.enqueue(job("slab-a", 1));
		prefetcher.enqueue(job("slab-b", 1));

		while (prefetcher.pendingCount > 0) await sleep(5);

		const lastTier1 = Math.max(
			order.indexOf("slab-a"),
			order.indexOf("slab-b"),
		);
		const tier2Index = order.indexOf("neighbour-a");
		const firstTier3 = Math.min(
			order.indexOf("tail-a"),
			order.indexOf("tail-b"),
		);
		expect(lastTier1).toBeLessThan(tier2Index);
		expect(tier2Index).toBeLessThan(firstTier3);
	});

	it("cancelAbandoned drops queued tier 2/3 jobs for the abandoned id but never tier 1", async () => {
		const prefetcher = new Prefetcher(1); // concurrency 1: everything after the first job stays queued
		const ran: string[] = [];
		const job = (id: string, tier: 1 | 2 | 3) => ({
			id,
			tier,
			run: async () => {
				await sleep(20);
				ran.push(id);
			},
		});

		prefetcher.enqueue(job("slab", 1)); // starts immediately, occupies the one slot
		prefetcher.enqueue(job("abandoned-neighbour", 2));
		prefetcher.enqueue(job("kept-tail", 3));

		prefetcher.cancelAbandoned(
			(id) => id === "abandoned-neighbour" || id === "slab",
		);

		while (prefetcher.pendingCount > 0) await sleep(5);

		expect(ran).toContain("slab"); // tier 1 never cancelled, even though shouldCancel matched it
		expect(ran).not.toContain("abandoned-neighbour");
		expect(ran).toContain("kept-tail");
	});
});
