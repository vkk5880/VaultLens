import {
  Component,
  createElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import type {
  BoundResponseBlock,
  DiagramArchetype,
} from '../core/contracts/response-blocks';
import { isSafeMermaidSource } from '../core/policy/safe-content';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill, UiTabs } from './UiStatus';
import './rich-response.css';

export type DiagramMode = 'inline' | 'workspace';

export interface DiagramNode {
  readonly id: string;
  readonly label: string;
}

export interface DiagramEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string | undefined;
}

export interface DiagramOutline {
  readonly nodes: readonly DiagramNode[];
  readonly edges: readonly DiagramEdge[];
}

export interface ResponseDiagramProps {
  block: Extract<BoundResponseBlock, { kind: 'diagram' }>;
  mode?: DiagramMode | undefined;
}

const MIN_ZOOM = 50;
const MAX_ZOOM = 250;
const ZOOM_STEP = 25;

const ARCHETYPE_LABELS: Record<DiagramArchetype, string> = {
  flowchart: 'Flowchart',
  sequence: 'Sequence',
  state: 'State',
  architecture: 'Architecture',
  hierarchy: 'Hierarchy',
};

const SAFE_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'marker',
  'defs',
  'title',
]);

const SAFE_SVG_ATTRS: Record<string, string> = {
  viewbox: 'viewBox',
  width: 'width',
  height: 'height',
  x: 'x',
  y: 'y',
  x1: 'x1',
  y1: 'y1',
  x2: 'x2',
  y2: 'y2',
  cx: 'cx',
  cy: 'cy',
  r: 'r',
  rx: 'rx',
  ry: 'ry',
  d: 'd',
  points: 'points',
  fill: 'fill',
  stroke: 'stroke',
  'stroke-width': 'strokeWidth',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  opacity: 'opacity',
  transform: 'transform',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'font-size': 'fontSize',
  'font-family': 'fontFamily',
  'font-weight': 'fontWeight',
  'marker-end': 'markerEnd',
  'marker-start': 'markerStart',
  markerwidth: 'markerWidth',
  markerheight: 'markerHeight',
  refx: 'refX',
  refy: 'refY',
  orient: 'orient',
  id: 'id',
  class: 'className',
};

function isDiagramSafe(source: string): boolean {
  return (
    isSafeMermaidSource(source) &&
    !/\bcall\s+\S/i.test(source) &&
    !/(?:https?|ftp|ws|wss|javascript|vbscript|data|file|blob|mailto|tel|urn|vaultlens):/i.test(
      source,
    ) &&
    !/url\s*\(\s*['"]?\s*(?!#[A-Za-z0-9_.-]+['"]?\s*\))/i.test(source)
  );
}

function cleanNodeToken(raw: string): { id: string; label: string } {
  const trimmed = raw.trim().replace(/;$/, '');
  const bracketMatch = /^([A-Za-z0-9_.-]+)\s*(?:\[\[([^\]]+)\]\]|\["([^"]+)"\]|\[([^\]]+)\]|\(\("([^"]+)"\)\)|\(\(([^)]+)\)\)|\("([^"]+)"\)|\(([^)]+)\)|\{"([^"]+)"\}|\{([^}]+)\})$/.exec(
    trimmed,
  );
  if (bracketMatch) {
    const id = bracketMatch[1]!;
    const label =
      bracketMatch[2] ??
      bracketMatch[3] ??
      bracketMatch[4] ??
      bracketMatch[5] ??
      bracketMatch[6] ??
      bracketMatch[7] ??
      bracketMatch[8] ??
      bracketMatch[9] ??
      bracketMatch[10] ??
      id;
    return { id, label: label.replace(/^["']|["']$/g, '').trim() || id };
  }
  const simpleId = trimmed.replace(/^["']|["']$/g, '').trim();
  return { id: simpleId, label: simpleId };
}

/** Deterministic parser extracting focusable nodes and directed edges from validated diagram syntax. */
export function parseDiagramOutline(
  source: string,
  archetype: DiagramArchetype,
): DiagramOutline {
  const nodeMap = new Map<string, string>();
  const edges: DiagramEdge[] = [];

  const registerNode = (id: string, label?: string) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    const existing = nodeMap.get(cleanId);
    const cleanLabel = label?.trim() || cleanId;
    if (!existing || (existing === cleanId && cleanLabel !== cleanId)) {
      nodeMap.set(cleanId, cleanLabel);
    }
  };

  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (
      !line ||
      line.startsWith('%%') ||
      /^(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram|subgraph|end|direction)\b/i.test(
        line,
      )
    ) {
      continue;
    }

    if (archetype === 'sequence') {
      const partMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line);
      if (partMatch) {
        registerNode(partMatch[1]!, partMatch[2] ?? partMatch[1]);
        continue;
      }
      const seqEdge =
        /^([A-Za-z0-9_.-]+)\s*(?:->>|-->>|->|-->|-x|--x)\s*([A-Za-z0-9_.-]+)\s*(?::\s*(.+))?$/.exec(
          line,
        );
      if (seqEdge) {
        registerNode(seqEdge[1]!);
        registerNode(seqEdge[2]!);
        edges.push({
          from: seqEdge[1]!,
          to: seqEdge[2]!,
          ...(seqEdge[3] ? { label: seqEdge[3].trim() } : {}),
        });
        continue;
      }
    }

    const stateAlias = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i.exec(line);
    if (stateAlias) {
      registerNode(stateAlias[2]!, stateAlias[1]!);
      continue;
    }

    const pipedEdge =
      /^(.+?)\s*(?:-->|-\.->|==>|---|->)\s*\|([^|]+)\|\s*(.+)$/.exec(line);
    if (pipedEdge) {
      const left = cleanNodeToken(pipedEdge[1]!);
      const right = cleanNodeToken(pipedEdge[3]!);
      registerNode(left.id, left.label);
      registerNode(right.id, right.label);
      edges.push({
        from: left.id,
        to: right.id,
        label: pipedEdge[2]!.trim(),
      });
      continue;
    }

    const plainEdge =
      /^(.+?)\s*(?:-->|-\.->|==>|---|->)\s*(.+)$/.exec(line);
    if (plainEdge) {
      const left = cleanNodeToken(plainEdge[1]!);
      const rightRaw = plainEdge[2]!;
      const colonIdx = archetype === 'state' ? rightRaw.indexOf(':') : -1;
      const rightPart = colonIdx >= 0 ? rightRaw.slice(0, colonIdx) : rightRaw;
      const edgeLabel = colonIdx >= 0 ? rightRaw.slice(colonIdx + 1).trim() : undefined;
      const right = cleanNodeToken(rightPart);
      registerNode(left.id, left.label);
      registerNode(right.id, right.label);
      edges.push({
        from: left.id,
        to: right.id,
        ...(edgeLabel ? { label: edgeLabel } : {}),
      });
      continue;
    }

    if (/^[A-Za-z0-9_.-]+(?:\s*[\[({].*[\])}])?$/.test(line)) {
      const standalone = cleanNodeToken(line);
      registerNode(standalone.id, standalone.label);
    }
  }

  return {
    nodes: [...nodeMap.entries()].map(([id, label]) => ({ id, label })),
    edges,
  };
}

function InertOutlineSvg({
  title,
  outline,
  zoom,
}: {
  title: string;
  outline: DiagramOutline;
  zoom: number;
}) {
  const rawMarkerId = useId();
  const markerId = `vl-diagram-arrow-${rawMarkerId.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const nodes = outline.nodes;
  const boxWidth = 148;
  const boxHeight = 48;
  const gapX = 44;
  const padX = 24;
  const padY = 28;
  const count = Math.max(1, nodes.length);
  const svgWidth = Math.max(360, padX * 2 + count * boxWidth + Math.max(0, count - 1) * gapX);
  const svgHeight = 160;

  const positions = new Map<string, { x: number; y: number }>();
  nodes.forEach((node, idx) => {
    positions.set(node.id, {
      x: padX + idx * (boxWidth + gapX),
      y: padY + 24,
    });
  });

  return (
    <svg
      role="img"
      aria-label={`${title} diagram`}
      viewBox={`0 0 ${svgWidth} ${svgHeight}`}
      width={Math.round((svgWidth * zoom) / 100)}
      height={Math.round((svgHeight * zoom) / 100)}
      className="vl-diagram__svg"
    >
      <defs>
        <marker
          id={markerId}
          markerWidth="8"
          markerHeight="8"
          refX="7"
          refY="4"
          orient="auto"
        >
          <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
        </marker>
      </defs>
      {outline.edges.map((edge, idx) => {
        const from = positions.get(edge.from);
        const to = positions.get(edge.to);
        if (!from || !to) return null;
        const x1 = from.x + boxWidth;
        const y1 = from.y + boxHeight / 2;
        const x2 = to.x;
        const y2 = to.y + boxHeight / 2;
        const midX = Math.round((x1 + x2) / 2);
        return (
          <g key={idx}>
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke="var(--color-border-strong)"
              strokeWidth="1.5"
              markerEnd={`url(#${markerId})`}
            />
            {edge.label ? (
              <text
                x={midX}
                y={y1 - 8}
                textAnchor="middle"
                fontSize="11"
                fill="var(--color-muted)"
              >
                {edge.label.slice(0, 32)}
              </text>
            ) : null}
          </g>
        );
      })}
      {nodes.map(node => {
        const pos = positions.get(node.id)!;
        return (
          <g key={node.id}>
            <rect
              x={pos.x}
              y={pos.y}
              width={boxWidth}
              height={boxHeight}
              rx="10"
              fill="var(--color-surface-muted)"
              stroke="var(--color-border-strong)"
              strokeWidth="1.5"
            />
            <text
              x={pos.x + boxWidth / 2}
              y={pos.y + boxHeight / 2 + 4}
              textAnchor="middle"
              fontSize="12"
              fontWeight="600"
              fill="var(--color-text)"
            >
              {node.label.slice(0, 22)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function sanitizeSvgElement(
  element: Element,
  key: string,
  zoom?: number,
): ReactNode {
  const tag = element.tagName.toLowerCase();
  if (!SAFE_SVG_TAGS.has(tag)) return null;

  const props: Record<string, unknown> = { key };
  for (const attr of Array.from(element.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower.startsWith('on') || lower === 'href' || lower === 'xlink:href') {
      continue;
    }
    const reactName = SAFE_SVG_ATTRS[lower];
    if (!reactName) continue;
    if (
      /(?:https?|ftp|ws|wss|javascript|vbscript|data|file|blob|mailto|tel|urn|vaultlens):/i.test(
        attr.value,
      ) ||
      /url\s*\(\s*['"]?\s*(?!#[A-Za-z0-9_.-]+['"]?\s*\))/i.test(attr.value)
    ) {
      continue;
    }
    props[reactName] = attr.value;
  }

  if (tag === 'svg' && zoom !== undefined) {
    const viewBoxWidth = element
      .getAttribute('viewBox')
      ?.trim()
      .split(/\s+/)[2];
    const naturalWidth = viewBoxWidth ? Number(viewBoxWidth) : 0;
    props['className'] = 'vl-diagram__svg';
    props['style'] = {
      width:
        Number.isFinite(naturalWidth) && naturalWidth > 0
          ? `${Math.round((naturalWidth * zoom) / 100)}px`
          : `${zoom}%`,
      height: 'auto',
      maxWidth: 'none',
    };
  }

  const children: ReactNode[] = [];
  let childIdx = 0;
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === 3) {
      const text = child.textContent;
      if (text) children.push(text);
    } else if (child.nodeType === 1) {
      const safeChild = sanitizeSvgElement(child as Element, `${key}-${childIdx++}`);
      if (safeChild !== null) children.push(safeChild);
    }
  }

  return createElement(tag, props, ...children);
}

function canMeasureSvgInBrowser(): boolean {
  return (
    typeof SVGElement !== 'undefined' &&
    typeof (SVGElement.prototype as unknown as { getBBox?: unknown }).getBBox === 'function'
  );
}

function SafeMermaidCanvas({
  source,
  title,
  outline,
  zoom,
  onRenderError,
}: {
  source: string;
  title: string;
  outline: DiagramOutline;
  zoom: number;
  onRenderError: () => void;
}) {
  const rawId = useId();
  const renderId = `vl-mermaid-${rawId.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const [svgRoot, setSvgRoot] = useState<Element | null>(null);
  const [useInertFallback, setUseInertFallback] = useState(() => !canMeasureSvgInBrowser());

  useEffect(() => {
    if (!isDiagramSafe(source) || !canMeasureSvgInBrowser()) {
      setSvgRoot(null);
      setUseInertFallback(true);
      return;
    }

    let active = true;
    setUseInertFallback(false);
    void import('@streamdown/mermaid')
      .then(({ createMermaidPlugin }) => {
        if (!active) return null;
        const plugin = createMermaidPlugin({
          config: {
            securityLevel: 'strict',
            startOnLoad: false,
            htmlLabels: false,
          },
        });
        return plugin.getMermaid().render(renderId, source);
      })
      .then(rendered => {
        if (!active || !rendered) return;
        const doc = new DOMParser().parseFromString(rendered.svg, 'image/svg+xml');
        const el = doc.documentElement;
        if (!el || el.tagName.toLowerCase() !== 'svg') {
          setUseInertFallback(true);
          return;
        }
        setSvgRoot(el);
      })
      .catch(() => {
        if (active) {
          setUseInertFallback(true);
          onRenderError();
        }
      });

    return () => {
      active = false;
    };
  }, [source, renderId, onRenderError]);

  if (useInertFallback || !svgRoot) {
    return <InertOutlineSvg title={title} outline={outline} zoom={zoom} />;
  }

  const sanitized = sanitizeSvgElement(svgRoot, 'svg-root', zoom);
  return sanitized ?? <InertOutlineSvg title={title} outline={outline} zoom={zoom} />;
}

class DiagramRenderBoundary extends Component<
  { resetKey: string; fallback: ReactNode; children: ReactNode },
  { failed: boolean; failedKey: string }
> {
  override state = { failed: false, failedKey: '' };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: { failed: boolean; failedKey: string },
  ) {
    if (state.failed && state.failedKey !== props.resetKey) {
      return { failed: false, failedKey: props.resetKey };
    }
    if (!state.failed && state.failedKey !== props.resetKey) {
      return { failedKey: props.resetKey };
    }
    return null;
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function DiagramOutlineView({
  source,
  outline,
}: {
  source: string;
  outline: DiagramOutline;
}) {
  return (
    <div className="vl-diagram__outline">
      {outline.nodes.length > 0 && (
        <div className="vl-diagram__outline-group">
          <strong className="vl-text-meta">Nodes ({outline.nodes.length})</strong>
          <ul className="vl-diagram__outline-list" aria-label="Diagram nodes">
            {outline.nodes.map(node => (
              <li
                key={node.id}
                tabIndex={0}
                className="vl-diagram__outline-item"
              >
                <span className="vl-diagram__outline-id">{node.id}</span>
                <span>{node.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {outline.edges.length > 0 && (
        <div className="vl-diagram__outline-group">
          <strong className="vl-text-meta">Relationships ({outline.edges.length})</strong>
          <ul className="vl-diagram__outline-list" aria-label="Diagram relationships">
            {outline.edges.map((edge, idx) => (
              <li
                key={idx}
                tabIndex={0}
                className="vl-diagram__outline-item"
              >
                <span>
                  {edge.from} → {edge.to}
                  {edge.label ? ` (${edge.label})` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <pre className="vl-rich-card__pre">
        <code>{source}</code>
      </pre>
    </div>
  );
}

export function ResponseDiagram({
  block,
  mode = 'inline',
}: ResponseDiagramProps) {
  const safe = isDiagramSafe(block.source);
  const [activeTab, setActiveTab] = useState<'visual' | 'outline'>('visual');
  const [zoom, setZoom] = useState<number>(100);
  const [renderFailed, setRenderFailed] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const panOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const outline = useMemo(
    () => parseDiagramOutline(block.source, block.archetype),
    [block.source, block.archetype],
  );

  useEffect(() => {
    setZoom(100);
    setRenderFailed(false);
    setActiveTab('visual');
  }, [block.blockId, block.source]);

  const clampZoom = (next: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));

  function handleReset() {
    setZoom(100);
    if (viewportRef.current) {
      viewportRef.current.scrollLeft = 0;
      viewportRef.current.scrollTop = 0;
    }
  }

  function handleFitToView() {
    const el = viewportRef.current;
    const svg = el?.querySelector('svg');
    const viewBoxWidth = svg?.getAttribute('viewBox')?.trim().split(/[\s,]+/)[2];
    const naturalWidth = viewBoxWidth ? Number(viewBoxWidth) : 0;
    if (el && el.clientWidth > 32 && Number.isFinite(naturalWidth) && naturalWidth > 0) {
      const ratio = Math.round(((el.clientWidth - 24) / naturalWidth) * 100);
      setZoom(clampZoom(ratio));
      el.scrollLeft = 0;
      el.scrollTop = 0;
      return;
    }
    handleReset();
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    const el = viewportRef.current;
    if (!el || event.button !== 0) return;
    el.setPointerCapture?.(event.pointerId);
    panOriginRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const el = viewportRef.current;
    const origin = panOriginRef.current;
    if (!el || !origin || origin.pointerId !== event.pointerId) return;
    el.scrollLeft = origin.scrollLeft - (event.clientX - origin.startX);
    el.scrollTop = origin.scrollTop - (event.clientY - origin.startY);
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    const el = viewportRef.current;
    if (el?.hasPointerCapture?.(event.pointerId)) {
      el.releasePointerCapture?.(event.pointerId);
    }
    panOriginRef.current = null;
  }

  function handleViewportKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const el = viewportRef.current;
    if (!el) return;
    const step = 32;
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        el.scrollLeft += step;
        break;
      case 'ArrowLeft':
        event.preventDefault();
        el.scrollLeft -= step;
        break;
      case 'ArrowDown':
        event.preventDefault();
        el.scrollTop += step;
        break;
      case 'ArrowUp':
        event.preventDefault();
        el.scrollTop -= step;
        break;
    }
  }

  if (!safe) {
    return (
      <div className="vl-diagram vl-diagram--blocked" data-mode={mode}>
        <div className="vl-diagram__meta">
          <UiStatusPill
            tone="neutral"
            icon="info"
            label={ARCHETYPE_LABELS[block.archetype]}
          />
        </div>
        <UiBanner
          tone="warning"
          message="Visual diagram blocked by local content safety policy; showing inert source text."
        />
        <pre className="vl-rich-card__pre">
          <code>{block.source}</code>
        </pre>
      </div>
    );
  }

  const outlineView = <DiagramOutlineView source={block.source} outline={outline} />;
  const effectiveTab: 'visual' | 'outline' = renderFailed ? 'outline' : activeTab;

  return (
    <div className="vl-diagram" data-mode={mode}>
      <div className="vl-diagram__bar">
        <div className="vl-diagram__meta">
          <UiStatusPill
            tone="neutral"
            icon="expand"
            label={ARCHETYPE_LABELS[block.archetype]}
          />
          <UiTabs
            label="Diagram view"
            variant="segmented"
            activeId={effectiveTab}
            onSelect={id => {
              if (id === 'outline') {
                setActiveTab('outline');
              } else {
                setRenderFailed(false);
                setActiveTab('visual');
              }
            }}
            tabs={[
              { id: 'visual', label: 'Visual', icon: 'expand' },
              { id: 'outline', label: 'Outline', icon: 'note' },
            ]}
          />
        </div>

        {effectiveTab === 'visual' && (
          <div className="vl-diagram__controls" role="group" aria-label="Diagram zoom controls">
            <UiButton
              variant="outline"
              disabled={zoom <= MIN_ZOOM}
              onClick={() => setZoom(z => clampZoom(z - ZOOM_STEP))}
            >
              Zoom out (−)
            </UiButton>
            <span className="vl-diagram__zoom-readout vl-tabular" aria-live="polite">
              {zoom}%
            </span>
            <UiButton
              variant="outline"
              disabled={zoom >= MAX_ZOOM}
              onClick={() => setZoom(z => clampZoom(z + ZOOM_STEP))}
            >
              Zoom in (+)
            </UiButton>
            <UiButton variant="outline" onClick={handleFitToView}>
              Fit to view
            </UiButton>
            <UiButton variant="ghost" disabled={zoom === 100} onClick={handleReset}>
              Reset
            </UiButton>
          </div>
        )}
      </div>

      {effectiveTab === 'outline' ? (
        outlineView
      ) : (
        <DiagramRenderBoundary resetKey={`${block.blockId}:${block.source}`} fallback={outlineView}>
          <div
            ref={viewportRef}
            tabIndex={0}
            role="region"
            aria-label={`${block.title} diagram canvas`}
            className="vl-diagram__viewport"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onKeyDown={handleViewportKeyDown}
          >
            <SafeMermaidCanvas
              source={block.source}
              title={block.title}
              outline={outline}
              zoom={zoom}
              onRenderError={() => {
                setRenderFailed(true);
                setActiveTab('outline');
              }}
            />
          </div>
        </DiagramRenderBoundary>
      )}

      {block.caption ? <p className="vl-text-meta">{block.caption}</p> : null}
    </div>
  );
}
