import { js, sel } from '../config.mjs';

/** Fibonacci and Gann tools, chart patterns, Elliott waves, cycles and curved shapes against their points. */
export async function fibGannPatternSteps(ctx) {
  const { step, D, cdp, shot } = ctx;
  await step('Fibonacci tools: channel, time zone, speed resistance fan, trend-based time, circles, spiral, arcs, wedge and pitchfan against their points; their levels in the dialog', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const near = (a, b, what, tol = 1) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    const same = (a, b, what, tol = 1) => {
      near(a.x, b.x, `${what} (x)`, tol);
      near(a.y, b.y, `${what} (y)`, tol);
    };
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const dialog = sel('drawing-settings');
    /** Section titles are upper-cased by their style. */
    const has = (text, label) => text.toLowerCase().includes(label.toLowerCase());
    /** Draw `tool` alone and give its state, its points in pane px. */
    const draw = async (tool, spots) => {
      await D.clear();
      await D.place('fib', tool, spots);
      const s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, `the ${tool}`);
      const d = s.list[0];
      if (d.tool !== tool) throw new Error(`drawn: a ${d.tool} for ${tool}`);
      return { s, d, p: d.px.map((q) => ({ x: q.x - s.pane.left, y: q.y - s.pane.top })) };
    };
    /** The open dialog's tabs and the count of its level rows, by list. */
    const levelsOf = async (what) => {
      await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, `the settings of the ${what}`);
      return cdp.eval(
        `(() => ({ tabs: Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((b) => b.innerText.trim()).join(' / '), lists: Array.from(document.querySelectorAll('${sel('drawing-settings-levels')}')).map((l) => l.getAttribute('data-levels') + ':' + l.querySelectorAll('${sel('fib-level')}').length).join(' '), names: Array.from(document.querySelectorAll('${sel('fib-level-name')}')).map((n) => n.innerText.trim()), text: document.querySelector('${sel('drawing-settings-body')}').innerText }))()`
      );
    };
    const closeDialog = async () => {
      await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    };

    // Fib channel: the base line, moved along the vector to the third point once per coefficient.
    let { d, p } = await draw('fibChannel', [[0.2, 0.55], [0.45, 0.45], [0.26, 0.4]]);
    let lines = d.info.lines;
    if (lines.length !== 11) throw new Error(`a fib channel shows 11 levels by default, found ${lines.length}`);
    const at = (v) => lines.find((l) => l.value === v);
    same(at(0).a, p[0], 'level 0 does not start at the first point');
    same(at(0).b, p[1], 'level 0 does not end at the second point');
    same(at(1).a, p[2], 'level 1 does not run through the third point');
    same(at(1).b, { x: p[1].x + p[2].x - p[0].x, y: p[1].y + p[2].y - p[0].y }, 'level 1 is not parallel to the base');
    same(at(0.5).a, mid(p[0], p[2]), 'level 0.5 is not half way');
    let dlg = await levelsOf('fib channel');
    if (dlg.tabs !== 'Style / Coordinates / Visibility') throw new Error(`tabs of the fib channel: ${dlg.tabs}`);
    if (dlg.lists !== 'levels:24') throw new Error(`levels of the fib channel: ${dlg.lists}`);
    for (const label of ['Extend', 'Use one color', 'Background', 'Prices', 'Percents']) if (!has(dlg.text, label)) throw new Error(`the fib channel's Style tab lacks "${label}": ${dlg.text.replace(/\n+/g, ' | ')}`);
    // Extend right: the levels run on to the edge of the pane (the stored points stay).
    await cdp.eval(`__t.click('${sel('drawing-extend')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-extend-menu')} ${sel('select-option')}') === 4`, 4000, 'the extend options');
    await cdp.eval(`document.querySelectorAll('${sel('drawing-extend-menu')} ${sel('select-option')}')[2].click()`);
    await D.wait(`d.list[0].style.extendRight === true && d.list[0].style.extendLeft === false`, 'Extend right');
    await closeDialog();
    await shot('drawing-fib-channel');

    // Fib time zone: a line every 0, 1, 2, 3, 5, 8... times the bars between the two points.
    ({ d, p } = await draw('fibTimeZone', [[0.3, 0.5], [0.33, 0.42]]));
    if (js(d.info.values) !== '[0,1,2,3,5,8,13,21,34,55,89]') throw new Error(`time zone levels: ${js(d.info.values)}`);
    const unit = p[1].x - p[0].x;
    if (!(unit > 10)) throw new Error(`the two points of the time zone are ${unit}px apart`);
    d.info.values.forEach((v, i) => near(d.info.xs[i], p[0].x + v * unit, `the line of ${v}`, 1.5 + v * 0.02));
    await shot('drawing-fib-timezone');

    // Fib speed resistance fan: price levels from the second point (0) to the first (1), time levels alike.
    ({ d, p } = await draw('fibFan', [[0.22, 0.62], [0.5, 0.36]]));
    const price = (v) => d.info.prices.find((l) => l.value === v);
    const bar = (v) => d.info.bars.find((l) => l.value === v);
    if (d.info.prices.length !== 7 || d.info.bars.length !== 7) throw new Error(`fan levels: ${d.info.prices.length} price, ${d.info.bars.length} time`);
    near(price(0).y, p[1].y, 'price level 0 is not at the second point');
    near(price(1).y, p[0].y, 'price level 1 is not at the first point');
    near(price(0.5).y, (p[0].y + p[1].y) / 2, 'price level 0.5 is not half way');
    near(bar(0).x, p[1].x, 'time level 0 is not at the second point', 1.5);
    near(bar(1).x, p[0].x, 'time level 1 is not at the first point', 1.5);
    dlg = await levelsOf('fib fan');
    if (dlg.lists !== 'levels:7 levels2:7') throw new Error(`levels of the fib fan: ${dlg.lists}`);
    for (const label of ['Price levels', 'Time levels', 'Left labels', 'Right labels', 'Top labels', 'Bottom labels', 'Grid', 'Reverse']) if (!has(dlg.text, label)) throw new Error(`the fan's Style tab lacks "${label}"`);
    // Reverse: the levels count from the first point.
    await cdp.eval(`__t.click('${sel('drawing-check-reverse')}')`);
    let s = await D.wait(`d.list[0].style.reverse === true`, 'Reverse');
    near(s.list[0].info.prices.find((l) => l.value === 0).y, p[0].y, 'reversed, price level 0 is not at the first point');
    await closeDialog();
    await shot('drawing-fib-fan');

    // Trend-based fib time: the bars of the first move, counted from the third point.
    ({ d, p } = await draw('fibTime', [[0.2, 0.6], [0.28, 0.42], [0.36, 0.52]]));
    if (js(d.info.values) !== '[0,0.382,0.618,1,1.382,1.618,2,2.382,2.618,3]') throw new Error(`trend-based fib time levels: ${js(d.info.values)}`);
    const move = p[1].x - p[0].x;
    near(d.info.xs[0], p[2].x, 'level 0 is not on the third point', 1.5);
    near(d.info.xs[3], p[2].x + move, 'level 1 is not one move after the third point', 1.5);
    // A level sits on a whole bar: within half a bar of its exact place.
    const barWidth = await cdp.eval(`__t.chart('chart-1').view.barSpacing`);
    d.info.values.forEach((v, i) => near(d.info.xs[i], p[2].x + v * move, `the line of ${v}`, barWidth / 2 + 1.5));
    await shot('drawing-fib-time');

    // Fib circles: ellipses around the middle of the two points, level 1 touching their box.
    ({ d, p } = await draw('fibCircles', [[0.3, 0.4], [0.42, 0.56]]));
    same(d.info.centre, mid(p[0], p[1]), 'the circles are not centred between the points');
    near(d.info.rx, Math.abs(p[1].x - p[0].x) / 2, 'the horizontal radius of level 1');
    near(d.info.ry, Math.abs(p[1].y - p[0].y) / 2, 'the vertical radius of level 1');
    if (d.info.values.length !== 11) throw new Error(`fib circles show 11 levels by default, found ${d.info.values.length}`);
    await shot('drawing-fib-circles');

    // Fib speed resistance arcs: around the first point, level 1 through the second.
    ({ d, p } = await draw('fibArcs', [[0.35, 0.35], [0.45, 0.5]]));
    near(d.info.radius, dist(p[0], p[1]), 'the radius of level 1');
    if (d.info.dir !== 1) throw new Error(`the arcs of a falling line open downwards, dir ${d.info.dir}`);
    dlg = await levelsOf('fib arcs');
    if (dlg.lists !== 'levels:11' || !has(dlg.text, 'Full circles')) throw new Error(`the arcs' dialog: ${dlg.lists}, ${dlg.text.slice(0, 200)}`);
    await closeDialog();
    await shot('drawing-fib-arcs');

    // Fib wedge: the third point is put at the second point's distance from the centre.
    ({ d, p } = await draw('fibWedge', [[0.3, 0.5], [0.45, 0.4], [0.5, 0.66]]));
    near(d.info.radius, dist(p[0], p[1]), 'the radius of the wedge');
    near(dist(p[0], p[2]), dist(p[0], p[1]), 'the third point is not at the second one\'s distance', 1.5);
    if (d.handles.length !== 3) throw new Error(`a fib wedge has 3 anchors, found ${d.handles.length}`);
    // Dragging the second point out takes the third one along.
    const edge = D.handle(d, 1);
    await D.drag(edge.x, edge.y, edge.x + 70, edge.y - 20, 8);
    s = await D.wait(`d.list[0].points[1].time > ${d.points[1].time}`, 'the second point of the wedge to move');
    const q = s.list[0].px.map((x) => ({ x: x.x - s.pane.left, y: x.y - s.pane.top }));
    near(dist(q[0], q[2]), dist(q[0], q[1]), 'after the drag the edges are not equally long', 1.5);
    if (!(dist(q[0], q[1]) > dist(p[0], p[1]) + 30)) throw new Error('the wedge did not grow with its second point');
    await shot('drawing-fib-wedge');

    // Fib spiral: a quarter turn per Fibonacci number, a fifth of the distance as its unit.
    ({ d, p } = await draw('fibSpiral', [[0.4, 0.5], [0.46, 0.46]]));
    near(d.info.unit, dist(p[0], p[1]) / 5, 'the unit of the spiral', 0.2);
    await shot('drawing-fib-spiral');

    // Pitchfan: rays from the first point through the side, around its middle.
    ({ d, p } = await draw('pitchfan', [[0.2, 0.6], [0.4, 0.35], [0.46, 0.6]]));
    same(d.info.middle, mid(p[1], p[2]), 'the median does not aim at the middle of the side');
    dlg = await levelsOf('pitchfan');
    if (dlg.lists !== 'levels:9' || !has(dlg.text, 'Median')) throw new Error(`the pitchfan's dialog: ${dlg.lists}`);
    await closeDialog();
    await shot('drawing-pitchfan');
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return 'channel, time zone, fan (and reversed), trend-based time, circles, arcs, wedge (equal edges after a drag), spiral, pitchfan';
  });

  await step('Gann tools: fan, box, square and fixed square against their points; the box\'s corner anchors; named levels, fans and arcs in the dialog', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const near = (a, b, what, tol = 1) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    const dialog = sel('drawing-settings');
    const has = (text, label) => text.toLowerCase().includes(label.toLowerCase());
    const draw = async (tool, spots) => {
      await D.clear();
      await D.place('fib', tool, spots);
      const s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, `the ${tool}`);
      const d = s.list[0];
      if (d.tool !== tool) throw new Error(`drawn: a ${d.tool} for ${tool}`);
      return { s, d, p: d.px.map((q) => ({ x: q.x - s.pane.left, y: q.y - s.pane.top })) };
    };
    const openDialog = async (what) => {
      await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, `the settings of the ${what}`);
      return cdp.eval(
        `(() => ({ lists: Array.from(document.querySelectorAll('${sel('drawing-settings-levels')}')).map((l) => l.getAttribute('data-levels') + ':' + l.querySelectorAll('${sel('fib-level')}').length).join(' '), names: Array.from(document.querySelectorAll('${sel('fib-level-name')}')).map((n) => n.innerText.trim()), text: document.querySelector('${sel('drawing-settings-body')}').innerText }))()`
      );
    };
    const closeDialog = async () => {
      await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    };

    // Gann fan: 1/1 through the second point; the steeper lines on its bar, the flatter ones at its price.
    let { s, d, p } = await draw('gannFan', [[0.2, 0.66], [0.38, 0.46]]);
    const ray = (name) => d.info.rays.find((r) => r.label === name);
    if (d.info.rays.map((r) => r.label).join(' ') !== '1/8 1/4 1/3 1/2 1/1 2/1 3/1 4/1 8/1') throw new Error(`gann fan lines: ${d.info.rays.map((r) => r.label).join(' ')}`);
    const dx = p[1].x - p[0].x;
    const dy = p[1].y - p[0].y;
    near(ray('1/1').x, p[1].x, '1/1 (x)');
    near(ray('1/1').y, p[1].y, '1/1 (y)');
    near(ray('2/1').x, p[1].x, '2/1 is not on the second point\'s bar');
    near(ray('2/1').y, p[0].y + dy / 2, '2/1 is not at half the height');
    near(ray('8/1').y, p[0].y + dy / 8, '8/1 is not at an eighth of the height');
    near(ray('1/2').y, p[1].y, '1/2 is not at the second point\'s price');
    near(ray('1/2').x, p[0].x + dx / 2, '1/2 is not at half the width');
    near(ray('1/3').x, p[0].x + dx / 3, '1/3 is not at a third of the width');
    let dlg = await openDialog('gann fan');
    if (dlg.lists !== 'levels:9' || dlg.names.join(' ') !== '1/8 1/4 1/3 1/2 1/1 2/1 3/1 4/1 8/1') throw new Error(`the gann fan's levels: ${dlg.lists} ${dlg.names.join(' ')}`);
    // A line switched off leaves the fan.
    await cdp.eval(`document.querySelectorAll('${sel('fib-level')} input[type="checkbox"], ${sel('fib-level')} [role="checkbox"]')[0].click()`);
    s = await D.wait(`d.list[0].info.rays.length === 8`, 'the fan without its 1/8 line');
    if (s.list[0].info.rays[0].label !== '1/4') throw new Error(`the first line after switching 1/8 off: ${s.list[0].info.rays[0].label}`);
    await closeDialog();
    await shot('drawing-gann-fan');

    // Gann box: levels 0 to 1 from the first point to the second, both ways; four corner anchors.
    ({ s, d, p } = await draw('gannBox', [[0.25, 0.36], [0.5, 0.6]]));
    const price = (list, v) => list.find((l) => l.value === v);
    if (d.info.prices.length !== 7 || d.info.bars.length !== 7) throw new Error(`gann box levels: ${d.info.prices.length} price, ${d.info.bars.length} time`);
    near(price(d.info.prices, 0).y, p[0].y, 'price level 0 is not at the first point');
    near(price(d.info.prices, 1).y, p[1].y, 'price level 1 is not at the second point');
    near(price(d.info.prices, 0.25).y, p[0].y + (p[1].y - p[0].y) / 4, 'price level 0.25');
    near(price(d.info.bars, 0).x, p[0].x, 'time level 0 is not at the first point', 1.5);
    near(price(d.info.bars, 1).x, p[1].x, 'time level 1 is not at the second point', 1.5);
    if (d.handles.map((h) => h.id).join() !== '0,1,2,3') throw new Error(`anchors of the gann box: ${js(d.handles)}`);
    // The corner under the first point: its drag moves the first point's bar and the second one's price.
    const corner = D.handle(d, 2);
    await D.drag(corner.x, corner.y, corner.x - 50, corner.y + 30, 8);
    s = await D.wait(`d.list[0].points[0].time < ${d.points[0].time}`, 'the corner drag to move the first bar');
    const moved = s.list[0];
    if (moved.points[0].price !== d.points[0].price || moved.points[1].time !== d.points[1].time) throw new Error('the corner drag moved the wrong coordinates');
    if (!(moved.points[1].price < d.points[1].price)) throw new Error('the corner drag did not lower the second point\'s price');
    dlg = await openDialog('gann box');
    if (dlg.lists !== 'levels:7 levels2:7') throw new Error(`levels of the gann box: ${dlg.lists}`);
    for (const label of ['Price levels', 'Time levels', 'Price background', 'Time background', 'Reverse', 'Angles']) if (!has(dlg.text, label)) throw new Error(`the gann box's Style tab lacks "${label}": ${dlg.text.replace(/\n+/g, ' | ')}`);
    await cdp.eval(`__t.click('${sel('drawing-check-reverse')}')`);
    s = await D.wait(`d.list[0].style.reverse === true`, 'Reverse');
    const q = s.list[0].px.map((x) => ({ x: x.x - s.pane.left, y: x.y - s.pane.top }));
    near(price(s.list[0].info.prices, 0).y, q[1].y, 'reversed, price level 0 is not at the second point');
    await closeDialog();
    await shot('drawing-gann-box');

    // Gann square fixed: five cells of the distance between the points, square on the screen.
    ({ s, d, p } = await draw('gannSquareFixed', [[0.3, 0.62], [0.33, 0.57]]));
    const cell = Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y);
    near(d.info.cell, cell, 'the cell of the fixed square', 0.5);
    near(d.info.end.x - d.info.start.x, 5 * cell, 'the fixed square is not five cells wide', 0.5);
    near(d.info.end.y - d.info.start.y, -5 * cell, 'the fixed square is not five cells high, upwards', 0.5);
    dlg = await openDialog('gann square fixed');
    if (dlg.lists !== 'levels:6 levels2:11 levels3:11') throw new Error(`levels, fans and arcs of the fixed square: ${dlg.lists}`);
    if (dlg.names.slice(6, 17).join(' ') !== '8x1 5x1 4x1 3x1 2x1 1x1 1x2 1x3 1x4 1x5 1x8') throw new Error(`fans: ${dlg.names.slice(6, 17).join(' ')}`);
    if (dlg.names.slice(17).join(' ') !== '1x0 1x1 1.5x0 2x0 2x1 3x0 3x1 4x0 4x1 5x0 5x1') throw new Error(`arcs: ${dlg.names.slice(17).join(' ')}`);
    for (const label of ['Levels', 'Fans', 'Arcs', 'Use one color', 'Background', 'Reverse']) if (!has(dlg.text, label)) throw new Error(`the fixed square's Style tab lacks "${label}"`);
    await closeDialog();
    await shot('drawing-gann-square-fixed');

    // Gann square: the same over the box of its two points, with its price range, bars and price per bar.
    ({ s, d, p } = await draw('gannSquare', [[0.3, 0.62], [0.5, 0.38]]));
    const bars = Math.round((d.points[1].time - d.points[0].time) / 900000);
    if (d.info.bars !== bars) throw new Error(`bars of the gann square: ${d.info.bars}, its points are ${bars} bars apart`);
    near(d.info.price, d.points[1].price - d.points[0].price, 'the price range of the gann square', 1e-6);
    near(d.info.ratio, Math.abs((d.points[1].price - d.points[0].price) / bars), 'the price per bar', 1e-6);
    dlg = await openDialog('gann square');
    if (dlg.lists !== 'levels:6 levels2:11 levels3:11' || !has(dlg.text, 'Ranges and ratio')) throw new Error(`the gann square's dialog: ${dlg.lists}`);
    await closeDialog();
    await shot('drawing-gann-square');
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return 'fan (nine named lines), box (levels both ways, corner anchors, reverse), fixed square (5 cells on screen), square (ranges and ratio)';
  });

  await step('patterns: the ratios of XABCD, Cypher, ABCD and Three drives against their points\' prices; the neckline of Head and shoulders; the apex of the Triangle; the Label row', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const round = (v, k) => Math.round(k * v) / k;
    const dialog = sel('drawing-settings');
    const draw = async (tool, spots) => {
      await D.clear();
      await D.place('patterns', tool, spots);
      const s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, `the ${tool}`);
      const d = s.list[0];
      if (d.tool !== tool || d.points.length !== spots.length) throw new Error(`drawn: a ${d.tool} of ${d.points.length} points for ${tool}`);
      if (d.handles.length !== spots.length) throw new Error(`${tool}: ${d.handles.length} anchors for ${spots.length} points`);
      return { s, d, p: d.px.map((q) => ({ x: q.x - s.pane.left, y: q.y - s.pane.top })), v: d.points.map((q) => q.price) };
    };
    const zigzag = [[0.16, 0.66], [0.24, 0.36], [0.31, 0.55], [0.38, 0.42], [0.46, 0.7], [0.52, 0.5], [0.58, 0.62]];
    const expectRatios = (d, want, what) => {
      if (js(d.info.ratios) !== js(want)) throw new Error(`${what}: ${js(d.info.ratios)}, its prices give ${js(want)}`);
    };

    // XABCD: AB against XA, BC against AB, CD against BC, AD against XA, to three decimals.
    let { d, v } = await draw('xabcd', zigzag.slice(0, 5));
    let [X, A, B, C, Dd] = v;
    expectRatios(d, [round(Math.abs((B - A) / (A - X)), 1e3), round(Math.abs((C - B) / (B - A)), 1e3), round(Math.abs((Dd - C) / (C - B)), 1e3), round(Math.abs((Dd - A) / (A - X)), 1e3)], 'XABCD ratios');
    // Its dialog: Label (colour, size, bold, italic), Border, Background.
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings of the XABCD pattern');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((b) => b.innerText.trim()).join(' / ')`);
    if (tabs !== 'Style / Coordinates / Visibility') throw new Error(`tabs of the XABCD pattern: ${tabs}`);
    const text = await cdp.eval(`__t.text('${sel('drawing-settings-body')}')`);
    for (const label of ['Label', 'Border', 'Background']) if (!text.includes(label)) throw new Error(`the XABCD pattern's Style tab lacks "${label}": ${text}`);
    const controls = await cdp.eval(`[__t.count('${sel('drawing-font-color')}'), __t.count('${sel('drawing-font-size')}'), __t.count('${sel('drawing-font-bold')}'), __t.count('${sel('drawing-font-italic')}')].join(',')`);
    if (controls !== '1,1,1,1') throw new Error(`the Label row's colour, size, bold, italic: ${controls}`);
    await cdp.eval(`__t.click('${sel('drawing-font-bold')}')`);
    await D.wait(`d.list[0].style.bold === true`, 'bold tags');
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    await shot('drawing-xabcd');

    // Cypher: the same picture, XC against XA and CD against XC instead.
    ({ d, v } = await draw('cypher', zigzag.slice(0, 5)));
    [X, A, B, C, Dd] = v;
    expectRatios(d, [round(Math.abs((B - A) / (A - X)), 1e3), round(Math.abs((C - X) / (A - X)), 1e3), round(Math.abs((Dd - C) / (C - B)), 1e3), round(Math.abs((Dd - C) / (X - C)), 1e3)], 'Cypher ratios');

    // ABCD: BC against AB, CD against BC.
    ({ d, v } = await draw('abcd', zigzag.slice(0, 4)));
    [A, B, C, Dd] = v;
    expectRatios(d, [round(Math.abs((C - B) / (B - A)), 1e3), round(Math.abs((Dd - C) / (C - B)), 1e3)], 'ABCD ratios');
    await shot('drawing-abcd');

    // Three drives: the second and third drive against the correction before, to two decimals.
    ({ d, v } = await draw('threeDrives', zigzag));
    expectRatios(d, [round(Math.abs((v[3] - v[2]) / (v[2] - v[1])), 100), round(Math.abs((v[5] - v[4]) / (v[4] - v[3])), 100)], 'Three drives ratios');
    await shot('drawing-three-drives');

    // Head and shoulders: the neckline through the two troughs meets the first and the last move.
    let p;
    ({ d, p } = await draw('headShoulders', [[0.15, 0.7], [0.22, 0.5], [0.28, 0.6], [0.36, 0.34], [0.44, 0.62], [0.5, 0.5], [0.57, 0.72]]));
    const onLine = (q, a, b, what, tol = 1) => {
      const cross = ((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
      if (!(Math.abs(cross) <= tol)) throw new Error(`${what}: ${cross.toFixed(2)}px off the line`);
    };
    if (!d.info.left || !d.info.right) throw new Error(`the neckline's ends: ${js(d.info)}`);
    onLine(d.info.left, p[2], p[4], 'the left end of the neckline is not on the line through the troughs');
    onLine(d.info.left, p[0], p[1], 'the left end of the neckline is not on the first move');
    onLine(d.info.right, p[2], p[4], 'the right end of the neckline is not on the line through the troughs');
    onLine(d.info.right, p[5], p[6], 'the right end of the neckline is not on the last move');
    if (!(d.info.left.x > p[0].x && d.info.left.x < p[1].x && d.info.right.x > p[5].x && d.info.right.x < p[6].x)) throw new Error(`the neckline's ends are outside the moves: ${js(d.info)}`);
    await shot('drawing-head-shoulders');

    // Triangle pattern: the lines through A C and B D, from the first bar to their crossing.
    ({ d, p } = await draw('trianglePattern', [[0.2, 0.34], [0.28, 0.66], [0.38, 0.42], [0.46, 0.6]]));
    if (!d.info.apex) throw new Error(`a converging triangle has an apex: ${js(d.info)}`);
    onLine(d.info.apex, p[0], p[2], 'the apex is not on the line through A and C');
    onLine(d.info.apex, p[1], p[3], 'the apex is not on the line through B and D');
    if (!(d.info.apex.x > p[3].x)) throw new Error(`the lines converge to the right of D: apex at ${d.info.apex.x}, D at ${p[3].x}`);
    if (Math.abs(d.info.upper.x - p[0].x) > 0.5 || Math.abs(d.info.lower.x - p[0].x) > 0.5) throw new Error(`the triangle does not start on A's bar: ${js(d.info)}`);
    onLine(d.info.lower, p[1], p[3], 'the lower start is not on the line through B and D');
    await shot('drawing-triangle-pattern');
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return 'XABCD, Cypher, ABCD and Three drives ratios from the stored prices; neckline ends on both moves; triangle apex on both lines';
  });

  await step('Elliott waves: the labels of each wave at its degree (brackets, circles, case), the first label only with the anchors, Wave off', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const dialog = sel('drawing-settings');
    const zigzag = [[0.16, 0.66], [0.24, 0.36], [0.31, 0.55], [0.38, 0.3], [0.46, 0.5], [0.52, 0.28]];
    const WANT = {
      elliottImpulse: '(0) (1) (2) (3) (4) (5)',
      elliottCorrection: '(0) (A) (B) (C)',
      elliottTriangle: '(0) (A) (B) (C) (D) (E)',
      elliottDouble: '(0) (W) (X) (Y)',
      elliottTriple: '(0) (W) (X) (Y) (X) (Z)',
    };
    let s;
    for (const [tool, want] of Object.entries(WANT)) {
      await D.clear();
      const n = want.split(' ').length;
      await D.place('patterns', tool, zigzag.slice(0, n));
      s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, `the ${tool}`);
      const d = s.list[0];
      if (d.points.length !== n || d.handles.length !== n) throw new Error(`${tool}: ${d.points.length} points, ${d.handles.length} anchors, expected ${n}`);
      // Intermediate, TradingView's default degree: in brackets.
      if (d.style.degree !== 7 || d.info.labels.join(' ') !== want) throw new Error(`${tool} at degree ${d.style.degree}: ${d.info.labels.join(' ')}`);
    }
    // The last one drawn (the triple combo): the other degrees through its dialog.
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings of the wave');
    const text = await cdp.eval(`__t.text('${sel('drawing-settings-body')}')`);
    for (const label of ['Color', 'Wave', 'Degree']) if (!text.includes(label)) throw new Error(`the wave's Style tab lacks "${label}": ${text}`);
    const degree = async (index) => {
      await cdp.eval(`__t.click('${sel('drawing-select-degree')}')`);
      await cdp.waitFor(`__t.count('${sel('drawing-select-degree-menu')} ${sel('select-option')}') === 15`, 4000, 'the fifteen degrees');
      const name = await cdp.eval(`(() => { const o = document.querySelectorAll('${sel('drawing-select-degree-menu')} ${sel('select-option')}')[${index}]; const t = o.innerText.trim(); o.click(); return t; })()`);
      return [name, (await D.wait(`d.list[0].style.degree === ${index}`, `degree ${index}`)).list[0].info.labels.join(' ')];
    };
    const seen = [];
    for (const [index, name, want] of [[0, 'Supermillennium', '0 W X Y X Z'], [10, 'Minuette', '(0) (w) (x) (y) (x) (z)'], [14, 'Minuscule', '0 W X Y X Z'], [8, 'Minor', '0 W X Y X Z']]) {
      const [got, labels] = await degree(index);
      if (got !== name || labels !== want) throw new Error(`degree ${index}: "${got}" shows ${labels}, expected "${name}" with ${want}`);
      seen.push(name);
    }
    // Wave off: the labels stay, the line goes.
    await cdp.eval(`__t.click('${sel('drawing-settings-width')} input[type="checkbox"], ${sel('drawing-settings-width')} [role="checkbox"]')`);
    s = await D.wait(`d.list[0].style.showWave === false`, 'the wave line switched off');
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    await shot('drawing-elliott');
    // Neither selected nor hovered, the label of the first point is hidden (as its anchors are).
    if (s.list[0].idle.labels.join(' ') !== 'W X Y X Z') throw new Error(`labels without the anchors: ${s.list[0].idle.labels.join(' ')}`);
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return `five waves labelled at Intermediate; ${seen.join(', ')} from the dialog; the first label only with the anchors`;
  });

  await step('cycles and curved shapes: cyclic lines every N bars, time cycles side by side on one price, the sine line\'s period; the rotated rectangle around its axis, the arc\'s top, the points a curve and a double curve run through', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const near = (a, b, what, tol = 1) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    const dialog = sel('drawing-settings');
    const draw = async (group, tool, spots, stored = spots.length) => {
      await D.clear();
      await D.place(group, tool, spots);
      const s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, `the ${tool}`);
      const d = s.list[0];
      if (d.tool !== tool || d.points.length !== stored) throw new Error(`drawn: a ${d.tool} of ${d.points.length} points for ${tool}`);
      return { s, d, p: d.px.map((q) => ({ x: q.x - s.pane.left, y: q.y - s.pane.top })) };
    };
    const local = (s, q) => ({ x: q.x - s.pane.left, y: q.y - s.pane.top });

    // Cyclic lines: one on the first point, one on the second, then every as many bars to the right edge.
    let { s, d, p } = await draw('patterns', 'cyclicLines', [[0.3, 0.5], [0.36, 0.4]]);
    let unit = p[1].x - p[0].x;
    if (!(d.info.step > 0) || d.info.xs.length < 3) throw new Error(`cyclic lines: ${js(d.info)}`);
    d.info.xs.forEach((x, k) => near(x, p[0].x + k * unit, `cyclic line ${k}`, 1 + k * 0.05));
    if (d.info.xs[d.info.xs.length - 1] > s.pane.width + 1 || d.info.xs[d.info.xs.length - 1] < s.pane.width - unit - 1) throw new Error(`the cyclic lines stop at ${d.info.xs[d.info.xs.length - 1]} in a ${s.pane.width}px pane`);
    await shot('drawing-cyclic-lines');

    // Time cycles: both points on the first one's price; half circles side by side across the pane.
    ({ s, d, p } = await draw('patterns', 'timeCycles', [[0.3, 0.5], [0.38, 0.42]]));
    if (d.points[0].price !== d.points[1].price) throw new Error(`the two points of the time cycles have prices ${d.points[0].price} and ${d.points[1].price}`);
    unit = Math.abs(p[1].x - p[0].x);
    near(d.info.size, unit, 'the width of a cycle');
    d.info.xs.slice(1).forEach((x, k) => near(x - d.info.xs[k], unit, `the gap after cycle ${k}`, 1));
    if (!(d.info.xs[0] <= 0 && d.info.xs[d.info.xs.length - 1] >= s.pane.width - unit)) throw new Error(`the cycles do not cover the pane: ${d.info.xs[0]} to ${d.info.xs[d.info.xs.length - 1]} of ${s.pane.width}`);
    if (!d.info.xs.some((x) => Math.abs(x - Math.min(p[0].x, p[1].x)) <= 1)) throw new Error('no cycle starts on the first point');
    // Dragging one point up takes the other's price along.
    const end = D.handle(d, 1);
    await D.drag(end.x, end.y, end.x, end.y - 40, 6);
    s = await D.wait(`d.list[0].points[1].price > ${d.points[1].price}`, 'the second point of the time cycles to rise');
    if (s.list[0].points[0].price !== s.list[0].points[1].price) throw new Error('after the drag the two points are on different prices');
    await shot('drawing-time-cycles');

    // Sine line: half a period between the points' bars, between their prices.
    ({ s, d, p } = await draw('patterns', 'sineLine', [[0.3, 0.4], [0.35, 0.6]]));
    near(d.info.half, Math.abs(p[1].x - p[0].x), 'half the period');
    near(d.info.height, p[1].y - p[0].y, 'the height of the sine line');
    const periods = (p[0].x - d.info.start) / (2 * d.info.half);
    if (!(d.info.start <= 0) || Math.abs(periods - Math.round(periods)) > 0.01) throw new Error(`the sine line starts at ${d.info.start}, ${periods} periods before its first point`);
    await shot('drawing-sine-line');

    // Rotated rectangle: the first two points are its axis, the third its half height on both sides.
    const clicks = [[0.3, 0.5], [0.45, 0.4], [0.4, 0.6]];
    ({ s, d, p } = await draw('shapes', 'rotatedRectangle', clicks));
    const axis = Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y);
    const off = Math.abs((p[1].x - p[0].x) * (p[2].y - p[0].y) - (p[1].y - p[0].y) * (p[2].x - p[0].x)) / axis;
    near(d.info.half, off, 'the half height of the rotated rectangle', 0.5);
    const [c0, c1, , c3] = d.info.corners;
    near(Math.hypot(c0.x - c3.x, c0.y - c3.y), 2 * off, 'the height of the rotated rectangle');
    near(Math.hypot(c0.x - c1.x, c0.y - c1.y), axis, 'the length of the rotated rectangle');
    near((c0.x + c3.x) / 2, p[0].x, 'the first point is not the middle of its side (x)');
    near((c0.y + c3.y) / 2, p[0].y, 'the first point is not the middle of its side (y)');
    if (Math.abs((c1.x - c0.x) * (c3.x - c0.x) + (c1.y - c0.y) * (c3.y - c0.y)) > 2 * axis) throw new Error('the corners are not at right angles');
    if (d.handles.map((h) => h.id).join() !== '0,1,2,2,2,2') throw new Error(`anchors of the rotated rectangle: ${js(d.handles.map((h) => h.id))}`);
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings of the rotated rectangle');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((b) => b.innerText.trim()).join(' / ')`);
    if (tabs !== 'Style / Visibility') throw new Error(`tabs of the rotated rectangle: ${tabs} (TradingView: no coordinates)`);
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    // An end of the axis moved: the height stays.
    const tip = D.handle(d, 1);
    await D.drag(tip.x, tip.y, tip.x + 60, tip.y + 30, 8);
    s = await D.wait(`d.list[0].points[1].time > ${d.points[1].time}`, 'the axis of the rotated rectangle to move');
    near(s.list[0].info.half, off, 'the half height after moving an end of the axis', 1.5);
    await shot('drawing-rotated-rectangle');

    // Arc: its top over the middle of the chord, as far from it as the third click.
    ({ s, d, p } = await draw('shapes', 'arc', [[0.3, 0.56], [0.5, 0.56], [0.44, 0.36]]));
    const third = local(s, await D.at(0.44, 0.36));
    near(d.info.apex.x, (p[0].x + p[1].x) / 2, 'the top of the arc is not over the middle of the chord', 1.5);
    near(d.info.apex.y, third.y, 'the top of the arc is not at the third click\'s height', 1.5);
    near(Math.abs(d.info.distance), Math.abs(third.y - p[0].y), 'the height of the arc', 1.5);
    if (d.handles.length !== 3) throw new Error(`an arc has 3 anchors, found ${d.handles.length}`);
    const top = D.handle(d, 2);
    near(top.x - s.pane.left, d.info.apex.x, 'the third anchor is not on the top of the arc (x)');
    near(top.y - s.pane.top, d.info.apex.y, 'the third anchor is not on the top of the arc (y)');
    await shot('drawing-arc');

    // Curve: a third point, half way plus 0.15 of the chord with its x and y swapped.
    ({ s, d, p } = await draw('shapes', 'curve', [[0.3, 0.5], [0.5, 0.4]], 3));
    const bend = { x: 0.15 * (p[1].y - p[0].y), y: 0.15 * (p[1].x - p[0].x) };
    near(p[2].x, (p[0].x + p[1].x) / 2 + bend.x, 'the point the curve runs through (x)', 1.5);
    near(p[2].y, (p[0].y + p[1].y) / 2 + bend.y, 'the point the curve runs through (y)', 1.5);
    if (d.handles.length !== 3) throw new Error(`a curve has 3 anchors, found ${d.handles.length}`);
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings of the curve');
    const text = await cdp.eval(`__t.text('${sel('drawing-settings-body')}')`);
    for (const label of ['Line', 'Extend', 'Background']) if (!text.includes(label)) throw new Error(`the curve's Style tab lacks "${label}": ${text}`);
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    await shot('drawing-curve');

    // Double curve: two points, at 0.33 and 0.67 of the sum of its ends in the pane (TradingView's own arithmetic).
    ({ s, d, p } = await draw('shapes', 'doubleCurve', [[0.3, 0.5], [0.5, 0.4]], 4));
    const bend2 = { x: 0.15 * (p[1].y - p[0].y), y: 0.15 * (p[1].x - p[0].x) };
    near(p[2].x, 0.33 * (p[0].x + p[1].x) + bend2.x, 'the first point of the double curve (x)', 1.5);
    near(p[2].y, 0.33 * (p[0].y + p[1].y) + bend2.y, 'the first point of the double curve (y)', 1.5);
    near(p[3].x, 0.67 * (p[0].x + p[1].x) - bend2.x, 'the second point of the double curve (x)', 1.5);
    near(p[3].y, 0.67 * (p[0].y + p[1].y) - bend2.y, 'the second point of the double curve (y)', 1.5);
    if (d.handles.length !== 4) throw new Error(`a double curve has 4 anchors, found ${d.handles.length}`);
    await shot('drawing-double-curve');
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return 'cyclic lines, time cycles (one price, also after a drag), sine line; rotated rectangle (height kept when its axis moves), arc, curve, double curve';
  });
}
