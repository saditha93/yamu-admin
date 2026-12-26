import { distance, type Point } from './pricing.js';

export type SearchCandidate = Point & {
  label: string;
  category?: string;
  distanceKm?: number;
};

const SYNONYM_GROUPS: { category: string; terms: string[]; expandTo: string }[] = [
  { category: 'medical', terms: ['hospital', 'hosp', 'clinic', 'doctor', 'doc', 'medical', 'emergency', 'pharmacy', 'chemist', 'dispensary'], expandTo: 'hospital' },
  { category: 'train', terms: ['train', 'railway', 'rail', 'stn', 'station', 'fort station', 'demodara', 'nanu oya'], expandTo: 'railway station' },
  { category: 'bus', terms: ['bus', 'stand', 'bus stand', 'ctb', 'depot', 'halt', 'terminal'], expandTo: 'bus stand' },
  { category: 'food', terms: ['food', 'eat', 'restaurant', 'cafe', 'coffee', 'tea', 'bakery', 'dinner', 'lunch', 'breakfast', 'kottu', 'rice'], expandTo: 'restaurant' },
  { category: 'hotel', terms: ['hotel', 'stay', 'resort', 'inn', 'guest house', 'guesthouse', 'villa', 'lodge', 'room'], expandTo: 'hotel' },
  { category: 'airport', terms: ['airport', 'flight', 'fly', 'bia', 'katunayake', 'mattala'], expandTo: 'airport' },
  { category: 'worship', terms: ['temple', 'kovil', 'church', 'mosque', 'vihara', 'devale', 'pansala', 'muthiyangana'], expandTo: 'temple' },
  { category: 'bank', terms: ['bank', 'atm', 'cash', 'boc', 'commercial', 'sampath', 'hnb', 'peoples bank', 'nsb'], expandTo: 'bank' },
  { category: 'shopping', terms: ['shop', 'shopping', 'mall', 'market', 'mkt', 'supermarket', 'grocery', 'keells', 'cargills', 'arpico', 'food city'], expandTo: 'supermarket' },
  { category: 'education', terms: ['university', 'uni', 'campus', 'college', 'school', 'uva wellassa', 'peradeniya'], expandTo: 'university' },
  { category: 'tourism', terms: ['nine arch', 'ella rock', 'little adams', 'waterfall', 'falls', 'dunhinda', 'ravana', 'fort', 'beach', 'lake', 'park', 'viewpoint'], expandTo: 'attraction' },
];

const NOISE_WORDS = new Set(['nearest', 'near', 'nearby', 'closest', 'close', 'around', 'find', 'go', 'to', 'the', 'a', 'an', 'me', 'my', 'in', 'at', 'of', 'for']);

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  const clean = s.replace(/\s+/g, '');
  for (let i = 0; i < clean.length - 1; i++) out.add(clean.slice(i, i + 2));
  return out;
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const bgA = bigrams(a);
  const bgB = bigrams(b);
  if (!bgA.size || !bgB.size) return 0;
  let overlap = 0;
  for (const g of bgA) if (bgB.has(g)) overlap++;
  return (2 * overlap) / (bgA.size + bgB.size);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + cost);
      diag = temp;
    }
  }
  return prev[b.length];
}

export function analyzeSemanticQuery(rawQuery: string): {
  cleanQuery: string;
  expandedQuery: string;
  intentCategory: string | null;
  tokens: string[];
} {
  const norm = normalize(rawQuery);
  const allTokens = norm.split(' ').filter(Boolean);
  const tokens = allTokens.filter(t => !NOISE_WORDS.has(t));
  const cleanQuery = (tokens.length ? tokens : allTokens).join(' ');

  let intentCategory: string | null = null;
  let expandedQuery = cleanQuery;

  for (const group of SYNONYM_GROUPS) {
    const matched = group.terms.some(term => {
      if (norm.includes(term)) return true;
      return tokens.some(tok => tok.length >= 3 && (term.startsWith(tok) || levenshtein(tok, term) <= 1));
    });
    if (matched) {
      intentCategory = group.category;
      if (!cleanQuery.includes(group.expandTo)) {
        expandedQuery = `${cleanQuery} ${group.expandTo}`.trim();
      }
      break;
    }
  }

  return { cleanQuery, expandedQuery, intentCategory, tokens: tokens.length ? tokens : allTokens };
}

export function scoreSemanticCandidate(
  query: string,
  candidate: SearchCandidate,
  origin?: Point,
): number {
  const { cleanQuery, intentCategory, tokens } = analyzeSemanticQuery(query);
  const labelNorm = normalize(candidate.label);
  const catNorm = normalize(candidate.category ?? '');
  const labelTokens = labelNorm.split(' ').filter(Boolean);

  let score = 0;

  // 1. Exact / substring / prefix match
  if (labelNorm === cleanQuery) score += 100;
  else if (labelNorm.startsWith(cleanQuery)) score += 75;
  else if (cleanQuery && labelNorm.includes(cleanQuery)) score += 55;

  // 2. Token-level fuzzy + prefix matching (typo tolerance!)
  let matchedTokens = 0;
  for (const qt of tokens) {
    let best = 0;
    for (const lt of labelTokens) {
      if (lt === qt) best = Math.max(best, 1);
      else if (lt.startsWith(qt) || qt.startsWith(lt)) best = Math.max(best, 0.85);
      else if (qt.length >= 3 && lt.length >= 3) {
        const dist = levenshtein(qt, lt);
        const maxLen = Math.max(qt.length, lt.length);
        if (dist <= 1 || (maxLen >= 6 && dist <= 2)) best = Math.max(best, 0.78);
        else best = Math.max(best, diceSimilarity(qt, lt) * 0.7);
      }
    }
    if (best >= 0.55) matchedTokens++;
    score += best * 22;
  }
  if (tokens.length > 0 && matchedTokens === tokens.length) score += 20;

  // 3. Semantic intent & category alignment
  if (intentCategory) {
    const group = SYNONYM_GROUPS.find(g => g.category === intentCategory);
    if (catNorm === intentCategory || (group && group.terms.some(t => labelNorm.includes(t) || catNorm.includes(t)))) {
      score += 40;
    }
  }

  // 4. Overall bigram similarity for multi-word typos
  score += diceSimilarity(cleanQuery, labelNorm) * 25;

  // 5. Proximity boost (closer places rank higher when semantically relevant)
  if (origin) {
    const km = distance(origin, candidate) / 1000;
    score += Math.max(0, 15 - km * 0.6);
  }

  return score;
}

export function rankSemanticResults(
  query: string,
  candidates: SearchCandidate[],
  origin?: Point,
  maxRadiusKm?: number,
): SearchCandidate[] {
  const deduped: SearchCandidate[] = [];
  for (const c of candidates) {
    if (!c.label || !Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) continue;
    if (origin && maxRadiusKm && distance(origin, c) > maxRadiusKm * 1000) continue;
    const duplicate = deduped.some(existing => distance(existing, c) < 40);
    if (!duplicate) {
      deduped.push({
        ...c,
        ...(origin ? { distanceKm: Number((distance(origin, c) / 1000).toFixed(1)) } : {}),
      });
    }
  }
  return deduped
    .map(c => ({ c, s: scoreSemanticCandidate(query, c, origin) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 8)
    .map(x => x.c);
}
