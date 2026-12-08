// Herhalingen en sprongen: de speelvolgorde van de regels berekenen.
//
// Een sprong hoort bij een regel ("na deze regel ...") en is een van:
//  - 'back' : herhaling / D.C. / D.S.  → de 1e keer na deze regel terug naar regel `to`
//  - 'coda' : naar Coda               → de 2e keer na deze regel door naar regel `to`
//  - 'fine' : Fine                    → de 2e keer na deze regel is het stuk uit
// Regels worden bewaard als { page, sys } (bladzijde en regel op die bladzijde), zodat een
// sprong blijft kloppen ook als de nummering van regels elders verandert.

export const JUMP_TYPES = {
  back: { name: 'Herhaling / D.C. / D.S.', short: '↩ terug', needsTarget: true, when: 1 },
  coda: { name: 'Naar Coda', short: '→ Coda', needsTarget: true, when: 2 },
  fine: { name: 'Fine (einde)', short: '■ Fine', needsTarget: false, when: 2 },
};

// Lijst van alle regels in bladzijde-volgorde: [{ page, sys }]
export function lineList(pages) {
  const out = [];
  pages.forEach((p, page) => (p.systems || []).forEach((_, sys) => out.push({ page, sys })));
  return out;
}

export function lineIndex(lines, ref) {
  if (!ref) return -1;
  const i = lines.findIndex((l) => l.page === ref.page && l.sys === ref.sys);
  if (i >= 0) return i;
  // regel bestaat niet meer (bijv. andere herkenning): dichtstbijzijnde op die bladzijde
  const onPage = lines.map((l, k) => [l, k]).filter(([l]) => l.page === ref.page);
  if (!onPage.length) return -1;
  return onPage[Math.min(onPage.length - 1, Math.max(0, ref.sys))][1];
}

/**
 * Speelvolgorde: lijst van regelnummers (indexen in lineList), met per stap of er na die regel
 * gesprongen wordt ({ line, jump }).
 */
export function playOrder(lineCount, jumps = []) {
  const byFrom = new Map();
  for (const j of jumps) {
    if (j.from < 0 || j.from >= lineCount) continue;
    if (JUMP_TYPES[j.type]?.needsTarget && (j.to < 0 || j.to >= lineCount)) continue;
    if (!byFrom.has(j.from)) byFrom.set(j.from, []);
    byFrom.get(j.from).push(j);
  }
  const visits = new Array(lineCount).fill(0);
  const out = [];
  let i = 0;
  const limit = lineCount * 6 + 10; // vangnet tegen eindeloze lussen
  while (i >= 0 && i < lineCount && out.length < limit) {
    visits[i]++;
    const js = byFrom.get(i) || [];
    const j = js.find((x) => JUMP_TYPES[x.type].when === visits[i]);
    out.push({ line: i, jump: j || null });
    if (!j) { i++; continue; }
    if (j.type === 'fine') break;
    i = j.to;
  }
  return out;
}
