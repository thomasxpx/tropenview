import { js, sel, sleep } from '../config.mjs';

/** Drawing tools by family: every flyout tool is drawn; regression trend, channels and pitchforks against their maths. */
export async function drawingToolSteps(ctx) {
  const { step, D, cdp, shot, CTRL, reload } = ctx;
  // --- drawings (phase C) -------------------------------------------------------
  await step('drawing a trend line saves it per symbol; the remove menu clears it', async () => {
    if ((await D.state()).count !== 0) throw new Error('drawings exist before the first one is drawn');
    const errorsBefore = cdp.exceptions.length;
    const blueBefore = await cdp.eval(`__t.colorPixels('chart-1', 41, 98, 255)`);
    await cdp.eval(`__t.click('${sel('drawing-tool', '[data-tool="trendLine"]')}')`);
    await D.wait(`d.tool === 'trendLine'`, 'the trend line tool');
    const a = await D.at(0.3, 0.35);
    const b = await D.at(0.55, 0.5);
    await D.click(a.x, a.y);
    if ((await D.state()).draft !== 1) throw new Error('the first click did not start the line');
    await D.click(b.x, b.y);
    const s = await D.wait(`d.count === 1 && !d.tool`, 'the finished trend line');
    const line = s.list[0];
    if (line.tool !== 'trendLine' || line.points.length !== 2) throw new Error(`drawn: ${js(line)}`);
    if (Math.abs(line.px[0].y - a.y) > 1.5 || Math.abs(line.px[1].y - b.y) > 1.5) throw new Error(`anchors are not where the clicks were: ${js(line.px)} for ${js([a, b])}`);
    if (Math.abs(line.px[0].x - a.x) > 8 || Math.abs(line.px[1].x - b.x) > 8) throw new Error(`anchors are not on the clicked bars: ${js(line.px)} for ${js([a, b])}`);
    const blue = await cdp.eval(`__t.colorPixels('chart-1', 41, 98, 255)`);
    if (blue - blueBefore < 20) throw new Error(`the line is not painted (${blue - blueBefore} more blue pixels)`);
    const saved = await D.saved('BTCUSDT');
    if (!saved || saved.drawings.length !== 1 || saved.drawings[0].tool !== 'trendLine') throw new Error(`saved: ${js(saved)}`);
    await shot('drawing');
    await cdp.eval(`__t.click('${sel('remove-drawings')}')`);
    const label = await cdp.waitFor(`__t.text('${sel('remove-menu-drawings')}')`, 4000, 'the remove menu');
    if (label.trim() !== 'Remove 1 drawing') throw new Error(`remove menu says "${label}"`);
    await cdp.eval(`__t.click('${sel('remove-menu-drawings')}')`);
    await D.wait('d.count === 0', 'the drawing to be removed');
    const after = await D.saved('BTCUSDT');
    if (!after || after.drawings.length !== 0) throw new Error(`still saved: ${js(after)}`);
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return `2 points at ${js(line.px)}, ${blue - blueBefore} blue pixels, saved and cleared`;
  });

  // [tool, clicks | 'stroke' | 'open', stored points]
  const FAMILIES = [
    ['lines', 'lines', [
      ['trendLine', 2], ['ray', 2], ['infoLine', 2], ['extendedLine', 2], ['trendAngle', 2], ['hLine', 1], ['hRay', 1], ['vLine', 1], ['crossLine', 1], ['parallelChannel', 3],
      // A study line tool: its points are bar times, their prices come from the fitted line.
      ['regressionTrend', 2, 2, { freeY: true }],
    ]],
    ['channels and pitchforks', 'lines', [['flatTopBottom', 3], ['disjointChannel', 3], ['pitchfork', 3], ['schiffPitchfork', 3], ['modifiedSchiff', 3], ['insidePitchfork', 3]]],
    ['Fibonacci', 'fib', [
      ['fibRetracement', 2], ['fibExtension', 3], ['fibChannel', 3], ['fibTimeZone', 2], ['fibFan', 2], ['fibTime', 3], ['fibCircles', 2], ['fibSpiral', 2], ['fibArcs', 2],
      ['fibWedge', 3], ['pitchfan', 3],
    ]],
    ['Gann', 'fib', [['gannBox', 2], ['gannSquareFixed', 2], ['gannSquare', 2], ['gannFan', 2]]],
    ['chart patterns', 'patterns', [['xabcd', 5], ['cypher', 5], ['headShoulders', 7], ['abcd', 4], ['trianglePattern', 4], ['threeDrives', 7]]],
    ['Elliott waves', 'patterns', [['elliottImpulse', 6], ['elliottCorrection', 4], ['elliottTriangle', 6], ['elliottDouble', 4], ['elliottTriple', 6]]],
    ['cycles', 'patterns', [['cyclicLines', 2], ['timeCycles', 2], ['sineLine', 2]]],
    // A curve gets the point it runs through with its second click, a double curve two of them.
    ['rotated rectangle, arc and curves', 'shapes', [['rotatedRectangle', 3], ['arc', 3], ['curve', 2, 3], ['doubleCurve', 2, 4]]],
    ['forecasting and measurement', 'prediction', [['longPosition', 1, 3], ['shortPosition', 1, 3], ['projection', 3], ['priceRange', 2], ['dateRange', 2], ['datePriceRange', 2],
      // A forecast between two bars; a bars pattern, whose points go over their bars; a ghost feed of three points, ended with Enter.
      ['forecast', 2], ['barsPattern', 2, 2, { freeY: true }], ['ghostFeed', 'open'],
      // The volume line tools: one click on a bar; their level is worked out, not the click's.
      ['anchoredVwap', 1, 1, { freeY: true }], ['anchoredVolumeProfile', 1, 1, { freeY: true }],
    ]],
    ['geometric shapes', 'shapes', [
      ['brush', 'stroke'], ['highlighter', 'stroke'], ['arrowMarker', 2], ['arrow', 2], ['arrowUp', 1], ['arrowDown', 1], ['rectangle', 2], ['path', 'open'], ['circle', 2],
      ['ellipse', 2, 3], ['polyline', 'open'], ['triangle', 3],
    ]],
    // A signpost stands over its bar, by per cent of the room there: its anchor is on the label, not on the click.
    ['annotation', 'text', [
      ['text', 1], ['note', 1], ['priceNote', 2], ['pin', 1], ['table', 1], ['callout', 2], ['comment', 1], ['priceLabel', 1], ['signpost', 1, 1, { freeY: true }], ['flagMark', 1],
    ]],
  ];
  for (const [family, group, tools] of FAMILIES) {
    await step(`drawing tools, ${family}: ${tools.map((t) => t[0]).join(', ')}`, async () => {
      await D.clear();
      const errorsBefore = cdp.exceptions.length;
      const drawn = [];
      for (let k = 0; k < tools.length; k++) {
        const [tool, how, stored, opts = {}] = tools[k];
        const fx = 0.12 + 0.06 * (k % 6);
        const fy = 0.3 + 0.05 * (k % 4);
        // Up to seven clicks: the first four as ever, the rest zigzag on to the right.
        const spots = [[fx, fy], [fx + 0.2, fy + 0.14], [fx + 0.08, fy + 0.28], [fx + 0.26, fy + 0.3], [fx + 0.32, fy + 0.12], [fx + 0.38, fy + 0.26], [fx + 0.44, fy + 0.1]];
        const before = (await D.state()).count;
        await D.pick(group, tool);
        let clicked = [];
        if (how === 'stroke') {
          const a = await D.at(spots[0][0], spots[0][1]);
          const b = await D.at(spots[1][0], spots[1][1]);
          await D.drag(a.x, a.y, b.x, b.y, 12);
        } else {
          const n = how === 'open' ? 3 : how;
          for (let i = 0; i < n; i++) {
            const p = await D.at(spots[i][0], spots[i][1]);
            clicked.push(p);
            await D.click(p.x, p.y);
          }
          if (how === 'open') {
            // A path or polyline takes any number of points; Enter ends it.
            if ((await D.state()).draft !== 3) throw new Error(`${tool}: ${(await D.state()).draft} points placed after 3 clicks`);
            await cdp.key('Enter', 'Enter', 13);
          }
        }
        const s = await D.wait(`d.count === ${before + 1} && !d.tool`, `${tool} to be finished`);
        const d = s.list[s.list.length - 1];
        if (d.tool !== tool) throw new Error(`${tool}: the new drawing is a ${d.tool}`);
        const points = Array.isArray(d.points) ? d.points.length : d.points;
        const want = how === 'stroke' ? null : how === 'open' ? 3 : stored ?? how;
        if (want !== null && points !== want) throw new Error(`${tool}: ${points} points stored, expected ${want}`);
        if (how === 'stroke' && points < 2) throw new Error(`${tool}: a stroke of ${points} point(s)`);
        if (clicked.length && ((!opts.freeY && Math.abs(d.px[0].y - clicked[0].y) > 1.5) || Math.abs(d.px[0].x - clicked[0].x) > 8)) {
          throw new Error(`${tool}: first anchor ${js(d.px[0])} is not at the click ${js(clicked[0])}`);
        }
        if (['text', 'note', 'callout', 'pin', 'comment', 'signpost'].includes(tool)) {
          // The text tools open their inline editor: type, then Ctrl+Enter.
          await cdp.waitFor(`__t.count('${sel('drawing-text-editor')}') === 1`, 4000, `the text editor of the ${tool}`);
          await cdp.send('Input.insertText', { text: `${tool} one` });
          await D.chord('Enter', 'Enter', 13, CTRL);
          await cdp.waitFor(`__t.count('${sel('drawing-text-editor')}') === 0`, 4000, 'the text editor to close');
          const text = (await D.state()).list.find((x) => x.id === d.id).text;
          if (text !== `${tool} one`) throw new Error(`${tool}: text is ${js(text)}`);
        }
        drawn.push(tool);
        await cdp.key('Escape', 'Escape', 27);
        await sleep(120);
      }
      const s = await D.state();
      if (s.count !== tools.length) throw new Error(`${s.count} drawings after ${tools.length} tools`);
      const saved = await D.saved('BTCUSDT');
      if (saved.drawings.length !== tools.length) throw new Error(`${saved.drawings.length} drawings saved`);
      if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
      await shot(`drawings-${family.replace(/[^a-z]+/gi, '-').toLowerCase()}`);
      return `${drawn.length} tools drawn and saved`;
    });
  }


  await step('regression trend: the lines against a least-squares fit of the bars, inputs, style, the width button, a move, a reload', async () => {
    await D.clear();
    const clicked = await D.place('lines', 'regressionTrend', [[0.3, 0.4], [0.62, 0.55]]);
    let s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the regression trend');
    let d = s.list[0];
    if (d.tool !== 'regressionTrend' || d.points.length !== 2) throw new Error(`drawn: ${js(d)}`);
    // Its two points are bar times only: the anchors sit on the base line, under the clicked bars.
    if (Math.abs(d.px[0].x - clicked[0].x) > 8 || Math.abs(d.px[1].x - clicked[1].x) > 8) throw new Error(`anchors ${js(d.px)} are not on the clicked bars ${js(clicked)}`);
    if (d.handles.length !== 0) throw new Error(`a regression trend has no anchors to reshape it, found ${js(d.handles)}`);
    if (d.marks.length !== 4) throw new Error(`${d.marks.length} selection marks, TradingView shows 4 (the ends of the base and the upper line)`);
    // An independent fit: ordinary least squares of the closes on the bar number, the sample deviation of the
    // residuals, Pearson's r of the closes against the fitted line.
    const fit = async (info, source = 'close') => {
      const bars = await cdp.eval(`__openview.barsOf('chart-1').filter((b) => b.timestamp >= ${info.firstTime} && b.timestamp <= ${info.lastTime}).map((b) => ({ o: b.open, h: b.high, l: b.low, c: b.close }))`);
      const y = bars.map((b) => (source === 'hl2' ? (b.h + b.l) / 2 : b.c));
      const n = y.length;
      const mx = (n - 1) / 2;
      const my = y.reduce((a, v) => a + v, 0) / n;
      let sxx = 0;
      let sxy = 0;
      let syy = 0;
      y.forEach((v, i) => {
        sxx += (i - mx) ** 2;
        sxy += (i - mx) * (v - my);
        syy += (v - my) ** 2;
      });
      const slope = sxy / sxx;
      const a = my - slope * mx;
      const line = (i) => a + slope * i;
      const sd = Math.sqrt(y.reduce((acc, v, i) => acc + (v - line(i)) ** 2, 0) / (n - 1));
      const above = Math.max(...bars.map((b, i) => b.h - line(i)));
      const below = Math.max(...bars.map((b, i) => line(i) - b.l));
      return { n, base: [line(0), line(n - 1)], sd, above, below, r: Math.abs(sxy / Math.sqrt(sxx * syy)) };
    };
    const near = (got, want, what) => {
      if (!(Math.abs(got - want) <= Math.max(1e-6, Math.abs(want) * 1e-9))) throw new Error(`${what}: ${got}, the independent fit gives ${want}`);
    };
    let own = await fit(d.info);
    if (d.info.bars !== own.n || own.n < 10) throw new Error(`${d.info.bars} bars in the tool, ${own.n} between its times`);
    near(d.info.base[0], own.base[0], 'base line start');
    near(d.info.base[1], own.base[1], 'base line end');
    near(d.info.up[0], own.base[0] + 2 * own.sd, 'upper line start (2 deviations)');
    near(d.info.down[1], own.base[1] - 2 * own.sd, 'lower line end (-2 deviations)');
    near(d.info.pearsons, own.r, "Pearson's R");
    await shot('drawing-regression-trend');
    // The floating toolbar: TradingView's has the line width only (no colour buttons), and it sets the three lines.
    const bar = await cdp.eval(`Array.from(document.querySelectorAll('${sel('drawing-toolbar-floating')} button')).map((b) => b.getAttribute('data-testid')).join(' ')`);
    if (!/drawing-bar-width/.test(bar) || /drawing-bar-color|drawing-bar-fill|drawing-bar-text/.test(bar)) throw new Error(`toolbar buttons: ${bar}`);
    await cdp.eval(`__t.click('${sel('drawing-bar-width')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-width')}') === 4`, 4000, 'the width menu');
    await cdp.eval(`document.querySelector('${sel('drawing-width', '[data-width="3"]')}').click()`);
    s = await D.wait(`d.list[0].style.upWidth === 3 && d.list[0].style.downWidth === 3 && d.list[0].style.baseWidth === 3`, 'the three lines at 3px');
    // Settings: TradingView's tabs, its inputs and its style rows.
    const dialog = sel('drawing-settings');
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((b) => b.innerText.trim()).join(' / ')`);
    if (tabs !== 'Inputs / Style / Coordinates / Visibility') throw new Error(`tabs: ${tabs}`);
    const inputs = await cdp.eval(`__t.text('${sel('drawing-settings-body')}')`);
    for (const label of ['Upper Deviation', 'Lower Deviation', 'Use Upper Deviation', 'Use Lower Deviation', 'Source']) if (!inputs.includes(label)) throw new Error(`the Inputs tab lacks "${label}": ${inputs}`);
    await D.setValue(sel('drawing-number-upperDev'), '3');
    s = await D.wait(`d.list[0].style.upperDev === 3`, 'upper deviation 3');
    near(s.list[0].info.up[0], own.base[0] + 3 * own.sd, 'upper line at 3 deviations');
    // "Use Lower Deviation" off: the lower line goes through the low furthest under the base line.
    await cdp.eval(`__t.click('${sel('drawing-check-useLower')}')`);
    s = await D.wait(`d.list[0].style.useLower === false`, 'use lower deviation off');
    near(s.list[0].info.down[0], own.base[0] - own.below, 'lower line through the furthest low');
    await cdp.eval(`__t.click('${sel('drawing-select-source')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-select-source-menu')} ${sel('select-option')}') === 7`, 4000, 'the seven sources');
    await cdp.eval(`document.querySelectorAll('${sel('drawing-select-source-menu')} ${sel('select-option')}')[4].click()`);
    s = await D.wait(`d.list[0].style.source === 4`, 'source HL2');
    own = await fit(s.list[0].info, 'hl2');
    near(s.list[0].info.base[0], own.base[0], 'base line start on HL2');
    near(s.list[0].info.pearsons, own.r, "Pearson's R on HL2");
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-style')}')`);
    const style = await cdp.eval(`__t.text('${sel('drawing-settings-body')}')`);
    for (const label of ['Base', 'Up', 'Down', 'Extend lines', "Pearson's R"]) if (!style.includes(label)) throw new Error(`the Style tab lacks "${label}": ${style}`);
    await cdp.eval(`__t.click('${sel('drawing-check-extendLines')}')`);
    await D.wait(`d.list[0].style.extendLines === true`, 'extend lines');
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-coords')}')`);
    const coords = await cdp.eval(`[__t.count('${sel('drawing-settings-point')}'), __t.count('${sel('drawing-point-bar')}'), __t.count('${sel('drawing-point-price')}')].join(',')`);
    if (coords !== '2,2,0') throw new Error(`Coordinates rows, bar fields, price fields: ${coords} (TradingView has the two bars only)`);
    await shot('drawing-regression-settings');
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    // A drag moves it along the bars; the lines are fitted again over the new range.
    s = await D.state();
    d = s.list[0];
    const before = d.info;
    const grab = { x: Math.round((d.px[0].x + d.px[1].x) / 2), y: Math.round((d.px[0].y + d.px[1].y) / 2) };
    await D.drag(grab.x, grab.y, grab.x - 90, grab.y - 40, 10);
    s = await D.wait(`d.list[0].info && d.list[0].info.firstTime < ${before.firstTime}`, 'the trend to move left');
    d = s.list[0];
    if (d.info.bars !== before.bars) throw new Error(`the move changed its length: ${before.bars} -> ${d.info.bars} bars`);
    own = await fit(d.info, 'hl2');
    near(d.info.base[1], own.base[1], 'base line end after the move');
    await reload(`c.drawing && c.drawing.count === 1 && c.drawing.list[0].info`, 'the regression trend after the reload');
    s = await D.state();
    const kept = s.list[0];
    if (kept.tool !== 'regressionTrend' || kept.style.upperDev !== 3 || kept.style.useLower !== false || kept.style.source !== 4 || kept.style.extendLines !== true || kept.style.upWidth !== 3) throw new Error(`after the reload: ${js(kept.style)}`);
    if (kept.info.firstTime !== d.info.firstTime || kept.info.bars !== d.info.bars) throw new Error(`range after the reload: ${js(kept.info)}`);
    await D.clear();
    return `${own.n} bars, base ${before.base.map((v) => v.toFixed(2)).join(' -> ')}, R ${before.pearsons.toFixed(6)}; inputs, style, width, move and reload`;
  });

  await step('channels and pitchforks: the derived corner of the flat and the disjoint channel, their fourth anchor, the four pitchfork styles from one dialog', async () => {
    await D.clear();
    const near = (a, b, what, tol = 1.5) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    // Flat top/bottom: the second line is level at the third click, over the bars of the first two.
    let clicked = await D.place('lines', 'flatTopBottom', [[0.2, 0.35], [0.4, 0.45], [0.33, 0.62]]);
    let s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the flat top/bottom');
    let d = s.list[0];
    let pane = s.pane;
    const local = (p) => ({ x: p.x - pane.left, y: p.y - pane.top });
    let second = d.info.second;
    near(second[0].y, second[1].y, 'the flat line is not level', 0.2);
    near(second[0].y, local(clicked[2]).y, 'the flat line is not at the third click');
    near(second[0].x, local(d.px[0]).x, 'the flat line does not start over the first point', 0.6);
    near(second[1].x, local(d.px[1]).x, 'the flat line does not end over the second point', 0.6);
    if (d.handles.map((h) => h.id).join() !== '0,1,2,3') throw new Error(`anchors: ${js(d.handles)}`);
    // The fourth anchor (the corner over the first point) moves the first point's bar and the level.
    const corner = D.handle(d, 3);
    await D.drag(corner.x, corner.y, corner.x - 60, corner.y + 40, 8);
    s = await D.wait(`d.list[0].points[0].time < ${d.points[0].time}`, 'the corner drag to move the first bar');
    const moved = s.list[0];
    if (moved.points[0].price !== d.points[0].price) throw new Error('the corner drag changed the first point\'s price');
    if (!(moved.points[2].price < d.points[2].price)) throw new Error(`the level did not follow the corner: ${d.points[2].price} -> ${moved.points[2].price}`);
    if (moved.points[1].time !== d.points[1].time) throw new Error('the corner drag moved the second point');
    // Settings: Style (line, prices, background), Text with the channel's alignments, no Coordinates tab.
    const dialog = sel('drawing-settings');
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    let tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((b) => b.innerText.trim()).join(' / ')`);
    if (tabs !== 'Style / Text / Visibility') throw new Error(`tabs of the flat top/bottom: ${tabs}`);
    const style = await cdp.eval(`__t.text('${sel('drawing-settings-body')}')`);
    for (const label of ['Line', 'Extend', 'Prices', 'Background']) if (!style.includes(label)) throw new Error(`the Style tab lacks "${label}": ${style}`);
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-text')}')`);
    await D.setValue(sel('drawing-text-input'), 'Range');
    await cdp.eval(`__t.click('${sel('drawing-text-v')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-text-v-menu')} ${sel('select-option')}') === 3`, 4000, 'the vertical alignments');
    const aligns = await cdp.eval(`Array.from(document.querySelectorAll('${sel('drawing-text-v-menu')} ${sel('select-option')}')).map((o) => o.innerText.trim()).join(' / ')`);
    if (aligns !== 'Top / Inside / Bottom') throw new Error(`vertical alignments: ${aligns}`);
    await cdp.eval(`document.querySelectorAll('${sel('drawing-text-v-menu')} ${sel('select-option')}')[1].click()`);
    await D.wait(`d.list[0].text === 'Range' && d.list[0].style.textV === 1`, 'the label inside the channel');
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    await shot('drawing-flat-bottom');
    await D.clear();

    // Disjoint channel: the second line ends at the third click and mirrors the first line's slope.
    clicked = await D.place('lines', 'disjointChannel', [[0.2, 0.35], [0.42, 0.45], [0.36, 0.66]]);
    s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the disjoint channel');
    d = s.list[0];
    pane = s.pane;
    second = d.info.second;
    near(second[1].y, local(clicked[2]).y, 'the second line does not end at the third click');
    near(second[1].y - second[0].y, -(d.px[1].y - d.px[0].y), 'the second line does not mirror the first one', 0.3);
    near(second[1].x, local(d.px[1]).x, 'the second line does not end over the second point', 0.6);
    // Its end anchor over the second bar only moves in price.
    const end = D.handle(d, 2);
    await D.drag(end.x, end.y, end.x + 50, end.y + 30, 8);
    s = await D.wait(`d.list[0].points[2].price < ${d.points[2].price}`, 'the end of the second line to move down');
    if (s.list[0].points[1].time !== d.points[1].time || s.list[0].points[2].time !== d.points[1].time) throw new Error(`the end anchor moved in time: ${js(s.list[0].points)}`);
    await D.clear();

    // Pitchfork: the median from the handle through the middle of the side; the other styles move the handle.
    clicked = await D.place('lines', 'pitchfork', [[0.2, 0.6], [0.34, 0.3], [0.4, 0.55]]);
    s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the pitchfork');
    d = s.list[0];
    pane = s.pane;
    const [p0, p1, p2] = d.px.map(local);
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const same = (a, b, what) => {
      near(a.x, b.x, `${what} (x)`, 0.3);
      near(a.y, b.y, `${what} (y)`, 0.3);
    };
    same(d.info.middle, mid(p1, p2), 'the median does not aim at the middle of the side');
    same(d.info.from, p0, 'the original pitchfork does not start at its handle');
    if (js(d.info.levels) !== '[0.5,1]') throw new Error(`levels shown by default: ${js(d.info.levels)} (TradingView: 0.5 and 1)`);
    if (d.handles.length !== 3) throw new Error(`a pitchfork has 3 anchors, found ${d.handles.length}`);
    await shot('drawing-pitchfork');
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the pitchfork settings');
    tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((b) => b.innerText.trim()).join(' / ')`);
    if (tabs !== 'Style / Coordinates / Visibility') throw new Error(`tabs of the pitchfork: ${tabs}`);
    const rows = await cdp.eval(`[__t.count('${sel('fib-level')}'), __t.count('${sel('drawing-opacity-transparency')}'), __t.count('${sel('drawing-one-color')}'), __t.count('${sel('drawing-check-extendLines')}')].join(',')`);
    if (rows !== '9,1,1,1') throw new Error(`levels, background slider, one colour, extend lines: ${rows}`);
    const options = async () => {
      await cdp.eval(`__t.click('${sel('drawing-select-forkStyle')}')`);
      await cdp.waitFor(`__t.count('${sel('drawing-select-forkStyle-menu')} ${sel('select-option')}') === 4`, 4000, 'the four styles');
    };
    await options();
    const names = await cdp.eval(`Array.from(document.querySelectorAll('${sel('drawing-select-forkStyle-menu')} ${sel('select-option')}')).map((o) => o.innerText.trim()).join(' / ')`);
    if (names !== 'Original / Schiff / Modified Schiff / Inside') throw new Error(`styles: ${names}`);
    // Schiff: the handle goes half way to the second point in price, on its own bar.
    await cdp.eval(`document.querySelectorAll('${sel('drawing-select-forkStyle-menu')} ${sel('select-option')}')[1].click()`);
    s = await D.wait(`d.list[0].style.forkStyle === 3`, 'the Schiff style');
    same(s.list[0].info.from, { x: p0.x, y: (p0.y + p1.y) / 2 }, 'the Schiff pitchfork\'s handle');
    // Modified Schiff: half way to the second point in price and in time.
    await options();
    await cdp.eval(`document.querySelectorAll('${sel('drawing-select-forkStyle-menu')} ${sel('select-option')}')[2].click()`);
    s = await D.wait(`d.list[0].style.forkStyle === 1`, 'the modified Schiff style');
    same(s.list[0].info.from, mid(p0, p1), 'the modified Schiff pitchfork\'s handle');
    // Inside: the lines run along the line from that middle to the third point.
    await options();
    await cdp.eval(`document.querySelectorAll('${sel('drawing-select-forkStyle-menu')} ${sel('select-option')}')[3].click()`);
    s = await D.wait(`d.list[0].style.forkStyle === 2`, 'the inside style');
    same(s.list[0].info.along, { x: p2.x - mid(p0, p1).x, y: p2.y - mid(p0, p1).y }, 'the inside pitchfork\'s direction');
    // A level switched on shows; Ok keeps the style.
    await cdp.eval(`document.querySelectorAll('${sel('fib-level')} input[type="checkbox"], ${sel('fib-level')} [role="checkbox"]')[0].click()`);
    s = await D.wait(`d.list[0].info.levels.length === 3`, 'a third level');
    if (s.list[0].info.levels[0] !== 0.25) throw new Error(`levels after switching the first one on: ${js(s.list[0].info.levels)}`);
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    // The tools of the flyout start in their own style.
    await D.clear();
    const starts = [];
    for (const [tool, style] of [['schiffPitchfork', 3], ['modifiedSchiff', 1], ['insidePitchfork', 2]]) {
      await D.place('lines', tool, [[0.5, 0.6], [0.62, 0.3], [0.68, 0.55]]);
      s = await D.wait(`d.count === ${starts.length + 1} && !d.tool`, `the ${tool}`);
      const made = s.list[s.list.length - 1];
      if (made.tool !== tool || made.style.forkStyle !== style) throw new Error(`${tool} starts as style ${made.style.forkStyle}`);
      starts.push(tool);
      await cdp.key('Escape', 'Escape', 27);
      await sleep(120);
    }
    await D.clear();
    return `flat and disjoint channel with their derived corner; pitchfork styles ${names}; ${starts.join(', ')} start in their style`;
  });
}
