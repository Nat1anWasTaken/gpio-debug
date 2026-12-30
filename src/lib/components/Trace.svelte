<script lang="ts">
	import { onMount } from 'svelte';
	import { Button, Segmented, hint } from '@cerulean-works/ui';
	import { duration, getLive } from '#lib/live.svelte.ts';

	/** The pin's level over time: live, or held still to pan and zoom. */
	const live = getLive();

	const SPANS = [
		{ value: '1000', label: '1 ms' },
		{ value: '10000', label: '10 ms' },
		{ value: '100000', label: '100 ms' },
		{ value: '1000000', label: '1 s' },
		{ value: '10000000', label: '10 s' }
	];
	const DIVISIONS = 5;

	let canvas: HTMLCanvasElement;
	let span = $state(10_000_000);
	/** The right edge while held; null follows the clock. */
	let heldAt = $state<number | null>(null);
	let pointer = $state<number | null>(null);
	let pulse = $state<string | null>(null);
	let drag: { x: number; at: number } | null = null;

	const end = () => heldAt ?? live.now();

	/** Index of the last edge at or before `t`. */
	function edgeBefore(t: number): number {
		let low = 0;
		let high = live.edges.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (live.edges[middle][0] <= t) low = middle + 1;
			else high = middle;
		}
		return low - 1;
	}

	function draw() {
		const { clientWidth: w, clientHeight: h } = canvas;
		const ratio = devicePixelRatio;
		if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
			canvas.width = Math.round(w * ratio);
			canvas.height = Math.round(h * ratio);
		}
		const context = canvas.getContext('2d')!;
		const style = getComputedStyle(canvas);
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		context.clearRect(0, 0, w, h);

		context.strokeStyle = style.getPropertyValue('--divider');
		context.lineWidth = 1;
		context.beginPath();
		for (let i = 1; i < DIVISIONS; i++) {
			const x = Math.round((w * i) / DIVISIONS) + 0.5;
			context.moveTo(x, 0);
			context.lineTo(x, h);
		}
		context.stroke();

		const { edges } = live;
		const right = end();
		const left = right - span;
		const x = (t: number) => ((t - left) / span) * w;
		const y = (level: 0 | 1) => (level ? 14 : h - 14);
		const first = edgeBefore(left);
		if (edges.length) {
			context.strokeStyle = style.getPropertyValue('--primary');
			context.lineWidth = 1.5;
			context.lineJoin = 'round';
			context.beginPath();
			let started = false;
			let last = -Infinity;
			let level: 0 | 1 = 0;
			for (let i = Math.max(0, first); i < edges.length && edges[i][0] <= right; i++) {
				const at = Math.max(0, x(edges[i][0]));
				if (!started) context.moveTo(at, y(edges[i][1]));
				else if (at - last >= 0.5) {
					context.lineTo(at, y(level));
					context.lineTo(at, y(edges[i][1]));
					last = at;
				} else {
					// Several edges in one pixel: a solid stroke, ending at the latest level.
					context.lineTo(at, y(edges[i][1]));
				}
				started = true;
				level = edges[i][1];
			}
			if (started) context.lineTo(Math.min(w, x(Math.min(right, live.now()))), y(level));
			context.stroke();
		}

		pulse = null;
		if (pointer !== null) {
			const i = edgeBefore(left + (pointer / w) * span);
			if (i >= 0 && i + 1 < edges.length) {
				const level = edges[i][1] ? 'high' : 'low';
				pulse = `${duration(edges[i + 1][0] - edges[i][0])} ${level}`;
			}
		}
	}

	onMount(() => {
		let frame = requestAnimationFrame(function loop() {
			draw();
			frame = requestAnimationFrame(loop);
		});
		const wheel = (e: WheelEvent) => {
			if (!e.deltaY) return;
			e.preventDefault();
			const next = Math.min(60e6, Math.max(100, span * Math.exp(e.deltaY * 0.003)));
			if (heldAt !== null) {
				// The instant under the pointer stays under it.
				const beyond = 1 - e.offsetX / canvas.clientWidth;
				heldAt += (next - span) * beyond;
			}
			span = next;
		};
		canvas.addEventListener('wheel', wheel, { passive: false });
		return () => {
			cancelAnimationFrame(frame);
			canvas.removeEventListener('wheel', wheel);
		};
	});

	/** Holds the trace on the last run of edges without a long pause in it. */
	function fit() {
		const { edges } = live;
		if (edges.length < 2) return;
		let i = edges.length - 1;
		const last = edges[i][0];
		while (i > 1 && edges[i][0] - edges[i - 1][0] < 100_000) i--;
		const width = Math.max(100, last - edges[i][0]);
		span = width * 1.2;
		heldAt = last + width * 0.1;
	}
</script>

<div class="overflow-hidden rounded-lg border">
	<div class="flex h-11 items-center gap-2 border-b border-divider px-2">
		<Button
			variant="quiet"
			size="bar"
			icon={heldAt === null ? 'pause' : 'play'}
			onclick={() => (heldAt = heldAt === null ? live.now() : null)}
		>
			{heldAt === null ? 'Pause' : 'Live'}
		</Button>
		<Button
			variant="quiet"
			size="icon-bar"
			icon="scan"
			aria-label="Fit the last burst"
			disabled={live.recent.length < 2}
			onclick={fit}
			{@attach hint('Fit the last burst')}
		/>
		<span class="min-w-0 truncate px-1 text-small text-muted-foreground tabular-nums">
			{#if pulse}{pulse}{:else if live.dropped}{live.dropped} edges skipped: too fast to show{/if}
		</span>
		<Segmented
			bind:value={() => String(span), (v) => (span = Number(v))}
			label="Time shown"
			size="sm"
			options={SPANS}
			class="ml-auto max-sm:hidden"
		/>
	</div>
	<canvas
		bind:this={canvas}
		class={['block h-36 w-full touch-none', heldAt === null ? 'cursor-crosshair' : 'cursor-grab']}
		aria-label="Level over time"
		onpointerdown={(e) => {
			canvas.setPointerCapture(e.pointerId);
			drag = { x: e.offsetX, at: end() };
		}}
		onpointermove={(e) => {
			pointer = e.offsetX;
			if (drag && Math.abs(e.offsetX - drag.x) > 2)
				heldAt = drag.at - ((e.offsetX - drag.x) / canvas.clientWidth) * span;
		}}
		onpointerup={() => (drag = null)}
		onpointercancel={() => (drag = null)}
		onpointerleave={() => (pointer = null)}
	></canvas>
	<div class="flex justify-between px-2 pb-1.5 text-micro text-muted-foreground tabular-nums">
		<span>−{duration(span)}</span>
		<span>{heldAt === null ? 'now' : live.time(heldAt)}</span>
	</div>
</div>
