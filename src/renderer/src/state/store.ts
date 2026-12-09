/**
 * Renderer state: a read-only mirror of the main-process project plus UI-only state.
 * Uses React's useSyncExternalStore; no extra dependency needed at this size.
 */
import { useSyncExternalStore } from 'react';

import type { AppError } from '../../../shared/errors';
import type { InvokeChannel, InvokeRequest, InvokeResponse } from '../../../shared/ipc';
import type { ProjectSnapshot } from '../../../shared/model/project';
import type { Result } from '../../../shared/result';

export interface Notice {
  readonly id: number;
  readonly message: string;
}

export interface AppState {
  /** False until the initial project:getCurrent call returns. */
  readonly ready: boolean;
  readonly project: ProjectSnapshot | null;
  readonly notices: readonly Notice[];
}

let state: AppState = { ready: false, project: null, notices: [] };
const listeners = new Set<() => void>();
let nextNoticeId = 1;

function setState(update: (previous: AppState) => AppState): void {
  state = update(state);
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getState(): AppState {
  return state;
}

export function useAppState<T>(select: (current: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

export function setProject(project: ProjectSnapshot | null): void {
  setState((previous) => ({ ...previous, ready: true, project }));
}

export function notify(error: AppError): void {
  const notice: Notice = { id: nextNoticeId++, message: error.message };
  setState((previous) => ({ ...previous, notices: [...previous.notices, notice] }));
}

export function dismissNotice(id: number): void {
  setState((previous) => ({
    ...previous,
    notices: previous.notices.filter((notice) => notice.id !== id),
  }));
}

/** Invokes a main-process channel and surfaces any error as a notice. */
export async function call<C extends InvokeChannel>(
  channel: C,
  request: InvokeRequest<C>,
): Promise<Result<InvokeResponse<C>>> {
  const result = await window.api.invoke(channel, request);
  if (!result.ok) {
    notify(result.error);
  }
  return result;
}

/** Connects the mirror to main. Call once at startup; returns a cleanup function. */
export function connectProjectMirror(): () => void {
  const unsubscribe = window.api.on('project:changed', setProject);
  void call('project:getCurrent', {}).then((result) => {
    setProject(result.ok ? result.value : null);
  });
  return unsubscribe;
}
