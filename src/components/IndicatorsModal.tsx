import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DataSource, INDICATORS, IndicatorDef, unavailableReason } from '../lib/indicators';
import { cx, Modal } from './ui';
import { IconName, TvIcon } from '../tv/Icon';

/**
 * TradingView's "Indicators, metrics, and strategies" dialog: search on top,
 * the sections on the left, the scripts of the section on the right.
 */

type NavId = 'favorites' | 'technicals' | 'custom';
type PillId = 'indicators' | 'strategies' | 'profiles' | 'patterns' | 'options';

interface IndicatorsModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Types that are on the chart. */
  activeTypes: string[];
  onAdd: (type: string) => void;
  favourites: string[];
  onToggleFavourite: (type: string) => void;
  source: DataSource;
}

const NAV: Array<{ header: string; items: Array<{ id: NavId; label: string; icon: IconName; activeIcon?: IconName }> }> = [
  { header: 'Personal', items: [{ id: 'favorites', label: 'Favorites', icon: 'star' }] },
  { header: 'Built-in', items: [{ id: 'technicals', label: 'Technicals', icon: 'navTechnicals', activeIcon: 'navTechnicalsActive' }] },
  { header: 'OpenView', items: [{ id: 'custom', label: 'Custom indicators', icon: 'navMyScripts' }] },
];

const PILLS: Array<{ id: PillId; label: string }> = [
  { id: 'indicators', label: 'Indicators' },
  { id: 'strategies', label: 'Strategies' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'patterns', label: 'Patterns' },
  { id: 'options', label: 'Options' },
];

const byName = (a: IndicatorDef, b: IndicatorDef) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
const TECHNICALS = INDICATORS.filter((d) => d.category === 'technicals' && !d.hidden).sort(byName);
const PROFILES = INDICATORS.filter((d) => d.category === 'profiles' && !d.hidden).sort(byName);
const CUSTOM = INDICATORS.filter((d) => d.category === 'custom' && !d.hidden).sort(byName);

/** The name with the part that matches the search in TradingView's blue. */
const Highlight: React.FC<{ text: string; query: string }> = ({ text, query }) => {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="text-[#3179f5]">{text.slice(at, at + query.length)}</span>
      {text.slice(at + query.length)}
    </>
  );
};

export const IndicatorsModal: React.FC<IndicatorsModalProps> = ({
  isOpen,
  onClose,
  activeTypes,
  onAdd,
  favourites,
  onToggleFavourite,
  source,
}) => {
  const [query, setQuery] = useState('');
  const [nav, setNav] = useState<NavId>('technicals');
  const [pill, setPill] = useState<PillId>('indicators');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    // Phones would pop the keyboard over the list.
    if (window.matchMedia('(min-width: 768px)').matches) window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [isOpen]);

  const q = query.trim().toLowerCase();
  const groups = useMemo((): Array<{ header: string | null; items: IndicatorDef[] }> => {
    if (q) {
      const match = (d: IndicatorDef) => d.name.toLowerCase().includes(q) || d.short.toLowerCase().includes(q) || d.type.toLowerCase() === q;
      return [
        { header: 'Technicals', items: TECHNICALS.filter(match) },
        { header: 'Profiles', items: PROFILES.filter(match) },
        { header: 'OpenView', items: CUSTOM.filter(match) },
      ].filter((g) => g.items.length > 0);
    }
    if (nav === 'favorites') return [{ header: null, items: INDICATORS.filter((d) => favourites.includes(d.type) && !d.hidden).sort(byName) }];
    if (nav === 'custom') return [{ header: null, items: CUSTOM }];
    if (pill === 'indicators') return [{ header: null, items: TECHNICALS }];
    if (pill === 'profiles') return [{ header: null, items: PROFILES }];
    return [{ header: null, items: [] }];
  }, [q, nav, pill, favourites]);

  if (!isOpen) return null;
  const empty = groups.every((g) => g.items.length === 0);

  return (
    <Modal title="Indicators, metrics, and strategies" onClose={onClose} width={840} height={638} testId="indicators-dialog">
      <div className="flex-none px-5">
        <label className="flex h-10 items-center rounded-lg border border-tv-border pl-[6px] pr-2 focus-within:border-tv-accent hover:border-tv-field">
          <TvIcon name="search" size={28} className="flex-none text-tv-dim" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            className="h-full min-w-0 flex-1 bg-transparent pl-[6px] text-[16px] text-tv-text outline-none placeholder:text-tv-muted"
            data-testid="indicator-search"
            spellCheck={false}
            autoComplete="off"
          />
          {query && (
            <button type="button" className="flex h-7 w-7 flex-none items-center justify-center text-tv-dim hover:text-white" aria-label="Clear" onClick={() => setQuery('')}>
              <TvIcon name="clear" size={18} />
            </button>
          )}
        </label>
      </div>

      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <nav className="no-scrollbar flex w-[241px] flex-none flex-col overflow-y-auto pb-4 pl-5 pt-[10px] max-md:w-full max-md:flex-row max-md:items-center max-md:gap-1 max-md:overflow-x-auto max-md:px-5 max-md:pb-1">
          {NAV.map((section) => (
            <React.Fragment key={section.header}>
              <div className="tv-section flex h-[38px] flex-none items-end pb-[7px] pl-3 max-md:hidden">{section.header}</div>
              {section.items.map((item) => {
                const active = !q && nav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="tv-nav-item w-[200px] max-md:w-auto"
                    data-active={active || undefined}
                    data-testid="indicator-category"
                    data-category={item.id}
                    onClick={() => {
                      setNav(item.id);
                      setQuery('');
                    }}
                  >
                    <TvIcon name={active && item.activeIcon ? item.activeIcon : item.icon} size={item.icon === 'star' ? 18 : 28} className={item.icon === 'star' ? 'mx-[5px]' : undefined} />
                    {item.label}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col pl-[30px] max-md:pl-5">
          {!q && nav === 'technicals' && (
            <div className="no-scrollbar flex flex-none gap-2 overflow-x-auto pr-5 pt-[18px]">
              {PILLS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="tv-tab-pill"
                  data-active={pill === p.id || undefined}
                  data-testid="indicator-category"
                  data-category={p.id}
                  onClick={() => setPill(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
          <div className="-ml-[30px] min-h-0 flex-1 overflow-y-auto pb-3 pl-[30px] pr-2 pt-[10px]" data-testid="indicator-list">
            {groups.map((group, gi) => (
              <React.Fragment key={group.header ?? gi}>
                {group.items.length > 0 && (
                  <div className="tv-section flex h-[30px] items-center">{group.header ?? 'Script name'}</div>
                )}
                {group.items.map((def) => {
                  const active = activeTypes.includes(def.type);
                  const fav = favourites.includes(def.type);
                  const reason = unavailableReason(def, source);
                  return (
                    <div
                      key={def.type}
                      className="group/ind relative -ml-[30px] flex h-8 items-center rounded-md pl-[30px] hover:bg-tv-line max-md:h-10"
                      data-testid="indicator-row"
                      data-type={def.type}
                      data-active={active ? 'true' : 'false'}
                    >
                      <button
                        type="button"
                        className={cx(
                          'absolute left-[5px] top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded',
                          fav ? 'text-[#ff9800]' : 'text-tv-dim opacity-0 hover:text-white group-hover/ind:opacity-100 focus-visible:opacity-100 max-md:opacity-100'
                        )}
                        aria-label={fav ? 'Remove from favorites' : 'Add to favorites'}
                        aria-pressed={fav}
                        data-testid="indicator-favourite"
                        onClick={() => onToggleFavourite(def.type)}
                      >
                        <TvIcon name={fav ? 'starFilled' : 'star'} size={18} />
                      </button>
                      <button
                        type="button"
                        className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-[16px] text-tv-text"
                        title={reason ?? def.description}
                        data-testid="indicator-add"
                        onClick={() => onAdd(def.type)}
                      >
                        <span className={cx('truncate', reason && 'text-tv-muted')}>
                          <Highlight text={def.name} query={q} />
                        </span>
                        {def.tag && <span className="tv-badge uppercase">{def.tag}</span>}
                        {reason && <span className="flex-none text-[12px] text-tv-faint max-md:hidden" data-testid="indicator-unavailable">{reason.split(':')[0]}</span>}
                        {active && <TvIcon name="menuCheck" size={28} className="-ml-1 flex-none text-tv-dim" />}
                      </button>
                    </div>
                  );
                })}
              </React.Fragment>
            ))}
            {empty && (
              <div className="flex h-full min-h-[160px] flex-col items-center justify-center px-6 text-center text-[14px] text-tv-muted" data-testid="indicator-empty">
                {q
                  ? 'No indicators matched your criteria'
                  : nav === 'favorites'
                    ? 'Hover over an indicator and click the star to add it to your favorites.'
                    : 'Nothing here yet. OpenView has no scripts of this kind.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};
