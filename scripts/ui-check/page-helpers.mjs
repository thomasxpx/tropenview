// ui-check: `window.__t`, the readers and clickers the steps call inside the page.

/** Helpers injected into every page. */
export const PAGE_HELPERS = `
window.__t = {
  click(sel) {
    const el = document.querySelector(sel);
    if (!el) throw new Error('not found: ' + sel);
    el.click();
    return true;
  },
  type(sel, text) {
    const el = document.querySelector(sel);
    if (!el) throw new Error('not found: ' + sel);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  },
  text(sel) {
    const el = document.querySelector(sel);
    return el ? el.innerText : null;
  },
  count(sel) {
    return document.querySelectorAll(sel).length;
  },
  chart(id) {
    const list = window.__openview ? window.__openview.charts() : [];
    return list.find((c) => c.id === id) || null;
  },
  /** Pixels drawn in the exact up / down candle colours inside one chart. */
  candlePixels(chartId) {
    const root = document.querySelector('[data-testid="chart"][data-chart-id="' + chartId + '"]');
    if (!root) return { up: 0, down: 0, canvases: 0 };
    let up = 0, down = 0, canvases = 0;
    const near = (r, g, b, R, G, B) => Math.abs(r - R) < 14 && Math.abs(g - G) < 14 && Math.abs(b - B) < 14;
    root.querySelectorAll('canvas').forEach((canvas) => {
      if (!canvas.width || !canvas.height) return;
      canvases++;
      let data;
      try {
        data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      } catch (e) {
        return;
      }
      for (let i = 0; i < data.length; i += 16) {
        if (data[i + 3] < 200) continue;
        if (near(data[i], data[i + 1], data[i + 2], 8, 153, 129)) up++;
        else if (near(data[i], data[i + 1], data[i + 2], 242, 54, 69)) down++;
      }
    });
    return { up, down, canvases };
  },
  /** Opaque pixels of one colour (within 14 per channel) on the canvases of a chart, every 4th pixel sampled. */
  colorPixels(chartId, R, G, B) {
    const root = document.querySelector('[data-testid="chart"][data-chart-id="' + chartId + '"]');
    if (!root) return 0;
    let n = 0;
    root.querySelectorAll('canvas').forEach((canvas) => {
      if (!canvas.width || !canvas.height) return;
      let data;
      try {
        data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      } catch (e) {
        return;
      }
      for (let i = 0; i < data.length; i += 16) {
        if (data[i + 3] >= 200 && Math.abs(data[i] - R) < 14 && Math.abs(data[i + 1] - G) < 14 && Math.abs(data[i + 2] - B) < 14) n++;
      }
    });
    return n;
  },
  watchlist() {
    return Array.from(document.querySelectorAll('[data-testid="wl-row"]')).map((row) => ({
      symbol: row.getAttribute('data-symbol'),
      source: row.getAttribute('data-source'),
      last: row.querySelector('[data-col="last"]').innerText.trim(),
      chgp: row.querySelector('[data-col="chgp"]').innerText.trim(),
    }));
  },
};
`;
