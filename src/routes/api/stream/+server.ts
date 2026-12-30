import { GPIOS } from '#lib/pins.ts';
import { getHub } from '#lib/server/hub.ts';
import type { RequestHandler } from './$types';

/** Server-sent events: every pin's state, and one pin's edges and bytes as they happen. */
export const GET: RequestHandler = ({ url }) => {
	const asked = url.searchParams.get('pin');
	const gpio = asked !== null && GPIOS.includes(Number(asked)) ? Number(asked) : null;
	let leave = () => {};
	const stream = new ReadableStream<string>(
		{
			start(controller) {
				leave = getHub().subscribe({
					gpio,
					send(event, data) {
						// A page that has stopped reading is let go; its EventSource reconnects.
						if ((controller.desiredSize ?? 0) < -200) {
							leave();
							controller.close();
							return;
						}
						controller.enqueue(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
					}
				});
			},
			cancel: () => leave()
		},
		{ highWaterMark: 16 }
	).pipeThrough(new TextEncoderStream());
	return new Response(stream, {
		headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }
	});
};
