import qrcode from 'qrcode-generator';

/**
 * The modules of the QR code of a text (error correction M, the smallest version that holds it): rows of booleans,
 * true for a dark module, without the quiet zone.
 */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, col) => qr.isDark(row, col)));
}

/** The quiet zone a reader needs around a code, in modules. */
export const QR_QUIET = 4;

/** The dark modules as one SVG path in module units, moved in by the quiet zone: one `M x y h w v1 h-w z` per run of a row. */
export function qrPath(matrix: boolean[][], quiet = QR_QUIET): string {
  const parts: string[] = [];
  matrix.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let w = 1;
      while (x + w < row.length && row[x + w]) w++;
      parts.push(`M${x + quiet} ${y + quiet}h${w}v1h-${w}z`);
      x += w - 1;
    }
  });
  return parts.join('');
}
