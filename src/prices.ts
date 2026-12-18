import type { Session } from './types';
import { round2 } from './utils';

// Dagtarieven van Frank Energie (dynamisch contract).
// Onofficiële, openbare GraphQL-API zonder login; ook gebruikt door o.a. Home Assistant en evcc.
// Kan zonder aankondiging veranderen: bij elke fout valt de app terug op het vaste tarief.
const ENDPOINT = 'https://frank-graphql-prod.graphcdn.app/';
const CACHE_KEY = 'opladen-thuis-dagtarieven';
const BACKUP_KEY = 'opladen-thuis-sessions-backup';
const TIMEOUT_MS = 8000;

const QUERY = `query MarketPrices($date: String!, $resolution: PriceResolution!) {
  marketPrices(date: $date, resolution: $resolution) {
    averageElectricityPrices { averageAllInPrice }
  }
}`;

function readCache(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function writeCache(datum: string, tarief: number): void {
  const cache = readCache();
  cache[datum] = tarief;
  localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
}

/**
 * Gemiddelde all-in stroomprijs (incl. btw, energiebelasting en inkoopvergoeding)
 * van Frank Energie voor een dag (YYYY-MM-DD), in euro per kWh.
 * Geeft null als de prijs niet beschikbaar is.
 */
export async function fetchDagtarief(datum: string): Promise<number | null> {
  const cached = readCache()[datum];
  if (typeof cached === 'number') return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: QUERY,
        variables: { date: datum, resolution: 'PT60M' },
        operationName: 'MarketPrices',
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const prijs = json?.data?.marketPrices?.averageElectricityPrices?.averageAllInPrice;
    if (typeof prijs !== 'number' || !isFinite(prijs) || prijs <= 0) return null;
    const tarief = Math.round(prijs * 1000) / 1000;
    writeCache(datum, tarief);
    return tarief;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface HerberekenResultaat {
  sessions: Session[];
  herrekend: number;
  nietGevonden: string[];
}

/** Herbereken tarief en bedrag van alle sessies met het dagtarief van die dag. kWh blijft gelijk. */
export async function herberekenMetDagtarieven(
  sessions: Session[],
  onProgress?: (klaar: number, totaal: number) => void,
): Promise<HerberekenResultaat> {
  const datums = [...new Set(sessions.map(s => s.datum))];
  const tarieven = new Map<string, number | null>();
  let klaar = 0;

  // Een paar verzoeken tegelijk, om de API niet te overbelasten.
  const queue = [...datums];
  async function worker() {
    while (queue.length > 0) {
      const datum = queue.shift()!;
      tarieven.set(datum, await fetchDagtarief(datum));
      klaar++;
      onProgress?.(klaar, datums.length);
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker));

  let herrekend = 0;
  const updated = sessions.map(s => {
    const tarief = tarieven.get(s.datum);
    if (tarief == null) return s;
    herrekend++;
    return { ...s, tarief, bedrag: round2(s.kWh * tarief), tariefBron: 'frank' as const };
  });
  const nietGevonden = datums.filter(d => tarieven.get(d) == null).sort();

  return { sessions: updated, herrekend, nietGevonden };
}

export function saveBackup(sessions: Session[]): void {
  localStorage.setItem(
    BACKUP_KEY,
    JSON.stringify({ gemaakt: new Date().toISOString(), sessions }),
  );
}

export function getBackup(): { gemaakt: string; sessions: Session[] } | null {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearBackup(): void {
  localStorage.removeItem(BACKUP_KEY);
}
