import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { Room } from '../game';

describe('Room.setConnected の awaySince', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: 1_000 });
  });
  afterEach(() => {
    mock.timers.reset();
  });

  it('切断すると awaySince が入り、再接続で null に戻る', () => {
    const room = new Room('TEST');
    const p = room.join('a');
    room.setConnected(p.id, false);
    assert.equal(p.awaySince, 1_000);
    room.setConnected(p.id, true);
    assert.equal(p.awaySince, null);
  });

  it('切断中に再度切断を通知しても猶予の起点は延びない', () => {
    const room = new Room('TEST');
    const p = room.join('a');
    room.setConnected(p.id, false);
    mock.timers.setTime(20_000);
    room.setConnected(p.id, false);
    assert.equal(p.awaySince, 1_000);
  });
});
