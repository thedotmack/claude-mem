import postgres from "postgres";
import type { SocketRegistry } from "./sockets";

const channel = "cmem_sync_heads";

/** One session-scoped LISTEN connection per hub. The writer proves the subscription
 * by round-tripping a nonce at setup. A disconnected listener invalidates every
 * socket it served. The next authenticated upgrade reopens the subscription. */
export class CommitNotifications {
	private readonly listener: postgres.Sql;
	private listening: Promise<void> | null = null;
	private probe: { nonce: string; acknowledge: () => void; fail: () => void } | null = null;
	generation = 0;

	constructor(url: string, private readonly writer: postgres.Sql, private readonly sockets: SocketRegistry,
		private readonly instanceId: string) {
		// postgres.js listen() transparently rejoins and masks disconnects. Feed
		// needs to close readers during that gap. Own the session and both callbacks.
		const options = {
			max: 1, idle_timeout: 0, max_lifetime: 0, connect_timeout: 10, fetch_types: false,
			onclose: () => {
				this.generation++;
				this.listening = null;
				this.probe?.fail();
				this.sockets.disconnectCommitReaders();
			},
			onnotify: (name: string, payload: string) => { if (name === channel) this.received(payload); },
		};
		this.listener = postgres(url, options);
	}

	async subscribe(): Promise<number> {
		const generation = this.generation;
		const subscription = this.listening ??= this.verify();
		try { await subscription; }
		catch (error) { if (this.listening === subscription) this.listening = null; throw error; }
		return generation;
	}

	close(): Promise<void> {
		return this.listener.end({ timeout: 5 });
	}

	private async verify(): Promise<void> {
		await this.listener.unsafe(`LISTEN ${channel}`);
		const nonce = "probe-" + crypto.randomUUID();
		let timeout: ReturnType<typeof setTimeout> | undefined;
		const acknowledged = new Promise<void>((resolve, reject) => {
			const fail = () => reject(new Error("Postgres commit subscription unavailable"));
			this.probe = { nonce, acknowledge: resolve, fail };
			timeout = setTimeout(fail, 3_000);
		});
		try { await Promise.all([acknowledged, this.writer.notify(channel, nonce)]); }
		finally {
			clearTimeout(timeout);
			if (this.probe?.nonce === nonce) this.probe = null;
		}
	}

	private received(payload: string): void {
		if (payload.startsWith("probe-")) {
			if (payload === this.probe?.nonce) this.probe.acknowledge();
			return;
		}
		try {
			const [key, epoch, head, writer] = JSON.parse(payload);
			if (writer === this.instanceId && head !== "0") return; // This process sends content frames itself.
			if (typeof key !== "string" || typeof epoch !== "string" || typeof head !== "string") return;
			if (!/^[0-9a-f]{64}$/.test(key) || !/^(?:0|[1-9]\d*)$/.test(epoch) || !/^(?:0|[1-9]\d*)$/.test(head)) return;
			this.sockets.advanceAccount(key, epoch, head);
		} catch { this.sockets.disconnectCommitReaders(); }
	}
}
