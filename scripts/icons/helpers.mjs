// Tiny SVG shape helpers used by the icon generator. Coordinates are on a 512x512 grid.
export const rect = (x, y, w, h, rx, fill, extra = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" ${extra}/>`;
export const circle = (cx, cy, r, fill, extra = '') =>
  `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" ${extra}/>`;
export const ellipse = (cx, cy, rx, ry, fill, extra = '') =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" ${extra}/>`;
export const path = (d, fill, extra = '') =>
  `<path d="${d}" fill="${fill}" ${extra}/>`;
export const stroke = (d, color, width, extra = '') =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
export const line = (x1, y1, x2, y2, color, width, extra = '') =>
  stroke(`M${x1} ${y1} L${x2} ${y2}`, color, width, extra);
export const poly = (points, fill, extra = '') =>
  `<polygon points="${points}" fill="${fill}" ${extra}/>`;
export const text = (x, y, str, size, fill, extra = '') =>
  `<text x="${x}" y="${y}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Arial,sans-serif" font-size="${size}" font-weight="900" fill="${fill}" text-anchor="middle" ${extra}>${str}</text>`;
export const g = (transform, inner) => `<g transform="${transform}">${inner}</g>`;
export const WHITE = '#f8fbff';
export const CREAM = '#f1f5f9';
export const INK = '#0b1220';
