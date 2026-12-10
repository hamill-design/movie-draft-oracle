/**
 * The white "20 / 02" style graphic for each year (src/assets/home/year-drafts).
 * Year drafts now show a Best Picture still (src/data/bestPictureStills.ts); this graphic is what
 * a year without one falls back to.
 */
const yearSvgModules = import.meta.glob<string>('@/assets/home/year-drafts/*.svg', { eager: true, import: 'default' });

// One image per year: the plain "1975.svg", not the "-1" alternate.
const imageByYear = new Map<string, string>();
for (const [path, src] of Object.entries(yearSvgModules)) {
  const file = path.split('/').pop() ?? '';
  if (/-1\.svg$/i.test(file)) continue;
  imageByYear.set(file.replace(/\.svg$/i, ''), src);
}

/** The image for a draft year ("2002"), or null for a year we have no image for. */
export function yearDraftImage(year: string | number | null | undefined): string | null {
  return imageByYear.get(String(year ?? '').trim()) ?? null;
}
