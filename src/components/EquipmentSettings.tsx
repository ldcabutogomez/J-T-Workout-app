import { useSettingsSection } from './SettingsSections';
import { useState } from 'react';
import { Check, Dumbbell, Plus, X } from 'lucide-react';
import type { UserProfile } from '../types';
import {
  cleanEquipment, emptyEquipment, gymFor, standardPlates, validGym, type EquipmentPreferences, type GymProfile,
} from '../engine/equipment';

export type SaveEquipment = (equipment: EquipmentPreferences) => Promise<boolean>;

function draftGym(profile: UserProfile): GymProfile {
  const { unit } = profile;
  return {
    id: crypto.randomUUID(), name: '', unit, dumbbellStep: unit === 'lb' ? 5 : 2.5,
    bars: [{ name: 'Standard', weight: profile.barbellWeight || (unit === 'lb' ? 45 : 20) }],
    plates: standardPlates(unit).map(({ plate }, index) => ({ plate, pairs: index === 0 ? 4 : 1 })),
    machines: [],
  };
}

export function EquipmentSettings({ profile, onSave }: { profile: UserProfile; onSave: SaveEquipment }) {
  const { open, toggle, hidden } = useSettingsSection('gym-profiles', false);
  const preferences = profile.equipment ?? emptyEquipment();
  const active = gymFor(preferences, profile.unit);
  const [editing, setEditing] = useState<GymProfile>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const gyms = preferences.gyms.filter(gym => gym.unit === profile.unit);
  async function save(value: EquipmentPreferences) {
    const clean = cleanEquipment(value);
    if (!clean || busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (await onSave(clean)) {
        setEditing(undefined);
        setMessage('Gym preferences saved.');
      } else setMessage('Could not save these changes. Try again.');
    } catch { setMessage('Could not save these changes. Try again.'); }
    finally { setBusy(false); }
  }
  function useGym(id?: string) {
    return save({ ...preferences, active: { ...preferences.active, [profile.unit]: id } });
  }
  function remove(gym: GymProfile) {
    if (!window.confirm('Remove ' + gym.name + ' and its setup notes? Your workout history will stay on this device.')) return;
    return save({ ...preferences, gyms: preferences.gyms.filter(row => row.id !== gym.id) });
  }
  function saveGym(gym: GymProfile) {
    const list = preferences.gyms.filter(row => row.id !== gym.id);
    void save({ ...preferences, gyms: [...list, gym], active: { ...preferences.active, [profile.unit]: gym.id } });
  }
  return (
    <details id="gym-profiles" data-setting hidden={hidden} className="card gym-settings" open={open}>
      <summary onClick={event => { event.preventDefault(); toggle(); }}><Dumbbell size={20} aria-hidden /><span>Gym profiles<small>{active?.name ?? 'Standard equipment'} · {profile.unit}</small></span></summary>
      <p>Customize plate changes and weight buttons. Your training maxes, targets and saved sets stay the same. Each gym uses the unit you chose when creating it.</p>
      {editing ? <GymEditor key={editing.id} gym={editing} others={gyms} busy={busy} onSave={saveGym} onCancel={() => setEditing(undefined)} /> : <>
        <div className="gym-row">
          <span>Standard equipment</span>
          {active ? <button type="button" disabled={busy} onClick={() => void useGym()}>Use standard</button> : <Check size={18} aria-label="Selected" />}
        </div>
        {gyms.map(gym => (
          <div className="gym-row" key={gym.id}>
            <span>{gym.name}</span>
            {gym.id === active?.id ? <Check size={18} aria-label="Selected" /> :
              <button type="button" disabled={busy} onClick={() => void useGym(gym.id)}>Use gym</button>}
            <button type="button" disabled={busy} onClick={() => { setMessage(''); setEditing(gym); }}>Edit</button>
            <button type="button" disabled={busy} aria-label={'Remove ' + gym.name} onClick={() => void remove(gym)}><X size={17} /></button>
          </div>
        ))}
        {gyms.length < preferences.gyms.length && <p>Switch weight units to see your other gyms.</p>}
        {preferences.gyms.length < 12 && <button type="button" className="btn-secondary w-full" disabled={busy}
          onClick={() => { setMessage(''); setEditing(draftGym(profile)); }}><Plus size={16} aria-hidden /> Add gym</button>}
      </>}
      {message && <p role="status">{message}</p>}
    </details>
  );
}

function GymEditor({ gym, others, busy, onSave, onCancel }: {
  gym: GymProfile; others: GymProfile[]; busy: boolean; onSave: (gym: GymProfile) => void; onCancel: () => void;
}) {
  const [name, setName] = useState(gym.name);
  const [step, setStep] = useState(String(gym.dumbbellStep));
  const [plates, setPlates] = useState(gym.plates.map(p => ({ plate: String(p.plate), pairs: String(p.pairs) })));
  const [bars, setBars] = useState(gym.bars.map(b => ({ name: b.name, weight: String(b.weight) })));
  const [machines, setMachines] = useState(gym.machines.map(m => ({ name: m.name, weights: m.weights.join(', ') })));
  const [error, setError] = useState('');
  function submit() {
    const next = {
      ...gym, name: name.trim(), dumbbellStep: Number(step),
      plates: plates.map(p => ({ plate: Number(p.plate), pairs: Number(p.pairs) })),
      bars: bars.map(b => ({ name: b.name.trim(), weight: Number(b.weight) })),
      machines: machines.map(m => ({ name: m.name.trim(), weights: m.weights.split(',').map(w => w.trim() ? Number(w) : NaN) })),
    };
    if (!next.name || others.some(item => item.id !== gym.id && item.name.toLowerCase() === next.name.toLowerCase())) {
      return setError('Choose a unique gym name.');
    }
    if (!validGym(next)) return setError('Complete every row. Use distinct names, positive weights in 0.05 increments and 1–30 pairs per size. Machine lists can include zero.');
    setError('');
    onSave(next);
  }
  const u = gym.unit;
  return (
    <fieldset className="gym-editor" disabled={busy}>
      <label>Gym name<input value={name} onChange={e => setName(e.target.value)} maxLength={50} /></label>
      <label>Dumbbell increment ({u})<input type="number" min="0.05" step="0.05" value={step} onChange={e => setStep(e.target.value)} /></label>
      <h4>Plates · {u} and pairs available</h4>
      {plates.map((row, i) => (
        <div className="gym-input-row" key={i}>
          <input aria-label={'Plate weight ' + (i + 1)} type="number" min="0.05" step="0.05" value={row.plate}
            onChange={e => setPlates(plates.map((p, j) => j === i ? { ...p, plate: e.target.value } : p))} />
          <input aria-label={'Available pairs ' + (i + 1)} type="number" min="1" max="30" value={row.pairs}
            onChange={e => setPlates(plates.map((p, j) => j === i ? { ...p, pairs: e.target.value } : p))} />
          <button type="button" aria-label={'Remove plate ' + (i + 1)} onClick={() => setPlates(plates.filter((_, j) => i !== j))}><X size={17} /></button>
        </div>
      ))}
      {plates.length < 16 && <button type="button" onClick={() => setPlates([...plates, { plate: '', pairs: '1' }])}>+ Add plate size</button>}
      <h4>Bars · Name and weight ({u})</h4>
      <p>The first bar is the default. Choose a specialty bar by tapping the exercise name.</p>
      {bars.map((row, i) => (
        <div className="gym-input-row" key={i}>
          <input aria-label={'Bar name ' + (i + 1)} maxLength={50} value={row.name}
            onChange={e => setBars(bars.map((b, j) => j === i ? { ...b, name: e.target.value } : b))} />
          <input aria-label={'Bar weight ' + (i + 1)} type="number" min="0.05" step="0.05" value={row.weight}
            onChange={e => setBars(bars.map((b, j) => j === i ? { ...b, weight: e.target.value } : b))} />
          <button type="button" disabled={bars.length === 1} aria-label={'Remove bar ' + (i + 1)}
            onClick={() => setBars(bars.filter((_, j) => i !== j))}><X size={17} /></button>
        </div>
      ))}
      {bars.length < 12 && <button type="button" onClick={() => setBars([...bars, { name: '', weight: '' }])}>+ Add specialty bar</button>}
      <h4>Machines · Stack settings ({u})</h4>
      <p>Enter weights separated by commas. Link a machine by tapping the exercise name.</p>
      {machines.map((row, i) => (
        <div className="gym-input-row" key={i}>
          <input aria-label={'Machine name ' + (i + 1)} maxLength={50} placeholder="Cable" value={row.name}
            onChange={e => setMachines(machines.map((m, j) => j === i ? { ...m, name: e.target.value } : m))} />
          <input aria-label={'Machine weights ' + (i + 1)} placeholder="5, 10, 15" value={row.weights} maxLength={900}
            onChange={e => setMachines(machines.map((m, j) => j === i ? { ...m, weights: e.target.value } : m))} />
          <button type="button" aria-label={'Remove machine ' + (i + 1)} onClick={() => setMachines(machines.filter((_, j) => i !== j))}><X size={17} /></button>
        </div>
      ))}
      {machines.length < 40 && <button type="button" onClick={() => setMachines([...machines, { name: '', weights: '' }])}>+ Add machine</button>}
      {error && <p role="alert" className="text-bad">{error}</p>}
      <div className="flex gap-2">
        <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn-primary flex-1" onClick={submit}>Save and use gym</button>
      </div>
    </fieldset>
  );
}
