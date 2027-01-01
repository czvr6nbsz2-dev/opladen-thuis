import type { Session } from './types';
import { round2, localISO, addDaysISO, VAST_TARIEF_VANAF, VAST_TARIEF_2027 } from './utils';

// Dagtarieven van Frank Energie (dynamisch contract).
// Onofficiële, openbare GraphQL-API zonder login; ook gebruikt door o.a. Home Assistant en evcc.
// Kan zonder aankondiging veranderen: bij elke fout valt de app terug op het vaste tarief.
const ENDPOINT = 'https://frank-graphql-prod.graphcdn.app/';
const CACHE_KEY = 'opladen-thuis-dagtarieven'; // oud formaat: datum -> all-in
const DAG_CACHE_KEY = 'opladen-thuis-frank-dagen'; // datum -> { allIn, markt }
const PROGNOSE_URL = 'https://api.energypriceforecast.eu/api/v1/evcc/tariff?country=NL&type=grid&currency=EUR&hours=48&resolution=hourly';
const PROGNOSE_CACHE_KEY = 'opladen-thuis-prognose';
const PROGNOSE_MAX_AGE_MS = 60 * 60 * 1000;
const BACKUP_KEY = 'opladen-thuis-sessions-backup';
const TIMEOUT_MS = 8000;

const QUERY = `query MarketPrices($date: String!, $resolution: PriceResolution!) {
  marketPrices(date: $date, resolution: $resolution) {
    averageElectricityPrices { averageMarketPrice averageAllInPrice }
  }
}`;

export interface FrankDag {
  allIn: number; // gemiddeld all-in-tarief, euro/kWh
  markt: number; // gemiddelde kale marktprijs, euro/kWh
}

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

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function postWithTimeout(url: string, init: RequestInit): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Definitieve dagprijzen van Frank Energie voor een dag (YYYY-MM-DD).
 * null als Frank (nog) geen prijzen heeft; die worden dan niet gecachet, zodat later opnieuw wordt gevraagd.
 */
export async function fetchFrankDag(datum: string): Promise<FrankDag | null> {
  // Vanaf 2027 is het declaratiebedrag vast; Frank-dagprijzen zijn dan niet meer van toepassing.
  if (datum >= VAST_TARIEF_VANAF) return null;

  const cache = readJson<Record<string, FrankDag>>(DAG_CACHE_KEY, {});
  if (cache[datum]) return cache[datum];

  const res = await postWithTimeout(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: QUERY,
      variables: { date: datum, resolution: 'PT60M' },
      operationName: 'MarketPrices',
    }),
  });
  if (!res?.ok) return null;
  try {
    const json = await res.json();
    const avg = json?.data?.marketPrices?.averageElectricityPrices;
    const allIn = avg?.averageAllInPrice;
    const markt = avg?.averageMarketPrice;
    if (typeof allIn !== 'number' || !isFinite(allIn) || allIn <= 0) return null;
    if (typeof markt !== 'number' || !isFinite(markt)) return null;
    const dag = { allIn: Math.round(allIn * 1000) / 1000, markt };
    cache[datum] = dag;
    localStorage.setItem(DAG_CACHE_KEY, JSON.stringify(cache));
    return dag;
  } catch {
    return null;
  }
}

/**
 * Gemiddelde all-in stroomprijs (incl. btw, energiebelasting en inkoopvergoeding)
 * van Frank Energie voor een dag (YYYY-MM-DD), in euro per kWh.
 * Geeft null als de prijs niet beschikbaar is.
 */
export async function fetchDagtarief(datum: string): Promise<number | null> {
  if (datum >= VAST_TARIEF_VANAF) return VAST_TARIEF_2027;

  const oud = readCache()[datum];
  if (typeof oud === 'number') return oud;
  const dag = await fetchFrankDag(datum);
  if (dag) writeCache(datum, dag.allIn);
  return dag?.allIn ?? null;
}

interface PrognoseUur {
  start: string;
  value: number; // kale spotprijs, euro/kWh
}

/** Uurprognose kale spotprijs NL, 48 uur vooruit (energypriceforecast.eu, gratis, zonder sleutel). */
async function fetchPrognose(): Promise<PrognoseUur[] | null> {
  const cached = readJson<{ opgehaald: number; uren: PrognoseUur[] } | null>(PROGNOSE_CACHE_KEY, null);
  if (cached && Date.now() - cached.opgehaald < PROGNOSE_MAX_AGE_MS) return cached.uren;

  const res = await postWithTimeout(PROGNOSE_URL, { method: 'GET' });
  if (!res?.ok) return cached?.uren ?? null;
  try {
    const data = await res.json();
    if (!Array.isArray(data)) return cached?.uren ?? null;
    const uren = data.filter(
      (u): u is PrognoseUur => typeof u?.start === 'string' && typeof u?.value === 'number',
    );
    localStorage.setItem(PROGNOSE_CACHE_KEY, JSON.stringify({ opgehaald: Date.now(), uren }));
    return uren;
  } catch {
    return cached?.uren ?? null;
  }
}

export type TariefStatus = 'definitief' | 'prognose' | 'schatting' | 'onbekend';

export interface DagTarief {
  datum: string;
  tarief: number | null;
  status: TariefStatus;
}

const BTW = 1.21;
const MIN_PROGNOSE_UREN = 6;

/**
 * Tarieven voor vandaag en de komende dagen.
 * - definitief: Frank heeft de dagprijzen gepubliceerd (morgen meestal rond 13:00).
 * - prognose: kale spotprognose omgerekend naar all-in met de opslag (belasting, inkoop, btw)
 *   van de laatste definitieve Frank-dag: allIn = spot * 1,21 + opslag.
 * - schatting: gemiddeld all-in-tarief van de laatste 7 definitieve dagen.
 */
export async function getTariefOverzicht(aantalDagen = 4): Promise<DagTarief[]> {
  const vandaag = localISO(new Date());
  const datums = Array.from({ length: aantalDagen }, (_, i) => addDaysISO(vandaag, i));

  if (datums.every(d => d >= VAST_TARIEF_VANAF)) {
    return datums.map(datum => ({ datum, tarief: VAST_TARIEF_2027, status: 'definitief' as const }));
  }

  const verleden = Array.from({ length: 7 }, (_, i) => addDaysISO(vandaag, -(i + 1)));

  const [komend, eerder] = await Promise.all([
    Promise.all(datums.map(fetchFrankDag)),
    Promise.all(verleden.map(fetchFrankDag)),
  ]);

  const laatste = [...komend].reverse().find(d => d !== null) ?? eerder.find(d => d !== null) ?? null;
  const opslag = laatste ? laatste.allIn - laatste.markt * BTW : null;
  const weekGemiddelde = eerder.filter((d): d is FrankDag => d !== null);
  const schatting = weekGemiddelde.length > 0
    ? weekGemiddelde.reduce((t, d) => t + d.allIn, 0) / weekGemiddelde.length
    : null;

  const nodigPrognose = komend.some(d => d === null) && opslag !== null;
  const prognose = nodigPrognose ? await fetchPrognose() : null;

  const afronden = (n: number) => Math.round(n * 1000) / 1000;

  return datums.map((datum, i) => {
    const frank = komend[i];
    if (frank) return { datum, tarief: frank.allIn, status: 'definitief' };

    if (prognose && opslag !== null) {
      const uren = prognose.filter(u => localISO(new Date(u.start)) === datum);
      if (uren.length >= MIN_PROGNOSE_UREN) {
        const spot = uren.reduce((t, u) => t + u.value, 0) / uren.length;
        return { datum, tarief: afronden(spot * BTW + opslag), status: 'prognose' };
      }
    }
    if (schatting !== null) return { datum, tarief: afronden(schatting), status: 'schatting' };
    return { datum, tarief: null, status: 'onbekend' };
  });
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
