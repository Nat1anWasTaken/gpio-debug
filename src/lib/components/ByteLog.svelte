<script lang="ts">
	import { Button, CopyButton, EmptyState, Icon, hint } from '@cerulean-works/ui';
	import { decode, toHex, visible } from '#lib/encoding.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { PinState } from '#lib/pins.ts';
	import { prefs } from '#lib/prefs.svelte.ts';

	/** What was sent and received, newest first, in the encoding the sender uses. */
	let { pin }: { pin: PinState } = $props();
	const live = getLive();
	const rows = $derived(live.log.toReversed());
	const empty = $derived(pin.config?.mode === 'uart' ? 'Nothing sent or received' : 'Nothing sent');
</script>

{#each rows as entry, i (i)}
	<div class="group flex items-start gap-3 border-b border-divider px-2 py-2 text-body">
		<span class="flex-none font-mono text-small leading-5 text-muted-foreground tabular-nums">
			{live.time(entry.t)}
		</span>
		<span
			class={['flex h-5 flex-none items-center', entry.dir === 'rx' ? 'text-link' : 'text-faint']}
			role="img"
			aria-label={entry.dir === 'rx' ? 'Received' : 'Sent'}
			{@attach hint(entry.dir === 'rx' ? 'Received' : 'Sent')}
		>
			<Icon name={entry.dir === 'rx' ? 'arrow-down' : 'arrow-up'} size="sm" />
		</span>
		<div class="min-w-0 flex-1 font-mono">
			<div class="break-all whitespace-pre-wrap">
				{visible(decode(entry.bytes, prefs.encoding))}
			</div>
			<div class="text-small break-all text-muted-foreground">{toHex(entry.bytes)}</div>
			{#if entry.errors}
				<div class="font-sans text-small text-destructive">
					{entry.errors} of {entry.bytes.length} bytes malformed: check the baud rate
				</div>
			{/if}
		</div>
		<span class="flex h-5 flex-none items-center">
			{#if entry.dir === 'tx'}
				<Button
					variant="quiet"
					size="icon-bar"
					icon="rotate-ccw"
					aria-label="Send again"
					disabled={pin.sending}
					onclick={() => live.act(pin.gpio, { type: 'send', bytes: entry.bytes })}
					{@attach hint('Send again')}
				/>
			{:else}
				<CopyButton text={toHex(entry.bytes)} />
			{/if}
		</span>
	</div>
{:else}
	<EmptyState compact title={empty} class="px-2" />
{/each}
