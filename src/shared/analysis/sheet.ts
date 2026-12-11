/**
 * Contact-sheet layout, shared by the FFmpeg command that makes a sheet and the UI that cuts it
 * back into tiles: up to 48 frames, 8 columns, tiles 240 px wide with 2 px between them.
 */
export const SHEET_COLUMNS = 8;
export const SHEET_MAX_FRAMES = 48;
export const SHEET_TILE_WIDTH = 240;
export const SHEET_PADDING = 2;

/** Which of `count` frames are on the sheet (all of them, or 48 spread evenly). */
export function sheetPicks(count: number): number[] {
  return count <= SHEET_MAX_FRAMES
    ? Array.from({ length: count }, (_, i) => i)
    : Array.from({ length: SHEET_MAX_FRAMES }, (_, i) =>
        Math.floor((i * count) / SHEET_MAX_FRAMES),
      );
}

export function sheetColumns(tiles: number): number {
  return Math.min(SHEET_COLUMNS, Math.max(1, tiles));
}

/** A tile's height for a picture of this shape (FFmpeg's scale=240:-2: even). */
export function sheetTileHeight(width: number, height: number): number {
  return Math.max(2, Math.round((SHEET_TILE_WIDTH * height) / width / 2) * 2);
}
