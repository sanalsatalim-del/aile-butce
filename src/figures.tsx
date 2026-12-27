import { useState } from 'react';
import { formatTRY } from './lib/money';
import { Money } from './ui';
import { getLang, locale } from './i18n';

// Figures for the overview pages. The exact amounts are always written as text next to the drawing: the drawing shows
// the shape, the line above it (or the row beside it) the number. A native range input laid over a drawing picks the
// month, so touch, mouse and keyboard all work without any handling here.

/** 73.64 → "%73,6" (Indonesian: "73,6%") */
export function percent(n: number) {
  const digits = n.toLocaleString(locale(), { maximumFractionDigits: 1 });
  return getLang() === 'id' ? `${digits}%` : `%${digits}`;
}

/** Rounded amount for the scale of a drawing: 1.250.000 kuruş → "12,5 B" */
const rough = (minor: number) => (minor / 100).toLocaleString(locale(), { notation: 'compact', maximumFractionDigits: 1 }).replace('-', '−');

/** Round values (1, 2 or 5 times a power of ten apart) that enclose zero and every value, at most six of them. */
export function scaleOf(values: number[]): number[] {
  const top = Math.max(0, ...values), bottom = Math.min(0, ...values);
  let step = 100;
  for (let k = 0; Math.ceil(top / step) - Math.floor(bottom / step) > 5; k++) step *= k % 3 === 1 ? 2.5 : 2;
  const marks: number[] = [];
  for (let m = Math.floor(bottom / step); m <= Math.max(Math.ceil(top / step), Math.floor(bottom / step) + 1); m++) marks.push(m * step);
  return marks;
}

export interface Line { name: string; color: string; values: number[]; dashed?: boolean }
export interface Moment { short: string; full: string }

const W = 340, LEFT = 46, RIGHT = 14, TOP = 10;

/** What the picked month holds, in exact amounts. */
function Readout({ at, lines }: { at: Moment; lines: Line[] }) {
  const k = lines.length;
  return (
    <p className="readout">
      <b>{at.full}</b>
      {lines.map((l) => <span key={l.name}>{(k > 1 || l.dashed) && <i style={{ background: l.color }} />}{k > 1 && `${l.name} `}<Money minor={l.values[0]} /></span>)}
    </p>
  );
}

const pickAt = (lines: Line[], k: number) => lines.map((l) => ({ ...l, values: [l.values[k]] }));
const spoken = (at: Moment, lines: Line[], k: number) => `${at.full}: ${lines.map((l) => `${l.name} ${formatTRY(l.values[k])}`).join(', ')}`;

/** Straight lines between amounts, one dot per moment. Starts on the last moment. */
export function LineFigure({ title, moments, lines, height = 190 }: { title: string; moments: Moment[]; lines: Line[]; height?: number }) {
  const [picked, setPicked] = useState<number | null>(null);
  const last = moments.length - 1;
  const k = Math.min(picked ?? last, last);
  const marks = scaleOf(lines.flatMap((l) => l.values));
  const low = marks[0], high = marks[marks.length - 1];
  const floor = height - 24;
  const px = (n: number) => (last === 0 ? (LEFT + W - RIGHT) / 2 : LEFT + ((W - LEFT - RIGHT) * n) / last);
  const py = (v: number) => floor - ((floor - TOP) * (v - low)) / (high - low);
  const skip = Math.ceil(moments.length / 6);
  return (
    <div className="figure">
      <Readout at={moments[k]} lines={pickAt(lines, k)} />
      <div className="figure-plot">
        <svg viewBox={`0 0 ${W} ${height}`} aria-hidden="true">
          {marks.map((m) => (
            <g key={m}>
              <path className={m === 0 ? 'base' : 'rule'} d={`M${LEFT} ${py(m)}H${W - RIGHT}`} />
              <text x={LEFT - 8} y={py(m) + 3} textAnchor="end">{rough(m)}</text>
            </g>
          ))}
          <path className="picked" d={`M${px(k)} ${TOP}V${floor}`} />
          {moments.map((m, n) => (last - n) % skip === 0 && <text key={n} x={px(n)} y={height - 6} textAnchor="middle" className={n === k ? 'now' : undefined}>{m.short}</text>)}
          {lines.map((l) => (
            <g key={l.name} style={{ color: l.color }}>
              <polyline points={l.values.map((v, n) => `${px(n)},${py(v)}`).join(' ')} strokeDasharray={l.dashed ? '5 4' : undefined} />
              {l.values.map((v, n) => <circle key={n} cx={px(n)} cy={py(v)} r={n === k ? 5 : 2.5} />)}
            </g>
          ))}
        </svg>
        {last > 0 && (
          <input type="range" min={0} max={last} value={k} onChange={(e) => setPicked(Number(e.target.value))} aria-label={title} aria-valuetext={spoken(moments[k], lines, k)}
            style={{ left: `calc(${(LEFT / W) * 100}% - 12px)`, width: `calc(${((W - LEFT - RIGHT) / W) * 100}% + 24px)` }} />
        )}
      </div>
    </div>
  );
}

/** Upright bars side by side for each moment (amounts are never negative here). `start`: the moment shown first. */
export function BarFigure({ title, moments, lines, start = moments.length - 1 }: { title: string; moments: Moment[]; lines: Line[]; start?: number }) {
  const [k, setK] = useState(start);
  const most = Math.max(1, ...lines.flatMap((l) => l.values));
  return (
    <div className="figure">
      <Readout at={moments[k]} lines={pickAt(lines, k)} />
      <div className="figure-bars" role="group" aria-label={title}>
        {moments.map((m, n) => (
          <button key={m.full} type="button" aria-pressed={n === k} aria-label={spoken(m, lines, n)} onClick={() => setK(n)}>
            <span>{lines.map((l) => <i key={l.name} style={{ background: l.color, height: `${(l.values[n] / most) * 100}%` }} />)}</span>
            {m.short}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Each part of a sum as a row: name, amount, share and a bar as long as the share. */
export function Shares({ parts, label, negative }: { parts: { name: string; minor: number }[]; label: string; negative?: boolean }) {
  const all = parts.reduce((sum, p) => sum + p.minor, 0) || 1;
  return (
    <ul className="shares" aria-label={label}>
      {parts.map((p) => (
        <li key={p.name}>
          <span>{p.name}</span>
          <Money minor={negative ? -p.minor : p.minor} />
          <small>{percent(Math.round((p.minor / all) * 100))}</small>
          <i aria-hidden="true"><b style={{ width: `${(p.minor / all) * 100}%` }} /></i>
        </li>
      ))}
    </ul>
  );
}

/** A share of a whole (0–1) as a level bar with its value and a line of explanation. */
export function Level({ name, share, value, note }: { name: string; share: number; value: string; note: string }) {
  return (
    <div className="level">
      <span>{name}</span><strong>{value}</strong>
      <div className="meter" aria-hidden="true"><span style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%` }} /></div>
      <small>{note}</small>
    </div>
  );
}
