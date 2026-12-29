import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  status: number;
  field?: string;
  existing?: { id: string; name: string };
  needsCode?: boolean;
  constructor(status: number, body: any) {
    super(body?.error ?? 'The server could not be reached. Try again.');
    this.status = status;
    this.field = body?.field;
    this.existing = body?.existing;
    this.needsCode = body?.needsCode;
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, null);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(response.status, data);
  }
  return data;
}

/** Loads a path and reloads on demand. Keeps showing old data while newer data loads. */
export function useData<T = any>(path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (path === null) return;
    const ticket = ++latest.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await api<T>('GET', path);
      // A slow earlier answer must not replace a newer one.
      if (ticket === latest.current) setState({ data, loading: false });
    } catch (error) {
      if (ticket === latest.current) setState((s) => ({ ...s, error: (error as Error).message, loading: false }));
    }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  return { ...state, reload };
}
