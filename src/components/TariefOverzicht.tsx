import { useCallback, useEffect, useRef, useState } from 'react';
import { getTariefOverzicht, type DagTarief, type TariefStatus } from '../prices';
import { todayISO } from '../utils';

const VERVERS_INTERVAL_MS = 15 * 60 * 1000;

const STATUS_LABEL: Record<TariefStatus, string> = {
  definitief: 'definitief',
  prognose: 'prognose',
  schatting: 'schatting',
  onbekend: 'onbekend',
};

function dagNaam(datum: string, index: number): string {
  if (index === 0) return 'Vandaag';
  if (index === 1) return 'Morgen';
  return new Date(`${datum}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric' });
}

export default function TariefOverzicht() {
  const [dagen, setDagen] = useState<DagTarief[] | null>(null);
  const bezig = useRef(false);
  const dagenRef = useRef<DagTarief[] | null>(null);

  const laad = useCallback(async () => {
    if (bezig.current) return;
    bezig.current = true;
    try {
      const res = await getTariefOverzicht(4);
      dagenRef.current = res;
      setDagen(res);
    } finally {
      bezig.current = false;
    }
  }, []);

  useEffect(() => {
    // Bij openen van de app.
    laad();

    // Bij terugkeren naar de app (iOS houdt de PWA vaak in het geheugen).
    function onVisible() {
      if (document.visibilityState === 'visible') laad();
    }
    document.addEventListener('visibilitychange', onVisible);

    // Blijft de app open staan: elk kwartier opnieuw zolang niet alles definitief is
    // (de prijzen voor morgen komen rond 13:00) of als er een nieuwe dag is begonnen.
    const timer = setInterval(() => {
      const huidig = dagenRef.current;
      const nieuweDag = huidig !== null && huidig[0]?.datum !== todayISO();
      const nietDefinitief = huidig?.some(d => d.status !== 'definitief') ?? true;
      if (document.visibilityState === 'visible' && (nieuweDag || nietDefinitief)) laad();
    }, VERVERS_INTERVAL_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [laad]);

  return (
    <div className="bg-white rounded-2xl shadow-sm p-4">
      <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wide mb-3">
        Tarief per kWh
      </h3>
      {dagen === null ? (
        <p className="text-sm text-gray-400">Tarieven ophalen…</p>
      ) : (
        <div className="grid grid-cols-4 gap-2 text-center">
          {dagen.map((d, i) => (
            <div key={d.datum} className="space-y-0.5">
              <div className="text-xs text-gray-500">{dagNaam(d.datum, i)}</div>
              <div
                className={`text-base font-semibold ${
                  d.status === 'definitief' ? 'text-gray-900' : 'text-gray-400'
                }`}
              >
                {d.tarief === null ? '–' : `€ ${d.tarief.toFixed(3).replace('.', ',').replace(/(\d{2})0$/, '$1')}`}
              </div>
              <div
                className={`text-[10px] uppercase tracking-wide ${
                  d.status === 'definitief' ? 'text-cyan-600' : 'text-gray-400'
                }`}
              >
                {STATUS_LABEL[d.status]}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
