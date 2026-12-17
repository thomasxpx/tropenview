import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { historyFor } from '../chart/history';
import { chartSettings } from '../lib/chartSettings';
import { Prefs } from '../services/prefs';
import { Sync } from '../services/sync';
import type { ChartPanelConfig, ChartType, IndicatorInstance } from '../types';
import { useLatest } from './ui';

type Indicators = IndicatorInstance[];
type PanelField = 'hidden' | 'scale' | 'mainOrder';

/** Indicator settings are previews until OK. Remote replacements are never local history entries. */
export function useWorkspaceEdits(active: ChartPanelConfig, panels: ChartPanelConfig[],
  setPanels: Dispatch<SetStateAction<ChartPanelConfig[]>>, chartType: ChartType, setType: (type: ChartType) => void) {
  const scope = useLatest(historyFor(active.id, active.symbol));
  const [saved, render] = useState<Indicators>(() => Prefs.getIndicators());
  const current = useRef(saved);
  // The initial read also normalizes pre-pin stretch factors. Persist that before the old main stretch is lost.
  useEffect(() => Prefs.setIndicators(current.current), []);
  const [indicatorSettings, preview] = useState<IndicatorInstance | null>(null);
  const indicators = useMemo(() => indicatorSettings ? saved.map(item => item.id === indicatorSettings.id ? indicatorSettings : item) : saved,
    [saved, indicatorSettings]);

  const replace = useCallback((next: Indicators) => {
    current.current = next;
    Prefs.setIndicators(next);
    render(next);
  }, []);
  const setIndicators = useCallback((edit: SetStateAction<Indicators>) => {
    const before = current.current;
    const after = typeof edit === 'function' ? edit(before) : edit;
    if (before === after) return;
    scope.current.entities(before, after, () => current.current, replace);
    replace(after);
  }, [scope, replace]);

  useEffect(() => Sync.onRemote(keys => {
    if (!keys.includes('openview_indicators_v2')) return;
    const next = Prefs.getIndicators();
    if (JSON.stringify(next) === JSON.stringify(current.current)) return;
    preview(null);
    current.current = next;
    render(next);
  }), []);
  useEffect(() => chartSettings.onEdit((before, after) => {
    scope.current.value(before, after, chartSettings.get, value => chartSettings.set(value));
  }), [scope]);

  const latestPanels = useLatest(panels);
  function editPanel<K extends PanelField>(panel: ChartPanelConfig, field: K, value: ChartPanelConfig[K]) {
    const read = () => latestPanels.current.find(p => p.id === panel.id)?.[field];
    const write = (next: ChartPanelConfig[K]) => setPanels(list => list.map(p => p.id === panel.id ? { ...p, [field]: next } : p));
    historyFor(panel.id, panel.symbol).value(panel[field], value, read, write);
    write(value);
  }
  const type = useLatest(chartType);
  const selectType = (next: ChartType) => {
    scope.current.value(type.current, next, () => type.current, setType);
    setType(next);
  };
  const openIndicatorSettings = useCallback((id: string) => preview(current.current.find(item => item.id === id) ?? null), []);
  const confirmIndicator = () => {
    if (indicatorSettings) setIndicators(list => list.map(item => item.id === indicatorSettings.id ? indicatorSettings : item));
    preview(null);
  };
  return { indicators, setIndicators, openIndicatorSettings, indicatorSettings, preview, confirmIndicator, editPanel, selectType };
}
