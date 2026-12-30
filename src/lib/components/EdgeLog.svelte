<script lang="ts">
	import { EmptyState } from '@cerulean-works/ui';
	import { duration, getLive } from '#lib/live.svelte.ts';

	/** The last level changes, newest first, each with how long the level before it lasted. */
	const live = getLive();
	// The oldest edge kept is where the trace starts from, not a change.
	const rows = $derived(live.recent.slice(0, -1));
</script>

{#each rows as [t, level], i (i)}
	<div class="flex h-8 items-center gap-3 border-b border-divider px-2 text-body">
		<span class="font-mono text-small text-muted-foreground tabular-nums">{live.time(t)}</span>
		<span class="w-12">{level ? 'High' : 'Low'}</span>
		<span class="ml-auto text-muted-foreground tabular-nums">
			after {duration(t - live.recent[i + 1][0])}
		</span>
	</div>
{:else}
	<EmptyState compact title="No changes yet" class="px-2" />
{/each}
