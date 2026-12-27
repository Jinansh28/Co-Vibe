import { expect, it } from 'vitest';
import { decodeRoomFill, encodeRoomFill, ROOM_FILL_MESSAGE } from '../src/collaboration.js';

it.each([[[]], [['a.ts']], [['src/नया.ts', 'ह🎉\r\n"\\']]])('keeps %j', (fill) => {
  const frame = encodeRoomFill(fill as never);
  expect(frame[0]).toBe(ROOM_FILL_MESSAGE);
  expect(decodeRoomFill(frame)).toEqual(fill);
});

it.each(['', '{', '{}', '[1]', '[""]', '["a","b","c"]', '["a",1]', `["${'x'.repeat(5000)}","y"]`])(
  'refuses %s',
  (json) => {
    const frame = new Uint8Array([ROOM_FILL_MESSAGE, ...new TextEncoder().encode(json)]);
    expect(decodeRoomFill(frame)).toBeNull();
  }
);

it('refuses other messages and broken text', () => {
  expect(decodeRoomFill(new Uint8Array())).toBeNull();
  expect(decodeRoomFill(new Uint8Array([0, 91, 93]))).toBeNull();
  expect(decodeRoomFill(new Uint8Array([ROOM_FILL_MESSAGE, 91, 34, 255, 34, 93]))).toBeNull();
});
