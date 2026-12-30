import { json } from '@sveltejs/kit';
import { GPIOS, type PinAction } from '#lib/pins.ts';
import { PinError, getHub } from '#lib/server/hub.ts';
import type { RequestHandler } from './$types';

const isByte = (b: unknown) => Number.isInteger(b) && (b as number) >= 0 && (b as number) <= 255;

function act(gpio: number, action: PinAction): Promise<void> {
	const hub = getHub();
	switch (action?.type) {
		case 'configure':
			if (!['input', 'output', 'pwm', 'uart'].includes(action.config?.mode)) break;
			return hub.configure(gpio, action.config);
		case 'write':
			if (action.level !== 0 && action.level !== 1) break;
			return hub.write(gpio, action.level);
		case 'send':
			if (!Array.isArray(action.bytes) || !action.bytes.every(isByte)) break;
			return hub.send(gpio, action.bytes);
		case 'stop':
			return hub.stop(gpio);
		case 'release':
			return hub.release(gpio);
	}
	throw new PinError('The request was not understood');
}

export const POST: RequestHandler = async ({ params, request }) => {
	const gpio = Number(params.gpio);
	if (!GPIOS.includes(gpio)) return json({ message: 'No such pin' }, { status: 404 });
	// JSON only: a page on another site cannot send it here without the browser asking first.
	if (!request.headers.get('content-type')?.startsWith('application/json'))
		return json({ message: 'Send JSON' }, { status: 415 });
	try {
		await act(gpio, await request.json());
		return json({});
	} catch (error) {
		if (!(error instanceof PinError)) console.error(error);
		const message = error instanceof Error ? error.message : 'Something went wrong';
		return json({ message }, { status: error instanceof PinError ? 409 : 500 });
	}
};
