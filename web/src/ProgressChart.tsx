import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Report } from '../../shared/api.ts';
import { firstName, plural, shortDate } from './ui.tsx';
import { Key } from './Reports.tsx';

export interface Series { name: string; slot: 'a' | 'b'; days: Report['days'] }

const HEIGHT = 220;
const PAD = { top: 12, right: 14, bottom: 26, left: 34 };

/** A round step that gives about four gridlines. */
const niceStep = (max: number) => [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => max / s <= 5) ?? 1000;

/** Running count of completed days, with one line per person and a dashed line for a perfect record. */
export function ProgressChart({ series, today }: { series: Series[]; today: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(Math.max(260, e!.contentRect.width)));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const { dates, lines } = useMemo(() => {
    const dates = [...new Set(series.flatMap((s) => s.days.map((d) => d.date)))].sort();
    const lines = series.map((s) => {
      const byDate = new Map(s.days.map((d) => [d.date, d.status]));
      let count = 0;
      return dates.map((date) => {
        const status = byDate.get(date);
        if (status === 'done') count++;
        // Today is not over, so an unfinished today is left off rather than drawn as a flat stretch.
        return status === 'future' || (date === today && status !== 'done') || (!status && !s.days.some((d) => d.date < date)) ? null : count;
      });
    });
    return { dates, lines };
  }, [series, today]);

  const max = Math.max(1, dates.length);
  const step = niceStep(max);
  const x = (i: number) => PAD.left + (dates.length > 1 ? (i / (dates.length - 1)) * (width - PAD.left - PAD.right) : 0);
  const y = (v: number) => HEIGHT - PAD.bottom - (v / max) * (HEIGHT - PAD.top - PAD.bottom);
  const path = (line: (number | null)[]) => line.map((v, i) => (v === null ? '' : `${i === 0 || line[i - 1] === null ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`)).join('');
  const every = Math.max(1, Math.ceil(dates.length / Math.max(2, Math.floor((width - 60) / 70))));
  const last = lines.map((l) => l.findLastIndex((v) => v !== null));
  const move = (clientX: number) => {
    const left = box.current!.getBoundingClientRect().left;
    const i = Math.round(((clientX - left - PAD.left) / (width - PAD.left - PAD.right)) * (dates.length - 1));
    setActive(Math.max(0, Math.min(dates.length - 1, i)));
  };
  const latest = Math.max(0, ...last);

  return (
    <div>
      <p className="keys">
        {series.length > 1 && series.map((s) => <Key key={s.slot} slot={s.slot} name={firstName(s.name)} />)}
        <span className="key"><i className="dash" />Every day done</span>
      </p>
      <div
        ref={box} className="chart" tabIndex={0} role="img"
        aria-label={`${series.map((s, i) => `${s.name} has completed ${plural(lines[i]![last[i]!] ?? 0, 'day')}`).join('. ')}. Use the arrow keys to read each day.`}
        onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((v) => v ?? latest)} onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (!by) return;
          e.preventDefault();
          setActive((v) => Math.max(0, Math.min(dates.length - 1, (v ?? latest) + by)));
        }}
      >
        <svg width={width} height={HEIGHT} aria-hidden="true">
          {Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step).map((v) => (
            <g key={v}><line className={v ? 'grid' : 'axis'} x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} /><text x={PAD.left - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>
          ))}
          {dates.map((d, i) => i % every === 0 && <text key={d} x={x(i)} y={HEIGHT - 6} textAnchor={i === 0 ? 'start' : 'middle'}>{shortDate(d)}</text>)}
          <path className="reference" d={path(dates.map((_, i) => i + 1))} />
          {active !== null && <line className="crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />}
          {lines.map((line, s) => <path key={s} className="line" data-slot={series[s]!.slot} d={path(line)} />)}
          {lines.map((line, s) => {
            const i = active !== null && line[active] !== null ? active : last[s]!;
            return i >= 0 && line[i] !== null && <circle key={s} className="dot" data-slot={series[s]!.slot} cx={x(i)} cy={y(line[i]!)} r="5" />;
          })}
        </svg>
        {active !== null && (
          <div className="tooltip" style={x(active) > width / 2 ? { right: width - x(active) + 12 } : { left: x(active) + 12 }}>
            <p className="muted small">{shortDate(dates[active]!)}</p>
            {series.map((s, i) => <p key={s.slot}><strong>{lines[i]![active] ?? '–'}</strong> <Key slot={s.slot} name={firstName(s.name)} /></p>)}
          </div>
        )}
      </div>
      <details className="how">
        <summary>Show as a table</summary>
        <div className="table-scroll">
          <table className="data"><thead><tr><th>Day</th>{series.map((s) => <th key={s.slot} className="num">{s.name}</th>)}</tr></thead>
            <tbody>{dates.map((d, i) => <tr key={d}><td>{shortDate(d)}</td>{lines.map((l, s) => <td key={s} className="num">{l[i] ?? '–'}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
