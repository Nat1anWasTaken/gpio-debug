<script lang="ts" generics="V extends string | number">
	import { Select } from '@cerulean-works/ui';

	interface Props {
		value: V;
		options: readonly { value: V; label: string }[];
		label: string;
		disabled?: boolean;
		class?: string;
		onchange: (value: V) => void;
	}
	let { value, options, label, disabled = false, class: className, onchange }: Props = $props();

	const items = $derived(options.map((o) => ({ value: String(o.value), label: o.label })));
	const choose = (key: string) => {
		const option = options.find((o) => String(o.value) === key);
		if (option && option.value !== value) onchange(option.value);
	};
</script>

<Select.Root type="single" value={String(value)} onValueChange={choose} {items} {disabled}>
	<Select.Trigger size="bar" aria-label={label} class={className} />
	<Select.Content>
		{#each items as item (item.value)}
			<Select.Item value={item.value} label={item.label} />
		{/each}
	</Select.Content>
</Select.Root>
