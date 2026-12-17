import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '../../src/lib/sha256.ts';
import { imageKind } from '../../src/shared/content.ts';
import { cardConnector, cardDate, ideaCardSize, imageFit, imageResize, postCardSize } from '../../src/chart/drawings/tools/contentMath.ts';

test("the page's SHA-256 is the box's: an image has one name on both sides", () => {
  const node = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256Hex(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  // Around the block edges, where the padding takes one block or two.
  for (const n of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 65537]) {
    const bytes = new Uint8Array(randomBytes(n));
    assert.equal(sha256Hex(bytes), node(bytes), `${n} bytes`);
  }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  assert.equal(imageKind(png), 'png');
  assert.equal(imageKind(new TextEncoder().encode('<svg/>')), null);
});

test('a new image fits a quarter of the pane each way and is never made larger', () => {
  // TradingView's _createImage: min(1, (width / 4) / w, (height / 4) / h).
  assert.deepEqual(imageFit({ width: 1600, height: 900 }, 1200, 800), { width: 300, height: 169 });
  assert.deepEqual(imageFit({ width: 400, height: 1200 }, 1200, 800), { width: 67, height: 200 });
  assert.deepEqual(imageFit({ width: 120, height: 80 }, 1200, 800), { width: 120, height: 80 });
});

test('a corner sizes an image from the opposite corner, in its own shape, by the further distance', () => {
  const natural = { width: 400, height: 200 };
  const size = { width: 200, height: 100 };
  const centre = { x: 500, y: 300 };
  // The lower right corner (600, 350) to (700, 360): the upper left one stays at (400, 250); 300 across asks for
  // more than 110 down does.
  const out = imageResize(3, centre, size, natural, { x: 700, y: 360 });
  assert.deepEqual([out.width, out.height], [300, 150]);
  assert.deepEqual(out.centre, { x: 550, y: 325 });
  // Dragged mostly down: the height decides.
  const tall = imageResize(3, centre, size, natural, { x: 610, y: 450 });
  assert.deepEqual([tall.width, tall.height], [400, 200]);
  assert.deepEqual(tall.centre, { x: 600, y: 350 });
  // The upper left corner: the lower right one stays at (600, 350).
  const up = imageResize(0, centre, size, natural, { x: 500, y: 320 });
  assert.deepEqual([up.width, up.height], [100, 50]);
  assert.deepEqual(up.centre, { x: 550, y: 325 });
  // Past the opposite corner it does not flip: the distance counts.
  const past = imageResize(3, centre, size, natural, { x: 300, y: 250 });
  assert.deepEqual([past.width, past.height], [100, 50]);
  assert.deepEqual(past.centre, { x: 450, y: 275 });
  // It never goes to nothing.
  assert.deepEqual([imageResize(3, centre, size, natural, { x: 400, y: 250 }).width, imageResize(3, centre, size, natural, { x: 400, y: 250 }).height], [1, 1]);
});

test("a post's card and an idea's are as large as TradingView makes them", () => {
  // Two lines of text: (2 + 2) lines of 16.8, 58 of head, 41 of foot.
  assert.deepEqual(postCardSize(2, { text: 300, link: 90, username: 80, user: 100, date: 110 }), { width: 332, height: 14 * (2 + 2) * 1.2 + 58 + 41 });
  // A short text: the names beside the avatar decide the width.
  assert.equal(postCardSize(1, { text: 40, link: 90, username: 80, user: 200, date: 110 }).width, 276);
  assert.equal(postCardSize(1, { text: 40, link: 90, username: 30, user: 20, date: 110 }).width, 142);
  assert.deepEqual(ideaCardSize(2, false, { text: 280, username: 80, badge: 0, date: 110 }), { width: 312, height: 14 * 2 * 1.2 + 46 + 10 + 33 });
  assert.equal(ideaCardSize(1, true, { text: 100, username: 80, badge: 0, date: 110 }).height, 14 * 1 * 1.2 + 46 + 10 + 33 + 26.4);
  // A badge goes 8px after the name.
  assert.equal(ideaCardSize(1, false, { text: 20, username: 80, badge: 40, date: 20 }).width, 80 + 42 + 16 + 8 + 40);
});

test('the line from a card to its bar: straight, level, or around a corner; 2px short of the bar', () => {
  const card = { left: 100, top: 50, width: 200, height: 100 };
  // Over its bar: straight down from its lower edge to 2px over the high (the nearer end).
  assert.deepEqual(cardConnector(card, [{ x: 200, y: 300 }, { x: 200, y: 340 }]), [{ x: 200, y: 150 }, { x: 200, y: 298 }]);
  // Under its bar: up from its upper edge to 2px under the low.
  assert.deepEqual(cardConnector(card, [{ x: 200, y: 10 }, { x: 200, y: 30 }]), [{ x: 200, y: 50 }, { x: 200, y: 32 }]);
  // Moved aside: down, across half way, down to the bar.
  assert.deepEqual(cardConnector(card, [{ x: 400, y: 300 }, { x: 400, y: 340 }]), [{ x: 200, y: 150 }, { x: 200, y: 224 }, { x: 400, y: 224 }, { x: 400, y: 298 }]);
  // The bar's end beside the card: a level line to it.
  assert.deepEqual(cardConnector(card, [{ x: 400, y: 120 }, { x: 400, y: 400 }]), [{ x: 200, y: 118 }, { x: 400, y: 118 }]);
  assert.equal(cardConnector(card, []), null);
});

test("the date of a card's foot", () => {
  assert.equal(cardDate(Date.UTC(2021, 10, 28, 13, 59, 16)), "28 Nov '21 · 13:59");
  assert.equal(cardDate(Date.UTC(2026, 0, 5, 7, 3)), "05 Jan '26 · 07:03");
});
