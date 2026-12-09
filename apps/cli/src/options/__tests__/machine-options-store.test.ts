import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MachineOptionsStore } from '../machine-options-store';

describe('MachineOptionsStore', () => {
  let dir: string;
  let filePath: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'machine-options-'));
    filePath = path.join(dir, 'nested', 'options.json');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reads Intent-first as on when nothing is stored', async () => {
    await expect(new MachineOptionsStore({ filePath }).read()).resolves.toEqual({
      intentFirst: true,
      remoteToolCallViewing: true,
      jevEnabled: true,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
  });

  it('keeps precise file change tracking off until it is turned on, and saves it with the others', async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ version: 1, intentFirst: true }));
    const store = new MachineOptionsStore({ filePath });
    await expect(store.isPreciseFileChangeTrackingEnabled()).resolves.toBe(false);

    await store.update({ preciseFileChangeTracking: true });

    await expect(new MachineOptionsStore({ filePath }).read()).resolves.toMatchObject({
      intentFirst: true,
      preciseFileChangeTracking: true,
    });
  });

  it('reads a file saved before remote tool-call viewing existed as enabled', async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ version: 1, intentFirst: true }));

    const store = new MachineOptionsStore({ filePath });
    await expect(store.read()).resolves.toEqual({
      intentFirst: true,
      remoteToolCallViewing: true,
      jevEnabled: true,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
    await expect(store.isRemoteToolCallViewingEnabled()).resolves.toBe(true);
  });

  it('update keeps the options it was not asked to change', async () => {
    const store = new MachineOptionsStore({ filePath });
    await store.update({ remoteToolCallViewing: false });
    await store.update({ intentFirst: true });

    await expect(store.read()).resolves.toEqual({
      intentFirst: true,
      remoteToolCallViewing: false,
      jevEnabled: true,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
    await expect(store.isRemoteToolCallViewingEnabled()).resolves.toBe(false);
  });

  it('saves the Jev parent feature filter without touching the other options', async () => {
    const store = new MachineOptionsStore({ filePath });
    await store.update({ remoteToolCallViewing: false });
    await store.update({ jevEnabled: false });

    await expect(store.read()).resolves.toEqual({
      intentFirst: true,
      remoteToolCallViewing: false,
      jevEnabled: false,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
    await expect(store.isJevEnabled()).resolves.toBe(false);
    await expect(new MachineOptionsStore({ filePath }).isJevEnabled()).resolves.toBe(false);
  });

  it('concurrent updates to different options both persist', async () => {
    const store = new MachineOptionsStore({ filePath });
    await Promise.all([
      store.update({ intentFirst: true }),
      store.update({ remoteToolCallViewing: false }),
    ]);

    await expect(store.read()).resolves.toEqual({
      intentFirst: true,
      remoteToolCallViewing: false,
      jevEnabled: true,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
  });

  it('persists the choice across store instances', async () => {
    await new MachineOptionsStore({ filePath }).update({
      intentFirst: true,
      remoteToolCallViewing: false,
    });

    await expect(new MachineOptionsStore({ filePath }).read()).resolves.toEqual({
      intentFirst: true,
      remoteToolCallViewing: false,
      jevEnabled: true,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual({
      version: 1,
      intentFirst: true,
      remoteToolCallViewing: false,
      jevEnabled: true,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
  });

  it('defaults the Hey Hey reminder off and persists both explicit choices', async () => {
    const store = new MachineOptionsStore({ filePath });
    await expect(store.isHeyHeyContextReminderEnabled()).resolves.toBe(false);

    await store.update({ heyHeyContextReminder: true });
    await expect(
      new MachineOptionsStore({ filePath }).isHeyHeyContextReminderEnabled(),
    ).resolves.toBe(true);

    await store.update({ heyHeyContextReminder: false });
    await expect(
      new MachineOptionsStore({ filePath }).isHeyHeyContextReminderEnabled(),
    ).resolves.toBe(false);
  });

  it('keeps the value saved under the old Jev parent feature filter name', async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify({ version: 1, intentFirst: false, jevParentFeatureFilter: false }),
    );

    const store = new MachineOptionsStore({ filePath });
    await expect(store.isJevEnabled()).resolves.toBe(false);
    await store.update({ intentFirst: true });
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual({
      version: 1,
      intentFirst: true,
      remoteToolCallViewing: true,
      jevEnabled: false,
      heyHeyContextReminder: false,
      preciseFileChangeTracking: false,
    });
  });

  describe('Intent-first on by default', () => {
    const writeFileSavedBeforeUpdate = async (): Promise<string> => {
      const contents = JSON.stringify({
        version: 1,
        intentFirst: false,
        remoteToolCallViewing: false,
        heyHeyContextReminder: false,
      });
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, contents);
      return contents;
    };

    it('turns on a pre-update off once and then keeps a later off', async () => {
      await writeFileSavedBeforeUpdate();
      await expect(new MachineOptionsStore({ filePath }).read()).resolves.toMatchObject({
        intentFirst: true,
        remoteToolCallViewing: false,
      });

      await new MachineOptionsStore({ filePath }).update({ intentFirst: false });

      await expect(new MachineOptionsStore({ filePath }).read()).resolves.toMatchObject({
        intentFirst: false,
        remoteToolCallViewing: false,
      });
    });

    it('changing another option keeps the Intent-first choice', async () => {
      await writeFileSavedBeforeUpdate();
      const store = new MachineOptionsStore({ filePath });
      await store.update({ jevEnabled: false });
      await expect(store.read()).resolves.toMatchObject({ intentFirst: true });

      await store.update({ intentFirst: false });
      await store.update({ remoteToolCallViewing: true });

      await expect(new MachineOptionsStore({ filePath }).read()).resolves.toMatchObject({
        intentFirst: false,
        remoteToolCallViewing: true,
        jevEnabled: false,
      });
    });

    it('saves only fields an older build with the switch accepts', async () => {
      await writeFileSavedBeforeUpdate();
      await new MachineOptionsStore({ filePath }).update({ intentFirst: false });

      const olderBuildSchema = z
        .object({
          version: z.literal(1),
          intentFirst: z.boolean(),
          remoteToolCallViewing: z.boolean().optional(),
          heyHeyContextReminder: z.boolean().optional(),
          preciseFileChangeTracking: z.boolean().optional(),
          jevEnabled: z.boolean().optional(),
        })
        .strict();
      expect(olderBuildSchema.parse(JSON.parse(await fs.readFile(filePath, 'utf8')))).toMatchObject(
        { intentFirst: false },
      );
    });

    it('leaves an unreadable file as it is', async () => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const unreadable = JSON.stringify({ version: 1, intentFirst: false, extra: 1 });
      await fs.writeFile(filePath, unreadable);
      const store = new MachineOptionsStore({ filePath });

      await expect(store.read()).rejects.toThrow();
      await expect(store.update({ jevEnabled: false })).rejects.toThrow();

      expect(await fs.readFile(filePath, 'utf8')).toBe(unreadable);
    });
  });

  it('rejects a malformed options file', async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ version: 1, intentFirst: 'yes' }));

    await expect(new MachineOptionsStore({ filePath }).read()).rejects.toThrow();
  });

  it('rejects an options file with unknown fields', async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ version: 1, intentFirst: true, extra: 1 }));

    await expect(new MachineOptionsStore({ filePath }).read()).rejects.toThrow();
  });

  it('rejects an unknown version', async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ version: 2, intentFirst: true }));

    await expect(new MachineOptionsStore({ filePath }).read()).rejects.toThrow();
  });
});
