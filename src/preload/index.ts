/**
 * The renderer's only door to the main process. Exposes a typed invoke/on pair derived from
 * src/shared/ipc.ts. Responses and events are validated here because ipcRenderer yields `any`.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { z } from 'zod';

import type { RendererApi } from '../shared/api';
import { appError } from '../shared/errors';
import { EVENT_SCHEMAS, INVOKE_SCHEMAS, IpcErrorSchema } from '../shared/ipc';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';

const Envelope = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), error: IpcErrorSchema }),
]);

async function invokeWith<S extends z.ZodType>(
  channel: string,
  request: unknown,
  responseSchema: S,
): Promise<Result<z.output<S>>> {
  const raw: unknown = await ipcRenderer.invoke(channel, request);
  const envelope = Envelope.safeParse(raw);
  if (!envelope.success) {
    return err(appError('INTERNAL', `Malformed response from ${channel}`));
  }
  if (!envelope.data.ok) {
    return err(envelope.data.error);
  }
  const value = responseSchema.safeParse(envelope.data.value);
  return value.success
    ? ok(value.data)
    : err(appError('INTERNAL', `Unexpected response shape from ${channel}`));
}

function subscribeWith<S extends z.ZodType>(
  channel: string,
  schema: S,
  listener: (payload: z.output<S>) => void,
): () => void {
  const handler = (_event: IpcRendererEvent, payload: unknown): void => {
    const parsed = schema.safeParse(payload);
    if (parsed.success) {
      listener(parsed.data);
    } else {
      console.error(`Dropped malformed ${channel} event`);
    }
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: RendererApi = {
  invoke: (channel, request) => invokeWith(channel, request, INVOKE_SCHEMAS[channel].response),
  on: (channel, listener) => subscribeWith(channel, EVENT_SCHEMAS[channel], listener),
};

contextBridge.exposeInMainWorld('api', api);
