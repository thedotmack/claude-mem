import { useCallback, useEffect, useState } from 'react';
import type { GoogleDriveStatusSnapshot } from '../../../shared/gdrive';
import { API_ENDPOINTS } from '../constants/api';

export interface GoogleDriveStatusResponse extends GoogleDriveStatusSnapshot {
  connecting?: boolean;
  connectError?: string | null;
}

export interface RemoteDriveBackup {
  id: string;
  name: string;
  deviceId: string;
  bytes: number;
  modifiedTime: string | null;
}

export function useGoogleDriveStatus(active: boolean) {
  const [status, setStatus] = useState<GoogleDriveStatusResponse | null>(null);
  const [snapshots, setSnapshots] = useState<RemoteDriveBackup[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch(API_ENDPOINTS.GDRIVE_STATUS);
      if (!res.ok) throw new Error(`Failed to load Google Drive status (${res.status})`);
      const data = (await res.json()) as GoogleDriveStatusResponse;
      setStatus(data);
      setError(null);
      if (data.configured) {
        const listRes = await fetch(API_ENDPOINTS.GDRIVE_BACKUP_LIST);
        if (listRes.ok) {
          const listData = (await listRes.json()) as { snapshots?: RemoteDriveBackup[] };
          setSnapshots(Array.isArray(listData.snapshots) ? listData.snapshots : []);
        }
      } else {
        setSnapshots([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
  }, [active, refresh]);

  useEffect(() => {
    if (!active || !status?.connecting) return;
    const timer = setInterval(() => {
      void refresh();
    }, 1500);
    return () => clearInterval(timer);
  }, [active, status?.connecting, refresh]);

  const connect = useCallback(async (clientId?: string, clientSecret?: string) => {
    setBusyAction('connect');
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, string> = {};
      if (clientId?.trim()) payload.clientId = clientId.trim();
      if (clientSecret?.trim()) payload.clientSecret = clientSecret.trim();
      const res = await fetch(API_ENDPOINTS.GDRIVE_CONNECT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { authUrl?: string; error?: string };
      if (!res.ok || !data.authUrl) {
        throw new Error(data.error ?? `Could not start Google sign-in (${res.status})`);
      }
      window.open(data.authUrl, '_blank', 'noopener,noreferrer');
      setNotice('Opened Google sign-in in a new tab. Complete authorization there to link your Drive.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  }, [refresh]);

  const disconnect = useCallback(async () => {
    setBusyAction('disconnect');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_ENDPOINTS.GDRIVE_DISCONNECT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Failed to disconnect (${res.status})`);
      setNotice('Google Drive disconnected. Local memories remain on this computer.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  }, [refresh]);

  const syncNow = useCallback(async () => {
    setBusyAction('sync');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_ENDPOINTS.GDRIVE_SYNC_RUN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { pushedOps?: number; pulledOps?: number; error?: string };
      if (!res.ok) throw new Error(data.error ?? `Drive sync failed (${res.status})`);
      setNotice(`Synced with Google Drive (pushed ${data.pushedOps ?? 0}, pulled ${data.pulledOps ?? 0}).`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  }, [refresh]);

  const backupNow = useCallback(async () => {
    setBusyAction('backup');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_ENDPOINTS.GDRIVE_BACKUP_RUN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { snapshot?: { name?: string }; error?: string };
      if (!res.ok) throw new Error(data.error ?? `Drive backup failed (${res.status})`);
      setNotice(`Uploaded ${data.snapshot?.name ?? 'snapshot'} to Google Drive.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  }, [refresh]);

  const restoreSnapshot = useCallback(async (fileId: string, name: string) => {
    setBusyAction(`restore:${fileId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_ENDPOINTS.GDRIVE_BACKUP_RESTORE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId, name }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? `Restore failed (${res.status})`);
      setNotice(data.message ?? 'Snapshot staged. Restart the worker to apply it.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  }, []);

  return {
    status,
    snapshots,
    isLoading,
    busyAction,
    error,
    notice,
    refresh,
    connect,
    disconnect,
    syncNow,
    backupNow,
    restoreSnapshot,
  };
}
