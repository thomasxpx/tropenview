import React, { useEffect, useRef, useState } from 'react';
import { describeSymbol } from '../services/symbolMeta';
import { sourceLabel, sourceOf } from '../services/symbolIds';
import { useQuote } from '../services/quotes';
import { Alerts, forgetChat, knownChats, rememberChat, useAlertsSlice, type KnownChat } from '../services/alerts';
import { formatPrice } from '../lib/format';
import { intervalDef } from '../lib/intervals';
import {
  ALERT_CONDITIONS,
  ALERT_CONDITIONS_UNAVAILABLE,
  ALERT_TRIGGERS,
  CONDITION_TITLE,
  MESSAGE_MAX_LENGTH,
  NAME_MAX_LENGTH,
  TRIGGER_ABOUT,
  TRIGGER_TITLE,
  alertDescription,
  alertTelegramText,
  isChannelCondition,
  isChatId,
  type AlertCondition,
  type AlertRecord,
  type AlertSpec,
  type AlertTrigger,
} from '../shared/alerts.ts';
import { Checkbox, Modal, Select, SourceBadge, SymbolLogo, cx, toast } from './ui';
import { IconClose } from './icons';

/**
 * TradingView's alert editor ("Create alert on BTCUSDT" / "Edit alert on BTCUSDT"; invoke-alert-editor bundle):
 * Condition, Trigger, Expiration, Alert name, Message, Notifications. The notifications here are Telegram chats:
 * the alert is kept and watched by the service on the box, which sends each trigger to the chats ticked.
 */

interface AlertsModalProps {
  isOpen: boolean;
  onClose: () => void;
  symbol: string;
  /** The chart's interval: the bars of "Once per bar" and "Once per bar close". */
  interval: string;
  /** Level to start from (chart context menu); defaults to the current price. */
  initialPrice?: number | null;
  /** The alert being edited; null to create one. */
  editing?: AlertRecord | null;
  onSaved?: (record: AlertRecord, created: boolean) => void;
}

type ExpirationKind = 'open' | 'day' | 'week' | 'month' | 'custom';

const EXPIRATIONS: Array<{ value: ExpirationKind; label: string }> = [
  { value: 'open', label: 'Open-ended' },
  { value: 'day', label: 'End of day' },
  { value: 'week', label: '1 week' },
  { value: 'month', label: '1 month' },
  { value: 'custom', label: 'Custom date' },
];

const pad = (n: number): string => String(n).padStart(2, '0');
/** A time as a datetime-local field wants it, in the browser's zone. */
const toLocalInput = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function expirationTime(kind: ExpirationKind, custom: string, now: number): number | null {
  if (kind === 'open') return null;
  if (kind === 'custom') {
    const t = new Date(custom).getTime();
    return isFinite(t) ? t : NaN;
  }
  if (kind === 'day') {
    const d = new Date(now);
    d.setHours(23, 59, 59, 0);
    return d.getTime();
  }
  const d = new Date(now);
  if (kind === 'week') d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + 1);
  return d.getTime();
}

interface ChatRow extends KnownChat {
  checked: boolean;
}

const Row: React.FC<{ label: string; top?: boolean; children: React.ReactNode }> = ({ label, top, children }) => (
  <div className="grid grid-cols-[108px_minmax(0,1fr)] gap-x-3 max-md:grid-cols-1 max-md:gap-y-1.5">
    <div className={cx('text-tv-dim', top ? 'pt-[7px]' : 'flex min-h-[34px] items-center')} data-testid="alert-field-label">
      {label}
    </div>
    <div className="min-w-0">{children}</div>
  </div>
);

export const AlertsModal: React.FC<AlertsModalProps> = ({ isOpen, onClose, symbol, interval, initialPrice, editing, onSaved }) => {
  const quote = useQuote(isOpen ? symbol : null);
  const config = useAlertsSlice((s) => s.config);
  const status = useAlertsSlice((s) => s.status);
  const meta = describeSymbol(symbol);
  // A spread goes by the exchange of its first symbol, as its legend does.
  const exchange = sourceOf(symbol) === 'spread' ? meta.exchange : sourceLabel(sourceOf(symbol));
  const current = quote?.price ?? null;
  // A spread takes the price scale of its first symbol (TradingView's rule), which can be too coarse to name a level
  // of a small ratio: the editor and the message print it with at least four significant figures.
  const decimals =
    quote && sourceOf(symbol) === 'spread' && quote.price !== 0
      ? Math.min(10, Math.max(quote.precision, 3 - Math.floor(Math.log10(Math.abs(quote.price)))))
      : quote?.precision;

  const [condition, setCondition] = useState<AlertCondition>('cross');
  const [value, setValue] = useState('');
  const [value2, setValue2] = useState('');
  const [trigger, setTrigger] = useState<AlertTrigger>('once');
  const [expiration, setExpiration] = useState<ExpirationKind>('open');
  const [customDate, setCustomDate] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [chats, setChats] = useState<ChatRow[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  /** A chat the bot has written its six digit check to: the person types it to prove the chat is theirs. */
  const [chatCheck, setChatCheck] = useState<{ id: string; title: string; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seeded, setSeeded] = useState(false);
  const [priceSeeded, setPriceSeeded] = useState(false);
  // The chat a new alert goes to: the box's own for its owner, else the first chat the account proved; none before that.
  const defaultChat: string | null = config ? config.defaultChatId : null;
  const openFor = isOpen ? `${editing?.id ?? 'new'}:${symbol}` : null;

  // The fields of a dialog that opens: the alert's own when one is edited, TradingView's defaults for a new one.
  useEffect(() => {
    if (!openFor) {
      setSeeded(false);
      setPriceSeeded(false);
      return;
    }
    // The rows: the default chat, the alert's own, and the other chats the account proved are its own.
    const known = [...(config?.chats ?? []), ...knownChats()];
    const titleOf = (id: string) => known.find((c) => c.id === id && c.title)?.title ?? '';
    const picked = editing ? editing.chats : defaultChat ? [defaultChat] : [];
    const ids = [...new Set([...(defaultChat ? [defaultChat] : []), ...picked, ...(config?.chats ?? []).map((c) => c.id)])];
    setChats(ids.map((id) => ({ id, title: titleOf(id), checked: picked.includes(id) })));
    setChatInput('');
    setChatError(null);
    setChatCheck(null);
    setError(null);
    setSaving(false);
    if (editing) {
      setCondition(editing.condition);
      setValue(String(editing.value));
      setValue2(editing.value2 === null ? '' : String(editing.value2));
      setTrigger(editing.trigger);
      const future = editing.expiresAt !== null && editing.expiresAt > Date.now();
      setExpiration(future ? 'custom' : 'open');
      setCustomDate(future ? toLocalInput(editing.expiresAt as number) : '');
      setName(editing.name);
      setMessage(editing.message);
      setPriceSeeded(true);
    } else {
      setCondition('cross');
      setValue(initialPrice !== null && initialPrice !== undefined ? String(initialPrice) : '');
      setValue2('');
      setTrigger('once');
      setExpiration('open');
      setCustomDate('');
      setName('');
      setMessage('');
      setPriceSeeded(initialPrice !== null && initialPrice !== undefined);
    }
    setSeeded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openFor]);

  // A new alert without a given level starts at the current price, once it is known.
  useEffect(() => {
    if (!seeded || priceSeeded || current === null) return;
    setValue(String(Number(current.toFixed(decimals ?? 2))));
    setPriceSeeded(true);
  }, [seeded, priceSeeded, current, decimals]);

  // The account's chats arrive with the service's first answer, and change when one is proved in another browser:
  // a chat that is not among the rows yet joins them (ticked when it is the default of a new alert nobody touched).
  const accountChats = config?.chats;
  useEffect(() => {
    if (!seeded || !accountChats) return;
    setChats((list) => {
      const missing = [...(defaultChat ? [{ id: defaultChat, title: '' }] : []), ...accountChats].filter((c, i, all) => !list.some((r) => r.id === c.id) && all.findIndex((x) => x.id === c.id) === i);
      const titled = list.map((r) => (r.title ? r : { ...r, title: accountChats.find((c) => c.id === r.id)?.title ?? '' }));
      if (missing.length === 0) return titled.some((r, i) => r !== list[i]) ? titled : list;
      const first = list.length === 0 && !editing;
      return [...titled, ...missing.map((c) => ({ id: c.id, title: accountChats.find((x) => x.id === c.id)?.title ?? c.title, checked: first && c.id === defaultChat }))];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seeded, accountChats, defaultChat]);

  // The default chat's name, asked from the service once per browser (nothing is sent to the chat).
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!seeded || status !== 'online' || !defaultChat) return;
    const row = chats.find((c) => c.id === defaultChat);
    if (!row || row.title || asked.current.has(defaultChat)) return;
    asked.current.add(defaultChat);
    void Alerts.checkChat(defaultChat).then((info) => {
      if (!info.ok || !info.title) return;
      rememberChat({ id: defaultChat, title: info.title });
      setChats((list) => list.map((c) => (c.id === defaultChat ? { ...c, title: info.title ?? '' } : c)));
    });
  }, [seeded, status, chats, defaultChat]);

  if (!isOpen) return null;

  const channel = isChannelCondition(condition);
  const v = parseFloat(value);
  const v2 = parseFloat(value2);
  const now = Date.now();
  const expiresAt = expirationTime(expiration, customDate, now);
  let problem: string | null = null;
  // A spread's value can be zero or below (a difference); a price cannot.
  const anyValue = sourceOf(symbol) === 'spread';
  if (!isFinite(v) || (!anyValue && !(v > 0))) problem = '';
  else if (channel && (!isFinite(v2) || (!anyValue && !(v2 > 0)))) problem = '';
  else if (channel && !(v > v2)) problem = 'Upper bound price value must be greater than lower bound price value';
  else if (expiresAt !== null && !isFinite(expiresAt)) problem = '';
  else if (expiresAt !== null && expiresAt <= now) problem = 'This date has already passed. Please select a date in the future.';

  const spec: AlertSpec = {
    symbol,
    ticker: editing?.ticker ?? meta.ticker,
    exchange: editing?.exchange ?? exchange,
    precision: decimals ?? editing?.precision ?? null,
    interval: editing?.interval ?? interval,
    condition,
    value: v,
    value2: channel ? v2 : null,
    trigger,
    expiresAt: expiresAt !== null && isFinite(expiresAt) ? expiresAt : null,
    name: name.trim(),
    message: message.trim(),
    chats: chats.filter((c) => c.checked).map((c) => c.id),
  };
  const describable = isFinite(v) && (!channel || isFinite(v2));
  const preview = describable ? alertTelegramText({ ...spec, name: '', message: '' }, { price: current ?? v, time: now }, null) : '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem !== null || saving) return;
    setSaving(true);
    setError(null);
    const result = editing ? await Alerts.update(editing.id, spec) : await Alerts.create(spec);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSaved?.(result.value, !editing);
    onClose();
  };

  const addChat = async () => {
    const id = chatInput.trim();
    if (!id || chatBusy) return;
    if (!isChatId(id)) {
      setChatError('A chat id is a number (negative for groups and channels) or @channelname.');
      return;
    }
    if (chats.some((c) => c.id === id)) {
      setChats((list) => list.map((c) => (c.id === id ? { ...c, checked: true } : c)));
      setChatInput('');
      setChatError(null);
      return;
    }
    setChatBusy(true);
    setChatError(null);
    // The bot writes a six digit check into the chat; who can read it there may send alerts there.
    const info = await Alerts.verifyChat(id);
    if (!info.ok) {
      setChatBusy(false);
      // The Bot API's own words: "Bad Request: chat not found", "Forbidden: bot is not a member of the supergroup chat".
      setChatError(info.error ?? 'Telegram refused this chat.');
      return;
    }
    if (info.verified) {
      setChatBusy(false);
      takeChat(id, info.title ?? '');
      return;
    }
    if (info.dryRun && info.check) {
      // A test chat is never written to: the service hands its check back, and the page sends it on.
      const done = await Alerts.confirmChat(id, info.check);
      setChatBusy(false);
      if (done.ok && done.verified) takeChat(id, done.title ?? '');
      else setChatError(done.error ?? 'The check was not accepted.');
      return;
    }
    setChatBusy(false);
    setChatCheck({ id, title: info.title ?? '', value: '' });
  };

  /** A chat that is the account's now: a ticked row. */
  const takeChat = (id: string, title: string) => {
    rememberChat({ id, title });
    setChats((list) => (list.some((c) => c.id === id) ? list.map((c) => (c.id === id ? { ...c, title: c.title || title, checked: true } : c)) : [...list, { id, title, checked: true }]));
    setChatInput('');
    setChatCheck(null);
    setChatError(null);
  };

  const confirmChat = async () => {
    if (!chatCheck || chatBusy) return;
    const digits = chatCheck.value.replace(/\D/g, '');
    if (digits.length !== 6) {
      setChatError('The check is six digits.');
      return;
    }
    setChatBusy(true);
    setChatError(null);
    const done = await Alerts.confirmChat(chatCheck.id, digits);
    setChatBusy(false);
    if (done.ok && done.verified) takeChat(chatCheck.id, done.title ?? chatCheck.title);
    else setChatError(done.error ?? 'The check was not accepted.');
  };

  const bot = config?.telegram.bot ? `@${config.telegram.bot}` : 'the bot';
  const title = `${editing ? 'Edit alert on' : 'Create alert on'} ${meta.ticker}`;
  const conditionOptions = [
    ...ALERT_CONDITIONS.map((c) => ({ value: c as string, label: CONDITION_TITLE[c] })),
    ...ALERT_CONDITIONS_UNAVAILABLE.map((label) => ({ value: `na:${label}`, label })),
  ];

  return (
    <Modal title={title} onClose={onClose} width={520} testId="alert-dialog">
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col text-[14px]" data-alert-id={editing?.id}>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4 pt-1">
          <div className="flex items-center gap-2.5">
            <SymbolLogo symbol={symbol} size={26} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-tv-text">{meta.ticker}</span>
                <SourceBadge symbol={symbol} />
                <span className="text-[12px] text-tv-muted">{intervalDef(spec.interval).short}</span>
              </div>
              <div className="truncate text-[12px] text-tv-muted">{meta.description}</div>
            </div>
            <div className="text-right">
              <div className="text-[11px] uppercase tracking-[0.04em] text-tv-muted">Current</div>
              <div className="tabular-nums text-tv-text" data-testid="alert-current">
                {quote ? formatPrice(quote.price, decimals ?? quote.precision) : '—'}
              </div>
            </div>
          </div>

          {status === 'offline' && (
            <div className="rounded-lg border border-tv-border px-3 py-2 text-[13px] leading-snug text-[#f7a600]" data-testid="alert-offline">
              The alerts service on the box does not answer. An alert can be saved once it is back.
            </div>
          )}

          <Row label="Condition" top>
            <div className="flex flex-col gap-2">
              <div className="flex gap-2">
                <Select value="price" options={[{ value: 'price', label: 'Price' }]} onChange={() => undefined} width={96} disabled />
                <Select
                  value={condition as string}
                  options={conditionOptions}
                  width={210}
                  menuMaxHeight={420}
                  testId="alert-condition"
                  onChange={(next) => {
                    if (next.startsWith('na:')) toast(`${next.slice(3)} alerts are not available in OpenView yet.`);
                    else setCondition(next as AlertCondition);
                  }}
                />
              </div>
              {channel ? (
                <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
                  <span className="text-tv-muted">Upper bound</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min={0}
                    className="tv-input tabular-nums"
                    value={value}
                    data-testid="alert-price"
                    onChange={(e) => setValue(e.target.value)}
                  />
                  <span className="text-tv-muted">Lower bound</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min={0}
                    className="tv-input tabular-nums"
                    value={value2}
                    data-testid="alert-price-lower"
                    onChange={(e) => setValue2(e.target.value)}
                  />
                </div>
              ) : (
                <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
                  <span className="text-tv-muted">Value</span>
                  <input
                    autoFocus
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min={0}
                    className="tv-input tabular-nums"
                    value={value}
                    data-testid="alert-price"
                    onChange={(e) => setValue(e.target.value)}
                  />
                </div>
              )}
            </div>
          </Row>

          <Row label="Trigger" top>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" data-testid="alert-trigger" data-value={trigger}>
              {ALERT_TRIGGERS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={trigger === t}
                  data-testid={`alert-trigger-${t}`}
                  onClick={() => setTrigger(t)}
                  className={cx(
                    'h-[34px] rounded-lg border px-3 text-[14px]',
                    trigger === t ? 'border-tv-white bg-tv-white text-black' : 'border-tv-border text-tv-dim hover:bg-tv-hover'
                  )}
                >
                  {TRIGGER_TITLE[t]}
                </button>
              ))}
            </div>
            <div className="mt-1.5 text-[12px] text-tv-muted" data-testid="alert-trigger-about">
              {TRIGGER_ABOUT[trigger]}
              {(trigger === 'bar' || trigger === 'bar_close') && ` (${intervalDef(spec.interval).label} bars)`}
            </div>
          </Row>

          <Row label="Expiration" top>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={expiration} options={EXPIRATIONS} width={150} testId="alert-expiration" onChange={(next) => {
                setExpiration(next);
                if (next === 'custom' && !customDate) setCustomDate(toLocalInput(Date.now() + 30 * 86_400_000));
              }} />
              {expiration === 'custom' && (
                <input
                  type="datetime-local"
                  className="tv-input w-auto flex-1 tabular-nums"
                  value={customDate}
                  data-testid="alert-expiration-date"
                  onChange={(e) => setCustomDate(e.target.value)}
                />
              )}
            </div>
            <div className="mt-1.5 text-[12px] text-tv-muted">
              {expiresAt === null
                ? "Won't expire"
                : isFinite(expiresAt)
                  ? `Expiration time: ${new Date(expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
                  : 'Set custom date'}
            </div>
          </Row>

          <Row label="Alert name">
            <input
              type="text"
              className="tv-input"
              maxLength={NAME_MAX_LENGTH}
              value={name}
              placeholder={describable ? alertDescription(spec) : 'Alert name'}
              data-testid="alert-name"
              onChange={(e) => setName(e.target.value)}
            />
          </Row>

          <Row label="Message" top>
            <textarea
              className="tv-input h-[58px] resize-none py-1.5 leading-snug"
              maxLength={MESSAGE_MAX_LENGTH}
              value={message}
              placeholder="A line of your own, sent with the alert"
              data-testid="alert-message"
              onChange={(e) => setMessage(e.target.value)}
            />
            {preview && (
              <div className="mt-1.5 whitespace-pre-wrap break-words text-[12px] leading-snug text-tv-muted" data-testid="alert-preview">
                {[spec.name, preview, spec.message].filter(Boolean).join('\n')}
              </div>
            )}
          </Row>

          <Row label="Notifications" top>
            <div data-testid="alert-telegram">
              <div className="flex min-h-[34px] items-center font-semibold text-tv-text">Telegram</div>
              <div className="flex flex-col gap-2">
                {chats.map((chat) => {
                  const dry = config?.dryRunChats.includes(chat.id) || config?.dryRunChats.includes('*');
                  return (
                    <div key={chat.id} className="group flex min-w-0 items-center gap-2" data-testid="alert-chat" data-chat-id={chat.id} data-checked={chat.checked}>
                      <Checkbox
                        checked={chat.checked}
                        testId="alert-chat-check"
                        onChange={(next) => setChats((list) => list.map((c) => (c.id === chat.id ? { ...c, checked: next } : c)))}
                      />
                      <span
                        className="flex min-w-0 flex-1 cursor-pointer select-none items-baseline gap-2"
                        onClick={() => setChats((list) => list.map((c) => (c.id === chat.id ? { ...c, checked: !c.checked } : c)))}
                      >
                        <span className="truncate text-tv-dim" data-testid="alert-chat-title">
                          {chat.title || (chat.id === defaultChat ? 'Default chat' : 'Chat')}
                        </span>
                        <span className="flex-none tabular-nums text-[12px] text-tv-muted">{chat.id}</span>
                        {chat.id === defaultChat && <span className="flex-none text-[12px] text-tv-muted">default</span>}
                        {dry && <span className="flex-none text-[12px] text-[#f7a600]">dry run</span>}
                      </span>
                      {chat.id !== defaultChat && (
                        <button
                          type="button"
                          className="flex h-6 w-6 flex-none items-center justify-center rounded text-tv-muted hover:bg-tv-hover hover:text-tv-dim"
                          aria-label={`Forget chat ${chat.id}`}
                          data-tip="Forget this chat: alerts are no longer sent to it"
                          data-testid="alert-chat-forget"
                          onClick={() => {
                            forgetChat(chat.id);
                            void Alerts.forgetChat(chat.id);
                            setChats((list) => list.filter((c) => c.id !== chat.id));
                          }}
                        >
                          <IconClose size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {chatCheck ? (
                <div className="mt-2.5" data-testid="alert-chat-verify" data-chat-id={chatCheck.id}>
                  <div className="text-[13px] leading-snug text-tv-dim">
                    {bot} wrote a six digit check to chat <span className="tabular-nums">{chatCheck.id}</span>
                    {chatCheck.title ? ` (${chatCheck.title})` : ''}. Type it here:
                  </div>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={7}
                      autoFocus
                      className="tv-input tabular-nums"
                      placeholder="123456"
                      value={chatCheck.value}
                      data-testid="alert-chat-check-input"
                      onChange={(e) => {
                        setChatCheck({ ...chatCheck, value: e.target.value.replace(/[^\d\s]/g, '') });
                        setChatError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void confirmChat();
                        }
                      }}
                    />
                    <button type="button" className="tv-secondary flex-none" disabled={chatBusy} data-testid="alert-chat-confirm" onClick={() => void confirmChat()}>
                      {chatBusy ? 'Checking…' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      className="tv-quiet flex-none"
                      onClick={() => {
                        setChatCheck(null);
                        setChatError(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-2.5 flex gap-2">
                  <input
                    type="text"
                    className="tv-input tabular-nums"
                    placeholder="Add chat id (e.g. -1001234567890)"
                    value={chatInput}
                    data-testid="alert-chat-input"
                    onChange={(e) => {
                      setChatInput(e.target.value);
                      setChatError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void addChat();
                      }
                    }}
                  />
                  <button type="button" className="tv-secondary flex-none" disabled={!chatInput.trim() || chatBusy} data-testid="alert-chat-add" onClick={() => void addChat()}>
                    {chatBusy ? 'Checking…' : 'Add'}
                  </button>
                </div>
              )}
              {chatError && (
                <div className="mt-1.5 text-[12px] leading-snug text-tv-down" data-testid="alert-chat-error">
                  {chatError}
                </div>
              )}
              <p className="mt-2 text-[12px] leading-relaxed text-tv-muted" data-testid="alert-chat-help">
                Each trigger is sent to the chats ticked, by the service on the box, also when OpenView is closed. To add a chat: for your own messages open {bot} in Telegram and press Start, for a
                group or a channel add {bot} to it; then enter its chat id here. {bot} writes a six digit check into the chat, and typing it here proves the chat is yours. While this tab is open a
                notice and a sound play too.
                {config && !config.telegram.configured && <span className="text-[#f7a600]"> The box has no bot token: nothing can be sent.</span>}
              </p>
            </div>
          </Row>
        </div>

        <div className="flex flex-none items-center gap-3 border-t border-tv-line px-5 py-4">
          <div className="min-w-0 flex-1 text-[12px] leading-snug text-tv-down" data-testid="alert-error">
            {error ?? problem ?? ''}
          </div>
          <button type="button" className="tv-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="tv-primary" disabled={problem !== null || saving} data-testid="alert-create">
            {saving ? 'Saving…' : editing ? 'Save' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
