import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  dropMedia,
  launchApp,
  makeCard,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
} from './helpers';

/** A minimal MCP client over stdio (newline-delimited JSON-RPC), as Claude Code would speak. */
function mcp(process: ChildProcessWithoutNullStreams): {
  request: (method: string, params?: unknown) => Promise<unknown>;
  notify: (method: string) => void;
} {
  let nextId = 1;
  const waiting = new Map<number, (result: unknown) => void>();
  let buffered = '';
  process.stdout.on('data', (chunk: Buffer) => {
    buffered += chunk.toString();
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) {
      const message: unknown = JSON.parse(line);
      if (
        typeof message === 'object' &&
        message !== null &&
        'id' in message &&
        typeof message.id === 'number'
      ) {
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
      }
    }
  });
  return {
    request: (method, params = {}) =>
      new Promise((resolve) => {
        const id = nextId++;
        waiting.set(id, resolve);
        process.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      }),
    notify: (method) => {
      process.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
    },
  };
}

/** The text a tool call returned (and whether it was an error). */
function toolText(reply: unknown): { text: string; isError: boolean } {
  const result =
    typeof reply === 'object' &&
    reply !== null &&
    'result' in reply &&
    typeof reply.result === 'object'
      ? reply.result
      : null;
  const content =
    result !== null && 'content' in result && Array.isArray(result.content) ? result.content : [];
  const first: unknown = content[0];
  const text =
    typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string'
      ? first.text
      : '';
  const isError = result !== null && 'isError' in result && result.isError === true;
  return { text, isError };
}

test('Claude Code proposes through the bridge; nothing changes until approved; applied as one undo step', async () => {
  test.setTimeout(120_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Bridge'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  await waitForBackgroundTasks(page);
  await dropMedia(page, 'DJI_0001.MP4', 'lane-V1', { x: 4, y: 20 });
  const timeline = page.getByTestId('timeline');
  const clip = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });

  // Off by default; turning it on shows the command that registers the bridge.
  await expect(page.getByTestId('assistant-panel')).toContainText('Connect Claude Code');
  await sendMenuAction(app, 'app.settings');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const allow = settings.getByRole('checkbox', { name: 'Allow Claude Code to connect' });
  await expect(allow).not.toBeChecked();
  await allow.check();
  await expect(settings.getByTestId('bridge-status')).toContainText('Listening');
  const preferences = settings.getByLabel('Editing preferences');
  await preferences.fill('Warm colour. Never use shaky shots.');
  await preferences.blur();
  const command = (await settings.getByTestId('bridge-command').textContent()) ?? '';
  const quoted = [...command.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? '');
  const [, script = '', socket = '', token = ''] = quoted;
  expect(script).toMatch(/mcp-bridge\.js$/);
  await settings.getByRole('button', { name: 'Done' }).click();

  // Start the real bridge the way Claude Code would, and talk MCP to it.
  const electronPath = await app.evaluate(() => process.execPath);
  const bridge = spawn(electronPath, [script, '--socket', socket, '--token', token], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  try {
    const client = mcp(bridge);
    await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'e2e', version: '1' },
    });
    client.notify('notifications/initialized');
    const tools = JSON.stringify(await client.request('tools/list'));
    for (const name of [
      'get_project',
      'get_frames',
      'save_shot_descriptions',
      'transcribe',
      'get_request',
      'get_timeline',
      'propose_edits',
      'get_proposal',
      'get_command_reference',
    ]) {
      expect(tools).toContain(name);
    }
    const project = toolText(
      await client.request('tools/call', { name: 'get_project', arguments: {} }),
    );
    expect(project.isError).toBe(false);
    const sequenceId = /"id": "([0-9a-f-]{36})"/.exec(project.text)?.[1] ?? '';
    const timelineText = toolText(
      await client.request('tools/call', { name: 'get_timeline', arguments: { sequenceId } }),
    ).text;
    expect(timelineText).toContain('DJI_0001.MP4');
    const clipId = /"id": "([0-9a-f-]{36})",\s*"trackId"/.exec(timelineText)?.[1] ?? '';

    // Claude can look at the footage: small JPEGs, labelled with their frames.
    const media = toolText(
      await client.request('tools/call', { name: 'list_media', arguments: {} }),
    );
    expect(media.text).toContain('"folder": "card"');
    const mediaId =
      /"id": "([0-9a-f-]{36})",\s*"fileName": "DJI_0001.MP4"/.exec(media.text)?.[1] ?? '';
    const framesReply = await client.request('tools/call', {
      name: 'get_frames',
      arguments: { mediaId, count: 3 },
    });
    const blocks = JSON.stringify(framesReply);
    expect(blocks.match(/"type":"image"/g)).toHaveLength(3);
    expect(blocks).toContain('"mimeType":"image/jpeg"');
    expect(blocks).toContain('"data":"/9j/'); // JPEG data
    expect(blocks).toMatch(/Frame \d+ \(00:00:/);

    // Claude describes what it saw: it waits for the user's OK, then it's searchable.
    const saving = client.request('tools/call', {
      name: 'save_shot_descriptions',
      arguments: {
        mediaId,
        descriptions: [{ from: 0, to: 30, text: 'Colour test pattern with a moving bar' }],
        why: 'So you can search for it',
      },
    });
    const card = page.getByRole('article', { name: /^Request: Save 1 description/ });
    await expect(card).toContainText('DJI_0001.MP4');
    await card.getByRole('button', { name: 'Allow' }).click();
    const saved = toolText(await saving);
    expect(saved.text).toContain('"status": "allowed"');
    await page.getByLabel('Search media').fill('moving bar');
    await expect(
      page.getByRole('region', { name: 'Moments in your footage' }).getByRole('button'),
    ).toHaveCount(1);
    await page.getByLabel('Search media').fill('');

    // Denied: nothing runs, and Claude is told.
    const analysing = client.request('tools/call', {
      name: 'analyse_shots',
      arguments: { mediaIds: [mediaId], why: 'To find cut points' },
    });
    await page
      .getByRole('article', { name: /^Request: Analyse the shots/ })
      .getByRole('button', { name: 'Deny' })
      .click();
    expect(toolText(await analysing).text).toContain('"status": "denied"');
    await expect(page.getByRole('region', { name: 'Requests' })).toContainText(
      'Denied · Analyse the shots in 1 clip on this Mac',
    );

    // "Run straight away": no card, done at once.
    await sendMenuAction(app, 'app.settings');
    await settings.getByLabel('When Claude asks to run a job').selectOption('run');
    await settings.getByRole('button', { name: 'Done' }).click();
    const vocabulary = toolText(
      await client.request('tools/call', {
        name: 'update_vocabulary',
        arguments: { words: ['kuya', 'Belém'], why: 'Names in the vlog' },
      }),
    );
    expect(vocabulary.text).toContain('kuya, Belém');

    // "Apply straight away" (opt-in): a valid edit applies at once, as one undo step.
    const clipLength = async (): Promise<number> => {
      const text = toolText(
        await client.request('tools/call', { name: 'get_timeline', arguments: { sequenceId } }),
      ).text;
      return Number(new RegExp(`"id": "${clipId}"[\\s\\S]*?"duration": (\\d+)`).exec(text)?.[1]);
    };
    const before = await clipLength();
    await sendMenuAction(app, 'app.settings');
    await settings.getByLabel('Claude’s edits').selectOption('auto');
    await expect(settings).toContainText('a timeline change is one ⌘Z');
    await settings.getByRole('button', { name: 'Done' }).click();
    const straight = toolText(
      await client.request('tools/call', {
        name: 'propose_edits',
        arguments: {
          title: 'Trim it now',
          explanation: '',
          items: [
            {
              command: {
                type: 'timeline.trim',
                sequenceId,
                clipId,
                edge: 'end',
                delta: -5,
                ripple: false,
              },
              why: '',
            },
          ],
        },
      }),
    );
    expect(straight.text).toContain('One ⌘Z undoes all of it');
    expect(await clipLength()).toBe(before - 5);
    await expect(page.getByRole('region', { name: 'AI history' })).toContainText(
      'Applied · Trim it now',
    );
    await sendMenuAction(app, 'edit.undo');
    await expect.poll(clipLength).toBe(before);
    await sendMenuAction(app, 'app.settings');
    await settings.getByLabel('Claude’s edits').selectOption('review'); // back to approving
    await settings.getByRole('button', { name: 'Done' }).click();

    // An invalid proposal comes back with reasons and isn't queued.
    const bad = toolText(
      await client.request('tools/call', {
        name: 'propose_edits',
        arguments: {
          title: 'Bad',
          explanation: '',
          items: [{ command: { type: 'timeline.restore', sequenceId, patch: {} }, why: '' }],
        },
      }),
    );
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Not queued/);

    const proposed = toolText(
      await client.request('tools/call', {
        name: 'propose_edits',
        arguments: {
          title: 'Tighten the clip',
          explanation: 'End a second earlier.',
          items: [
            {
              command: {
                type: 'timeline.trim',
                sequenceId,
                clipId,
                edge: 'end',
                delta: -30,
                ripple: false,
              },
              why: 'Nothing happens in the last second',
            },
          ],
        },
      }),
    );
    expect(proposed.isError).toBe(false);
    const proposalId = /"proposalId": "([0-9a-f-]{36})"/.exec(proposed.text)?.[1] ?? '';

    // It waits in the Assistant panel; the timeline hasn't changed.
    const card1 = page.getByRole('article', { name: 'Proposal: Tighten the clip' });
    await expect(card1).toContainText('Trim · DJI_0001.MP4');
    await expect(card1).toContainText('Nothing happens in the last second');
    await clip.first().click();
    const inspector = page.getByTestId('clip-inspector');
    await expect(inspector).toContainText('00:00:03:00');

    // Change the proposed value before approving: trim half as much.
    await card1.getByRole('button', { name: 'Edit change 1' }).click();
    const editor = card1.getByRole('group', { name: 'Edit change 1' });
    await expect(editor.getByLabel('Change (frames)')).toHaveValue('-30');
    await editor.getByLabel('Change (frames)').fill('-15');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toHaveCount(0);

    // Approve, preview (not saved), apply (one undo step).
    await card1.getByRole('button', { name: 'Approve change 1' }).click();
    await card1.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByTestId('assistant-panel').getByRole('status')).toContainText(
      'Previewing',
    );
    await card1.getByRole('button', { name: 'Stop preview' }).click();
    await card1.getByRole('button', { name: 'Apply 1 change' }).click();
    await expect(page.getByText('Applied “Tighten the clip” — undo with ⌘Z.')).toBeVisible();
    await clip.first().click();
    await expect(inspector).toContainText('00:00:02:15');
    await expect(page.getByRole('region', { name: 'AI history' })).toContainText(
      'Applied · Tighten the clip',
    );
    const status = toolText(
      await client.request('tools/call', { name: 'get_proposal', arguments: { proposalId } }),
    ).text;
    expect(status).toContain('"status": "applied"');
    await sendMenuAction(app, 'edit.undo');
    await clip.first().click();
    await expect(inspector).toContainText('00:00:03:00');

    // Style memory: the user's preferences and what they decided come back to Claude.
    const style = toolText(
      await client.request('tools/call', { name: 'get_style_memory', arguments: {} }),
    ).text;
    expect(style).toContain('Never use shaky shots.');
    expect(style).toContain('applied: Tighten the clip');

    // Notes: a marker's note with the clip under it.
    await page.getByRole('tab', { name: 'Timeline' }).click();
    await timeline.getByTestId('timeline-ruler').click({ position: { x: 21, y: 10 } });
    await page.keyboard.press('Shift+M');
    await page.getByLabel('Marker note').fill('too long here');
    await page.getByLabel('Marker note').blur();
    const notes = toolText(
      await client.request('tools/call', { name: 'get_notes', arguments: { sequenceId } }),
    ).text;
    expect(notes).toContain('too long here');
    expect(notes).toContain('DJI_0001.MP4');

    // Options: two alternatives in one group; applying one closes the other.
    for (const [title, delta] of [
      ['Short ending', -10],
      ['Shorter ending', -20],
    ] as const) {
      const reply = toolText(
        await client.request('tools/call', {
          name: 'propose_edits',
          arguments: {
            title,
            explanation: '',
            group: 'Ending',
            items: [
              {
                command: {
                  type: 'timeline.trim',
                  sequenceId,
                  clipId,
                  edge: 'end',
                  delta,
                  ripple: false,
                },
                why: '',
              },
            ],
          },
        }),
      );
      expect(reply.isError).toBe(false);
    }
    const shorter = page.getByRole('article', { name: 'Proposal: Shorter ending' });
    await expect(shorter).toContainText('Option · Ending');
    await shorter.getByRole('button', { name: 'Approve all' }).click();
    await shorter.getByRole('button', { name: 'Apply 1 change' }).click();
    await expect(page.getByRole('region', { name: 'AI history' })).toContainText(
      'Not chosen · Short ending',
    );

    // Recipes: Claude writes a shot list as a new recipe; applied, it's in the project.
    const recipeId = '00000000-0000-4000-8000-0000000000aa';
    const recipe = {
      version: 1,
      name: 'Beach morning',
      width: 1080,
      height: 1920,
      sourceBpm: 120,
      match: 'close',
      slots: [
        {
          beats: 4,
          seconds: 2,
          transition: 'cut',
          note: 'wide of the bay, steady',
          camera: 'steady',
          colour: null,
        },
        {
          beats: 2,
          seconds: 1,
          transition: 'cut',
          note: 'hand over the lens',
          camera: 'fast',
          colour: null,
        },
      ],
    };
    const recipeReply = toolText(
      await client.request('tools/call', {
        name: 'propose_edits',
        arguments: {
          title: 'Shot list for the beach',
          explanation: 'Two shots to film.',
          items: [
            {
              command: { type: 'recipe.create', recipeId, recipe },
              why: 'Matches the reference’s opening',
            },
          ],
        },
      }),
    );
    expect(recipeReply.isError).toBe(false);
    const recipeCard = page.getByRole('article', { name: 'Proposal: Shot list for the beach' });
    await expect(recipeCard).toContainText('Recipe change');
    await expect(recipeCard).toContainText('recipe “Beach morning”');
    await expect(recipeCard.getByRole('button', { name: 'Preview' })).toHaveCount(0);
    await recipeCard.getByRole('button', { name: 'Approve all' }).click();
    await recipeCard.getByRole('button', { name: 'Apply 1 change' }).click();
    await expect(page.getByRole('region', { name: 'AI history' })).toContainText(
      'Applied · Shot list for the beach',
    );
    const recipes = toolText(
      await client.request('tools/call', { name: 'get_recipes', arguments: {} }),
    ).text;
    expect(recipes).toContain('hand over the lens');

    // Then a sequence from that recipe: proposed, approved, and it's in the project.
    const sequenceReply = toolText(
      await client.request('tools/call', {
        name: 'propose_sequence_from_recipe',
        arguments: { recipeId, musicMediaId: null, title: 'Beach reel', why: 'Two slots to fill' },
      }),
    );
    expect(sequenceReply.isError).toBe(false);
    const sequenceCard = page.getByRole('article', { name: 'Proposal: Beach reel' });
    await expect(sequenceCard).toContainText('New sequence');
    await expect(sequenceCard).toContainText('new sequence “Beach morning” (0 clips, 2 slots)');
    await sequenceCard.getByRole('button', { name: 'Approve all' }).click();
    await sequenceCard.getByRole('button', { name: 'Apply 1 change' }).click();
    await expect(page.getByRole('region', { name: 'AI history' })).toContainText(
      'Applied · Beach reel',
    );
    const after = toolText(
      await client.request('tools/call', { name: 'get_project', arguments: {} }),
    ).text;
    expect(after).toContain('"name": "Beach morning"');

    // The connection's file disappears under the running app: the panel says so and reopens it.
    rmSync(socket);
    const panel = page.getByTestId('assistant-panel');
    await expect(panel).toContainText('Connection closed');
    await panel.getByRole('button', { name: 'Reopen' }).click();
    await expect(panel).toContainText('Connected.');
    const again = toolText(
      await client.request('tools/call', { name: 'get_project', arguments: {} }),
    );
    expect(again.isError).toBe(false);

    // Switched off: Claude is told plainly that it can't reach the app.
    await sendMenuAction(app, 'app.settings');
    await settings.getByRole('checkbox', { name: 'Allow Claude Code to connect' }).uncheck();
    await expect(settings.getByTestId('bridge-status')).toContainText('Off.');
    await settings.getByRole('button', { name: 'Done' }).click();
    const off = toolText(
      await client.request('tools/call', { name: 'get_project', arguments: {} }),
    );
    expect(off.isError).toBe(true);
    expect(off.text).toMatch(/isn’t open, or its Claude Code connection is off/);
  } finally {
    bridge.kill();
    await app.close();
  }
});

test('a second copy of the app on the same data quits and leaves the first one’s connection alone', async () => {
  test.setTimeout(60_000);
  const userData = makeTempDir('ave-e2e-userdata-');
  const app = await launchApp(userData);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Twice'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await expect(page.getByTestId('assistant-panel')).toBeVisible();
  await sendMenuAction(app, 'app.settings');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('checkbox', { name: 'Allow Claude Code to connect' }).check();
  await expect(settings.getByTestId('bridge-status')).toContainText('Listening');
  try {
    const electronPath = await app.evaluate(() => process.execPath);
    const second = spawn(electronPath, ['.', '--use-mock-keychain'], {
      env: { ...process.env, AVE_USER_DATA_DIR: userData },
    });
    const code = await new Promise<number | null>((resolve) => {
      second.once('exit', resolve);
    });
    expect(code).toBe(0);
    await page.waitForTimeout(2500); // a status check runs every 2 s
    await expect(settings.getByTestId('bridge-status')).toContainText('Listening');
  } finally {
    await app.close();
  }
});
