<script lang="ts">
	import { getLive } from '#lib/live.svelte.ts';
	import PinPage from './PinPage.svelte';

	let { data } = $props();
	const live = getLive();
	const pin = $derived(live.pins?.[data.gpio]);
</script>

{#if pin}
	{#key pin.gpio}<PinPage {pin} />{/key}
{/if}
