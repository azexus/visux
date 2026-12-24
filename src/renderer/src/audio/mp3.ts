const RATES = [44100, 48000, 32000];
const BITRATES_1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

/**
 * Estimates an MP3's length in seconds from its first frame, without decoding it.
 * Gives null when there is no MP3 frame to be found.
 */
export const mp3Duration = (buffer: ArrayBuffer): number | null => {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let start = 0;
  // ID3v2 tag: 10 byte header, then a size stored 7 bits to the byte.
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    start = 10 + ((bytes[6] & 127) << 21) + ((bytes[7] & 127) << 14) + ((bytes[8] & 127) << 7) + (bytes[9] & 127);
  }
  const limit = Math.min(bytes.length - 4, start + 65536);
  for (let at = start; at < limit; at++) {
    if (bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) continue;
    const version = (bytes[at + 1] >> 3) & 3; // 3 is MPEG-1, 2 is MPEG-2, 0 is MPEG-2.5
    const layer = (bytes[at + 1] >> 1) & 3; // 1 is layer III
    const bitrate = (version === 3 ? BITRATES_1 : BITRATES_2)[bytes[at + 2] >> 4];
    const rateIndex = (bytes[at + 2] >> 2) & 3;
    if (version === 1 || layer !== 1 || !bitrate || rateIndex === 3) continue;
    const rate = RATES[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const samples = version === 3 ? 1152 : 576;
    const size = Math.floor((samples / 8) * bitrate * 1000 / rate) + ((bytes[at + 2] >> 1) & 1);
    const next = at + size;
    // Two frames in a row, or it was a chance match.
    if (next + 1 < bytes.length && (bytes[next] !== 0xff || (bytes[next + 1] & 0xe0) !== 0xe0)) continue;
    const mono = bytes[at + 3] >> 6 === 3;
    const xing = at + 4 + (version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17);
    if (xing + 12 <= bytes.length) {
      const tag = String.fromCharCode(...bytes.subarray(xing, xing + 4));
      if ((tag === 'Xing' || tag === 'Info') && view.getUint32(xing + 4) & 1) {
        return (view.getUint32(xing + 8) * samples) / rate;
      }
    }
    return ((bytes.length - at) * 8) / (bitrate * 1000);
  }
  return null;
};
