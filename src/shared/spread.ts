/**
 * Spread / ratio charts: symbol expressions as on TradingView ("BINANCE:XMRUSDT/BINANCE:ZECUSDT").
 *
 * Shared by the app and the alerts service (plain erasable TypeScript, no browser globals).
 *
 * Where each rule comes from
 * - Tokens: TradingView's own tokenizer, ported from its chart bundles (webpack module 31591: `tokenize`,
 *   `isSpread`, `getTokenAtPos`, `parseToken`, `factorOutBraces`, `shortName`, `symbolTokenEscapeRe`).
 * - Grammar and its errors: the state machine of the symbol search's spread-operator bar (module 975818):
 *   operand, binary operator, operand ...; `+ - * / ^`; parentheses; no unary sign; the reasons
 *   `unexpected_token`, `incomplete_token`, `unbalanced_brace`, `unparsed_entity`.
 * - Precedence and direction: measured on TradingView's server (the last price its quote stream sends for an
 *   expression, next to the legs' prices; ref/tv/code/spreads.md). `+ -` < `* /` < `^`; `+ - * /` run left to
 *   right, `^` right to left ("A^2^0.5" is A^(2^0.5)). Before it evaluates, the server drops the braces its
 *   `factorOutBraces` holds for needless, and that function treats `^` like the other four: "(A^2)^0.5" becomes
 *   "A^2^0.5" and is worth A^(2^0.5) there. The parser here reads an expression the same way.
 * - Bars: TradingView's help center, "Spread charts explained" (43000502298) and "Why do Spread Charts have
 *   different Daily and Intraday calculations?" (43000690935), checked on the daily bar of its quote stream
 *   (open, high, low, previous close, volume). The bars themselves need a login there; what the sources do not
 *   say is marked as OpenView's own choice below.
 */

// ---------------------------------------------------------------------------
// Tokens (TradingView's tokenizer, verbatim)
// ---------------------------------------------------------------------------

type TokenType =
  | 'symbol'
  | 'incompleteSymbol'
  | 'number'
  | 'incompleteNumber'
  | 'separatorPrefix'
  | 'openBrace'
  | 'closeBrace'
  | 'plus'
  | 'minus'
  | 'multiply'
  | 'divide'
  | 'power'
  | 'whitespace'
  | 'unparsed';

interface Token {
  value: string;
  type: TokenType;
  precedence: number;
  offset: number;
}

const SYMBOL_RE =
  /(?:[^-+\/*^\s]'|[a-zA-Z0-9_\u0370-\u1FFF_\u2E80-\uFFFF])(?:[^-+\/*^\s]'|[a-zA-Z0-9_\u0020\u0370-\u1FFF_\u2E80-\uFFFF_!|:.&])*|'.+?'/;

/** A symbol that holds one of these goes in single quotes (TradingView's `symbolTokenEscapeRe`). */
export const symbolTokenEscapeRe = /[+\-/*]/;

/** The watchlist's section prefix: TradingView's tokenizer knows it as a token of its own. */
const SEPARATOR_PREFIX = '###';

const GRAMMAR: Array<[TokenType, RegExp | string]> = [
  ['number', /\d+(?:\.\d*|(?![a-zA-Z0-9_!:.&]))|\.\d+/],
  ['incompleteNumber', /\./],
  ['symbol', SYMBOL_RE],
  ['incompleteSymbol', /'[^']*/],
  ['separatorPrefix', SEPARATOR_PREFIX],
  ['openBrace', '('],
  ['closeBrace', ')'],
  ['plus', '+'],
  ['minus', '-'],
  ['multiply', '*'],
  ['divide', '/'],
  ['power', '^'],
  ['whitespace', /[\0-\x20\s]+/],
];

const TOKEN_SOURCE = GRAMMAR.map(([, rule]) => `(${typeof rule === 'string' ? rule.replace(/[\^$()[\]{}*+?|\\]/g, '\\$&') : rule.source})`)
  .concat('.')
  .join('|');

const PRECEDENCE: Partial<Record<TokenType, number>> = { plus: 1, minus: 1, multiply: 2, divide: 2, power: 3 };

export function tokenize(text: string | null | undefined): Token[] {
  if (!text) return [];
  const out: Token[] = [];
  const re = new RegExp(TOKEN_SOURCE, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let found = false;
    for (let i = GRAMMAR.length; i--; ) {
      if (m[i + 1]) {
        const type = GRAMMAR[i][0];
        out.push({ value: m[i + 1], type, precedence: PRECEDENCE[type] ?? 0, offset: m.index });
        found = true;
        break;
      }
    }
    if (!found) out.push({ value: m[0], type: 'unparsed', precedence: 0, offset: m.index });
    if (m[0] === '') re.lastIndex++;
  }
  return out;
}

function isBinaryOperator(type: TokenType | undefined): boolean {
  return type === 'plus' || type === 'minus' || type === 'multiply' || type === 'divide' || type === 'power';
}

/** TradingView's test for "this text is a spread": more than one token and an operator among them. */
export function isSpread(tokens: Token[]): boolean {
  return tokens.length > 1 && tokens.some((t) => isBinaryOperator(t.type));
}

/** The operand under the caret (what the search looks up while an expression is typed). */
export function getTokenAtPos(tokens: Token[], pos: number): Token | null {
  for (const t of tokens) {
    const operand = t.type === 'symbol' || t.type === 'incompleteSymbol' || t.type === 'number';
    if (t.offset <= pos && pos <= t.offset + t.value.length && operand) return t;
  }
  return null;
}

/** "BINANCE:XMRUSDT" → ["BINANCE", "XMRUSDT"]; quotes dropped. */
export function parseToken(token: Pick<Token, 'value'>): [string | undefined, string | undefined] {
  const m = /^'?(?:([A-Z0-9_]+):)?(.*?)'?$/i.exec(token.value);
  return m === null ? [undefined, undefined] : [m[1], m[2]];
}

/** A "-" that is the sign of the number after it ("-1*A", "A*-1", "(-1)*A"): part of that operand, no operator. */
function isSign(list: Token[], i: number): boolean {
  if (list[i].type !== 'minus' || list[i + 1]?.type !== 'number') return false;
  const before = list[i - 1] as Token | undefined;
  return !before || before.type === 'openBrace' || isBinaryOperator(before.type);
}

/**
 * Drops the braces TradingView holds for needless (its `factorOutBraces`, with the operators' real precedence; the
 * shipped client gives every token precedence 0 and leaves the work to the server). The names its server gives
 * back follow this function to the letter: "A+(B-C)" is "A+B-C", "A*(B/C)" is "A*B/C", "(A*B)+C" is "A*B+C",
 * "(-1)*A" is "-1*A", while "A-(B-C)", "A/(B*C)" and "(A+B)*2" keep their braces. It also turns "(A^B)^C" into
 * "A^B^C" and keeps "A^(B^C)", although its `^` runs right to left: on TradingView both are worth A^(B^C).
 */
export function factorOutBraces(tokens: Token[]): Token[] {
  const list = tokens.filter((t) => t.type !== 'whitespace');
  const drop: number[] = [];
  const stack: Array<{ minPrecedence: number; openBraceIndex: number }> = [];
  for (let r = 0; r < list.length; r++) {
    const s = list[r];
    switch (s.type) {
      case 'plus':
      case 'minus':
      case 'multiply':
      case 'divide':
      case 'power':
        if (isSign(list, r)) break;
        if (stack.length && stack[stack.length - 1].minPrecedence > s.precedence) stack[stack.length - 1].minPrecedence = s.precedence;
        break;
      case 'openBrace':
        stack.push({ minPrecedence: Infinity, openBraceIndex: r });
        break;
      case 'closeBrace': {
        const o = stack.pop();
        if (!o) break;
        const before = list[o.openBraceIndex - 1] as Token | undefined;
        const after = list[r + 1] as Token | undefined;
        const commutes = !!before && (before.type === 'plus' || before.type === 'multiply');
        const afterOk = !after || !isBinaryOperator(after.type) || after.precedence <= o.minPrecedence;
        const beforeOk =
          !before || !isBinaryOperator(before.type) || before.precedence < o.minPrecedence || (before.precedence === o.minPrecedence && commutes);
        if (afterOk && beforeOk) {
          drop.unshift(o.openBraceIndex);
          drop.push(r);
          if (stack.length && stack[stack.length - 1].minPrecedence > o.minPrecedence) stack[stack.length - 1].minPrecedence = o.minPrecedence;
        }
        break;
      }
      default:
        break;
    }
  }
  drop.sort((a, b) => a - b);
  for (let n = drop.length; n--; ) list.splice(drop[n], 1);
  return list;
}

/** TradingView's short name of an expression: no exchange prefixes, no needless braces ("XMRUSDT/ZECUSDT"). */
export function shortName(text: string): string {
  return factorOutBraces(tokenize(text)).reduce((acc, t) => {
    if (t.type !== 'symbol') return acc + t.value;
    const [, name] = parseToken(t);
    return name ? acc + name.trim() : acc;
  }, '');
}

// ---------------------------------------------------------------------------
// Validation (the symbol search's state machine)
// ---------------------------------------------------------------------------

type IssueReason = 'incomplete_token' | 'unexpected_token' | 'unbalanced_brace' | 'unparsed_entity' | 'incomplete';

interface ExpressionIssue {
  status: 'error' | 'incomplete';
  reason: IssueReason;
  offset: number;
  token: Token;
}

export interface ExpressionState {
  braceBalance: number;
  /** What the text ends on: nothing yet / after "(" ('init'), an operand ('var'), an operator. */
  currentState: 'init' | 'var' | 'operator';
  warnings: ExpressionIssue[];
  errors: ExpressionIssue[];
}

export function validateTokens(tokens: Token[]): ExpressionState {
  const out: ExpressionState = { braceBalance: 0, currentState: 'var', warnings: [], errors: [] };
  let state: ExpressionState['currentState'] = 'init';
  const braces: Token[] = [];
  const unexpected = (token: Token) => out.errors.push({ status: 'error', reason: 'unexpected_token', offset: token.offset, token });
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'whitespace') continue;
    if (t.type === 'incompleteSymbol' || t.type === 'incompleteNumber') {
      const inside = i !== tokens.length - 1;
      const issue: ExpressionIssue = { status: inside ? 'error' : 'incomplete', reason: 'incomplete_token', offset: t.offset, token: t };
      if (inside) {
        out.errors.push(issue);
        continue;
      }
      out.warnings.push(issue);
    }
    switch (t.type) {
      case 'symbol':
      case 'number':
        if (state === 'var') {
          unexpected(t);
          continue;
        }
        state = 'var';
        break;
      case 'plus':
      case 'minus':
      case 'multiply':
      case 'divide':
      case 'power':
        if (state !== 'var') {
          unexpected(t);
          continue;
        }
        state = 'operator';
        break;
      case 'openBrace':
        if (state === 'var') {
          unexpected(t);
          continue;
        }
        braces.push(t);
        state = 'init';
        break;
      case 'closeBrace':
        if (state !== 'var') {
          unexpected(t);
          continue;
        }
        if (!braces.pop()) out.errors.push({ status: 'error', reason: 'unbalanced_brace', offset: t.offset, token: t });
        state = 'var';
        break;
      case 'unparsed':
      case 'separatorPrefix':
        out.errors.push({ status: 'error', reason: 'unparsed_entity', offset: t.offset, token: t });
        break;
      default:
        break;
    }
  }
  out.braceBalance = braces.length;
  if (state !== 'var' && tokens.length > 0) {
    const last = tokens[tokens.length - 1];
    out.warnings.push({ status: 'incomplete', reason: 'incomplete', offset: last.offset, token: last });
  }
  while (braces.length) {
    const open = braces.pop() as Token;
    out.warnings.push({ status: 'incomplete', reason: 'unbalanced_brace', offset: open.offset, token: open });
  }
  out.currentState = state;
  return out;
}

// ---------------------------------------------------------------------------
// Expression tree
// ---------------------------------------------------------------------------

type Operator = '+' | '-' | '*' | '/' | '^';

export type ExprNode =
  | { kind: 'num'; value: number; text: string }
  | { kind: 'sym'; name: string }
  | { kind: 'op'; op: Operator; left: ExprNode; right: ExprNode };

/** TradingView's limit: "A single spread can include no more than 10 unique symbols." */
const MAX_SPREAD_SYMBOLS = 10;

type ParseReason = IssueReason | 'empty' | 'too_many_symbols' | 'no_symbols' | 'invalid_number';

type ParseResult =
  | { ok: true; ast: ExprNode; symbols: string[] }
  | { ok: false; error: string; reason: ParseReason; offset: number };

const OP_OF: Partial<Record<TokenType, Operator>> = { plus: '+', minus: '-', multiply: '*', divide: '/', power: '^' };
const OP_PRECEDENCE: Record<Operator, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 3 };

/** The name of a symbol token: quotes off, spaces trimmed. */
export function symbolOfToken(token: Pick<Token, 'value'>): string {
  const v = token.value.trim();
  return v.length >= 2 && v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1).trim() : v;
}

class ParseError extends Error {
  reason: ParseReason;
  offset: number;
  constructor(reason: ParseReason, offset: number, message: string) {
    super(message);
    this.reason = reason;
    this.offset = offset;
  }
}

/**
 * Parses an expression into a tree, by the grammar TradingView's server accepts (each case below was put to its
 * `resolve_symbol` or its quote stream, see ref/tv/code/spreads.md):
 *
 *   expression := operand (operator operand)*          operator := + - * / ^
 *   operand    := symbol | number | "-" number | "(" expression ")"
 *   number     := digits [ "." digits ]                 ("5." and ".5" are refused, "1e3" is a symbol)
 *
 * `^` binds tighter than `* /`, those tighter than `+ -`; `+ - * /` run left to right, `^` right to left. A sign
 * is only part of a number ("-1*BTCUSDT", "BTCUSDT*-1", "BTCUSDT--1", and "-2^2*BTCUSDT" is 4 times BTCUSDT);
 * "-BTCUSDT" and "+BTCUSDT" are invalid. An expression needs at least one symbol ("2*3" is invalid) and at most
 * ten different ones. A lone symbol parses too: callers tell a spread from a symbol with `isSpread`.
 *
 * The tree is that of the text as TradingView's server normalizes it (`factorOutBraces`): what is wrong with a
 * text is said about the text as typed, the value is the one TradingView gives it ("(A^2)^0.5" is A^(2^0.5)).
 */
export function parseExpression(text: string): ParseResult {
  const typed = tokenize(text).filter((t) => t.type !== 'whitespace');
  if (typed.length === 0) return { ok: false, error: 'Empty expression', reason: 'empty', offset: 0 };
  const asTyped = parseTokens(typed, text.length);
  if (!asTyped.ok) return asTyped;
  const normal = parseTokens(factorOutBraces(typed), text.length);
  return normal.ok ? normal : asTyped;
}

function parseTokens(tokens: Token[], end: number): ParseResult {
  let pos = 0;
  const symbols: string[] = [];
  const at = (t: Token) => `position ${t.offset + 1}`;

  const bad = (t: Token): ParseError => {
    const what = t.value.trim() || t.value;
    if (t.type === 'unparsed' || t.type === 'separatorPrefix') return new ParseError('unparsed_entity', t.offset, `Unexpected character "${what}" at ${at(t)}`);
    if (t.type === 'incompleteSymbol') return new ParseError('incomplete_token', t.offset, `The quote at ${at(t)} is not closed`);
    if (t.type === 'incompleteNumber') return new ParseError('invalid_number', t.offset, `Incomplete number at ${at(t)}`);
    if (t.type === 'closeBrace') return new ParseError('unbalanced_brace', t.offset, `Unexpected ")" at ${at(t)}`);
    return new ParseError('unexpected_token', t.offset, `Unexpected "${what}" at ${at(t)}`);
  };

  const number = (t: Token, sign: string): ExprNode => {
    const txt = t.value.trim();
    if (!/^\d+(?:\.\d+)?$/.test(txt)) throw new ParseError('invalid_number', t.offset, `"${txt}" is not a number TradingView accepts (write 0.5, not .5 or 5.)`);
    return { kind: 'num', value: parseFloat(sign + txt), text: sign + txt };
  };

  const operand = (): ExprNode => {
    const t = tokens[pos];
    if (!t) throw new ParseError('incomplete', end, 'The expression ends where a symbol or a number is expected');
    pos++;
    if (t.type === 'openBrace') {
      const inner = binary(1);
      const close = tokens[pos];
      if (!close || close.type !== 'closeBrace') {
        if (close) throw bad(close);
        throw new ParseError('unbalanced_brace', t.offset, `The bracket at ${at(t)} is not closed`);
      }
      pos++;
      return inner;
    }
    if (t.type === 'number') return number(t, '');
    if (t.type === 'minus' && tokens[pos]?.type === 'number') return number(tokens[pos++], '-');
    if (t.type === 'symbol') {
      const name = symbolOfToken(t);
      if (!name) throw bad(t);
      if (!symbols.includes(name)) symbols.push(name);
      return { kind: 'sym', name };
    }
    throw bad(t);
  };

  // Precedence climbing: `+ - * /` left to right, `^` right to left (TradingView's "A^2^0.5" is A^(2^0.5)).
  const binary = (min: number): ExprNode => {
    let left = operand();
    for (;;) {
      const t = tokens[pos];
      const op = t ? OP_OF[t.type] : undefined;
      if (!op || OP_PRECEDENCE[op] < min) return left;
      pos++;
      const right = binary(op === '^' ? OP_PRECEDENCE[op] : OP_PRECEDENCE[op] + 1);
      left = { kind: 'op', op, left, right };
    }
  };

  try {
    const ast = binary(1);
    if (pos < tokens.length) throw bad(tokens[pos]);
    if (symbols.length === 0) throw new ParseError('no_symbols', 0, 'An expression needs at least one symbol');
    if (symbols.length > MAX_SPREAD_SYMBOLS) {
      throw new ParseError('too_many_symbols', 0, `A single spread can include no more than ${MAX_SPREAD_SYMBOLS} unique symbols`);
    }
    return { ok: true, ast, symbols };
  } catch (err) {
    if (err instanceof ParseError) return { ok: false, error: err.message, reason: err.reason, offset: err.offset };
    throw err;
  }
}

/** The value of the tree for one set of leg values. Division by zero and the like give a non-finite number. */
export function evaluate(node: ExprNode, value: (symbol: string) => number): number {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'sym':
      return value(node.name);
    default: {
      const a = evaluate(node.left, value);
      const b = evaluate(node.right, value);
      switch (node.op) {
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return a / b;
        default:
          return Math.pow(a, b);
      }
    }
  }
}

function quoteSymbol(name: string): string {
  // Anything TradingView's tokenizer would not read back as one symbol goes in quotes.
  const t = tokenize(name);
  return t.length === 1 && t[0].type === 'symbol' && !name.startsWith("'") ? name : `'${name}'`;
}

/**
 * Writes the tree back as text with only the braces it needs; `leg` renames each symbol. The text reads back as
 * the same tree (one id per tree): the braces written are the ones TradingView's `factorOutBraces` keeps.
 */
export function formatExpression(node: ExprNode, leg: (symbol: string) => string = (s) => s): string {
  const write = (n: ExprNode, parent: Operator | null, side: 'left' | 'right'): string => {
    if (n.kind === 'num') return n.text;
    if (n.kind === 'sym') return quoteSymbol(leg(n.name));
    const text = `${write(n.left, n.op, 'left')}${n.op}${write(n.right, n.op, 'right')}`;
    if (parent === null) return text;
    const mine = OP_PRECEDENCE[n.op];
    const outer = OP_PRECEDENCE[parent];
    let needs: boolean;
    if (mine !== outer) needs = mine < outer;
    // "A^B^C" already is A^(B^C). A power as the base of a power cannot be written on TradingView at all (it
    // drops those braces and reads the rest right to left); the parser never makes one.
    else if (parent === '^') needs = side === 'left';
    // Left to right: "A-B-C" is (A-B)-C, so only what is taken away or divided by keeps its braces.
    else needs = side === 'right' && (parent === '-' || parent === '/');
    return needs ? `(${text})` : text;
  };
  return write(node, null, 'left');
}

/** Every distinct symbol of the tree, in reading order. */
function symbolsOf(node: ExprNode, out: string[] = []): string[] {
  if (node.kind === 'sym') {
    if (!out.includes(node.name)) out.push(node.name);
  } else if (node.kind === 'op') {
    symbolsOf(node.left, out);
    symbolsOf(node.right, out);
  }
  return out;
}

/** The tree with every symbol renamed. */
export function mapSymbols(node: ExprNode, rename: (symbol: string) => string): ExprNode {
  if (node.kind === 'sym') return { kind: 'sym', name: rename(node.name) };
  if (node.kind === 'op') return { kind: 'op', op: node.op, left: mapSymbols(node.left, rename), right: mapSymbols(node.right, rename) };
  return node;
}

// ---------------------------------------------------------------------------
// Spread ids
// ---------------------------------------------------------------------------

/**
 * A spread's symbol id in OpenView is "=" followed by the expression over OpenView's own symbol ids, written
 * canonically (no spaces, minimal braces, ids that hold an operator character in quotes):
 * "=XMRUSDT/ZECUSDT", "=BYBIT:XMRUSDT/HL:ZEC", "='OKX:BTC-USDT'/BTCUSDT", "=1/HL:BTC".
 * The "=" is what tells it from a plain id such as "OKX:BTC-USDT" or "HL:spot:PURR/USDC".
 */
export const SPREAD_PREFIX = '=';

export function isSpreadId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(SPREAD_PREFIX);
}

export interface SpreadSpec {
  id: string;
  ast: ExprNode;
  /** The legs' symbol ids, each once, in reading order. */
  legs: string[];
}

const specCache = new Map<string, SpreadSpec | null>();

/** The parsed form of a spread id; null when the id is not a valid spread. */
export function parseSpreadId(id: string): SpreadSpec | null {
  if (!isSpreadId(id)) return null;
  const hit = specCache.get(id);
  if (hit !== undefined) return hit;
  const parsed = parseExpression(id.slice(SPREAD_PREFIX.length));
  const spec = parsed.ok && parsed.symbols.length > 0 ? { id, ast: parsed.ast, legs: parsed.symbols } : null;
  if (specCache.size > 500) specCache.clear();
  specCache.set(id, spec);
  return spec;
}

/** The canonical id of a tree whose symbols are OpenView ids. */
export function spreadIdOf(ast: ExprNode): string {
  return SPREAD_PREFIX + formatExpression(ast);
}

/** The legs of a spread id ([] for anything else). */
export function spreadLegs(id: string): string[] {
  return parseSpreadId(id)?.legs ?? [];
}

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

export interface SpreadBar {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * One spread bar from the legs' bars of the same time.
 *
 * TradingView applies the formula field by field (open from the opens, close from the closes, and the same for the
 * highs and the lows), then takes the largest of the four results as the high and the smallest as the low. Its help
 * article shows it: BXP 87.52 / 87.59 / 87.48 / 87.57 minus BA 179.72 / 179.86 / 179.67 / 179.78 is the bar
 * -92.20 / -92.19 / -92.27 / -92.21, where the high is low minus low and the low is high minus high.
 * Null when a value is not a finite number (a division by zero).
 */
export function combineBar(ast: ExprNode, timestamp: number, legBar: (symbol: string) => SpreadBar | undefined, volume: number): SpreadBar | null {
  const field = (key: 'open' | 'high' | 'low' | 'close'): number =>
    evaluate(ast, (symbol) => {
      const bar = legBar(symbol);
      return bar ? bar[key] : NaN;
    });
  const open = field('open');
  const close = field('close');
  const a = field('high');
  const b = field('low');
  if (!Number.isFinite(open) || !Number.isFinite(close) || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { timestamp, open, high: Math.max(open, close, a, b), low: Math.min(open, close, a, b), close, volume };
}

interface CombineOptions {
  /**
   * The times of the result. TradingView gives a spread the session of its first symbol: with a first leg that
   * trades in sessions (a stock) only that leg's bars make spread bars. Otherwise (markets open around the clock)
   * every time at which any leg has a bar counts.
   */
  firstLegTimes?: boolean;
  /** Each leg's close before its first bar here, when known: carried into the times that leg has no bar for. */
  previous?: Record<string, number | undefined>;
  /** Leave out the times before this one. */
  from?: number;
}

/**
 * Spread bars from the legs' bars of one interval (each list ascending by time).
 *
 * The volume is the legs' volumes added up (TradingView's quote stream: the volume of ETHUSDT/BTCUSDT is the sum
 * of the two to the last digit; its help article shows one and the same volume on BXP-BA and BXP*BA, larger than
 * BA's own).
 *
 * OpenView's own choice, TradingView's sources being silent on it: a leg without a bar at a time counts with its
 * last close as a flat bar of no volume, the way an exchange prints a minute without trades; before a leg's first
 * known price there is no spread bar.
 */
export function combineSeries(ast: ExprNode, legs: Map<string, SpreadBar[]>, opts: CombineOptions = {}): SpreadBar[] {
  const names = symbolsOf(ast);
  if (names.length === 0) return [];
  const lists = names.map((n) => legs.get(n) ?? []);
  let times: number[];
  if (opts.firstLegTimes) times = lists[0].map((b) => b.timestamp);
  else {
    const set = new Set<number>();
    for (const list of lists) for (const b of list) set.add(b.timestamp);
    times = [...set].sort((a, b) => a - b);
  }
  const cursor = names.map(() => 0);
  const last: Array<SpreadBar | undefined> = names.map(() => undefined);
  const current = new Map<string, SpreadBar>();
  const out: SpreadBar[] = [];
  for (const t of times) {
    let known = true;
    let volume = 0;
    for (let i = 0; i < names.length; i++) {
      const list = lists[i];
      while (cursor[i] < list.length && list[cursor[i]].timestamp <= t) last[i] = list[cursor[i]++];
      const bar = last[i];
      if (bar && bar.timestamp === t) {
        current.set(names[i], bar);
        volume += bar.volume || 0;
        continue;
      }
      const close = bar ? bar.close : opts.previous?.[names[i]];
      if (close === undefined || !Number.isFinite(close)) {
        known = false;
        continue;
      }
      current.set(names[i], { timestamp: t, open: close, high: close, low: close, close, volume: 0 });
    }
    if (!known || (opts.from !== undefined && t < opts.from)) continue;
    const bar = combineBar(ast, t, (symbol) => current.get(symbol), volume);
    if (bar) out.push(bar);
  }
  return out;
}

/** The spread's value from one price per leg (alerts, quotes); NaN while a leg has none. */
export function spreadValue(ast: ExprNode, price: (symbol: string) => number | undefined): number {
  const v = evaluate(ast, (symbol) => {
    const p = price(symbol);
    return p === undefined ? NaN : p;
  });
  return Number.isFinite(v) ? v : NaN;
}

/** The text of a token list, a symbol that holds an operator character back in quotes (TradingView's `p`). */
function tokensText(tokens: Token[]): string {
  return tokens.reduce((acc, t) => (t.type === 'symbol' && !t.value.startsWith("'") && symbolTokenEscapeRe.test(t.value) ? `${acc}'${t.value}'` : acc + t.value), '');
}

/**
 * The "Reciprocal" button of TradingView's spread operators: "A/B" becomes "1/(A/B)", "A" becomes "1/A", and a
 * text that already is "1/<one operand>" loses the "1/" again (its `m`).
 */
export function reciprocalText(text: string): string {
  const tokens = tokenize(text);
  let state = 0;
  let depth = 0;
  let from: number | undefined;
  let inverse = true;
  for (let i = 0; i < tokens.length && inverse; i++) {
    const t = tokens[i];
    if (t.type === 'whitespace') continue;
    switch (state) {
      case 0:
        if (t.type !== 'number' || +t.value !== 1) inverse = false;
        state = 1;
        break;
      case 1:
        if (t.type !== 'divide') inverse = false;
        state = 2;
        from = i + 1;
        break;
      case 2:
        if (t.type === 'openBrace') {
          state = 3;
          depth = 1;
        } else if (isBinaryOperator(t.type)) inverse = false;
        break;
      default:
        if (t.type === 'openBrace') depth++;
        else if (t.type === 'closeBrace' && --depth <= 0) state = 2;
        break;
    }
  }
  const rest = inverse && from !== undefined ? tokens.slice(from) : [];
  const out = rest.length ? factorOutBraces(rest) : factorOutBraces(tokenize(`1/(${tokensText(tokens)})`));
  return tokensText(out);
}
