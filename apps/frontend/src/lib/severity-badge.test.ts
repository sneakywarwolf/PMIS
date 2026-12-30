import { test } from 'node:test';
import assert from 'node:assert/strict';
import { luminance, solidBadge } from './severity-badge.ts';

test('every default severity colour gets text that can be read on it', () => {
  for (const colour of ['#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#000000', '#ffffff', '#808080']) {
    const { color, backgroundColor } = solidBadge(colour);
    const [light, dark] = [luminance(color), luminance(backgroundColor)].sort((a, b) => b - a);
    assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, `${colour}: ${color}`);
  }
  assert.equal(solidBadge('#c00000').color, '#ffffff');
  assert.equal(solidBadge('not a colour').backgroundColor, '#6b7280');
});
