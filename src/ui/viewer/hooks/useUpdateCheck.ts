import { useCallback, useEffect, useRef, useState } from 'react';
import { UPDATE_CHECK_STATUSES, type UpdateCheckResult } from '../../update-check-contract';
import { API_ENDPOINTS } from '../constants/api';

export type UpdateCheckViewState =
  | { phase: 'idle'; result: null; error: null; currentVersion: null }
  | { phase: 'checking'; result: UpdateCheckResult | null; error: null; currentVersion: string | null }
  | { phase: 'ready'; result: UpdateCheckResult; error: null; currentVersion: string }
  | { phase: 'error'; result: UpdateCheckResult | null; error: string; currentVersion: string | null };

function isUpdateCheckResult(value: unknown): value is UpdateCheckResult {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Partial<UpdateCheckResult>;
  return (
    typeof obj.status === 'string'
    && (UPDATE_CHECK_STATUSES as readonly string[]).includes(obj.status)
    && typeof obj.currentVersion === 'string'
    && typeof obj.latestVersion === 'string'
    && typeof obj.updateAvailable === 'boolean'
    && typeof obj.releaseUrl === 'string'
    && typeof obj.updateCommand === 'string'
  );
}

export function useUpdateCheck() {
  const [state, setState] = useState<UpdateCheckViewState>({
    phase: 'idle',
    result: null,
    error: null,
    currentVersion: null,
  });
  const seqRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  const check = useCallback(async (force = false) => {
    const seq = ++seqRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setState((prev) => ({
      phase: 'checking',
      result: prev.result,
      error: null,
      currentVersion: prev.currentVersion,
    }));

    const url = force ? `${API_ENDPOINTS.VERSION_CHECK}?force=true` : API_ENDPOINTS.VERSION_CHECK;
    try {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
      const text = await response.text();
      let payload: unknown = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = null;
        }
      }
      if (seq !== seqRef.current) return;

      if (!response.ok) {
        const errObj = payload && typeof payload === 'object' ? payload as { error?: unknown; currentVersion?: unknown } : null;
        const message = typeof errObj?.error === 'string' && errObj.error.trim()
          ? errObj.error.trim()
          : `HTTP ${response.status}`;
        const currentVersion = typeof errObj?.currentVersion === 'string' ? errObj.currentVersion : null;
        setState((prev) => ({
          phase: 'error',
          result: prev.result,
          error: message,
          currentVersion: currentVersion ?? prev.currentVersion,
        }));
        return;
      }

      if (!isUpdateCheckResult(payload)) {
        setState((prev) => ({
          phase: 'error',
          result: prev.result,
          error: 'Unexpected response from /api/version/check',
          currentVersion: prev.currentVersion,
        }));
        return;
      }

      setState({
        phase: 'ready',
        result: payload,
        error: null,
        currentVersion: payload.currentVersion,
      });
    } catch (error: unknown) {
      if (seq !== seqRef.current || controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      setState((prev) => ({
        phase: 'error',
        result: prev.result,
        error: message,
        currentVersion: prev.currentVersion,
      }));
    }
  }, []);

  return { state, check };
}
