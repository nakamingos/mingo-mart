export interface TreemapTile<T> {
  item: T;
  /** Position and size, in percent of the box */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Lays out items as a treemap: each gets a rectangle whose area follows its weight, as close to
 * square as the box allows (the "squarified" layout used by stock and crypto heatmaps). `aspect`
 * is the box's width / height. Items with no weight are left out.
 */
export function squarify<T>(items: T[], weight: (item: T) => number, aspect: number): TreemapTile<T>[] {
  const weighted = items
    .map((item) => ({ item, weight: weight(item) }))
    .filter((entry) => entry.weight > 0)
    .sort((a, b) => b.weight - a.weight);
  const total = weighted.reduce((sum, entry) => sum + entry.weight, 0);
  if (!total || aspect <= 0) return [];

  // Work in a box `aspect` wide and 1 tall, with areas scaled to fill it
  const scale = aspect / total;
  const tiles: TreemapTile<T>[] = [];
  let box = { x: 0, y: 0, width: aspect, height: 1 };
  let row: { item: T; area: number }[] = [];

  const worst = (areas: number[], side: number): number => {
    const sum = areas.reduce((a, b) => a + b, 0);
    const max = Math.max(...areas);
    const min = Math.min(...areas);
    return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  };

  const placeRow = () => {
    const sum = row.reduce((a, entry) => a + entry.area, 0);
    if (box.width >= box.height) {
      // A column down the left side
      const columnWidth = sum / box.height;
      let y = box.y;
      for (const entry of row) {
        const height = entry.area / columnWidth;
        tiles.push({ item: entry.item, x: box.x, y, width: columnWidth, height });
        y += height;
      }
      box = { x: box.x + columnWidth, y: box.y, width: box.width - columnWidth, height: box.height };
    } else {
      // A row across the top
      const rowHeight = sum / box.width;
      let x = box.x;
      for (const entry of row) {
        const width = entry.area / rowHeight;
        tiles.push({ item: entry.item, x, y: box.y, width, height: rowHeight });
        x += width;
      }
      box = { x: box.x, y: box.y + rowHeight, width: box.width, height: box.height - rowHeight };
    }
    row = [];
  };

  for (const entry of weighted) {
    const area = entry.weight * scale;
    const side = Math.min(box.width, box.height);
    const current = row.map((r) => r.area);
    if (row.length && worst([...current, area], side) > worst(current, side)) placeRow();
    row.push({ item: entry.item, area });
  }
  if (row.length) placeRow();

  // To percent of the box
  return tiles.map((tile) => ({
    item: tile.item,
    x: (tile.x / aspect) * 100,
    y: tile.y * 100,
    width: (tile.width / aspect) * 100,
    height: tile.height * 100,
  }));
}
