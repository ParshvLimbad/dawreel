import { describe, expect, it } from 'vitest';
import { hexToHsv, hsvToHex, readHex } from '../lib/color';

describe('colours', () => {
  it('goes to hue, saturation and value and back without changing', () => {
    for (let n = 0; n < 0x1000000; n += 4099) {
      const hex = `#${n.toString(16).padStart(6, '0')}`;
      expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    }
    expect(hsvToHex({ h: 360, s: 1, v: 1 })).toBe('#ff0000');
  });
  it('reads typed colours', () => {
    expect(readHex('#FFF')).toBe('#ffffff');
    expect(readHex(' d4f94e ')).toBe('#d4f94e');
    expect(readHex('#12345')).toBeNull();
    expect(readHex('red')).toBeNull();
  });
});
