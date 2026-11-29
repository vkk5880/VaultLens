import { useState } from 'react';
import {
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  type BoundChartPoint,
  type BoundChartSeries,
  type BoundResponseBlock,
  type ResponseChartKind,
} from '../core/contracts/response-blocks';
import { prepareAnalyticsCsv, resultHeaders } from '../core/tools/analytics-export';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import './ui-controls.css';
import './analytics.css';

export type ChartKind = ResponseChartKind | 'table';
export type BoundChartBlock = Extract<BoundResponseBlock, { kind: 'chart' }>;

export interface SeriesVisualStyle {
  readonly color: string;
  readonly dash?: string | undefined;
  readonly marker: 'circle' | 'square' | 'diamond' | 'triangle' | 'cross';
}

export const CHART_SERIES_PALETTE: readonly SeriesVisualStyle[] = [
  { color: 'var(--color-primary)', marker: 'circle' },
  { color: 'var(--color-privacy)', dash: '8 4', marker: 'square' },
  { color: 'var(--color-cloud)', dash: '4 3', marker: 'diamond' },
  { color: 'var(--color-vault)', dash: '8 3 2 3', marker: 'triangle' },
  { color: 'var(--color-warning)', dash: '2 3', marker: 'cross' },
] as const;

export interface AnalyticsChartProps {
  result?: AnalyticsResult | undefined;
  block?: BoundChartBlock | undefined;
  series?: readonly BoundChartSeries[] | undefined;
  orderedDomain?: boolean | undefined;
  kind?: ChartKind | undefined;
  aggregate?: number | undefined;
  compact?: boolean | undefined;
}

function safePlot(value: string | null): number | null {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const numeric = Number(value);
  const digits = value.replace(/[-.]/g, '').replace(/^0+/, '');
  return Number.isFinite(numeric) &&
    digits.length <= 15 &&
    Math.abs(numeric) <= Number.MAX_SAFE_INTEGER
    ? numeric
    : null;
}

function boundLabel(value: string, max = 256): string {
  return value.length <= max ? value : value.slice(0, max - 1) + '…';
}

function markerPath(
  marker: SeriesVisualStyle['marker'],
  cx: number,
  cy: number,
  r: number,
): string {
  switch (marker) {
    case 'square':
      return `M ${cx - r} ${cy - r} L ${cx + r} ${cy - r} L ${cx + r} ${cy + r} L ${cx - r} ${cy + r} Z`;
    case 'diamond':
      return `M ${cx} ${cy - r - 1} L ${cx + r + 1} ${cy} L ${cx} ${cy + r + 1} L ${cx - r - 1} ${cy} Z`;
    case 'triangle':
      return `M ${cx} ${cy - r - 1} L ${cx + r + 1} ${cy + r} L ${cx - r - 1} ${cy + r} Z`;
    case 'cross':
      return `M ${cx - r} ${cy - r} L ${cx + r} ${cy + r} M ${cx - r} ${cy + r} L ${cx + r} ${cy - r}`;
    case 'circle':
      return `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 ${-r * 2} 0`;
  }
}

function polarToCartesian(cx: number, cy: number, radius: number, angleRad: number) {
  return {
    x: cx + radius * Math.cos(angleRad),
    y: cy + radius * Math.sin(angleRad),
  };
}

function describeDonutArc(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = endAngle - startAngle;
  if (sweep <= 0) {
    const p = polarToCartesian(cx, cy, outerR, startAngle);
    return `M ${p.x} ${p.y} Z`;
  }
  if (sweep >= Math.PI * 2 - 1e-6) {
    const mid = startAngle + Math.PI;
    const o1 = polarToCartesian(cx, cy, outerR, startAngle);
    const o2 = polarToCartesian(cx, cy, outerR, mid);
    const i1 = polarToCartesian(cx, cy, innerR, startAngle);
    const i2 = polarToCartesian(cx, cy, innerR, mid);
    return [
      `M ${o1.x} ${o1.y}`,
      `A ${outerR} ${outerR} 0 1 1 ${o2.x} ${o2.y}`,
      `A ${outerR} ${outerR} 0 1 1 ${o1.x} ${o1.y}`,
      `L ${i1.x} ${i1.y}`,
      `A ${innerR} ${innerR} 0 1 0 ${i2.x} ${i2.y}`,
      `A ${innerR} ${innerR} 0 1 0 ${i1.x} ${i1.y}`,
      'Z',
    ].join(' ');
  }
  const largeArc = sweep > Math.PI ? 1 : 0;
  const oStart = polarToCartesian(cx, cy, outerR, startAngle);
  const oEnd = polarToCartesian(cx, cy, outerR, endAngle);
  const iEnd = polarToCartesian(cx, cy, innerR, endAngle);
  const iStart = polarToCartesian(cx, cy, innerR, startAngle);
  return [
    `M ${oStart.x} ${oStart.y}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${oEnd.x} ${oEnd.y}`,
    `L ${iEnd.x} ${iEnd.y}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${iStart.x} ${iStart.y}`,
    'Z',
  ].join(' ');
}

function buildSeriesFromResult(
  result: AnalyticsResult,
  requestedKind: ChartKind,
  aggregate: number | undefined,
): { series: BoundChartSeries[]; nonAdditive: boolean } {
  const headers = resultHeaders(result);
  const queryAggs = result.query.aggregates;

  // Pivot 2-group-column queries into multi-series for grouped/stacked bar when <= 5 secondary categories
  if (
    (requestedKind === 'grouped-bar' || requestedKind === 'stacked-bar') &&
    result.query.groups.length === 2 &&
    queryAggs.length === 1
  ) {
    const agg = queryAggs[0]!;
    const isCount = agg.op === 'countRows' || agg.op === 'countNonNull';
    const col =
      'column' in agg ? result.manifest.columns.find(c => c.id === agg.column) : undefined;
    const scale = isCount ? 0 : (col?.scale ?? 0);
    const unit = isCount ? null : (col?.unit ?? null);
    const currency = isCount ? null : (col?.currency ?? null);
    const zeroVal = scale > 0 ? `0.${'0'.repeat(scale)}` : '0';

    const primaryKeys: string[] = [];
    const secondaryKeys: string[] = [];
    const cellMap = new Map<string, { value: string | null; denominator: string }>();

    for (const row of result.rows) {
      const pKey = row.groups[0] ?? '—';
      const sKey = row.groups[1] ?? '—';
      if (!primaryKeys.includes(pKey)) primaryKeys.push(pKey);
      if (!secondaryKeys.includes(sKey)) secondaryKeys.push(sKey);
      const cell = row.aggregates[0];
      cellMap.set(`${pKey}\u0000${sKey}`, {
        value: cell?.value ?? null,
        denominator: cell?.denominator ?? '0',
      });
    }

    if (secondaryKeys.length >= 1 && secondaryKeys.length <= MAX_CHART_SERIES) {
      const pivoted: BoundChartSeries[] = secondaryKeys.map(sKey => ({
        label: boundLabel(sKey, 128),
        scale,
        unit,
        currency,
        points: primaryKeys.slice(0, MAX_CHART_POINTS).map(pKey => {
          const found = cellMap.get(`${pKey}\u0000${sKey}`);
          return {
            label: boundLabel(pKey, 256),
            value: found ? found.value : zeroVal,
            denominator: found ? found.denominator : '0',
          };
        }),
      }));
      return {
        series: pivoted,
        nonAdditive: agg.op === 'avg' || agg.op === 'min' || agg.op === 'max',
      };
    }
  }

  const targetIndices =
    aggregate !== undefined &&
    requestedKind !== 'grouped-bar' &&
    requestedKind !== 'stacked-bar'
      ? [aggregate]
      : queryAggs.map((_, i) => i);

  let nonAdditive = false;
  const built: BoundChartSeries[] = [];

  for (const aggIdx of targetIndices.slice(0, MAX_CHART_SERIES)) {
    const agg = queryAggs[aggIdx];
    if (!agg) continue;
    if (agg.op === 'avg' || agg.op === 'min' || agg.op === 'max') {
      nonAdditive = true;
    }
    const isCount = agg.op === 'countRows' || agg.op === 'countNonNull';
    const col =
      'column' in agg ? result.manifest.columns.find(c => c.id === agg.column) : undefined;
    const primaryGroupCol = result.query.groups[0]
      ? result.manifest.columns.find(c => c.id === result.query.groups[0])
      : undefined;
    const numericXGroup =
      primaryGroupCol?.type === 'integer' || primaryGroupCol?.type === 'decimal';

    const points: BoundChartPoint[] = result.rows.map(row => {
      const groupLabel =
        row.groups.length === 0
          ? 'Total'
          : row.groups.map(g => g ?? '—').join(' · ');
      const cell = row.aggregates[aggIdx];
      const xRaw =
        numericXGroup && row.groups[0] !== null && row.groups[0] !== undefined
          ? row.groups[0]
          : undefined;
      return {
        label: boundLabel(groupLabel, 256),
        value: cell?.value ?? null,
        ...(cell?.denominator !== undefined ? { denominator: cell.denominator } : {}),
        ...(xRaw !== undefined ? { x: xRaw } : {}),
      };
    });

    built.push({
      label: boundLabel(headers[result.query.groups.length + aggIdx] ?? 'aggregate', 128),
      scale: isCount ? 0 : (col?.scale ?? 0),
      unit: isCount ? null : (col?.unit ?? null),
      currency: isCount ? null : (col?.currency ?? null),
      points,
    });
  }

  return { series: built, nonAdditive };
}

/** The table always preserves exact result strings; visuals never supply authoritative values. */
export function AnalyticsChart({
  result,
  block,
  series: explicitSeries,
  orderedDomain: explicitOrderedDomain,
  kind,
  aggregate,
  compact = false,
}: AnalyticsChartProps) {
  const [exportStatus, setExportStatus] = useState('');
  const requestedKind: ChartKind = kind ?? block?.chartKind ?? 'bar';

  const normalized = result
    ? buildSeriesFromResult(result, requestedKind, aggregate)
    : {
        series: [...(block?.series ?? explicitSeries ?? [])].slice(0, MAX_CHART_SERIES),
        nonAdditive: false,
      };

  const seriesList = normalized.series;
  const pointCount = seriesList[0]?.points.length ?? 0;

  const isTruncated = Boolean(result?.truncated || block?.meta?.truncated);
  const isPartial = Boolean(result?.manifest.partial || block?.meta?.partial);

  // Check safePlot across all series points
  const plottedSeries = seriesList.map(s =>
    s.points.map((pt, idx) => ({
      y: safePlot(pt.value),
      x: pt.x !== undefined && pt.x !== null ? safePlot(pt.x) : idx,
      hasExplicitX: pt.x !== undefined && pt.x !== null,
    })),
  );

  const samePointCounts = seriesList.every(s => s.points.length === pointCount);
  const basePlotValid =
    requestedKind !== 'table' &&
    seriesList.length >= 1 &&
    seriesList.length <= MAX_CHART_SERIES &&
    pointCount >= 1 &&
    pointCount <= MAX_CHART_POINTS &&
    samePointCounts &&
    plottedSeries.every(pts =>
      pts.every(p => p.y !== null && (!p.hasExplicitX || p.x !== null)),
    );

  // Domain ordering check for line and area charts
  const inferredResultOrdered = (() => {
    if (!result) return true;
    if (result.query.order.length > 0 || result.query.groups.length === 0) return true;
    const g0 = result.manifest.columns.find(c => c.id === result.query.groups[0]);
    return g0 !== undefined && ['date', 'timestamp', 'integer', 'decimal'].includes(g0.type);
  })();

  const isOrderedForArea =
    explicitOrderedDomain !== undefined
      ? explicitOrderedDomain
      : block !== undefined
        ? block.orderedDomain
        : inferredResultOrdered;

  const isOrderedForLine =
    explicitOrderedDomain !== undefined
      ? explicitOrderedDomain
      : block !== undefined
        ? block.orderedDomain
        : true;

  let effectiveKind: ChartKind = requestedKind;
  let fallbackNotice: string | null = null;

  if (basePlotValid) {
    if (requestedKind === 'donut') {
      const singleSeries = seriesList.length === 1;
      const pts = plottedSeries[0] ?? [];
      const values = pts.map(p => p.y ?? 0);
      const allNonNegative =
        values.every(v => v >= 0) &&
        (seriesList[0]?.points.every(pt => !(pt.value ?? '').startsWith('-')) ?? false);
      const total = values.reduce((acc, v) => acc + v, 0);
      const validDonut =
        singleSeries &&
        pointCount >= 2 &&
        pointCount <= 8 &&
        !isTruncated &&
        !isPartial &&
        !normalized.nonAdditive &&
        allNonNegative &&
        total > 0;

      if (!validDonut) {
        effectiveKind = singleSeries ? 'bar' : 'grouped-bar';
        fallbackNotice =
          'Proportion view unavailable because results are truncated or signed — showing bar chart.';
      }
    } else if (requestedKind === 'area' && !isOrderedForArea) {
      effectiveKind = seriesList.length > 1 ? 'grouped-bar' : 'bar';
      fallbackNotice =
        'Trend view unavailable for unordered categories — showing bar chart.';
    } else if (requestedKind === 'line' && !isOrderedForLine) {
      effectiveKind = seriesList.length > 1 ? 'grouped-bar' : 'bar';
      fallbackNotice =
        'Trend view unavailable for unordered categories — showing bar chart.';
    } else if (requestedKind === 'stacked-bar') {
      const first = seriesList[0];
      const sameUnit =
        first !== undefined &&
        seriesList.every(
          s => (s.currency ?? null) === (first.currency ?? null) && (s.unit ?? null) === (first.unit ?? null),
        );
      let conflictingSigns = false;
      for (let i = 0; i < pointCount; i++) {
        let hasPos = false;
        let hasNeg = false;
        for (const pts of plottedSeries) {
          const val = pts[i]?.y ?? 0;
          if (val > 0) hasPos = true;
          if (val < 0) hasNeg = true;
        }
        if (hasPos && hasNeg) {
          conflictingSigns = true;
          break;
        }
      }
      if (!sameUnit || conflictingSigns || normalized.nonAdditive) {
        effectiveKind = seriesList.length > 1 ? 'grouped-bar' : 'bar';
        fallbackNotice =
          'Stacked bar unavailable because units differ or signs conflict — showing grouped bar chart.';
      }
    } else if (requestedKind === 'bar' && seriesList.length > 1) {
      effectiveKind = 'grouped-bar';
    }
  }

  const seriesSummaryLabel = boundLabel(
    seriesList.map(s => s.label).join(', ') || 'aggregate',
  );

  // Compute y/x coordinate scales
  const allNumericValues: number[] = [];
  if (basePlotValid) {
    if (effectiveKind === 'stacked-bar') {
      for (let i = 0; i < pointCount; i++) {
        let posSum = 0;
        let negSum = 0;
        for (const pts of plottedSeries) {
          const v = pts[i]?.y ?? 0;
          if (v >= 0) posSum += v;
          else negSum += v;
        }
        allNumericValues.push(posSum, negSum);
      }
    } else {
      for (const pts of plottedSeries) {
        for (const p of pts) {
          allNumericValues.push(p.y ?? 0);
        }
      }
    }
  }

  const minVal = Math.min(0, ...allNumericValues);
  const maxVal = Math.max(0, ...allNumericValues);
  const valSpan = maxVal - minVal || 1;
  const step = 600 / Math.max(1, pointCount);
  const yCoord = (value: number) => 176 - ((value - minVal) / valSpan) * 148;
  const xBandCenter = (index: number) => 20 + step * (index + 0.5);

  // Scatter explicit numeric x-scale when points carry explicit x coordinates
  const useExplicitScatterX =
    effectiveKind === 'scatter' &&
    plottedSeries.some(pts => pts.some(p => p.hasExplicitX));
  const scatterXValues = useExplicitScatterX
    ? plottedSeries.flatMap(pts => pts.map(p => p.x ?? 0))
    : [];
  const minScatterX = useExplicitScatterX ? Math.min(...scatterXValues) : 0;
  const maxScatterX = useExplicitScatterX ? Math.max(...scatterXValues) : 1;
  const scatterXSpan = maxScatterX - minScatterX || 1;
  const scatterXCoord = (pointIndex: number, seriesIdx: number): number => {
    if (!useExplicitScatterX) return xBandCenter(pointIndex);
    const rawX = plottedSeries[seriesIdx]?.[pointIndex]?.x ?? 0;
    if (maxScatterX === minScatterX) return 320;
    return 48 + ((rawX - minScatterX) / scatterXSpan) * 544;
  };

  // Horizontal bar scale
  const hLeft = 136;
  const hWidth = 484;
  const hRowStep = 156 / Math.max(1, pointCount);
  const xHoriz = (value: number) => hLeft + ((value - minVal) / valSpan) * hWidth;
  const yHorizCenter = (index: number) => 24 + hRowStep * (index + 0.5);

  // Header metadata for standalone result mode
  const selectedAggIndex = aggregate ?? 0;
  const selectedAgg = result?.query.aggregates[selectedAggIndex];
  const selectedCol =
    result && selectedAgg && 'column' in selectedAgg
      ? result.manifest.columns.find(c => c.id === selectedAgg.column)
      : undefined;
  const unitMeta = result
    ? [
        selectedCol?.currency,
        selectedCol?.unit,
        selectedCol && selectedCol.type === 'decimal' ? 'scale ' + selectedCol.scale : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : [
        seriesList[0]?.currency,
        seriesList[0]?.unit,
        seriesList[0] && seriesList[0].scale > 0 ? 'scale ' + seriesList[0].scale : null,
      ]
        .filter(Boolean)
        .join(' · ');

  const headers = result
    ? resultHeaders(result)
    : ['Category', ...seriesList.map(s => s.label)];

  function isNumericResultColumn(colIndex: number): boolean {
    if (!result) return colIndex >= 1;
    if (colIndex >= result.query.groups.length) return true;
    const groupId = result.query.groups[colIndex];
    const groupCol = result.manifest.columns.find(c => c.id === groupId);
    return groupCol?.type === 'integer' || groupCol?.type === 'decimal';
  }

  function exportCsv() {
    if (!result) return;
    if (
      !window.confirm(
        'Export these exact analytics results to a local formula-neutral CSV file? Nothing leaves this device.',
      )
    ) {
      setExportStatus('CSV export cancelled — no file was created.');
      return;
    }
    try {
      const csv = prepareAnalyticsCsv(result, true);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'analytics-rev-' + result.manifest.source.revision + '.csv';
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setExportStatus('Formula-neutral CSV exported locally.');
      } finally {
        window.setTimeout(() => {
          if (typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url);
          }
        }, 0);
      }
    } catch {
      setExportStatus('CSV export unavailable or exceeds local export limits.');
    }
  }

  function renderCartesianMarks() {
    const zeroY = yCoord(0);

    if (effectiveKind === 'bar') {
      const values = (plottedSeries[0] ?? []).map(p => p.y ?? 0);
      return values.map((value, index) => (
        <rect
          key={index}
          x={xBandCenter(index) - step * 0.3}
          y={Math.min(zeroY, yCoord(value))}
          width={step * 0.6}
          height={Math.max(1, Math.abs(yCoord(value) - zeroY))}
          rx={3}
          fill="var(--color-primary)"
          stroke={value < 0 ? 'var(--color-danger)' : undefined}
          strokeDasharray={value < 0 ? '3 2' : undefined}
        />
      ));
    }

    if (effectiveKind === 'grouped-bar') {
      const sCount = Math.max(1, plottedSeries.length);
      const groupWidth = step * 0.72;
      const barWidth = Math.max(2, groupWidth / sCount - 2);
      const rects: React.ReactElement[] = [];
      for (let i = 0; i < pointCount; i++) {
        const bandStart = xBandCenter(i) - groupWidth / 2;
        for (let s = 0; s < sCount; s++) {
          const val = plottedSeries[s]?.[i]?.y ?? 0;
          const style = CHART_SERIES_PALETTE[s % CHART_SERIES_PALETTE.length]!;
          rects.push(
            <rect
              key={`${i}-${s}`}
              x={bandStart + s * (groupWidth / sCount) + 1}
              y={Math.min(zeroY, yCoord(val))}
              width={barWidth}
              height={Math.max(1, Math.abs(yCoord(val) - zeroY))}
              rx={2}
              fill={style.color}
            />,
          );
        }
      }
      return rects;
    }

    if (effectiveKind === 'stacked-bar') {
      const sCount = Math.max(1, plottedSeries.length);
      const barWidth = Math.max(4, step * 0.58);
      const rects: React.ReactElement[] = [];
      for (let i = 0; i < pointCount; i++) {
        let running = 0;
        for (let s = 0; s < sCount; s++) {
          const val = plottedSeries[s]?.[i]?.y ?? 0;
          const next = running + val;
          const yTop = Math.min(yCoord(running), yCoord(next));
          const yBottom = Math.max(yCoord(running), yCoord(next));
          const style = CHART_SERIES_PALETTE[s % CHART_SERIES_PALETTE.length]!;
          rects.push(
            <rect
              key={`${i}-${s}`}
              x={xBandCenter(i) - barWidth / 2}
              y={yTop}
              width={barWidth}
              height={Math.max(1, yBottom - yTop)}
              rx={1.5}
              fill={style.color}
            />,
          );
          running = next;
        }
      }
      return rects;
    }

    if (effectiveKind === 'area') {
      return plottedSeries.map((pts, s) => {
        const style = CHART_SERIES_PALETTE[s % CHART_SERIES_PALETTE.length]!;
        const coords = pts.map((p, idx) => ({
          x: xBandCenter(idx),
          y: yCoord(p.y ?? 0),
        }));
        if (coords.length === 0) return null;
        const firstX = coords[0]!.x;
        const lastX = coords[coords.length - 1]!.x;
        const lineSegments = coords
          .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x} ${c.y}`)
          .join(' ');
        const areaPath = `M ${firstX} ${zeroY} ${coords.map(c => `L ${c.x} ${c.y}`).join(' ')} L ${lastX} ${zeroY} Z`;
        return (
          <g key={s}>
            <path d={areaPath} fill={style.color} fillOpacity={0.18} stroke="none" />
            <path
              d={lineSegments}
              fill="none"
              stroke={style.color}
              strokeWidth={2.5}
              strokeDasharray={style.dash}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        );
      });
    }

    if (effectiveKind === 'line') {
      return plottedSeries.map((pts, s) => {
        const style = CHART_SERIES_PALETTE[s % CHART_SERIES_PALETTE.length]!;
        const pointsAttr = pts
          .map((p, idx) => `${xBandCenter(idx)},${yCoord(p.y ?? 0)}`)
          .join(' ');
        return (
          <g key={s}>
            <polyline
              points={pointsAttr}
              fill="none"
              stroke={style.color}
              strokeWidth={2.5}
              strokeDasharray={style.dash}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {pts.map((p, idx) => {
              const cx = xBandCenter(idx);
              const cy = yCoord(p.y ?? 0);
              if (s === 0) {
                return (
                  <circle
                    key={idx}
                    cx={cx}
                    cy={cy}
                    r="4"
                    fill={style.color}
                    stroke="var(--color-surface)"
                    strokeWidth={1.5}
                  />
                );
              }
              return (
                <path
                  key={idx}
                  d={markerPath(style.marker, cx, cy, 4)}
                  fill={style.marker === 'cross' ? 'none' : style.color}
                  stroke={style.marker === 'cross' ? style.color : 'var(--color-surface)'}
                  strokeWidth={style.marker === 'cross' ? 2 : 1.5}
                />
              );
            })}
          </g>
        );
      });
    }

    if (effectiveKind === 'scatter') {
      return plottedSeries.map((pts, s) => {
        const style = CHART_SERIES_PALETTE[s % CHART_SERIES_PALETTE.length]!;
        return (
          <g key={s}>
            {pts.map((p, idx) => {
              const cx = scatterXCoord(idx, s);
              const cy = yCoord(p.y ?? 0);
              if (s === 0) {
                return (
                  <circle
                    key={idx}
                    cx={cx}
                    cy={cy}
                    r="4"
                    fill={style.color}
                    stroke="var(--color-surface)"
                    strokeWidth={1.5}
                  />
                );
              }
              return (
                <path
                  key={idx}
                  d={markerPath(style.marker, cx, cy, 4)}
                  fill={style.marker === 'cross' ? 'none' : style.color}
                  stroke={style.marker === 'cross' ? style.color : 'var(--color-surface)'}
                  strokeWidth={style.marker === 'cross' ? 2 : 1.5}
                />
              );
            })}
          </g>
        );
      });
    }

    return null;
  }

  function renderSvgContent() {
    if (effectiveKind === 'horizontal-bar') {
      const zeroX = xHoriz(0);
      const pts = plottedSeries[0] ?? [];
      const rawPoints = seriesList[0]?.points ?? [];
      const barHeight = Math.max(6, Math.min(24, hRowStep * 0.62));
      return (
        <>
          <line
            x1={hLeft}
            x2="620"
            y1="24"
            y2="24"
            stroke="var(--color-border)"
            strokeDasharray="3 4"
          />
          <line
            x1={zeroX}
            x2={zeroX}
            y1="24"
            y2="184"
            stroke="var(--color-border-strong)"
            strokeWidth={1}
          />
          {pts.map((p, idx) => {
            const val = p.y ?? 0;
            const targetX = xHoriz(val);
            const cy = yHorizCenter(idx);
            const label = boundLabel(rawPoints[idx]?.label ?? `#${idx + 1}`, 18);
            return (
              <g key={idx}>
                <text
                  x={hLeft - 8}
                  y={cy + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="var(--color-muted)"
                >
                  {label}
                </text>
                <rect
                  x={Math.min(zeroX, targetX)}
                  y={cy - barHeight / 2}
                  width={Math.max(1, Math.abs(targetX - zeroX))}
                  height={barHeight}
                  rx={3}
                  fill="var(--color-primary)"
                  stroke={val < 0 ? 'var(--color-danger)' : undefined}
                  strokeDasharray={val < 0 ? '3 2' : undefined}
                />
              </g>
            );
          })}
          <text x="20" y="206" fontSize="11" fill="var(--color-muted)">
            {boundLabel('Result row order · ' + seriesSummaryLabel + ' · visual approximation')}
          </text>
        </>
      );
    }

    if (effectiveKind === 'donut') {
      const pts = plottedSeries[0] ?? [];
      const total = pts.reduce((acc, p) => acc + (p.y ?? 0), 0) || 1;
      let angle = -Math.PI / 2;
      return (
        <>
          {pts.map((p, idx) => {
            const val = p.y ?? 0;
            const sweep = (val / total) * Math.PI * 2;
            const nextAngle = angle + sweep;
            const d = describeDonutArc(320, 102, 70, 42, angle, nextAngle);
            angle = nextAngle;
            const style = CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]!;
            return (
              <path
                key={idx}
                d={d}
                fill={style.color}
                stroke="var(--color-surface)"
                strokeWidth={1.5}
              />
            );
          })}
          <text
            x="320"
            y="106"
            textAnchor="middle"
            fontSize="12"
            fontWeight="600"
            fill="var(--color-text)"
          >
            {`${pointCount} groups`}
          </text>
          <text x="20" y="206" fontSize="11" fill="var(--color-muted)">
            {boundLabel('Validated proportion · ' + seriesSummaryLabel + ' · exact values in table')}
          </text>
        </>
      );
    }

    return (
      <>
        <line
          x1="20"
          x2="620"
          y1="28"
          y2="28"
          stroke="var(--color-border)"
          strokeDasharray="3 4"
        />
        <line
          x1="20"
          x2="620"
          y1={yCoord(0)}
          y2={yCoord(0)}
          stroke="var(--color-border-strong)"
          strokeWidth={1}
        />
        {useExplicitScatterX && minScatterX < 0 && maxScatterX > 0 && (
          <line
            x1={48 + ((0 - minScatterX) / scatterXSpan) * 544}
            x2={48 + ((0 - minScatterX) / scatterXSpan) * 544}
            y1="28"
            y2="176"
            stroke="var(--color-border-strong)"
            strokeDasharray="2 2"
            strokeWidth={1}
          />
        )}
        {renderCartesianMarks()}
        <text x="20" y="206" fontSize="11" fill="var(--color-muted)">
          {boundLabel('Result row order · ' + seriesSummaryLabel + ' · visual approximation')}
        </text>
      </>
    );
  }

  const chartBody = (
    <>
      {fallbackNotice && (
        <p className="vl-analytics-chart-notice" role="status">
          {fallbackNotice}
        </p>
      )}

      {basePlotValid && (
        <figure className="vl-analytics-chart-figure">
          <svg
            className="vl-analytics-chart-svg"
            viewBox="0 0 640 220"
            role="img"
            aria-label={effectiveKind + ' chart of ' + seriesSummaryLabel + '; exact values in table'}
          >
            {renderSvgContent()}
          </svg>
        </figure>
      )}

      {!basePlotValid && requestedKind !== 'table' && (
        <p className="vl-analytics-chart-fallback" role="note">
          Chart unavailable for these values. Use the exact result table.
        </p>
      )}
    </>
  );

  if (compact) {
    return <div className="vl-analytics-compact">{chartBody}</div>;
  }

  const groundingLabel =
    block?.grounding === 'illustrative'
      ? 'Illustrative'
      : block?.grounding === 'cited-source'
        ? 'Cited Source'
        : 'Exact Computed';
  const groundingClass =
    block?.grounding === 'illustrative'
      ? 'vl-pill vl-pill--warning'
      : block?.grounding === 'cited-source'
        ? 'vl-pill vl-pill--neutral'
        : 'vl-pill vl-pill--privacy';

  return (
    <section
      aria-label="Analytics results"
      className="vl-card vl-analytics-result"
    >
      <div className="vl-analytics-result__header">
        {result ? (
          <p className="vl-analytics-result__summary vl-tabular">
            {result.filteredRows} matching rows · {result.groupCount} groups · rev{' '}
            {result.manifest.source.revision} · {result.query.filters.length}{' '}
            {result.query.filters.length === 1 ? 'filter' : 'filters'}
            {unitMeta ? ' · ' + unitMeta : ''}
            {result.truncated ? ' · truncated result' : ''}
            {result.manifest.partial ? ' · partial import' : ''}
          </p>
        ) : (
          <p className="vl-analytics-result__summary vl-tabular">
            {block?.meta
              ? `${block.meta.filteredRows} matching rows · ${block.meta.groupCount} groups · rev ${block.meta.revision}`
              : `${pointCount} points · ${seriesList.length} series`}
            {unitMeta ? ' · ' + unitMeta : ''}
            {isTruncated ? ' · truncated result' : ''}
            {isPartial ? ' · partial import' : ''}
          </p>
        )}
        <div className="vl-analytics-badges">
          <span className={groundingClass}>{groundingLabel}</span>
          {isTruncated && (
            <span className="vl-pill vl-pill--warning">truncated result</span>
          )}
          {isPartial && (
            <span className="vl-pill vl-pill--warning">partial import</span>
          )}
        </div>
      </div>

      {chartBody}

      <div className="vl-analytics-table-wrap">
        <table className="vl-analytics-table">
          <caption>Exact aggregate results</caption>
          <thead>
            <tr>
              {headers.map((header, index) => (
                <th
                  scope="col"
                  key={index}
                  className={
                    isNumericResultColumn(index) ? 'vl-analytics-cell--num' : undefined
                  }
                >
                  {boundLabel(header)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result
              ? result.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {[...row.groups, ...row.aggregates.map(agg => agg.value)].map(
                      (cell, cellIndex) => (
                        <td
                          key={cellIndex}
                          className={
                            isNumericResultColumn(cellIndex)
                              ? 'vl-analytics-cell--num vl-tabular'
                              : undefined
                          }
                        >
                          {cell === null ? (
                            <span className="vl-analytics-cell--null">—</span>
                          ) : (
                            cell
                          )}
                        </td>
                      ),
                    )}
                  </tr>
                ))
              : Array.from({ length: pointCount }, (_, rowIndex) => {
                  const category = seriesList[0]?.points[rowIndex]?.label ?? null;
                  const cells = [
                    category,
                    ...seriesList.map(s => s.points[rowIndex]?.value ?? null),
                  ];
                  return (
                    <tr key={rowIndex}>
                      {cells.map((cell, cellIndex) => (
                        <td
                          key={cellIndex}
                          className={
                            cellIndex >= 1 ? 'vl-analytics-cell--num vl-tabular' : undefined
                          }
                        >
                          {cell === null ? (
                            <span className="vl-analytics-cell--null">—</span>
                          ) : (
                            cell
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
          </tbody>
        </table>
      </div>

      {result && (
        <div className="vl-analytics-result__footer">
          <button type="button" className="vl-btn vl-btn--outline" onClick={exportCsv}>
            Export formula-neutral CSV
          </button>
          <p role="status" aria-live="polite" className="vl-analytics-status">
            {exportStatus}
          </p>
        </div>
      )}
    </section>
  );
}
