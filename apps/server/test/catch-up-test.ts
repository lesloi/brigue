import { describe, expect, it } from 'vitest';

import { PACING } from '@brigue/core';

import { MemoryPlayerStore } from '../src/identity/players.ts';
import { issueToken } from '../src/identity/session.ts';
import { createLogger } from '../src/logger.ts';
import { advanceTown, catchUpTown } from '../src/town/catch-up.ts';
import { playWorld } from '../src/town/scheduler.ts';
import { HOUR_MS, MemoryWorldStore, hourAt } from '../src/town/worlds.ts';
import { LECLERC, TEST_TOWN, town } from './helpers.ts';

const START = new Date('2026-11-05T00:00:00.000Z');
const HOUR = HOUR_MS;

describe('catchUpTown', () => {
  it('advances the town it visits, and only that one', async () => {
    // Arrange: two towns, one reader, and two hours the scheduler has not played.
    const worlds = new MemoryWorldStore();
    const players = new MemoryPlayerStore();
    const first = await worlds.createTown('A', town(20261105), START);
    const second = await worlds.createTown('B', town(20261106), START);
    const { player } = await issueToken(players, 'Leclerc', START);
    await players.rebind(player.tokenHash, first.id, LECLERC, START);
    const access = { players, worlds, logger: createLogger(() => {}) };

    // Act: the reader visits the first town, two hours after the founding.
    const outcome = await catchUpTown(access, first.id, LECLERC, player.playerId, new Date(START.getTime() + 2 * HOUR));

    // Assert: the visited town lived the two hours; the other owes them still.
    expect(outcome.kind).toBe('caught');
    if (outcome.kind !== 'caught') {
      return;
    }
    expect(outcome.hours).toBe(2);
    expect(outcome.world.hour).toBe(3);
    expect(await worlds.withWorld(async (session) => session.snapshot.world.hour, second.id)).toBe(1);
  });

  it('writes nothing when the town owes no hour', async () => {
    // Arrange: the town's data already met the clock.
    const worlds = new MemoryWorldStore();
    const players = new MemoryPlayerStore();
    const created = await worlds.createTown(TEST_TOWN.name, town(20261105), START);
    const { player } = await issueToken(players, 'Leclerc', START);
    await players.rebind(player.tokenHash, created.id, LECLERC, START);
    const access = { players, worlds, logger: createLogger(() => {}) };
    const at = new Date(START.getTime() + HOUR - 1);

    // Act
    const outcome = await catchUpTown(access, created.id, LECLERC, player.playerId, at);

    // Assert: the visit only read.
    expect(outcome.kind).toBe('caught');
    if (outcome.kind !== 'caught') {
      return;
    }
    expect(outcome.hours).toBe(0);
    expect(outcome.world.hour).toBe(1);
  });
});

describe('catchUpTown on a town far behind', () => {
  const week = 7 * 24;
  const cap = PACING.visitCatchUpHours;

  async function weekBehind() {
    const worlds = new MemoryWorldStore();
    const players = new MemoryPlayerStore();
    await worlds.createTown(TEST_TOWN.name, town(20261105), START);
    const { player } = await issueToken(players, 'Leclerc', START);
    await players.rebind(player.tokenHash, TEST_TOWN.id, LECLERC, START);
    const access = { players, worlds, logger: createLogger(() => {}) };
    const at = new Date(START.getTime() + week * HOUR);
    const visit = () => catchUpTown(access, TEST_TOWN.id, LECLERC, player.playerId, at);

    return { access, at, visit };
  }

  it('plays at most the cap, and says what it left', async () => {
    // Arrange
    const { visit } = await weekBehind();

    // Act
    const outcome = await visit();

    // Assert
    expect(outcome).toMatchObject({ kind: 'caught', hours: cap, hoursLeft: week - cap, world: { hour: 1 + cap } });
  });

  it('plays the following hours on the next visit', async () => {
    // Arrange
    const { visit } = await weekBehind();
    await visit();

    // Act
    const outcome = await visit();

    // Assert: nothing is skipped, the second cap starts where the first ended.
    expect(outcome).toMatchObject({ hours: cap, hoursLeft: week - 2 * cap, world: { hour: 1 + 2 * cap } });
  });

  it('leaves the whole remainder to the next scheduled pass', async () => {
    // Arrange
    const { access, at, visit } = await weekBehind();
    await visit();

    // Act
    await playWorld({ store: access.worlds, players: access.players, logger: access.logger }, at);

    // Assert
    expect(await visit()).toMatchObject({ hours: 0, hoursLeft: 0, world: { hour: 1 + week } });
  });
});

describe('advanceTown', () => {
  it('moves the world clock an hour ahead of the wall clock, and plays that hour', async () => {
    // Arrange: development wants the next hour now, and the hour belongs to the
    // world, so the world's origin moves rather than the town's.
    const worlds = new MemoryWorldStore();
    const players = new MemoryPlayerStore();
    await worlds.createTown(TEST_TOWN.name, town(20261105), START);
    const { player } = await issueToken(players, 'Leclerc', START);
    await players.rebind(player.tokenHash, TEST_TOWN.id, LECLERC, START);
    const access = { players, worlds, logger: createLogger(() => {}) };
    const at = new Date(START.getTime() + 1_000);

    // Act
    const outcome = await advanceTown(access, TEST_TOWN.id, LECLERC, player.playerId, at);

    // Assert: the hour played, and the world now counts one more than the real
    // time elapsed since the founding.
    expect(outcome.kind).toBe('caught');
    if (outcome.kind !== 'caught') {
      return;
    }
    expect(outcome.hours).toBe(1);
    expect(outcome.world.hour).toBe(2);

    const clock = await worlds.readClock();
    expect(clock?.worldStartedAt).toEqual(new Date(START.getTime() - HOUR));
    expect(hourAt(clock!.worldStartedAt, at)).toBe(2);
  });
});
