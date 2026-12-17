import { registerIndicator, KLineData } from 'klinecharts';
import { CipherBCalculator, CipherBResult } from './cipherB';
import { CVDCalculator, CVDResult } from './cvd';

let isRegistered = false;

interface AtrResult {
  atr?: number;
}

interface VwapResult {
  vwap?: number;
}

const DAY_MS = 86_400_000;

export function registerCustomIndicators() {
  if (isRegistered) return;
  isRegistered = true;

  // WaveTrend and money flow (Cipher B style)
  registerIndicator<CipherBResult>({
    name: 'CIPHER_B',
    shortName: 'Cipher B',
    calc: (dataList: KLineData[]) => CipherBCalculator.calculate(dataList),
    figures: [
      {
        key: 'mfi',
        title: 'MFI: ',
        type: 'bar',
        baseValue: 0,
        styles: ({ data }) => {
          const val = data.current?.mfi ?? 0;
          return {
            color: val >= 0 ? 'rgba(8, 153, 129, 0.4)' : 'rgba(242, 54, 69, 0.4)',
          };
        },
      },
      {
        key: 'wt1',
        title: 'WT1: ',
        type: 'line',
        styles: () => ({ color: '#42a5f5', size: 1.5 }),
      },
      {
        key: 'wt2',
        title: 'WT2: ',
        type: 'line',
        styles: () => ({ color: '#ef5350', size: 1.5 }),
      },
      {
        key: 'buyDot',
        title: 'Buy: ',
        type: 'circle',
        styles: () => ({ color: '#089981', size: 4 }),
      },
      {
        key: 'sellDot',
        title: 'Sell: ',
        type: 'circle',
        styles: () => ({ color: '#f23645', size: 4 }),
      },
      {
        key: 'goldDot',
        title: 'Gold: ',
        type: 'circle',
        styles: () => ({ color: '#ffb300', size: 6 }),
      },
    ],
  });

  // Cumulative volume delta (needs taker buy volume)
  registerIndicator<CVDResult>({
    name: 'CVD',
    shortName: 'CVD',
    calc: (dataList: KLineData[]) => CVDCalculator.calculate(dataList),
    figures: [
      {
        key: 'delta',
        title: 'Delta: ',
        type: 'bar',
        baseValue: 0,
        styles: ({ data }) => {
          const val = data.current?.delta ?? 0;
          return {
            color: val >= 0 ? 'rgba(8, 153, 129, 0.6)' : 'rgba(242, 54, 69, 0.6)',
          };
        },
      },
      {
        key: 'cvd',
        title: 'CVD: ',
        type: 'line',
        styles: () => ({ color: '#ff9800', size: 1.5 }),
      },
    ],
  });

  // Average true range (Wilder smoothing)
  registerIndicator<AtrResult>({
    name: 'ATR',
    shortName: 'ATR',
    series: 'price',
    calcParams: [14],
    figures: [{ key: 'atr', title: 'ATR: ', type: 'line' }],
    calc: (dataList: KLineData[], indicator) => {
      const n = Math.max(1, Math.round(Number(indicator.calcParams[0]) || 14));
      let prevClose = 0;
      let sum = 0;
      let rma = 0;
      return dataList.map((k, i) => {
        const tr =
          i === 0 ? k.high - k.low : Math.max(k.high - k.low, Math.abs(k.high - prevClose), Math.abs(k.low - prevClose));
        prevClose = k.close;
        if (i < n) {
          sum += tr;
          if (i < n - 1) return {};
          rma = sum / n;
          return { atr: rma };
        }
        rma = (rma * (n - 1) + tr) / n;
        return { atr: rma };
      });
    },
  });

  // Session VWAP, reset at 00:00 UTC
  registerIndicator<VwapResult>({
    name: 'VWAP',
    shortName: 'VWAP',
    series: 'price',
    figures: [{ key: 'vwap', title: 'VWAP: ', type: 'line' }],
    calc: (dataList: KLineData[]) => {
      let day = -1;
      let pv = 0;
      let vol = 0;
      return dataList.map((k) => {
        const d = Math.floor(k.timestamp / DAY_MS);
        if (d !== day) {
          day = d;
          pv = 0;
          vol = 0;
        }
        const v = k.volume ?? 0;
        pv += ((k.high + k.low + k.close) / 3) * v;
        vol += v;
        return vol > 0 ? { vwap: pv / vol } : {};
      });
    },
  });
}
