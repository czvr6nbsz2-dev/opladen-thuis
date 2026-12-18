import { useState } from 'react';
import type { Settings as SettingsType, Session } from '../types';
import CsvImport from './CsvImport';
import { getSessions } from '../store';
import { exportSessionsJson } from '../utils';
import { herberekenMetDagtarieven, saveBackup, getBackup, clearBackup } from '../prices';
import ConfirmDialog from './ConfirmDialog';

interface SettingsProps {
  settings: SettingsType;
  onSave: (settings: SettingsType) => void;
  onImportCsv: (sessions: Session[]) => void;
  sessionCount: number;
  onClearData: () => void;
  onReplaceSessions: (sessions: Session[]) => void;
}

export default function Settings({
  settings,
  onSave,
  onImportCsv,
  sessionCount,
  onClearData,
  onReplaceSessions,
}: SettingsProps) {
  const [tarief, setTarief] = useState(settings.tarief.toString().replace('.', ','));
  const [kWh, setKWh] = useState(settings.standaardKWhVolledig.toString().replace('.', ','));
  const [saved, setSaved] = useState(false);
  const [confirmHerbereken, setConfirmHerbereken] = useState(false);
  const [voortgang, setVoortgang] = useState<string | null>(null);
  const [melding, setMelding] = useState<string | null>(null);
  const [backup, setBackup] = useState(getBackup);

  async function handleHerbereken() {
    setConfirmHerbereken(false);
    setMelding(null);
    const huidig = getSessions();
    setVoortgang('Dagtarieven ophalen…');
    const res = await herberekenMetDagtarieven(huidig, (klaar, totaal) =>
      setVoortgang(`Dagtarieven ophalen… ${klaar} van ${totaal} dagen`),
    );
    setVoortgang(null);
    if (res.herrekend === 0) {
      setMelding('Geen dagtarieven gevonden. Er is niets veranderd.');
      return;
    }
    saveBackup(huidig);
    setBackup(getBackup());
    onReplaceSessions(res.sessions);
    const oud = huidig.reduce((t, s) => t + s.bedrag, 0);
    const nieuw = res.sessions.reduce((t, s) => t + s.bedrag, 0);
    const fmt = (n: number) => n.toFixed(2).replace('.', ',');
    let tekst = `${res.herrekend} sessies herrekend. Totaal van € ${fmt(oud)} naar € ${fmt(nieuw)}.`;
    if (res.nietGevonden.length > 0) {
      tekst += ` Geen dagtarief voor ${res.nietGevonden.length} dag(en); die houden hun oude tarief.`;
    }
    setMelding(tekst);
  }

  function handleHerstel() {
    if (!backup) return;
    onReplaceSessions(backup.sessions);
    clearBackup();
    setBackup(null);
    setMelding('Vorige tarieven en bedragen teruggezet.');
  }

  function toggleDagtarief() {
    onSave({ ...settings, dagtariefFrank: !settings.dagtariefFrank });
  }

  function handleSave() {
    const t = parseFloat(tarief.replace(',', '.'));
    const k = parseFloat(kWh.replace(',', '.'));
    if (isNaN(t) || isNaN(k) || t <= 0 || k <= 0) return;
    onSave({ ...settings, tarief: t, standaardKWhVolledig: k });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-semibold text-gray-900 px-1">Instellingen</h2>

      <div className="bg-white rounded-xl p-5 shadow-sm space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Tarief per kWh
          </label>
          <div className="relative">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400">&euro;</span>
            <input
              type="text"
              inputMode="decimal"
              value={tarief}
              onChange={e => setTarief(e.target.value)}
              className="w-full py-3 pl-9 pr-4 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:border-cyan-400"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Standaard kWh bij 100% lading
          </label>
          <div className="relative">
            <input
              type="text"
              inputMode="decimal"
              value={kWh}
              onChange={e => setKWh(e.target.value)}
              className="w-full py-3 px-4 pr-14 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:border-cyan-400"
            />
            <span className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400">kWh</span>
          </div>
        </div>

        <button
          onClick={handleSave}
          className="w-full py-3 px-4 bg-cyan-500 text-white font-medium rounded-xl active:bg-cyan-600"
        >
          {saved ? 'Opgeslagen!' : 'Opslaan'}
        </button>
      </div>

      <div className="bg-white rounded-xl p-5 shadow-sm space-y-4">
        <h3 className="text-sm font-medium text-gray-700">Dagtarief Frank Energie</h3>
        <label className="flex items-center justify-between gap-4">
          <span className="text-sm text-gray-600">
            Nieuwe sessies krijgen het gemiddelde all-in-tarief van die dag (incl. btw en energiebelasting).
            Lukt ophalen niet, dan geldt het vaste tarief hierboven.
          </span>
          <input
            type="checkbox"
            checked={settings.dagtariefFrank}
            onChange={toggleDagtarief}
            className="h-6 w-6 shrink-0 accent-cyan-500"
          />
        </label>
        {sessionCount > 0 && (
          <button
            onClick={() => setConfirmHerbereken(true)}
            disabled={voortgang !== null}
            className="w-full py-3 px-4 border border-cyan-400 text-cyan-600 font-medium rounded-xl active:bg-cyan-50 disabled:opacity-40"
          >
            {voortgang ?? 'Alle sessies herrekenen met dagtarief'}
          </button>
        )}
        {melding && <p className="text-sm text-gray-600">{melding}</p>}
        {backup && voortgang === null && (
          <button
            onClick={handleHerstel}
            className="w-full py-2 text-sm text-gray-500 underline"
          >
            Vorige bedragen terugzetten (van {new Date(backup.gemaakt).toLocaleString('nl-NL', { dateStyle: 'short', timeStyle: 'short' })})
          </button>
        )}
      </div>

      {confirmHerbereken && (
        <ConfirmDialog
          title="Sessies herrekenen"
          message="Alle sessies krijgen het dagtarief van Frank Energie van hun eigen datum. kWh blijft gelijk, bedragen veranderen. De huidige bedragen worden eerst bewaard, zodat je ze kunt terugzetten."
          confirmLabel="Herrekenen"
          cancelLabel="Annuleren"
          onConfirm={handleHerbereken}
          onCancel={() => setConfirmHerbereken(false)}
        />
      )}

      <div className="bg-white rounded-xl p-5 shadow-sm space-y-4">
        <h3 className="text-sm font-medium text-gray-700">Data importeren</h3>
        <CsvImport onImport={onImportCsv} />
        <p className="text-xs text-gray-400">
          CSV-formaat: Datum;Procent;KW;Bedrag (met ; als scheidingsteken)
        </p>
      </div>

      <div className="bg-white rounded-xl p-5 shadow-sm space-y-3">
        <h3 className="text-sm font-medium text-gray-700">Gegevens</h3>
        <p className="text-sm text-gray-500">
          {sessionCount} oplaadsessie{sessionCount !== 1 ? 's' : ''} opgeslagen
        </p>
        {sessionCount > 0 && (
          <button
            onClick={() => exportSessionsJson(getSessions())}
            className="w-full py-3 px-4 border border-cyan-400 text-cyan-600 font-medium rounded-xl active:bg-cyan-50"
          >
            Exporteer als JSON
          </button>
        )}
        {sessionCount > 0 && (
          <button
            onClick={onClearData}
            className="w-full py-3 px-4 border border-red-300 text-red-600 font-medium rounded-xl active:bg-red-50"
          >
            Alle data wissen
          </button>
        )}
      </div>
    </div>
  );
}
