/** Spread expressions: TradingView's tokenizer and grammar, the tree, ids, and the bar rules. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  combineBar,
  combineSeries,
  evaluate,
  factorOutBraces,
  formatExpression,
  getTokenAtPos,
  isSpread,
  isSpreadId,
  parseExpression,
  parseSpreadId,
  parseToken,
  reciprocalText,
  shortName,
  spreadIdOf,
  spreadLegs,
  spreadValue,
  tokenize,
  validateTokens,
  type ExprNode,
  type SpreadBar,
} from '../../../src/shared/spread.ts';

const types = (text: string) => tokenize(text).map((t) => t.type);
const tree = (text: string): ExprNode => {
  const r = parseExpression(text);
  assert.ok(r.ok, `${text}: ${r.ok ? '' : r.error}`);
  return r.ast;
};
const value = (text: string, prices: Record<string, number> = {}) => evaluate(tree(text), (s) => prices[s]);
const refused = (text: string) => {
  const r = parseExpression(text);
  assert.equal(r.ok, false, `${text} should be refused`);
  return r.ok ? '' : r.reason;
};

test('tokens: symbols with exchange prefixes, numbers, operators, braces', () => {
  assert.deepEqual(types('BINANCE:XMRUSDT/BINANCE:ZECUSDT'), ['symbol', 'divide', 'symbol']);
  assert.deepEqual(types('(A+B)*2-C^3'), ['openBrace', 'symbol', 'plus', 'symbol', 'closeBrace', 'multiply', 'number', 'minus', 'symbol', 'power', 'number']);
  assert.deepEqual(types('1/BTCUSDT'), ['number', 'divide', 'symbol']);
  // A ticker that starts with digits is a symbol, and so are perpetual suffixes and builder-dex ids.
  assert.deepEqual(types('1000PEPEUSDT*0.5'), ['symbol', 'multiply', 'number']);
  assert.deepEqual(types('BYBIT:BTCUSDT.P-HL:xyz:AAPL'), ['symbol', 'minus', 'symbol']);
  assert.deepEqual(types('1e3'), ['symbol']);
});

test('tokens: quotes keep operator characters inside one symbol, spaces are tokens of their own', () => {
  const t = tokenize("'OKX:BTC-USDT' / BTCUSDT");
  assert.deepEqual(t.map((x) => x.type), ['symbol', 'whitespace', 'divide', 'whitespace', 'symbol']);
  assert.equal(t[0].value, "'OKX:BTC-USDT'");
  assert.deepEqual(types("'OKX:BTC"), ['incompleteSymbol']);
  assert.deepEqual(types('A $ B').filter((x) => x !== 'whitespace'), ['symbol', 'unparsed', 'symbol']);
  assert.deepEqual(types('.'), ['incompleteNumber']);
});

test('isSpread, the operand under the caret, the exchange prefix of a token', () => {
  assert.equal(isSpread(tokenize('BTCUSDT')), false);
  assert.equal(isSpread(tokenize('BTCUSDT/')), true);
  assert.equal(isSpread(tokenize('BINANCE:XMRUSDT/BINANCE:ZECUSDT')), true);
  const tokens = tokenize('BINANCE:XMRUSDT/ZEC');
  assert.equal(getTokenAtPos(tokens, 19)?.value, 'ZEC');
  assert.equal(getTokenAtPos(tokens, 3)?.value, 'BINANCE:XMRUSDT');
  assert.equal(getTokenAtPos(tokenize('A/'), 2), null);
  assert.deepEqual(parseToken({ value: 'BINANCE:XMRUSDT' }), ['BINANCE', 'XMRUSDT']);
  assert.deepEqual(parseToken({ value: 'XMRUSDT' }), [undefined, 'XMRUSDT']);
  assert.deepEqual(parseToken({ value: "'OKX:BTC-USDT'" }), ['OKX', 'BTC-USDT']);
});

test("the search dialog's state machine: what the operator buttons allow", () => {
  const state = (text: string) => validateTokens(tokenize(text));
  assert.equal(state('').currentState, 'init');
  assert.equal(state('A').currentState, 'var');
  assert.equal(state('A/').currentState, 'operator');
  assert.equal(state('A/').warnings.length, 1);
  assert.equal(state('(A+B').braceBalance, 1);
  assert.equal(state('(A+B').warnings[0].reason, 'unbalanced_brace');
  // A space is a legal character inside a symbol (TradingView's rule): "A B" is one symbol, "2 3" two numbers.
  assert.equal(state('A B').errors.length, 0);
  assert.equal(state('2 3').errors[0].reason, 'unexpected_token');
  assert.equal(state('A//B').errors[0].reason, 'unexpected_token');
  assert.equal(state('-A').errors[0].reason, 'unexpected_token');
  assert.equal(state('A)').errors[0].reason, 'unbalanced_brace');
  assert.equal(state('A$').errors[0].reason, 'unparsed_entity');
  assert.equal(state("A/'B").warnings[0].reason, 'incomplete_token');
  assert.equal(state("'A/B+C").errors.length, 0);
  assert.equal(state('A/B').errors.length + state('A/B').warnings.length, 0);
});

test('precedence: ^ over * / over + -; + - * / left to right, ^ right to left; braces first', () => {
  const p = { A: 2, B: 3, C: 4 };
  assert.equal(value('A+B*C', p), 14);
  assert.equal(value('(A+B)*C', p), 20);
  assert.equal(value('A-B-C', p), -5);
  assert.equal(value('A-(B-C)', p), 3);
  assert.equal(value('A-B+C', p), 3);
  assert.equal(value('C/A/A', p), 1);
  assert.equal(value('C/(A/A)', p), 4);
  assert.equal(value('C/A*B', p), 6);
  assert.equal(value('A*B^A', p), 18);
  assert.equal(value('A^B^A', p), 512);
  assert.equal(value('A^(B^A)', p), 512);
  assert.equal(value('(A+B)^A/C', p), 6.25);
});

test("TradingView's own numbers for precedence and direction (its quote stream, 2026-11-18)", () => {
  // ETHUSDT, BTCUSDT and BNBUSDT as its quotes read while the expressions below were quoted.
  const p = { E: 1814.86, B: 64766.01, N: 592.47 };
  const close = (text: string, tv: number) => {
    const mine = value(text, p);
    assert.ok(Math.abs(mine / tv - 1) < 1e-3, `${text}: ${mine} here, ${tv} on TradingView`);
  };
  close('E^(2^0.5)', 40616.280563757275);
  // Its server takes the braces off "(E^2)^0.5" (the name it gives back is "ETHUSDT^2^0.5") and reads the rest
  // right to left: the same 40616.28, not the 1814.86 the braces ask for.
  close('(E^2)^0.5', 40616.280563757275);
  close('E^2^0.5', 40616.280563757275);
  close('-2^2*E', 7259.44);
  close('E^-1', 0.0005510066892212072);
  close('B+(E-N)', 65988.4);
  close('B-(E-N)', 63549.07);
  close('B*(E/N)', 198397.28854592098);
  close('(B*E)+N', 117541833.3786);
  close('B-(E*N)', -1010670.8237999999);
  close('B/(E*N)', 0.060227776577673135);
  // A minute earlier, at ETHUSDT 1816.39 (2*E^2 = 6598545.2642 gives it), BTCUSDT 64796, BNBUSDT 592.83.
  const q = { E: 1816.39, B: 64796, N: 592.83 };
  const near = (text: string, tv: number) => assert.ok(Math.abs(value(text, q) / tv - 1) < 1e-3, `${text}: ${value(text, q)} here, ${tv} on TradingView`);
  near('2*E^2', 6598545.264200001);
  near('E^2^0.5', 40664.71332823181);
  near('E+B*2', 131412.91);
  near('B-E*2', 61165.48);
  near('B-E-N', 62389.04);
  near('B-E+N', 63574.700000000004);
  near('B/E/N', 0.060176104319999195);
  near('B/E*N', 21148.735940959818);
});

test('constants: decimals, a signed number as an operand, never a signed symbol', () => {
  const p = { A: 10, B: 4 };
  assert.equal(value('A*0.5', p), 5);
  assert.equal(value('1/A', p), 0.1);
  assert.equal(value('-1*A', p), -10);
  assert.equal(value('A*-1', p), -10);
  assert.equal(value('A--1', p), 11);
  assert.equal(value('(-2)*A+B', p), -16);
  assert.equal(value('A-1', p), 9);
  assert.equal(refused('-A'), 'unexpected_token');
  assert.equal(refused('+A'), 'unexpected_token');
  assert.equal(refused('A*-B'), 'unexpected_token');
  assert.equal(refused('A*.5'), 'invalid_number');
  assert.equal(refused('A*5.'), 'invalid_number');
  assert.equal(refused('2*3'), 'no_symbols');
});

test('invalid expressions and their reasons', () => {
  assert.equal(refused(''), 'empty');
  assert.equal(refused('   '), 'empty');
  assert.equal(refused('A/'), 'incomplete');
  assert.equal(refused('A//B'), 'unexpected_token');
  assert.equal(refused('A*2 3'), 'unexpected_token');
  assert.deepEqual((parseExpression('A B/C') as { symbols: string[] }).symbols, ['A B', 'C']);
  assert.equal(refused('(A+B'), 'unbalanced_brace');
  assert.equal(refused('A+B)'), 'unbalanced_brace');
  assert.equal(refused('()'), 'unbalanced_brace');
  assert.equal(refused('A $ B'), 'unparsed_entity');
  assert.equal(refused("A/'B"), 'incomplete_token');
  assert.equal(refused('A(B)'), 'unexpected_token');
  const r = parseExpression('A//B');
  assert.ok(!r.ok && r.offset === 2 && /position 3/.test(r.error));
});

test('at most ten different symbols', () => {
  const ten = 'A+B+C+D+E+F+G+H+I+J';
  const r = parseExpression(ten);
  assert.ok(r.ok && r.symbols.length === 10);
  assert.ok(parseExpression(`${ten}+A*B`).ok, 'a symbol used twice counts once');
  assert.equal(refused(`${ten}+K`), 'too_many_symbols');
});

test('symbols are listed once, in reading order, quotes and spaces off', () => {
  const r = parseExpression("( 'OKX:BTC-USDT' + BINANCE:ETHUSDT ) / 'OKX:BTC-USDT'");
  assert.ok(r.ok);
  assert.deepEqual(r.symbols, ['OKX:BTC-USDT', 'BINANCE:ETHUSDT']);
});

test('writing a tree back: no spaces, only the braces it needs, quotes where the tokenizer needs them', () => {
  const round = (text: string) => formatExpression(tree(text));
  assert.equal(round(' A / B '), 'A/B');
  assert.equal(round('((A))/(B)'), 'A/B');
  assert.equal(round('(A+B)*2'), '(A+B)*2');
  assert.equal(round('(A*B)+2'), 'A*B+2');
  assert.equal(round('A-(B-C)'), 'A-(B-C)');
  assert.equal(round('(A-B)-C'), 'A-B-C');
  assert.equal(round('A*(B-(C-D))'), 'A*(B-(C-D))');
  // TradingView's server names these so: braces off where its factorOutBraces holds them for needless.
  assert.equal(round('A+(B-C)'), 'A+B-C');
  assert.equal(round('A*(B/C)'), 'A*B/C');
  assert.equal(round('A-(B*C)'), 'A-B*C');
  assert.equal(round('A/(B*C)'), 'A/(B*C)');
  assert.equal(round('(A^B)^C'), 'A^B^C');
  assert.equal(round('A^(B^C)'), 'A^B^C');
  assert.equal(round('A^B^C'), 'A^B^C');
  assert.equal(round('(A*B)^C'), '(A*B)^C');
  assert.equal(round('A^(B*C)'), 'A^(B*C)');
  assert.equal(round('-2^2*A'), '-2^2*A');
  assert.equal(round('(A^-1)^B'), 'A^-1^B');
  assert.equal(round('(-1)*A'), '-1*A');
  assert.equal(round("'OKX:BTC-USDT'/A"), "'OKX:BTC-USDT'/A");
  assert.equal(round("'HL:spot:@107'*2"), "'HL:spot:@107'*2");
  assert.equal(round("'BTCUSDT'/HL:xyz:AAPL"), 'BTCUSDT/HL:xyz:AAPL');
  // The text reads back as the same tree.
  for (const text of ['A-(B-C)', 'A/(B/C)', 'A^(B^C)', '(A^B)^C', 'A+(B-C)', 'A*(B/C)', 'A-(B*C-D)', '(A+B)*(C-D)/2', "A--1", 'A*-1^B', '(A*-1)*B', 'A-(-1)']) {
    assert.deepEqual(tree(round(text)), tree(text), text);
    assert.equal(round(round(text)), round(text));
  }
});

test("TradingView's short name and its brace rule", () => {
  assert.equal(shortName('BINANCE:XMRUSDT/BINANCE:ZECUSDT'), 'XMRUSDT/ZECUSDT');
  assert.equal(shortName('(BINANCE:BTCUSDT+BINANCE:ETHUSDT)*2'), '(BTCUSDT+ETHUSDT)*2');
  assert.equal(shortName('(BINANCE:BTCUSDT)/(BYBIT:ETHUSDT.P)'), 'BTCUSDT/ETHUSDT.P');
  assert.equal(shortName('1 / BINANCE:BTCUSDT'), '1/BTCUSDT');
  const text = (s: string) => factorOutBraces(tokenize(s)).map((t) => t.value).join('');
  assert.equal(text('A+(B-C)'), 'A+B-C');
  assert.equal(text('A-(B-C)'), 'A-(B-C)');
  assert.equal(text('A*(B+C)'), 'A*(B+C)');
  assert.equal(text('(A*B)+C'), 'A*B+C');
  assert.equal(text('A*(B/C)'), 'A*B/C');
  assert.equal(text('A/(B*C)'), 'A/(B*C)');
  assert.equal(text('(A^2)^0.5'), 'A^2^0.5');
  assert.equal(text('A^(2^0.5)'), 'A^(2^0.5)');
  // The sign of a number is no operator: TradingView's name of "(-1)*A" is "-1*A".
  assert.equal(text('(-1)*A'), '-1*A');
  assert.equal(text('(A*-1)*B'), 'A*-1*B');
  assert.equal(text('A-(-1)'), 'A--1');
});

test('spread ids: "=" and the canonical expression over symbol ids', () => {
  assert.equal(isSpreadId('=XMRUSDT/ZECUSDT'), true);
  assert.equal(isSpreadId('OKX:BTC-USDT'), false);
  assert.equal(isSpreadId('HL:spot:PURR/USDC'), false);
  assert.equal(spreadIdOf(tree("BYBIT:XMRUSDT / 'OKX:ZEC-USDT'")), "=BYBIT:XMRUSDT/'OKX:ZEC-USDT'");
  assert.deepEqual(spreadLegs("=BYBIT:XMRUSDT/'OKX:ZEC-USDT'"), ['BYBIT:XMRUSDT', 'OKX:ZEC-USDT']);
  assert.deepEqual(spreadLegs('=(HL:BTC+HL:ETH)/2-HL:BTC'), ['HL:BTC', 'HL:ETH']);
  assert.deepEqual(spreadLegs('BTCUSDT'), []);
  assert.equal(parseSpreadId('=A//B'), null);
  assert.equal(parseSpreadId('=2*3'), null);
  assert.equal(parseSpreadId('=A/B')?.legs.length, 2);
});

const bar = (timestamp: number, open: number, high: number, low: number, close: number, volume = 1): SpreadBar => ({ timestamp, open, high, low, close, volume });

test("bar rule: the formula field by field, then the largest is the high and the smallest the low (TradingView's own example)", () => {
  // BXP and BA, 1 minute, 8 July 2020 19:57 UTC, from TradingView's help article 43000690935.
  const bxp = bar(0, 87.52, 87.59, 87.48, 87.57);
  const ba = bar(0, 179.72, 179.86, 179.67, 179.78);
  const legs = (s: string) => (s === 'BXP' ? bxp : ba);
  const diff = combineBar(tree('BXP-BA'), 0, legs, 0);
  assert.ok(diff);
  const r2 = (v: number) => Math.round(v * 100) / 100;
  // TradingView shows O -92.20 H -92.19 L -92.27 C -92.21: the high is low - low, the low is high - high.
  assert.deepEqual([r2(diff.open), r2(diff.high), r2(diff.low), r2(diff.close)], [-92.2, -92.19, -92.27, -92.21]);
  const product = combineBar(tree('BXP*BA'), 0, legs, 0);
  assert.ok(product);
  // TradingView shows O 15729.09 L 15717.53 C 15743.33 (and the calculator in its screenshot 15,743.3346).
  assert.deepEqual([r2(product.open), r2(product.low), r2(product.close)], [15729.09, 15717.53, 15743.33]);
  assert.equal(r2(product.high), 15753.94);
});

test('bar rule: a ratio keeps high >= open, close >= low whatever the legs do', () => {
  const a = bar(0, 100, 110, 90, 105);
  const b = bar(0, 50, 55, 45, 52);
  const r = combineBar(tree('A/B'), 0, (s) => (s === 'A' ? a : b), 0);
  assert.ok(r);
  assert.equal(r.open, 2);
  assert.equal(r.close, 105 / 52);
  assert.equal(r.high, Math.max(2, 105 / 52, 110 / 55, 90 / 45));
  assert.equal(r.low, Math.min(2, 105 / 52, 110 / 55, 90 / 45));
  assert.ok(r.high >= r.open && r.high >= r.close && r.low <= r.open && r.low <= r.close);
  // A division by zero gives no bar.
  assert.equal(combineBar(tree('A/B'), 0, (s) => (s === 'A' ? a : bar(0, 0, 0, 0, 0)), 0), null);
});

test('series: bars of the same time are combined, volumes added', () => {
  const legs = new Map<string, SpreadBar[]>([
    ['A', [bar(60, 10, 12, 9, 11, 5), bar(120, 11, 13, 10, 12, 7)]],
    ['B', [bar(60, 2, 4, 1, 2, 3), bar(120, 2, 3, 2, 3, 1)]],
  ]);
  const out = combineSeries(tree('A/B'), legs);
  assert.deepEqual(out.map((b) => b.timestamp), [60, 120]);
  assert.deepEqual(out[0], { timestamp: 60, open: 5, high: 9, low: 3, close: 5.5, volume: 8 });
  assert.deepEqual(out[1], { timestamp: 120, open: 5.5, high: 5.5, low: 4, close: 4, volume: 8 });
});

test('series: a leg without a bar counts with its last close, flat and without volume', () => {
  const legs = new Map<string, SpreadBar[]>([
    ['A', [bar(60, 10, 12, 9, 11, 5), bar(120, 11, 13, 10, 12, 7), bar(180, 12, 12, 12, 12, 2)]],
    ['B', [bar(60, 2, 4, 1, 2, 3), bar(180, 4, 4, 4, 4, 9)]],
  ]);
  const out = combineSeries(tree('A/B'), legs);
  assert.deepEqual(out.map((b) => b.timestamp), [60, 120, 180]);
  // 120: B has no bar, its close of 60 (2) stands in.
  assert.deepEqual(out[1], { timestamp: 120, open: 5.5, high: 6.5, low: 5, close: 6, volume: 7 });
  assert.deepEqual(out[2], { timestamp: 180, open: 3, high: 3, low: 3, close: 3, volume: 11 });
});

test('series: no spread bar before every leg has a price; a known earlier close fills the start', () => {
  const legs = new Map<string, SpreadBar[]>([
    ['A', [bar(60, 10, 10, 10, 10), bar(120, 20, 20, 20, 20), bar(180, 30, 30, 30, 30)]],
    ['B', [bar(120, 2, 2, 2, 2)]],
  ]);
  assert.deepEqual(combineSeries(tree('A-B'), legs).map((b) => [b.timestamp, b.close]), [[120, 18], [180, 28]]);
  assert.deepEqual(combineSeries(tree('A-B'), legs, { previous: { B: 1 } }).map((b) => [b.timestamp, b.close]), [[60, 9], [120, 18], [180, 28]]);
  assert.deepEqual(combineSeries(tree('A-B'), legs, { previous: { B: 1 }, from: 120 }).map((b) => b.timestamp), [120, 180]);
});

test('series: a first leg that trades in sessions sets the times', () => {
  const legs = new Map<string, SpreadBar[]>([
    ['STOCK', [bar(120, 10, 10, 10, 10), bar(180, 12, 12, 12, 12)]],
    ['COIN', [bar(60, 1, 1, 1, 1), bar(120, 2, 2, 2, 2), bar(180, 3, 3, 3, 3), bar(240, 4, 4, 4, 4)]],
  ]);
  assert.deepEqual(combineSeries(tree('STOCK/COIN'), legs, { firstLegTimes: true }).map((b) => b.timestamp), [120, 180]);
  // The other way round the coin sets the times and the stock's last close is carried.
  assert.deepEqual(combineSeries(tree('COIN/STOCK'), legs).map((b) => [b.timestamp, b.close]), [[120, 0.2], [180, 0.25], [240, 4 / 12]]);
});

test('series: a symbol used twice and constants', () => {
  const legs = new Map<string, SpreadBar[]>([['A', [bar(60, 10, 12, 8, 11, 4)]]]);
  const out = combineSeries(tree('(A+A)/2-1'), legs);
  assert.deepEqual(out, [{ timestamp: 60, open: 9, high: 11, low: 7, close: 10, volume: 4 }]);
});

test('one value from one price per leg (alerts and quotes)', () => {
  const ast = tree('A/B');
  assert.equal(spreadValue(ast, (s) => ({ A: 10, B: 4 })[s]), 2.5);
  assert.ok(Number.isNaN(spreadValue(ast, (s) => ({ A: 10 } as Record<string, number>)[s])));
  assert.ok(Number.isNaN(spreadValue(ast, (s) => ({ A: 10, B: 0 })[s])));
});

test("the Reciprocal button: 1/(expression), and back", () => {
  assert.equal(reciprocalText('BINANCE:BTCUSDT'), '1/BINANCE:BTCUSDT');
  assert.equal(reciprocalText('A/B'), '1/(A/B)');
  assert.equal(reciprocalText('1/(A/B)'), 'A/B');
  assert.equal(reciprocalText('1/A'), 'A');
  assert.equal(reciprocalText('A+B'), '1/(A+B)');
  assert.equal(reciprocalText('1/A+B'), '1/(1/A+B)');
  assert.equal(reciprocalText('2/A'), '1/(2/A)');
});
