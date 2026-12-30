<script lang="ts">
	import './layout.css';
	import {
		EmptyState,
		HintLayer,
		Keymap,
		KeyboardLayer,
		Sidebar,
		SidebarState,
		SidebarToggle,
		Toaster,
		setKeymap,
		setSidebar
	} from '@cerulean-works/ui';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Live, setLive } from '#lib/live.svelte.ts';
	import type { PinState } from '#lib/pins.ts';

	let { children } = $props();

	setKeymap(new Keymap({ navigate: (href) => void goto(href) }));
	const sidebar = setSidebar(new SidebarState({ key: 'gpio-debug' }));
	const live = setLive(new Live());

	const open = $derived(page.params.gpio === undefined ? null : Number(page.params.gpio));
	$effect(() => {
		live.open(open);
		sidebar.chosen();
	});
	onMount(() => () => live.close());

	const NAMES = { input: 'Input', output: 'Output', pwm: 'PWM', uart: 'UART' };
	const doing = (pin: PinState) =>
		pin.owner !== null ? 'UART RX' : pin.config ? NAMES[pin.config.mode] : '';
</script>

<svelte:head><title>{open === null ? 'GPIO' : `GPIO${open}`}</title></svelte:head>

<div class="flex h-dvh">
	<Sidebar path={page.url.pathname} label="Pins">
		{#snippet header()}
			<span class="flex-1 px-1 text-body font-medium">GPIO</span>
			<SidebarToggle />
		{/snippet}
		<ul class="grid gap-px">
			{#each live.pins ?? [] as pin (pin.gpio)}
				<li>
					<a
						href="/pin/{pin.gpio}"
						aria-current={open === pin.gpio ? 'page' : undefined}
						class="flex h-7 items-center gap-2 rounded-md px-2 text-body hover:bg-sidebar-accent/60 aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium"
					>
						<span class="flex-1 truncate">GPIO{pin.gpio}</span>
						<span class="text-small text-muted-foreground">{doing(pin)}</span>
						<span
							class={[
								'w-8 text-right text-small font-normal',
								pin.level ? 'text-link' : 'text-muted-foreground'
							]}
						>
							{pin.level ? 'High' : 'Low'}
						</span>
					</a>
				</li>
			{/each}
		</ul>
	</Sidebar>
	<main class="flex min-w-0 flex-1 flex-col">
		{#if !live.online}
			<EmptyState
				icon="unplug"
				tone="error"
				title="The Pi is not answering"
				description="This page reconnects by itself."
				class="m-auto"
			/>
		{:else if !live.connected}
			<EmptyState
				icon="unplug"
				tone="error"
				title="pigpiod is not running"
				description="Start it on the Pi: sudo systemctl start pigpiod"
				class="m-auto"
			/>
		{:else if live.pins}
			{@render children()}
		{/if}
	</main>
</div>

<KeyboardLayer />
<HintLayer />
<Toaster />
