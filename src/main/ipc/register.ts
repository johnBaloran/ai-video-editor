/**
 * Typed IPC handler registration (docs/ARCHITECTURE.md §3). Requests are validated against the
 * shared registry before any handler runs; handlers return Result values; thrown errors are
 * converted to AppError so no stack trace ever reaches the renderer.
 */
import { ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import type { z } from 'zod';

import { appError, toAppError } from '../../shared/errors';
import { INVOKE_CHANNELS, INVOKE_SCHEMAS } from '../../shared/ipc';
import type { InvokeChannel, InvokeResponse, ParsedInvokeRequest } from '../../shared/ipc';
import { err } from '../../shared/result';
import type { Result } from '../../shared/result';

export type InvokeHandler<C extends InvokeChannel> = (
  request: ParsedInvokeRequest<C>,
  event: IpcMainInvokeEvent,
) => Promise<Result<InvokeResponse<C>>>;

/** One handler per channel — a missing channel is a compile error. */
export type InvokeHandlers = { readonly [C in InvokeChannel]: InvokeHandler<C> };

function isInvokeChannel(name: string): name is InvokeChannel {
  return Object.hasOwn(INVOKE_CHANNELS, name);
}

function registerOne<S extends z.ZodType, R>(
  channel: string,
  requestSchema: S,
  handler: (request: z.output<S>, event: IpcMainInvokeEvent) => Promise<Result<R>>,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  ipcMain.handle(channel, async (event, raw: unknown): Promise<Result<R>> => {
    if (!isTrustedSender(event)) {
      return err(appError('VALIDATION', 'Request rejected: untrusted sender'));
    }
    const parsed = requestSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return err(appError('VALIDATION', `Invalid request for ${channel}`));
    }
    try {
      return await handler(parsed.data, event);
    } catch (caught) {
      console.error(`[ipc] ${channel} failed`, caught);
      return err(toAppError(caught));
    }
  });
}

function registerChannel<C extends InvokeChannel>(
  channel: C,
  handlers: Pick<InvokeHandlers, C>,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  registerOne(channel, INVOKE_SCHEMAS[channel].request, handlers[channel], isTrustedSender);
}

export function registerInvokeHandlers(
  handlers: InvokeHandlers,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  for (const name of Object.keys(INVOKE_CHANNELS)) {
    if (isInvokeChannel(name)) {
      registerChannel(name, handlers, isTrustedSender);
    }
  }
}
