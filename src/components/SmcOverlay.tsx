import React, { useEffect, useRef } from 'react';
import { SMCResult } from '../services/smc';
import type { OverlayChart as Chart } from '../chart/compat';
import { fitOverlayCanvas, overlayX, overlayY, redrawWithChart } from './overlayCanvas';

interface SmcOverlayProps {
  chart: Chart | null;
  smcData: SMCResult | null;
  visible: boolean;
}

export const SmcOverlay: React.FC<SmcOverlayProps> = ({ chart, smcData, visible }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!visible || !smcData || !chart || !canvasRef.current) {
      if (canvasRef.current) {
        const ctx = canvasRef.current.getContext('2d');
        ctx?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      }
      return;
    }

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      if (!fitOverlayCanvas(canvas, ctx)) return;

      const candleSize = chart.getSize('candle_pane') || {
        width: canvas.width - 60,
        height: canvas.height - 40,
        left: 0,
        top: 0,
        right: canvas.width - 60,
        bottom: canvas.height - 40,
      };

      // Helper to convert timestamp or fallbackIndex to X coordinate
      const getXCoord = (timestamp?: number, fallbackIndex?: number) => overlayX(chart, timestamp, fallbackIndex);

      // Helper to convert price to Y coordinate
      const getYCoord = (price: number) => overlayY(chart, price);

      // 1. Draw Fair Value Gaps (FVG)
      smcData.fvgs.forEach((fvg) => {
        const startX = getXCoord(fvg.startTimestamp, fvg.startIndex);
        const endX = getXCoord(fvg.endTimestamp, fvg.endIndex) || candleSize.width;
        const topY = getYCoord(fvg.top);
        const bottomY = getYCoord(fvg.bottom);

        if (startX !== null && topY !== null && bottomY !== null) {
          const x = Math.max(0, startX);
          const w = Math.min(candleSize.width, endX) - x;
          const y = Math.min(topY, bottomY);
          const h = Math.abs(bottomY - topY);

          if (w > 2 && h > 1 && x < candleSize.width) {
            ctx.save();
            if (fvg.type === 'BULLISH') {
              ctx.fillStyle = fvg.isMitigated ? 'rgba(41, 98, 255, 0.08)' : 'rgba(41, 98, 255, 0.2)';
              ctx.strokeStyle = 'rgba(41, 98, 255, 0.4)';
            } else {
              ctx.fillStyle = fvg.isMitigated ? 'rgba(255, 152, 0, 0.08)' : 'rgba(255, 152, 0, 0.2)';
              ctx.strokeStyle = 'rgba(255, 152, 0, 0.4)';
            }
            ctx.setLineDash([3, 3]);
            ctx.fillRect(x, y, w, h);
            ctx.strokeRect(x, y, w, h);

            // FVG Label
            ctx.fillStyle = fvg.type === 'BULLISH' ? '#2962ff' : '#ff9800';
            ctx.font = 'bold 9px sans-serif';
            ctx.fillText(`FVG`, x + 4, y + 10);
            ctx.restore();
          }
        }
      });

      // 2. Draw Order Blocks (OB)
      smcData.orderBlocks.forEach((ob) => {
        const startX = getXCoord(ob.startTimestamp, ob.startIndex);
        const endX = getXCoord(ob.endTimestamp, ob.endIndex) || candleSize.width;
        const topY = getYCoord(ob.top);
        const bottomY = getYCoord(ob.bottom);

        if (startX !== null && topY !== null && bottomY !== null) {
          const x = Math.max(0, startX);
          const w = Math.min(candleSize.width, endX) - x;
          const y = Math.min(topY, bottomY);
          const h = Math.max(4, Math.abs(bottomY - topY));

          if (w > 2 && x < candleSize.width) {
            ctx.save();
            const isBull = ob.type === 'BULLISH';
            ctx.fillStyle = isBull ? 'rgba(8, 153, 129, 0.25)' : 'rgba(242, 54, 69, 0.25)';
            ctx.strokeStyle = isBull ? '#089981' : '#f23645';
            ctx.lineWidth = 1;

            ctx.fillRect(x, y, w, h);
            ctx.strokeRect(x, y, w, h);

            // OB Badge
            ctx.fillStyle = isBull ? '#089981' : '#f23645';
            ctx.font = 'bold 9px sans-serif';
            ctx.fillText(isBull ? '+OB' : '-OB', x + 4, y + 10);
            ctx.restore();
          }
        }
      });

      // 3. Draw Market Structure Breaks (BOS / CHOCH)
      smcData.breaks.forEach((brk) => {
        const x = getXCoord(brk.timestamp, brk.index);
        const y = getYCoord(brk.price);

        if (x !== null && y !== null && x > 10 && x < candleSize.width + 50) {
          ctx.save();
          ctx.strokeStyle = brk.direction === 'BULLISH' ? '#089981' : '#f23645';
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1;

          ctx.beginPath();
          ctx.moveTo(Math.max(0, x - 40), y);
          ctx.lineTo(x, y);
          ctx.stroke();

          // Tag label
          ctx.fillStyle = brk.direction === 'BULLISH' ? '#089981' : '#f23645';
          ctx.font = 'bold 9px sans-serif';
          ctx.fillText(brk.type, Math.max(0, x - 35), y - 4);
          ctx.restore();
        }
      });
    };

    // Initial render
    draw();

    // Drawn again, once per frame, when the chart scrolls, zooms or a pane is dragged.
    return redrawWithChart(chart, draw);
  }, [chart, smcData, visible]);

  if (!visible) return null;

  return <canvas ref={canvasRef} className="absolute inset-0 pointer-events-none z-10" />;
};
