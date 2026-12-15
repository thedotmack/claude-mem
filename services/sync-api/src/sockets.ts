import { createHash } from "node:crypto";

/**
 * In-process advisory WebSocket registry. Frames are hints; HTTP is truth.
 */

/**
 * Close code for an advisory socket whose cached auth verdict has lapsed.
 * 4401 mirrors HTTP 401 in the application close-code range; clients already
 * reconnect on any close, and reconnecting re-authenticates.
 */
export const AUTH_EXPIRED_CLOSE_CODE = 4401;

const accountKey = (id: string) => createHash("sha256").update(id).digest("hex");

export interface RegisteredSocket {
	/** Opt-in to commit notices across Postgres hub instances. */
	commitNotices?: boolean;
	userId: string;
	deviceId: string;
	/**
	 * Epoch ms at which the verdict that authorized this socket expires. Past it
	 * the socket must not receive committed content.
	 */
	authExpiresAtMs: number;
	send: (data: string) => void;
	close: (code?: number, reason?: string) => void;
}

export class SocketRegistry {
	private readonly byUser = new Map<string, Set<RegisteredSocket>>();

	add(socket: RegisteredSocket): void {
		let set = this.byUser.get(accountKey(socket.userId));
		if (!set) {
			set = new Set();
			this.byUser.set(accountKey(socket.userId), set);
		}
		set.add(socket);
	}

	remove(socket: RegisteredSocket): void {
		const set = this.byUser.get(accountKey(socket.userId));
		if (!set) return;
		set.delete(socket);
		if (set.size === 0) this.byUser.delete(accountKey(socket.userId));
	}

	forUser(userId: string): RegisteredSocket[] {
		return [...(this.byUser.get(accountKey(userId)) ?? [])];
	}

	connectedDeviceIds(userId: string, now = Date.now()): Set<string> {
		const ids = new Set<string>();
		for (const socket of this.byUser.get(accountKey(userId)) ?? []) {
			// A socket past its verdict is no longer a live reader.
			if (socket.authExpiresAtMs <= now) continue;
			ids.add(socket.deviceId);
		}
		return ids;
	}

	advanceAccount(key: string, epoch: string, head: string): void {
		const sockets = this.byUser.get(key);
		if (!sockets) return;
		const frame = JSON.stringify({ type: "advance", epoch, head_seq: head });
		for (const socket of sockets) {
			if (!socket.commitNotices) continue;
			if (socket.authExpiresAtMs <= Date.now()) socket.close(AUTH_EXPIRED_CLOSE_CODE, "auth expired");
			else socket.send(frame);
		}
	}

	disconnectCommitReaders(): void {
		for (const sockets of this.byUser.values()) {
			for (const socket of sockets) if (socket.commitNotices) socket.close(1013, "commit subscription interrupted");
		}
	}

	closeUser(userId: string, reason = "sync-hub reset"): void {
		for (const socket of this.forUser(userId)) {
			try { socket.close(1000, reason); } catch { /* already closed */ }
		}
		this.byUser.delete(accountKey(userId));
	}
}
