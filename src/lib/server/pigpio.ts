import { connect, type Socket } from 'node:net';

/** Command numbers from /usr/include/pigpio.h. */
export const CMD = {
	MODES: 0, MODEG: 1, PUD: 2, READ: 3, WRITE: 4, PWM: 5, PRS: 6, PFS: 7, BR1: 10, TICK: 16,
	NB: 19, WVCLR: 27, WVAG: 28, WVAS: 29, WVBSY: 32, WVHLT: 33, WVCRE: 49, WVTX: 51, NOIB: 99
} as const;

const UNSIGNED: number[] = [CMD.BR1, CMD.TICK];

function open(): Promise<Socket> {
	return new Promise((resolve, reject) => {
		// Not 127.0.0.1: `pigpiod -l` listens on ::1 alone.
		const socket = connect({ host: 'localhost', port: 8888 });
		socket.setNoDelay(true);
		socket.once('error', reject);
		socket.once('connect', () => {
			socket.off('error', reject);
			resolve(socket);
		});
	});
}

/** Cuts a stream into fixed-size records. */
function records(size: number, each: (record: Buffer) => void) {
	let rest: Buffer = Buffer.alloc(0);
	return (chunk: Buffer) => {
		rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
		let at = 0;
		for (; rest.length - at >= size; at += size) each(rest.subarray(at, at + size));
		rest = rest.subarray(at);
	};
}

function packet(cmd: number, p1: number, p2: number, extension?: Buffer): Buffer {
	const head = Buffer.alloc(16);
	head.writeUInt32LE(cmd, 0);
	head.writeUInt32LE(p1 >>> 0, 4);
	head.writeUInt32LE(p2 >>> 0, 8);
	head.writeUInt32LE(extension?.length ?? 0, 12);
	return extension ? Buffer.concat([head, extension]) : head;
}

interface Waiting {
	cmd: number;
	resolve: (value: number) => void;
	reject: (error: Error) => void;
}

/** pigpiod's socket protocol: one connection for commands, one that streams level changes. */
export class Pigpio {
	#waiting: Waiting[] = [];
	#closed = false;

	private constructor(
		private readonly commands: Socket,
		private readonly notify: Socket,
		private handle: number
	) {}

	static async open(
		onReport: (tick: number, levels: number) => void,
		onClose: () => void
	): Promise<Pigpio> {
		const commands = await open();
		const notify = await open().catch((error) => {
			commands.destroy();
			throw error;
		});
		const self = new Pigpio(commands, notify, -1);
		const close = () => {
			if (self.#closed) return;
			self.#closed = true;
			commands.destroy();
			notify.destroy();
			for (const w of self.#waiting.splice(0)) w.reject(new Error('pigpiod is not running'));
			onClose();
		};
		for (const socket of [commands, notify]) {
			socket.on('error', close);
			socket.on('close', close);
		}
		commands.on(
			'data',
			records(16, (r) => {
				const w = self.#waiting.shift();
				if (!w) return;
				const result = UNSIGNED.includes(w.cmd) ? r.readUInt32LE(12) : r.readInt32LE(12);
				if (result < 0) w.reject(new Error(`pigpio refused command ${w.cmd} (error ${result})`));
				else w.resolve(result);
			})
		);
		await new Promise<void>((resolve) => {
			const report = records(12, (r) => {
				// Flagged records are keep-alives and watchdogs, not level changes.
				if (r.readUInt16LE(2) === 0) onReport(r.readUInt32LE(4), r.readUInt32LE(8));
			});
			let head: Buffer = Buffer.alloc(0);
			notify.on('data', (chunk: Buffer) => {
				if (self.handle >= 0) return report(chunk);
				head = Buffer.concat([head, chunk]);
				if (head.length < 16) return;
				self.handle = head.readInt32LE(12);
				if (head.length > 16) report(head.subarray(16));
				resolve();
			});
			notify.once('close', () => resolve());
			notify.write(packet(CMD.NOIB, 0, 0));
		});
		return self;
	}

	run(cmd: number, p1 = 0, p2 = 0, extension?: Buffer): Promise<number> {
		if (this.#closed) return Promise.reject(new Error('pigpiod is not running'));
		return new Promise((resolve, reject) => {
			this.#waiting.push({ cmd, resolve, reject });
			this.commands.write(packet(cmd, p1, p2, extension));
		});
	}

	/** Streams changes of the pins whose bits are set, and of no others. */
	watch(mask: number): Promise<number> {
		return this.run(CMD.NB, this.handle, mask);
	}
}
