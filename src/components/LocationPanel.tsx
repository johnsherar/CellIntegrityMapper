import { useRef, useState } from 'preact/hooks';
import type { Observer } from '../types';
import { formatLatLon, parseCoordinates } from '../lib/geo';
import { searchPlaces, type Place } from '../providers/geocode';
import { offlinePlaces, quickPlaces } from '../providers/places';
import { Icon } from './ui';

interface Props {
  observer: Observer;
  locating: boolean;
  pickMode: boolean;
  onLocate(): void;
  onSetObserver(o: Observer): void;
  onTogglePick(): void;
}

const KIND_LABEL: Record<Observer['kind'], string> = {
  gps: 'GPS',
  search: 'Search',
  manual: 'Picked on map',
  default: 'Default',
};

export function LocationPanel(props: Props) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Place[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  async function submit(e: Event) {
    e.preventDefault();
    const text = q.trim();
    if (!text) return;
    setErr(null);
    setNote(null);
    const coords = parseCoordinates(text);
    if (coords) {
      setResults(null);
      props.onSetObserver({ ...coords, kind: 'search', label: formatLatLon(coords) });
      return;
    }
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setBusy(true);
    const none = (): Place[] => [];
    try {
      // ZIP codes and "City, ST" come from the app's own list: no request, and no signal needed.
      const local = await quickPlaces(text).catch(none);
      if (ac.signal.aborted) return;
      if (local.length) return show(local);
      let places: Place[];
      try {
        places = await searchPlaces(text, ac.signal);
      } catch (e2) {
        if ((e2 as Error).name === 'AbortError') throw e2;
        const guesses = await offlinePlaces(text).catch(none);
        if (ac.signal.aborted) return;
        if (!guesses.length) {
          const why = (e2 as Error).message.startsWith('Address search failed') ? (e2 as Error).message : 'Could not reach the address search.';
          setResults(null);
          setErr(`${why} Nothing in the app's own list of US places matches either: without signal, search for a ZIP code or "City, ST", or enter coordinates like 40.7128, -74.0060.`);
          return;
        }
        setNote("The address search could not be reached, so these come from the app's own list of US places.");
        return show(guesses);
      }
      if (!places.length) places = await offlinePlaces(text).catch(none);
      if (!ac.signal.aborted) show(places);
    } catch (e2) {
      if ((e2 as Error).name !== 'AbortError') setErr((e2 as Error).message);
    } finally {
      if (abort.current === ac) setBusy(false);
    }
  }

  function show(places: Place[]) {
    if (places.length === 1) {
      choose(places[0]);
    } else {
      setResults(places);
      if (!places.length) setErr('No matches. Try a fuller address, "City, ST", a ZIP code, or coordinates like 40.7128, -74.0060.');
    }
  }

  function choose(p: Place) {
    setResults(null);
    setQ(p.label.split(',').slice(0, 2).join(','));
    props.onSetObserver({ lat: p.lat, lon: p.lon, kind: 'search', label: p.label });
  }

  const o = props.observer;
  return (
    <div class="location">
      <form class="search" onSubmit={submit} role="search">
        <input
          type="search"
          value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          placeholder="Address, place or lat, lon"
          aria-label="Search address or coordinates"
          enterKeyHint="search"
          autoComplete="street-address"
        />
        <button type="submit" class="btn icon-btn" aria-label="Search" disabled={busy}>
          {busy ? <span class="spinner" /> : <Icon name="search" />}
        </button>
      </form>
      {results && results.length > 0 && (
        <ul class="results" role="listbox" aria-label="Search results">
          {results.map((r) => (
            <li>
              <button type="button" onClick={() => choose(r)}>
                <Icon name="pin" size={16} />
                <span>{r.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {note && results && results.length > 0 && <p class="muted small">{note}</p>}
      {err && <p class="error small">{err}</p>}
      <div class="row gap">
        <button type="button" class="btn primary grow" onClick={props.onLocate} disabled={props.locating}>
          {props.locating ? <span class="spinner" /> : <Icon name="locate" size={18} />}
          <span>Use my location</span>
        </button>
        <button
          type="button"
          class={`btn ${props.pickMode ? 'active' : ''}`}
          onClick={props.onTogglePick}
          aria-pressed={props.pickMode}
          title="Click the map to set your location"
        >
          <Icon name="pin" size={18} />
          <span>{props.pickMode ? 'Click map…' : 'Pick on map'}</span>
        </button>
      </div>
      <div class="observer">
        <div class="observer-label" title={o.label}>
          {o.label ?? 'Your location'}
        </div>
        <div class="muted small">
          {formatLatLon(o)} · {KIND_LABEL[o.kind]}
          {o.accuracyM ? ` · ±${Math.round(o.accuracyM)} m` : ''}
        </div>
      </div>
    </div>
  );
}
