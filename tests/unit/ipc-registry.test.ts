import { describe, expect, it } from 'vitest';

import { EditCommandSchema } from '../../src/shared/commands/edit-command';
import { EVENT_SCHEMAS, INVOKE_CHANNELS, INVOKE_SCHEMAS } from '../../src/shared/ipc';

describe('IPC registry', () => {
  it('uses domain:action channel names', () => {
    for (const channel of Object.keys(INVOKE_CHANNELS)) {
      expect(channel).toMatch(/^[a-z]+:[a-zA-Z]+$/);
    }
  });

  it('empty-request channels reject unexpected fields (strict)', () => {
    expect(INVOKE_SCHEMAS['project:create'].request.safeParse({}).success).toBe(true);
    expect(INVOKE_SCHEMAS['project:create'].request.safeParse({ path: '/etc' }).success).toBe(
      false,
    );
  });

  it('validates edit commands at the boundary', () => {
    const request = INVOKE_SCHEMAS['edit:apply'].request;
    expect(request.safeParse({ command: { type: 'project.rename', name: 'Lisbon' } }).success).toBe(
      true,
    );
    expect(request.safeParse({ command: { type: 'project.rename', name: '   ' } }).success).toBe(
      false,
    );
    expect(request.safeParse({ command: { type: 'rm -rf', name: 'x' } }).success).toBe(false);
  });

  it('trims project names', () => {
    const parsed = EditCommandSchema.parse({ type: 'project.rename', name: '  Lisbon  ' });
    expect(parsed).toEqual({ type: 'project.rename', name: 'Lisbon' });
  });

  it('validates menu action events', () => {
    expect(EVENT_SCHEMAS['menu:action'].safeParse('edit.undo').success).toBe(true);
    expect(EVENT_SCHEMAS['menu:action'].safeParse('app.quit').success).toBe(false);
  });
});
