import {
  ALERTS_URL, alertsApi, alertsProc, codeHeaders, startAlertsService, stopAlertsService, stub,
} from '../box.mjs';
import { GATE_MODE, js, sel, sleep } from '../config.mjs';

/** Annotation tools and content: an image, an X post and an idea pasted on the chart. */
export async function annotationContentSteps(ctx) {
  const { step, D, cdp, shot, CTRL, reload } = ctx;
  await step('annotation tools: Flag mark; Comment (its balloon on the point, gone when left empty); Pin (the balloon while it is selected or hovered); Signpost (over its bar by per cent of the room, the emoji plate, moved up and down); Table (cells written one by one, Tab, rows and columns added and removed, a column and a corner dragged); their dialogs as TradingView; kept across a reload', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const dialog = sel('drawing-settings');
    const editor = sel('drawing-text-editor');
    const near = (a, b, what, tol = 1) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    const openSettings = async () => {
      await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    };
    const closeSettings = async () => {
      await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    };
    const tabs = () => cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((t) => t.innerText.trim()).join(' | ')`);
    const rows = () => cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-body')} > *')).map((r) => r.innerText.trim().split('\\n')[0]).join(' | ')`);
    const type = async (text, keep = true) => {
      await cdp.waitFor(`__t.count('${editor}') === 1`, 4000, 'the text editor');
      if (text) await cdp.send('Input.insertText', { text });
      if (keep) await D.chord('Enter', 'Enter', 13, CTRL);
      else await cdp.key('Escape', 'Escape', 27);
      await cdp.waitFor(`__t.count('${editor}') === 0`, 4000, 'the text editor to close');
    };
    const local = (s, q) => ({ x: q.x - s.pane.left, y: q.y - s.pane.top });

    // Flag mark: one click; the flag stands on the point.
    await D.place('text', 'flagMark', [[0.2, 0.3]]);
    let s = await D.wait(`d.count === 1 && d.selected && !d.tool`, 'the flag mark');
    if (s.list[0].tool !== 'flagMark' || s.list[0].style.flagColor !== '#2962FF') throw new Error(`drawn: ${js({ tool: s.list[0].tool, style: s.list[0].style })}`);
    await openSettings();
    if ((await tabs()) !== 'Style | Coordinates | Visibility' || (await rows()) !== 'Flag') throw new Error(`the flag's dialog: ${await tabs()}: ${await rows()}`);
    await closeSettings();
    // A click on the pennant (over and beside the point) takes it.
    const flag = s.list[0].px[0];
    await D.click(flag.x + 300, flag.y + 120);
    await D.wait(`!d.selected`, 'nothing selected');
    await D.click(flag.x + 10, flag.y - 14);
    await D.wait(`d.selected === ${js(s.list[0].id)}`, 'the flag to be taken by its pennant');
    await cdp.key('Escape', 'Escape', 27);

    // Comment: written at once; its balloon stands on the point with its lower left corner.
    await D.place('text', 'comment', [[0.3, 0.3]]);
    await type('Hello');
    s = await D.wait(`d.count === 2 && d.list[1].text === 'Hello' && d.list[1].info`, 'the comment');
    let d = s.list[1];
    let at = local(s, d.px[0]);
    near(d.info.box[0], at.x, 'the balloon\'s left edge on the point');
    near(d.info.box[1] + d.info.box[3], at.y, 'the balloon\'s lower edge on the point');
    // One line of 16px with 12px (16 / 1.3) over and under it; round as high as it is.
    near(d.info.box[3], 40, 'the balloon\'s height', 0.01);
    near(d.info.radius, 20, 'its corners', 0.01);
    await D.click(d.px[0].x + 10, d.px[0].y - 20);
    await D.wait(`d.selected === ${js(d.id)}`, 'the comment to be selected');
    await openSettings();
    if ((await tabs()) !== 'Text | Coordinates | Visibility') throw new Error(`the comment's tabs: ${await tabs()}`);
    const commentText = await cdp.eval(`({ colour: __t.count('${sel('drawing-text-color')}'), bold: __t.count('${sel('drawing-text-bold')}'), rows: Array.from(document.querySelectorAll('${sel('drawing-settings-text-rows')} > *')).map((r) => r.innerText.trim()).join(' | ') })`);
    if (commentText.colour !== 1 || commentText.bold !== 0 || commentText.rows !== 'Background | Border') throw new Error(`the comment's Text tab: ${js(commentText)}`);
    await closeSettings();
    await cdp.key('Escape', 'Escape', 27);
    // Left empty it is gone.
    await D.place('text', 'comment', [[0.36, 0.5]]);
    await type('', false);
    await D.wait(`d.count === 2`, 'an empty comment to go');

    // Pin: the pin's tip on the point; its text in a balloon over it while it is selected or hovered.
    await D.place('text', 'pin', [[0.45, 0.45]]);
    await type('A pin with a text');
    s = await D.wait(`d.count === 3 && d.list[2].text === 'A pin with a text' && d.selected === d.list[2].id && d.list[2].info`, 'the pin');
    d = s.list[2];
    at = local(s, d.px[0]);
    // 236 wide, centred on the pin; one line of 14px and 12px around: 38 high, 13px over the pin's 30.
    near(d.info.balloon[2], 236, 'the balloon\'s width', 0.01);
    near(d.info.balloon[3], 38, 'the balloon\'s height', 0.01);
    near(d.info.balloon[0], Math.round(at.x - 118), 'the balloon over the pin');
    near(d.info.balloon[1], Math.round(at.y - 30 - 38 - 13), 'the balloon 13px over the pin');
    if (d.info.caret !== 'bottom') throw new Error(`the balloon's caret is ${d.info.caret}`);
    await openSettings();
    if ((await tabs()) !== 'Style | Text | Coordinates | Visibility' || (await rows()) !== 'Label') throw new Error(`the pin's dialog: ${await tabs()}: ${await rows()}`);
    await closeSettings();
    await cdp.key('Escape', 'Escape', 27);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: d.px[0].x + 300, y: d.px[0].y + 150 });
    s = await D.wait(`!d.selected && d.list[2].info && !d.list[2].live`, 'the balloon to go when the pin is neither selected nor hovered');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: d.px[0].x, y: d.px[0].y - 15 });
    await D.wait(`d.list[2].live && d.list[2].live.lines === 1`, 'the balloon while the pin is hovered');
    await shot('drawing-pin-comment-flag');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: d.px[0].x + 300, y: d.px[0].y + 150 });

    // Signpost: over the bar under the click, by per cent of the room over that bar's high.
    await D.clear();
    const post = await D.place('text', 'signpost', [[0.5, 0.12]]);
    await type('Earnings');
    s = await D.wait(`d.count === 1 && d.list[0].text === 'Earnings' && d.list[0].info`, 'the signpost');
    d = s.list[0];
    const clickY = post[0].y - s.pane.top;
    if (!d.info.onBar || d.info.direction !== 1 || !(d.style.position > 0)) throw new Error(`signpost: ${js({ info: d.info, position: d.style.position })}`);
    near(d.style.position, (100 * (d.info.level - clickY)) / d.info.level, 'its position: the click\'s share of the room over the bar', 0.6);
    near(d.info.poleStart, d.info.level - 3, 'the pole starts 3px over the bar', 0.01);
    // The label: 12px of text, 6px over and under; the pole ends under it.
    near(d.info.labelHeight, 24, 'the label\'s height', 0.01);
    near(d.info.poleEnd, d.info.labelY + 24, 'the pole ends at the label', 0.01);
    await D.click(D.handle(d, 0).x, D.handle(d, 0).y + 12);
    await D.wait(`d.selected`, 'the signpost to be selected');
    await openSettings();
    if ((await tabs()) !== 'Style | Text | Coordinates | Visibility' || (await rows()) !== 'Emoji pin') throw new Error(`the signpost's dialog: ${await tabs()}: ${await rows()}`);
    await cdp.eval(`__t.click('${sel('drawing-check-showImage')}')`);
    s = await D.wait(`d.list[0].info.plate === true`, 'the emoji plate');
    // The plate of 35px radius sits 10px beyond the label; the pole runs through to its far side.
    near(s.list[0].info.poleEnd, s.list[0].info.labelY + 24 + 10 + 70, 'the pole with the plate', 0.01);
    await cdp.eval(`__t.click('${sel('drawing-settings-emoji-button')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-settings-emoji-item')}') > 20`, 4000, 'the emojis');
    await cdp.eval(`document.querySelectorAll('${sel('drawing-settings-emoji-item')}')[5].click()`);
    s = await D.wait(`d.list[0].style.emoji !== '🙂'`, 'another emoji');
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-text')}')`);
    await sleep(150);
    const postText = await cdp.eval(`({ colour: __t.count('${sel('drawing-text-color')}'), bold: __t.count('${sel('drawing-text-bold')}') })`);
    if (postText.colour !== 0 || postText.bold !== 1) throw new Error(`the signpost's Text tab: ${js(postText)}`);
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-coords')}')`);
    await sleep(150);
    if ((await rows()) !== '#1 (vertical position %, bar)') throw new Error(`Coordinates: ${await rows()}`);
    await D.setValue(`${dialog} ${sel('drawing-point-price')}`, '20');
    s = await D.wait(`d.list[0].style.position === 20`, 'the position set to 20%');
    await closeSettings();
    await shot('drawing-signpost');
    // Its anchor moves it up and down on its bar.
    s = await D.state();
    const time = s.list[0].points[0].time;
    const grip = D.handle(s.list[0], 0);
    await D.drag(grip.x, grip.y, grip.x + 60, grip.y - 40, 8);
    s = await D.wait(`d.list[0].style.position > 20.5`, 'the signpost higher');
    if (s.list[0].points[0].time !== time) throw new Error('the anchor moved the signpost to another bar');

    // Table: three rows of three cells at the click.
    await D.clear();
    await D.place('text', 'table', [[0.15, 0.2]]);
    s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the table');
    d = s.list[0];
    if (d.info.rows !== 3 || d.info.columns !== 3 || js(d.info.widths) !== '[120,120,120]' || js(d.info.heights) !== '[32,32,32]') throw new Error(`a new table: ${js(d.info)}`);
    const cell = (st, r, c) => ({ x: Math.round(st.pane.left + (st.list[0].info.xs[c] + st.list[0].info.xs[c + 1]) / 2), y: Math.round(st.pane.top + (st.list[0].info.ys[r] + st.list[0].info.ys[r + 1]) / 2) });
    // A click on a cell of the selected table writes in it; Tab goes on to the next one.
    let spot = cell(s, 1, 1);
    await D.click(spot.x, spot.y);
    await cdp.waitFor(`(() => { const e = document.querySelector('${editor}'); return e && e.getAttribute('data-cell') === '1,1'; })()`, 4000, 'the editor in the middle cell');
    await cdp.send('Input.insertText', { text: 'cell' });
    await cdp.key('Tab', 'Tab', 9);
    await cdp.waitFor(`(() => { const e = document.querySelector('${editor}'); return e && e.getAttribute('data-cell') === '1,2'; })()`, 4000, 'the editor in the next cell');
    await cdp.send('Input.insertText', { text: 'a longer text that wraps in its cell' });
    await D.chord('Enter', 'Enter', 13, CTRL);
    await cdp.waitFor(`__t.count('${editor}') === 0`, 4000, 'the editor to close');
    s = await D.wait(`d.list[0].data.table.cells[1][1] === 'cell' && d.list[0].data.table.cells[1][2] === 'a longer text that wraps in its cell'`, 'the cells\' texts');
    if (!(s.list[0].info.heights[1] > 32) || s.list[0].info.heights[0] !== 32) throw new Error(`the row of the long text: ${js(s.list[0].info.heights)}`);
    // Its menu, on a cell: a column to the right of it, a row below it; then they are removed.
    const menuRow = async (r, c, id) => {
      const st = await D.state();
      const q = cell(st, r, c);
      await D.rightClick(q.x, q.y);
      await cdp.waitFor(`__t.count('${sel('drawing-menu')}') === 1 && __t.count('${sel('drawing-menu-remove-row')}') === 1`, 4000, 'the table\'s menu');
      const labels = await cdp.eval(`['add-column', 'add-row', 'remove-row', 'remove-column'].map((k) => document.querySelector('[data-testid="drawing-menu-' + k + '"]').innerText.trim()).join(' | ')`);
      if (labels !== 'Add column to right | Add row below | Remove row | Remove column') throw new Error(`the table's menu rows: ${labels}`);
      await cdp.eval(`__t.click('${sel(`drawing-menu-${id}`)}')`);
    };
    await menuRow(0, 0, 'add-column');
    s = await D.wait(`d.list[0].info.columns === 4`, 'a fourth column');
    if (js(s.list[0].data.table.cells[1]) !== js(['', '', 'cell', 'a longer text that wraps in its cell'])) throw new Error(`after the column: ${js(s.list[0].data.table.cells[1])}`);
    await menuRow(0, 0, 'add-row');
    s = await D.wait(`d.list[0].info.rows === 4 && d.list[0].data.table.cells[2][2] === 'cell'`, 'a row under the first');
    await menuRow(1, 1, 'remove-row');
    await D.wait(`d.list[0].info.rows === 3 && d.list[0].data.table.cells[1][2] === 'cell'`, 'the row removed');
    await menuRow(0, 1, 'remove-column');
    s = await D.wait(`d.list[0].info.columns === 3 && d.list[0].data.table.cells[1][1] === 'cell'`, 'the column removed');
    // The line after the first column sizes it; the lower right corner sizes the whole table.
    await cdp.key('Escape', 'Escape', 27);
    s = await D.state();
    spot = cell(s, 0, 0);
    await D.click(spot.x - 40, s.pane.top + s.list[0].info.ys[0] + 2);
    s = await D.wait(`d.selected`, 'the table to be selected by its edge');
    const line = s.list[0].handles.find((h) => h.id === 100);
    if (!line) throw new Error(`no line anchor after the first column: ${js(s.list[0].handles)}`);
    await D.drag(line.x, line.y + 6, line.x + 40, line.y + 6, 6);
    s = await D.wait(`d.list[0].info.widths[0] === 160`, 'the first column 40px wider');
    const corner = D.handle(s.list[0], 3);
    const wide = s.list[0].info.widths.reduce((a, b) => a + b, 0);
    await D.drag(corner.x, corner.y, corner.x + 90, corner.y + 45, 8);
    s = await D.wait(`Math.abs(d.list[0].info.widths.reduce((a, b) => a + b, 0) - ${wide + 90}) < 1.5`, 'the table 90px wider');
    near(s.list[0].info.widths[0] / s.list[0].info.widths[1], 160 / 120, 'the columns keep their shares', 0.01);
    await openSettings();
    if ((await tabs()) !== 'Style | Coordinates | Visibility' || (await rows()) !== 'Background | Border | Text | Text alignment') throw new Error(`the table's dialog: ${await tabs()}: ${await rows()}`);
    if ((await cdp.eval(`__t.count('${sel('drawing-font-bold')}')`)) !== 0) throw new Error('the table\'s text row has a Bold button');
    await closeSettings();
    await shot('drawing-table');
    const kept = js(s.list[0].data.table);
    await reload(`__t.chart('chart-1').drawing.count === 1`);
    s = await D.state();
    if (s.list[0].tool !== 'table' || js(s.list[0].data.table) !== kept) throw new Error(`after the reload: ${js(s.list[0].data)}`);
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return 'flag mark taken by its pennant; comment balloon 40 high on its point, an empty one gone; pin balloon 236 by 38 over the pin while selected or hovered; signpost by per cent over its bar, the plate, the position set and dragged; table written cell by cell with Tab, a column and a row added and removed, a column and a corner dragged, kept across a reload';
  });

  // --- Content: Image, Post, Idea (the box's content store; X and TradingView stood in for by the stub) ---------
  const pickContent = async (tool) => {
    await cdp.eval(`__t.click('${sel('drawing-group-arrow', '[data-group="text"]')}')`);
    const row = sel('drawing-flyout-item', `[data-tool="${tool}"]`);
    await cdp.waitFor(`__t.count('${row}') === 1`, 4000, `${tool} in the flyout`);
    await cdp.eval(`__t.click('${row}')`);
  };
  const boxContent = async () => (await alertsApi('GET', '/api/health')).content;
  const toastSaid = (pattern, label) => cdp.waitFor(`Array.from(document.querySelectorAll('${sel('toast')}')).some((t) => ${pattern}.test(t.innerText))`, 8000, label);

  await step("content: an image pasted on the chart becomes an Image in the middle of the pane, at most a quarter of it, kept by the box under the hash of its bytes; a corner sizes it in its own shape; its dialog; a reload reads it from the box, a second one from the browser; an image over 2000px is refused in TradingView's words; the toolbar's Image dialog; a file dropped on the chart; without the box the image waits in the browser and goes up later", async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const near = (a, b, what, tol = 1) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    if (!(await boxContent())) throw new Error('the throw-away service has no content store');
    // A picture made in the page, orange with a blue block, handed over as a browser hands over a copied image
    // (a paste event with the file) or a dragged file (a drop on an element).
    const give = (w, h, type, how) =>
      cdp.eval(
        `(async () => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d'); g.fillStyle = 'rgb(255, 106, 0)'; g.fillRect(0, 0, ${w}, ${h}); g.fillStyle = 'rgb(0, 194, 255)'; g.fillRect(${w} / 8, ${h} / 8, ${w} / 3, ${h} / 3); const blob = await new Promise((r) => c.toBlob(r, ${js(type)}, 0.92)); const dt = new DataTransfer(); dt.items.add(new File([blob], 'shot', { type: ${js(type)} })); ${how}; return blob.size; })()`
      );
    const PASTE = `document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))`;
    const dropOn = (selector) => `document.querySelector(${js(selector)}).dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))`;
    const orange = () => cdp.eval(`__t.colorPixels('chart-1', 255, 106, 0)`);
    const orangeBefore = await orange();
    const bytes = await give(640, 360, 'image/png', PASTE);
    let s = await D.wait(`d.count === 1 && d.list[0].tool === 'image' && d.selected === d.list[0].id && d.list[0].info && d.list[0].info.state === 'ready'`, 'the pasted image', 10000);
    let d = s.list[0];
    const id = d.data.image.id;
    if (!/^[0-9a-f]{64}\.png$/.test(id) || d.data.image.width !== 640 || d.data.image.height !== 360) throw new Error(`the image the drawing keeps: ${js(d.data)}`);
    // As large as fits a quarter of the pane each way; its centre in the middle of the pane, on a bar.
    const k = Math.min(1, s.pane.width / 4 / 640, s.pane.height / 4 / 360);
    const [left, top, w, h] = d.info.box;
    if (w !== Math.round(640 * k) || h !== Math.round(360 * k)) throw new Error(`${w} x ${h} in a pane of ${s.pane.width} x ${s.pane.height}: a quarter of it each way gives ${Math.round(640 * k)} x ${Math.round(360 * k)}`);
    const spacing = (await D.view()).spacing;
    near(left + w / 2, s.pane.width / 2, 'its centre across the pane', spacing / 2 + 1);
    near(top + h / 2, s.pane.height / 2, 'its centre down the pane', 1.5);
    if (d.handles.length !== 4) throw new Error(`${d.handles.length} anchors, TradingView's image has its four corners`);
    if ((await orange()) - orangeBefore < 200) throw new Error('the image is not painted on the chart');
    // The box keeps it under the hash of its bytes, for good; this browser keeps nothing for itself.
    let kept = null;
    for (let i = 0; i < 25 && !(kept && kept.status === 200); i++) {
      kept = await fetch(`${ALERTS_URL}/api/images/${id}`, { method: 'HEAD', headers: codeHeaders() });
      if (kept.status !== 200) await sleep(200);
    }
    if (kept.status !== 200 || kept.headers.get('cache-control') !== 'private, max-age=31536000, immutable' || Number(kept.headers.get('content-length')) !== bytes) {
      throw new Error(`the box's copy: ${kept.status}, ${kept.headers.get('cache-control')}, ${kept.headers.get('content-length')} bytes for ${bytes}`);
    }
    if ((await cdp.eval(`__openview.localImages()`)).length !== 0) throw new Error('the image was kept in the browser although the box took it');

    // The lower right corner sizes it from the upper left one, in its own shape.
    const corner = D.handle(d, 3);
    await D.drag(corner.x, corner.y, corner.x + 64, corner.y + 10, 8);
    s = await D.wait(`d.list[0].style.cssWidth > ${w + 40}`, 'the image larger');
    d = s.list[0];
    near(d.style.cssWidth, w + 63, 'its width after the corner went 64px to the right', 2);
    near(d.style.cssWidth / d.style.cssHeight, 640 / 360, 'its shape', 0.02);
    near(d.info.box[0], left, 'its left edge stays', 1.5);
    near(d.info.box[1], top, 'its upper edge stays', 1.5);

    // Its dialog: Style with the image and its transparency, and Visibility; it has no coordinates.
    const dialog = sel('drawing-settings');
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((t) => t.innerText.trim()).join(' | ')`);
    const rows = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-body')} > *')).map((r) => r.innerText.trim().split('\\n')[0]).join(' | ')`);
    if (tabs !== 'Style | Visibility' || rows !== 'Image | Transparency') throw new Error(`the image's dialog: ${tabs}: ${rows}`);
    await D.setValue(`${dialog} ${sel('drawing-opacity-transparency')}`, '40');
    await D.wait(`d.list[0].style.transparency === 60`, 'the transparency set in the dialog');
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    await shot('drawing-image');

    // A reload: it is still there, read from the box now; a second reload asks the box for nothing.
    const servedBefore = (await boxContent()).served;
    const back = `d.list[0].info && d.list[0].info.state === 'ready' && d.list[0].info.fromBox && d.list[0].style.transparency === 60`;
    await reload(`__t.chart('chart-1').drawing.count === 1`);
    await D.wait(back, 'the image after a reload, read from the box', 12000);
    const servedOnce = (await boxContent()).served;
    if (servedOnce - servedBefore !== 1) throw new Error(`the box gave the image ${servedOnce - servedBefore} times on the first reload`);
    await reload(`__t.chart('chart-1').drawing.count === 1`);
    await D.wait(back, 'the image after a second reload', 12000);
    const servedTwice = (await boxContent()).served;
    if (servedTwice !== servedOnce) throw new Error(`a second reload downloaded the image again (${servedTwice - servedOnce} times)`);
    // Drawn from the box, the chart's canvas can still be read (the box lets the page's origin read the image).
    const readable = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (!(readable.up > 20 && readable.down > 20)) throw new Error(`the chart's canvas cannot be read once the image came from the box: ${js(readable)}`);

    // An image over 2000px is refused in TradingView's words; nothing is drawn.
    await give(2001, 16, 'image/png', PASTE);
    await toastSaid('/The image being pasted is way too large/', "TradingView's refusal of an image that is too large");
    if ((await D.state()).count !== 1) throw new Error('an image over 2000px was drawn');

    // The toolbar's Image: its dialog with the drop zone and the transparency.
    await pickContent('image');
    const imageDialog = sel('image-dialog');
    await cdp.waitFor(`__t.count('${imageDialog}') === 1`, 4000, 'the Image dialog');
    const zone = await cdp.eval(`document.querySelector('${sel('image-dialog-drop')}').innerText.trim().split('\\n').map((x) => x.trim()).filter(Boolean).join(' | ')`);
    if (zone !== 'Choose image | JPG, PNG or WEBP | Max size 2MB') throw new Error(`the drop zone says: ${zone}`);
    await cdp.eval(`__t.click('${sel('image-dialog-ok')}')`);
    await cdp.waitFor(`(document.querySelector('${sel('image-dialog-error')}') || {}).innerText === 'Image is required'`, 4000, '"Image is required" for Ok without an image');
    await give(300, 200, 'image/jpeg', dropOn(sel('image-dialog-drop')));
    await cdp.waitFor(`__t.count('${sel('image-dialog-preview')}') === 1`, 6000, 'the dropped file shown in the dialog');
    await D.setValue(sel('image-dialog-transparency'), '70');
    await sleep(150);
    await cdp.eval(`__t.click('${sel('image-dialog-ok')}')`);
    s = await D.wait(`d.count === 2 && d.list[1].tool === 'image' && d.list[1].style.transparency === 30 && d.list[1].info && d.list[1].info.state === 'ready'`, 'the image of the dialog', 10000);
    if (!/\.jpg$/.test(s.list[1].data.image.id)) throw new Error(`a JPEG is kept as ${s.list[1].data.image.id}`);
    await cdp.waitFor(`__t.count('${imageDialog}') === 0`, 4000, 'the Image dialog to close');
    await toastSaid('/Next time you can use .+ V for quick paste/', "TradingView's hint about the paste key");

    // A file dropped on the chart becomes an Image too.
    await give(200, 100, 'image/webp', dropOn('[data-testid="chart"][data-chart-id="chart-1"] canvas'));
    s = await D.wait(`d.count === 3 && d.list[2].tool === 'image' && d.list[2].data.image.width === 200 && /webp$/.test(d.list[2].data.image.id)`, 'the dropped image', 10000);

    // Without the box the image waits in this browser, is drawn from there after a reload, and goes up when the
    // box answers again. (The page is pointed at an address nobody answers on; a reload points it back. Through
    // the gate the box is the page's own address, so there it is the service itself that is away for a while.)
    if (GATE_MODE) await stopAlertsService(true);
    else await cdp.eval(`(() => { localStorage.setItem('openview_alerts_service_v1', 'http://127.0.0.1:9'); return true; })()`);
    let waiting;
    try {
      await sleep(2300);
      await give(120, 90, 'image/png', PASTE);
      s = await D.wait(`d.count === 4 && d.list[3].tool === 'image' && d.list[3].data.image.width === 120`, 'the image pasted without the box', 10000);
      waiting = s.list[3].data.image.id;
      await toastSaid('/the image is kept in this browser until it does/', 'the notice that the image is kept in the browser');
      await cdp.waitFor(`__openview.localImages().then((l) => l.includes(${js(waiting)}))`, 6000, "the image in the browser's own store");
      await reload(`__t.chart('chart-1').drawing.count === 4`);
      await D.wait(`d.list[3].info && d.list[3].info.state === 'ready' && !d.list[3].info.fromBox`, "the image drawn from the browser's own store after a reload", 12000);
    } finally {
      if (GATE_MODE && (!alertsProc || alertsProc.exitCode !== null)) await startAlertsService();
    }
    await cdp.eval(`__openview.syncLocalImages()`);
    await cdp.waitFor(`__openview.localImages().then((l) => l.length === 0)`, 8000, "the browser's own store to be empty once the box took the image");
    if ((await fetch(`${ALERTS_URL}/api/images/${waiting}`, { method: 'HEAD', headers: codeHeaders() })).status !== 200) throw new Error('the box did not get the image that waited in the browser');

    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return `640 x 360 pasted, shown ${w} x ${h} in the middle of the pane, kept by the box as ${id.slice(0, 8)}… (${bytes} bytes, immutable); sized by a corner in its shape; Style (Image, Transparency) and Visibility; two reloads, one download; 2001px refused; the Image dialog (a JPEG, transparency 30); a WEBP dropped on the chart; without the box kept in the browser, drawn from there, sent up`;
  });

  await step("content: a link to an X post pasted on the chart becomes TradingView's Post card over the bar of its time: the box asks X once (the post, its avatar), a reload and a second paste ask nobody; its link opens the post; moved aside it keeps a line to its bar; what X does not know says so; an idea's link becomes its card with the author's badge and Long; the toolbar's Post and Idea dialogs; any other text becomes a Text; what was copied on the chart still goes first", async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const near = (a, b, what, tol = 1) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    const pasteText = (text) =>
      cdp.eval(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${js(text)}); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
    const asked = (re) => stub.calls.filter((c) => re.test(c)).length;
    // The post is made a third of the way into a bar of the chart: the one with the lowest high of a stretch in
    // view, so that its card has room over it. The idea is made 14 bars later.
    const { bar, span } = await cdp.eval(
      `(() => { const all = __openview.barsOf('chart-1'); const b = all.slice(-110, -50); return { bar: b.reduce((m, x) => (x.high < m.high ? x : m), b[0]), span: all[all.length - 1].timestamp - all[all.length - 2].timestamp }; })()`
    );
    stub.postTime = bar.timestamp + Math.floor(span / 3000) * 1000;
    stub.ideaTime = stub.postTime + 14 * span;
    const link = 'https://x.com/tradingview/status/20';
    await pasteText(link);
    let s = await D.wait(`d.count === 1 && d.list[0].tool === 'post' && d.selected === d.list[0].id && d.list[0].info && d.list[0].info.onBar && d.list[0].info.avatar === 'ready'`, 'the post over its bar, with its avatar', 12000);
    let d = s.list[0];
    const post = d.data.post;
    if (post.user !== 'TradingView' || post.username !== '@tradingview' || !/Always do your own research\.$/.test(post.text) || post.url !== link || !/^[0-9a-f]{64}\.png$/.test(post.avatar)) throw new Error(`the post: ${js(post)}`);
    if (post.createdAt !== Math.floor(stub.postTime / 1000)) throw new Error(`made at ${post.createdAt}, the stub said ${stub.postTime / 1000}`);
    // X was asked once: for the post and for its avatar.
    if (asked(/^\/tweet-result\?id=20&token=/) !== 1 || asked(/^\/profile_images\/.*_400x400\.png$/) !== 1) throw new Error(`X was asked: ${js(stub.calls)}`);
    if (d.points[0].time !== bar.timestamp) throw new Error(`the card is on the bar of ${d.points[0].time}, the post was made in the bar of ${bar.timestamp}`);
    // The card: 58px of head, the text's lines, an empty one, the link, 41px of foot; it hangs from its point by
    // the middle of its upper edge.
    const [cl, ct, cw, ch] = d.info.card;
    if (d.info.lines !== 3) throw new Error(`${d.info.lines} lines of text for a post of three`);
    near(ch, 14 * (d.info.lines + 2) * 1.2 + 58 + 41, "the card's height", 0.01);
    const at = { x: d.px[0].x - s.pane.left, y: d.px[0].y - s.pane.top };
    near(cl + cw / 2, at.x, 'the card centred on its bar');
    near(ct, at.y, 'the card hanging from its point');
    const line = d.info.connector;
    if (!line || line.length !== 2) throw new Error(`the line to the bar: ${js(line)}`);
    near(line[0].x, at.x, 'the line under the middle of the card');
    // Half way up the room over the bar: the bar's high is 2px beyond the end of the line.
    if (ct + ch < line[1].y) near(ct, (line[1].y + 2) / 2, 'the card half way up the room over its bar', 1.5);
    const t = new Date(stub.postTime);
    const two = (n) => String(n).padStart(2, '0');
    const date = `${two(t.getUTCDate())} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][t.getUTCMonth()]} '${String(t.getUTCFullYear()).slice(2)} · ${two(t.getUTCHours())}:${two(t.getUTCMinutes())}`;
    if (d.info.date !== date) throw new Error(`the card's date is "${d.info.date}", expected "${date}"`);
    await shot('drawing-post');

    // Its dialog has the Visibility tab alone.
    const dialog = sel('drawing-settings');
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((t) => t.innerText.trim()).join(' | ')`);
    if (tabs !== 'Visibility') throw new Error(`the post's tabs: ${tabs}`);
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');

    // Its link opens the post in a new tab.
    await cdp.eval(`(() => { window.__opened = []; window.__open = window.open; window.open = (u) => { window.__opened.push(String(u)); return null; }; return true; })()`);
    await D.click(Math.round(s.pane.left + d.info.link[0] + 20), Math.round(s.pane.top + d.info.link[1] + 8));
    await cdp.waitFor(`window.__opened.length === 1 && window.__opened[0] === ${js(link)}`, 4000, 'the post to be opened by its link');
    await cdp.eval(`(() => { window.open = window.__open; return true; })()`);

    // Moved aside by its anchor it keeps a line to its bar.
    const grip = D.handle(d, 0);
    await D.drag(grip.x, grip.y, grip.x + 240, grip.y + 20, 8);
    s = await D.wait(`d.list[0].points[0].time !== ${bar.timestamp} && d.list[0].info.connector`, 'the card moved aside');
    const aside = s.list[0].info.connector;
    near(aside[aside.length - 1].x, at.x, 'the line still ends at the bar of the post', 1.5);
    if (aside.length !== 4 && !(aside.length === 2 && aside[0].y === aside[1].y)) throw new Error(`the line of a card beside its bar: ${js(aside)}`);

    // A reload draws the card from what the drawing keeps: nobody is asked.
    const callsBefore = stub.calls.length;
    await reload(`__t.chart('chart-1').drawing.count === 1`);
    await D.wait(`d.list[0].tool === 'post' && d.list[0].info && d.list[0].info.avatar === 'ready'`, 'the post after a reload, its avatar from the box', 12000);
    // The same post once more, by its other address: the box reads it from its disk.
    const fromDisk = (await boxContent()).postsFromDisk;
    await pasteText('https://twitter.com/tradingview/status/20?s=20');
    await D.wait(`d.count === 2 && d.list[1].tool === 'post'`, 'the post a second time', 10000);
    if (stub.calls.length !== callsBefore) throw new Error(`X was asked again: ${js(stub.calls.slice(callsBefore))}`);
    if ((await boxContent()).postsFromDisk !== fromDisk + 1) throw new Error('the box did not read the post from its disk');

    // What X does not know says so, and so does a link to X that is no post; nothing is drawn.
    await pasteText('https://x.com/tradingview/status/404404');
    await toastSaid('/X does not know this link\\./', 'the notice for a post X does not know');
    await pasteText('https://x.com/tradingview');
    await toastSaid('/This is not a link to an X post\\./', 'the notice for a link that is no post');
    if ((await D.state()).count !== 2) throw new Error('a card was drawn for a link that is no post');

    // The toolbar's Post: TradingView's dialog asks for the link.
    const linkDialog = sel('link-dialog');
    const asks = () =>
      cdp.eval(`(() => { const d = document.querySelector('${linkDialog}'); return { title: d.innerText.trim().split('\\n')[0].trim(), placeholder: d.querySelector('${sel('link-dialog-input')}').placeholder, ok: !d.querySelector('${sel('link-dialog-ok')}').disabled }; })()`);
    await pickContent('post');
    await cdp.waitFor(`__t.count('${linkDialog}') === 1`, 4000, 'the Post dialog');
    const postAsks = await asks();
    if (postAsks.title !== 'Post' || postAsks.placeholder !== 'Insert a link to the X post' || postAsks.ok) throw new Error(`the Post dialog: ${js(postAsks)}`);
    await D.setValue(sel('link-dialog-input'), link);
    await sleep(150);
    await cdp.eval(`__t.click('${sel('link-dialog-ok')}')`);
    await D.wait(`d.count === 3 && d.list[2].tool === 'post' && !d.tool`, 'the post of the dialog', 10000);
    await cdp.waitFor(`__t.count('${linkDialog}') === 0`, 4000, 'the Post dialog to close');

    // An idea's link becomes its card: its name, the author with the badge of the plan, Long.
    const ideaLink = 'https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G-BITCOIN-Pullback-While-Major-Triangle-Fractal-is-Still-Intact/';
    await pasteText(ideaLink);
    s = await D.wait(`d.count === 4 && d.list[3].tool === 'idea' && d.list[3].info && d.list[3].info.avatar === 'ready'`, 'the idea', 12000);
    d = s.list[3];
    const idea = d.data.idea;
    if (idea.uuid !== 'tFDUEJ8G' || idea.username !== 'VincePrince' || !/^BITCOIN: Pullback/.test(idea.name) || idea.direction !== 1 || idea.url !== ideaLink) throw new Error(`the idea: ${js(idea)}`);
    if (d.info.badge !== 'ULTIMATE' || d.info.direction !== 1) throw new Error(`the idea's card: ${js(d.info)}`);
    near(d.info.card[3], 14 * d.info.lines * 1.2 + 46 + 10 + 33 + 26.4, "the idea card's height", 0.01);
    if (asked(/^\/api\/v1\/ideas\/tFDUEJ8G\/$/) !== 1 || asked(/^\/userpics\//) !== 1) throw new Error(`TradingView was asked: ${js(stub.calls)}`);
    await shot('drawing-idea');
    // The toolbar's Idea; a link that is not an idea's closes it without a word.
    await pickContent('idea');
    await cdp.waitFor(`__t.count('${linkDialog}') === 1`, 4000, 'the Idea dialog');
    const ideaAsks = await asks();
    if (ideaAsks.title !== 'Idea' || ideaAsks.placeholder !== 'Insert a link to the idea' || ideaAsks.ok) throw new Error(`the Idea dialog: ${js(ideaAsks)}`);
    await D.setValue(sel('link-dialog-input'), 'https://example.com/');
    await sleep(150);
    await cdp.eval(`__t.click('${sel('link-dialog-ok')}')`);
    await cdp.waitFor(`__t.count('${linkDialog}') === 0`, 4000, 'the Idea dialog to close');
    await sleep(400);
    if ((await D.state()).count !== 4) throw new Error('a drawing was made of a link that is no idea');

    // A post from before the bars the chart has loaded: its card stands at its date, and the chart says where it is.
    await pasteText('https://x.com/tradingview/status/21');
    s = await D.wait(`d.count === 5 && d.list[4].tool === 'post' && d.selected === d.list[4].id && d.list[4].info`, 'the post from before the loaded bars', 12000);
    if (s.list[4].info.onBar || s.list[4].points[0].time !== Date.UTC(2010, 5, 1, 12)) throw new Error(`a post of 2010: ${js({ info: s.list[4].info, points: s.list[4].points })}`);
    await toastSaid('/The post is from 01 Jun 2010, before the bars this chart has loaded/', 'the notice for a post older than the loaded bars');
    await D.chord('Delete', 'Delete', 46, 0);
    await D.wait(`d.count === 4`, 'the old post to be removed');

    // Any other text pasted on the chart becomes a Text in the middle of the pane.
    await pasteText('a pasted note');
    s = await D.wait(`d.count === 5 && d.list[4].tool === 'text' && d.list[4].text === 'a pasted note' && d.selected === d.list[4].id`, 'the pasted text');
    near(s.list[4].px[0].y - s.pane.top, s.pane.height / 2, 'the text in the middle of the pane', 1.5);
    // What was copied on the chart still goes first: by the paste key, and by a paste that brings its title.
    await D.chord('c', 'KeyC', 67, CTRL);
    await sleep(250);
    await D.chord('v', 'KeyV', 86, CTRL);
    await D.wait(`d.count === 6 && d.list[5].tool === 'text' && d.list[5].text === 'a pasted note'`, 'the copied text pasted by the key');
    await pasteText('Text');
    await D.wait(`d.count === 7 && d.list[6].tool === 'text' && d.list[6].text === 'a pasted note'`, 'the copied text pasted by a paste that brings its title');

    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return `post of ${post.username} on the bar of its time, card ${Math.round(cw)} x ${Math.round(ch)} with "${date}", X asked once for it (${asked(/^\/tweet-result\?id=20&/)} post, ${asked(/^\/profile_images\//)} avatar), none on a reload or a second paste; link opened; line to its bar when moved; idea of ${idea.username} with ${d.info.badge} and Long, TradingView asked once; unknown post and a profile link refused; a post of 2010 at its date with a notice; Post and Idea dialogs; text pasted as a Text; copied drawings first`;
  });
}
