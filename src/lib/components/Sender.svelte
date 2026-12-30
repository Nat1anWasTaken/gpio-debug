<script lang="ts">
	import { Button, Segmented, Textarea } from '@cerulean-works/ui';
	import { ENCODINGS, encode, parseHex, toHex } from '#lib/encoding.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { MAX_SEND_BYTES, type PinState } from '#lib/pins.ts';
	import { keepPrefs, prefs } from '#lib/prefs.svelte.ts';
	import Pick from './Pick.svelte';

	let { pin }: { pin: PinState } = $props();
	const live = getLive();

	const ENDINGS = [
		{ value: 'none', label: 'No line ending' },
		{ value: 'lf', label: 'LF' },
		{ value: 'cr', label: 'CR' },
		{ value: 'crlf', label: 'CR LF' }
	] as const;
	const ENDING_TEXT = { none: '', lf: '\n', cr: '\r', crlf: '\r\n' };

	let text = $state('');
	let field = $state<HTMLTextAreaElement | null>(null);

	const most = $derived(pin.config?.mode === 'uart' ? MAX_SEND_BYTES.uart : MAX_SEND_BYTES.output);
	const message = $derived.by((): { bytes: number[]; error: string | null } => {
		if (!text) return { bytes: [], error: null };
		try {
			const bytes =
				prefs.format === 'hex'
					? parseHex(text)
					: encode(text + ENDING_TEXT[prefs.ending], prefs.encoding);
			const error = bytes.length > most ? `At most ${most} bytes at a time` : null;
			return { bytes, error };
		} catch (error) {
			return { bytes: [], error: (error as Error).message };
		}
	});
	const ready = $derived(message.bytes.length > 0 && !message.error && !pin.sending);

	$effect(() => {
		void [prefs.format, prefs.encoding, prefs.ending];
		keepPrefs();
	});

	async function send() {
		if (ready && (await live.act(pin.gpio, { type: 'send', bytes: message.bytes })))
			field?.select();
	}

	function keydown(e: KeyboardEvent) {
		// An Enter that picks a word in an input method is not a send.
		if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
		e.preventDefault();
		void send();
	}
</script>

<div class="grid gap-2">
	<div class="flex flex-wrap items-center gap-2">
		<Segmented
			bind:value={prefs.format}
			label="Write as"
			size="bar"
			options={[
				{ value: 'text', label: 'Text' },
				{ value: 'hex', label: 'Hex' }
			]}
		/>
		<Pick
			label="Encoding"
			value={prefs.encoding}
			options={ENCODINGS}
			onchange={(v) => (prefs.encoding = v)}
		/>
		{#if prefs.format === 'text'}
			<Pick
				label="Line ending"
				value={prefs.ending}
				options={ENDINGS}
				onchange={(v) => (prefs.ending = v)}
			/>
		{/if}
	</div>
	<Textarea
		bind:ref={field}
		bind:value={text}
		onkeydown={keydown}
		aria-label="Message"
		aria-invalid={message.error ? true : undefined}
		placeholder={prefs.format === 'hex' ? '48 65 6c 6c 6f' : 'Message'}
		class="max-h-60 font-mono"
		spellcheck="false"
		autocomplete="off"
	/>
	<div class="flex h-8 items-center gap-3">
		<span
			class={[
				'min-w-0 flex-1 truncate text-small',
				message.error ? 'text-destructive' : 'font-mono text-muted-foreground'
			]}
			role={message.error ? 'alert' : undefined}
		>
			{message.error ?? toHex(message.bytes.slice(0, 64))}
		</span>
		{#if message.bytes.length}
			<span class="flex-none text-small text-muted-foreground tabular-nums">
				{message.bytes.length}
				{message.bytes.length === 1 ? 'byte' : 'bytes'}
			</span>
		{/if}
		{#if pin.sending}
			<Button icon="square" onclick={() => live.act(pin.gpio, { type: 'stop' })}>Stop</Button>
		{:else}
			<Button variant="primary" disabled={!ready} onclick={send}>Send</Button>
		{/if}
	</div>
</div>
