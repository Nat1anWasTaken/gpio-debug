<script lang="ts">
	import {
		Button,
		EmptyState,
		Input,
		Label,
		Notice,
		Page,
		Segmented,
		Slider,
		hint
	} from '@cerulean-works/ui';
	import { page } from '$app/state';
	import ByteLog from '#lib/components/ByteLog.svelte';
	import EdgeLog from '#lib/components/EdgeLog.svelte';
	import Pick from '#lib/components/Pick.svelte';
	import Sender from '#lib/components/Sender.svelte';
	import Trace from '#lib/components/Trace.svelte';
	import { getLive } from '#lib/live.svelte.ts';
	import {
		BAUD_RANGE,
		COMMON_BAUDS,
		DEFAULT_CONFIG,
		HEADER_PIN,
		MAX_BIT_RATE,
		PWM_FREQUENCIES,
		isReserved,
		type Mode,
		type PinConfig,
		type PinState
	} from '#lib/pins.ts';

	let { pin }: { pin: PinState } = $props();
	const live = getLive();
	const config = $derived(pin.config);

	const MODES: { value: Mode; label: string }[] = [
		{ value: 'input', label: 'Input' },
		{ value: 'output', label: 'Output' },
		{ value: 'pwm', label: 'PWM' },
		{ value: 'uart', label: 'UART' }
	];

	// A <label> around a control would press its first button when the name is clicked.
	const FIELD = 'flex items-center gap-2';
	const NAME = 'text-small font-medium text-muted-foreground';

	const now = $derived(
		pin.func === 0 ? 'an input' : pin.func === 1 ? 'an output' : 'given to a built-in peripheral'
	);

	// A slider asks faster than the Pi answers: one request at a time, then the latest.
	let busy = false;
	let next: PinConfig | null = null;
	async function configure(wanted: PinConfig) {
		next = wanted;
		if (busy) return;
		busy = true;
		while (next) {
			const config: PinConfig = next;
			next = null;
			await live.act(pin.gpio, { type: 'configure', config });
		}
		busy = false;
	}

	/** A typed rate, held to what the field allows, so what it shows is what is in force. */
	function setRate(
		e: Event & { currentTarget: HTMLInputElement },
		current: number,
		make: (rate: number) => PinConfig
	) {
		const field = e.currentTarget;
		const typed = Math.round(field.valueAsNumber);
		if (!Number.isFinite(typed)) {
			field.value = String(current);
			return;
		}
		const rate = Math.min(Number(field.max), Math.max(Number(field.min), typed));
		field.value = String(rate);
		void configure(make(rate));
	}

	let duty = $state(0);
	let dragging = false;
	$effect(() => {
		if (config?.mode === 'pwm' && !dragging) duty = config.duty;
	});
	function setDuty(value: number) {
		if (config?.mode !== 'pwm' || !Number.isFinite(value)) return;
		duty = Math.min(100, Math.max(0, value));
		void configure({ ...config, duty });
	}

	const receivers = $derived([
		{ value: -1, label: `GPIO${pin.gpio} (same pin)` },
		...(live.pins ?? [])
			.filter(
				(p) =>
					p.gpio !== pin.gpio &&
					!isReserved(p.gpio) &&
					!p.config &&
					(p.owner ?? pin.gpio) === pin.gpio
			)
			.map((p) => ({ value: p.gpio, label: `GPIO${p.gpio}` }))
	]);
</script>

<Page title="GPIO{pin.gpio}">
	{#snippet badges()}
		<span class="text-body text-muted-foreground">header pin {HEADER_PIN[pin.gpio]}</span>
	{/snippet}
	{#snippet actions()}
		{#if config}
			<Button
				variant="quiet"
				size="bar"
				icon="rotate-ccw"
				disabled={pin.sending}
				onclick={() => live.act(pin.gpio, { type: 'release' })}
				{@attach hint('Put the pin back as it was')}
			>
				Release
			</Button>
		{/if}
	{/snippet}

	{#if isReserved(pin.gpio)}
		<EmptyState
			icon="lock"
			title="Reserved for identifying HATs"
			description="The Pi reads a HAT’s ID chip on GPIO0 and GPIO1, so their modes cannot be changed."
		/>
	{:else if pin.owner !== null}
		<EmptyState title="Receiving for GPIO{pin.owner}">
			{#snippet actions()}
				<Button href="/pin/{pin.owner}{page.url.search}">Open GPIO{pin.owner}</Button>
			{/snippet}
		</EmptyState>
	{:else}
		<div class="grid gap-6">
			{#if pin.usedBy}
				<Notice tone="warn">
					The kernel is using this pin for {pin.usedBy}. Changing it here interrupts that.
				</Notice>
			{/if}

			<div class="flex flex-wrap items-center gap-x-6 gap-y-3">
				<Segmented
					bind:value={
						() => (config?.mode ?? '') as Mode,
						(mode) => mode !== config?.mode && configure(DEFAULT_CONFIG[mode])
					}
					label="Mode"
					options={MODES}
					disabled={pin.sending}
				/>
				{#if config?.mode === 'input'}
					<div class={FIELD}>
						<span class={NAME}>Pull</span>
						<Segmented
							bind:value={() => config.pull, (pull) => configure({ ...config, pull })}
							label="Pull"
							size="bar"
							options={[
								{ value: 'off', label: 'Off' },
								{ value: 'up', label: 'Up' },
								{ value: 'down', label: 'Down' }
							]}
						/>
					</div>
				{:else if config?.mode === 'output'}
					<div class={FIELD}>
						<span class={NAME}>Level</span>
						<Segmented
							bind:value={
								() => (pin.level ? '1' : '0'),
								(level) => live.act(pin.gpio, { type: 'write', level: level === '1' ? 1 : 0 })
							}
							label="Level"
							size="bar"
							disabled={pin.sending}
							options={[
								{ value: '0', label: 'Low' },
								{ value: '1', label: 'High' }
							]}
						/>
					</div>
					<div class={FIELD}>
						<Label for="bit-rate">Bits per second</Label>
						<Input
							id="bit-rate"
							type="number"
							min={1}
							max={MAX_BIT_RATE}
							value={config.bitRate}
							class="h-7 w-24"
							onchange={(e) => setRate(e, config.bitRate, (bitRate) => ({ ...config, bitRate }))}
						/>
					</div>
				{:else if config?.mode === 'pwm'}
					<div class={FIELD}>
						<span class={NAME}>Frequency</span>
						<Pick
							label="Frequency"
							value={config.frequency}
							options={PWM_FREQUENCIES.map((f) => ({ value: f, label: `${f} Hz` }))}
							onchange={(frequency) => configure({ ...config, frequency })}
						/>
					</div>
				{:else if config?.mode === 'uart'}
					<div class={FIELD}>
						<Label for="baud">Baud</Label>
						<Input
							id="baud"
							type="number"
							min={BAUD_RANGE.min}
							max={BAUD_RANGE.max}
							value={config.baud}
							list="bauds"
							class="h-7 w-24"
							onchange={(e) => setRate(e, config.baud, (baud) => ({ ...config, baud }))}
						/>
						<datalist id="bauds">
							{#each COMMON_BAUDS as baud (baud)}<option value={baud}></option>{/each}
						</datalist>
					</div>
					<div class={FIELD}>
						<span class={NAME}>Receive on</span>
						<Pick
							label="Receive on"
							value={config.rx ?? -1}
							options={receivers}
							disabled={pin.sending}
							onchange={(rx) => configure({ ...config, rx: rx === -1 ? null : rx })}
						/>
					</div>
				{/if}
			</div>

			{#if !config}
				<p class="text-body text-muted-foreground">
					Now {now}, {pin.level ? 'high' : 'low'}. Choosing a mode takes it over.
				</p>
			{:else if config.mode === 'pwm'}
				<div class="flex max-w-lg items-center gap-4">
					<Label for="duty">Duty</Label>
					<Slider
						type="single"
						bind:value={() => duty, (v: number) => ((dragging = true), setDuty(v))}
						onValueCommit={() => (dragging = false)}
						min={0}
						max={100}
						step={1}
						aria-label="Duty"
						class="h-7"
					/>
					<div class="flex w-28 flex-none items-center gap-1.5">
						<Input
							id="duty"
							type="number"
							min={0}
							max={100}
							step={0.1}
							value={duty}
							class="h-7"
							onchange={(e) => setDuty(e.currentTarget.valueAsNumber)}
						/>
						<span class="text-body text-muted-foreground">%</span>
					</div>
				</div>
			{:else}
				{#if config.mode !== 'input'}<Sender {pin} />{/if}
				<Trace />
				<section>
					<div class="flex h-9 items-center justify-between border-b border-divider px-2">
						<h2 class="text-body font-medium">{config.mode === 'input' ? 'Changes' : 'Bytes'}</h2>
						<Button variant="quiet" size="sm" onclick={() => live.clear()}>Clear</Button>
					</div>
					{#if config.mode === 'input'}<EdgeLog />{:else}<ByteLog {pin} />{/if}
				</section>
			{/if}
		</div>
	{/if}
</Page>
