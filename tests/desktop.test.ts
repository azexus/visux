import { describe, expect, it } from 'vitest';
import { readPlayer, readStreams } from '../src/main/media.ts';
import { Ring } from '../src/renderer/src/audio/ring.ts';

const answer = (status: string, metadata: object) =>
  JSON.stringify({ type: 'a{sv}', data: [{ PlaybackStatus: { type: 's', data: status }, Metadata: { type: 'a{sv}', data: metadata } }] });

describe('readPlayer', () => {
  it('joins artist and title, unless the title has the artist in it', () => {
    const song = (title: string, artist: unknown) => readPlayer(answer('Playing', { 'xesam:title': { data: title }, 'xesam:artist': { data: artist } }));
    expect(song('Night Drive', ['Some Band'])).toEqual({ playing: true, title: 'Some Band – Night Drive' });
    expect(song('Some Band - Night Drive', ['some band']).title).toBe('Some Band - Night Drive');
    expect(song('Duet', ['A', 'B']).title).toBe('A, B – Duet');
    expect(song('Video\n\u202etitle', ['']).title).toBe('Video title');
  });

  it('copes with players that say little', () => {
    expect(readPlayer(answer('Paused', {}))).toEqual({ playing: false, title: '' });
    expect(readPlayer('{"type":"a{sv}","data":[{}]}')).toEqual({ playing: false, title: '' });
  });
});

describe('readStreams', () => {
  it('names the first app making sound that is not Visux', () => {
    const stream = (name: string, id: number, corked = false) => ({ corked, mute: false, properties: { 'application.name': name, 'application.process.id': String(id) } });
    expect(readStreams(JSON.stringify([stream('Visux', 5), stream('Paused', 6, true), stream('A game', 7)]), new Set([5]))).toBe('A game');
    expect(readStreams('[]', new Set())).toBe('');
  });
});

describe('Ring', () => {
  const rate = 48000;
  const pieces = (ring: Ring, frames: number, arrive: (frame: number) => number) => {
    let made = 0;
    const heard: number[] = [];
    const [left, right] = [new Float32Array(128), new Float32Array(128)];
    for (let frame = 0; frame < frames; frame++) {
      const count = arrive(frame);
      if (count) ring.write(Float32Array.from({ length: count * 2 }, (_, i) => (i % 2 ? -1 : 1) * (made + (i >> 1) + 1)));
      made += count;
      ring.read(left, right);
      expect(right[5]).toBe(-left[5] || 0);
      heard.push(...left);
    }
    return heard;
  };

  it('passes every sample on once and in order when pieces are uneven', () => {
    const heard = pieces(new Ring(rate), 3000, frame => (frame % 8 === 0 ? 1024 : 0));
    const from = heard.findIndex(value => value > 0);
    expect(from).toBeLessThan(0.06 * rate);
    for (let i = from + 1; i < heard.length; i++) if (heard[i] !== heard[i - 1] + 1) throw new Error(`gap at ${i}`);
  });

  it('settles after running dry a few times, and never falls far behind', () => {
    // Four times as uneven as it is ready for at first.
    const heard = pieces(new Ring(rate), 6000, frame => (frame % 32 === 0 ? 4096 : 0));
    const late = heard.slice(-2000 * 128);
    expect(late.every((value, i) => i === 0 || value === late[i - 1] + 1)).toBe(true);
    expect(6000 * 128 - late[late.length - 1]).toBeLessThan(0.3 * rate);
  });
});
