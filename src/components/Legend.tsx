import { useState } from 'preact/hooks';
import type { ColorBy, CoverageMode, Generation } from '../types';
import { FREQ_CLASSES, GENERATION_LABEL } from '../lib/bands';
import { generationColor, freqClassColor, carrierColor, ramp } from '../lib/colors';
import type { Facet } from '../lib/filters';

interface Props {
  colorBy: ColorBy;
  coverage: CoverageMode;
  darkMap: boolean;
  carriers: Facet[];
  slots: Map<string, number>;
  /** Coverage is drawn only for this many towers nearest you (0 = all). */
  coverageLimit?: number;
}

const GENS: Generation[] = ['4G', '5G', '3G', '2G'];

export function Legend(p: Props) {
  const [open, setOpen] = useState(() => window.innerWidth > 820);
  let items: { label: string; color: string }[];
  if (p.colorBy === 'tech') {
    items = GENS.map((g) => ({ label: GENERATION_LABEL[g], color: generationColor(g, p.darkMap) }));
  } else if (p.colorBy === 'carrier') {
    const top = p.carriers.filter((c) => p.slots.has(c.key));
    items = top.map((c) => ({ label: c.label, color: carrierColor(c.key, p.slots, p.darkMap) }));
    if (p.carriers.length > top.length) items.push({ label: 'Other carriers', color: ramp(p.darkMap).other });
  } else {
    items = FREQ_CLASSES.map((f) => ({ label: `${f.label} ${f.range}`, color: freqClassColor(f.id, p.darkMap) }));
    items.push({ label: 'Unknown band', color: ramp(p.darkMap).other });
  }
  const seq = ramp(p.darkMap).sequential;
  return (
    <div class={`legend ${open ? '' : 'closed'}`}>
      <button type="button" class="legend-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        Legend
      </button>
      {open && (
        <div class="legend-body">
          <ul>
            {items.map((i) => (
              <li>
                <i class="sw" style={{ background: i.color }} />
                {i.label}
              </li>
            ))}
          </ul>
          {p.coverage === 'sectors' && (
            <p class="legend-note">
              <svg width="26" height="10" aria-hidden="true">
                <line x1="1" y1="5" x2="25" y2="5" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 3" />
              </svg>
              estimated direction or position
            </p>
          )}
          {p.coverage === 'sectors' && !!p.coverageLimit && (
            <p class="legend-note">Coverage shown for the {p.coverageLimit.toLocaleString()} towers nearest you</p>
          )}
          {p.coverage === 'heatmap' && (
            <div class="heat-scale">
              <div class="heat-bar" style={{ background: `linear-gradient(to right, ${seq.join(',')})` }} />
              <div class="heat-labels">
                <span>Weak</span>
                <span>Modeled signal</span>
                <span>Strong</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
