import { error } from '@sveltejs/kit';
import { GPIOS } from '#lib/pins.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
	const gpio = Number(params.gpio);
	if (!GPIOS.includes(gpio)) error(404, 'No such pin');
	return { gpio };
};
