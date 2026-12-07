import { averagePoint, boundingBox } from '../core/geometry.js';
import { resolveRingPoints } from '../core/topology.js';

export const CANVAS_WIDTH = 1000;
export const CANVAS_HEIGHT = 680;

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function pointsToPath(points) {
  return `M ${points.map((point) => `${point[0].toFixed(3)} ${point[1].toFixed(3)}`).join(' L ')} Z`;
}

function lineToPath(points) {
  return `M ${points.map((point) => `${point[0].toFixed(3)} ${point[1].toFixed(3)}`).join(' L ')}`;
}

function labelAt(position, text, options = {}) {
  if (!position || !text) return '';
  const [x, y] = position;
  const rotate = options.rotate ? ` transform="rotate(${options.rotate} ${x} ${y})"` : '';
  const size = options.size ?? 18;
  const fill = options.color ?? '#0f172a';
  const anchor = options.anchor ?? 'middle';
  return `<text x="${x}" y="${y}"${rotate} text-anchor="${anchor}" dominant-baseline="middle"
    font-size="${size}" font-weight="700" fill="${fill}" class="map-label"
    style="paint-order:stroke;stroke:rgba(255,255,255,.92);stroke-width:4px;stroke-linejoin:round">${escapeHtml(text)}</text>`;
}

export function renderMapSvg(map, options = {}) {
  const {
    selectedFaceId = null,
    selectedEdgeId = null,
    selectedVertex = null,
    marquee = null,
    selectedRegion = null,
    interactive = true,
  } = options;

  const gridLines = [];
  for (let x = 0; x <= CANVAS_WIDTH; x += 100) {
    gridLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${CANVAS_HEIGHT}" stroke="#e2e8f0" stroke-width="1"/>`);
  }
  for (let y = 0; y <= CANVAS_HEIGHT; y += 100) {
    gridLines.push(`<line x1="0" y1="${y}" x2="${CANVAS_WIDTH}" y2="${y}" stroke="#e2e8f0" stroke-width="1"/>`);
  }

  const domainPath = map.domain?.points?.length ? pointsToPath(map.domain.points) : '';

  const facePaths = map.faces.map((face) => {
    const ringPaths = face.rings.map((ring) => pointsToPath(resolveRingPoints(map, ring)));
    const selected = face.id === selectedFaceId;
    const opacity = selected ? 0.58 : 0.34;
    return `<path d="${ringPaths.join(' ')}" class="face-shape ${selected ? 'is-selected' : ''}"
      data-face-id="${escapeHtml(face.id)}" fill="${escapeHtml(face.color || '#64748b')}"
      fill-opacity="${opacity}" fill-rule="evenodd" stroke="${escapeHtml(face.color || '#64748b')}"
      stroke-width="${selected ? 3 : 1.5}" stroke-linejoin="round"/>`;
  }).join('');

  const faceLabels = map.faces.flatMap((face) => {
    const labels = [];
    if (face.labelPosition) {
      labels.push(labelAt(face.labelPosition, face.name, {
        size: face.labelSize ?? 20,
        color: face.labelColor || '#1e3a8a',
      }));
    }
    for (const ring of face.rings) {
      if (ring.labelPosition) {
        labels.push(labelAt(ring.labelPosition, ring.labelText || ring.name || ring.id, {
          size: ring.labelSize ?? 14,
          rotate: ring.labelRotate ?? 0,
          color: ring.labelColor || '#312e81',
        }));
      } else if (!face.labelPosition && ring.role !== 'hole') {
        const points = resolveRingPoints(map, ring);
        if (boundingBox(points).width > 120 && boundingBox(points).height > 70) {
          labels.push(labelAt(averagePoint(points), ring.name || face.name, { size: 15 }));
        }
      }
    }
    return labels;
  }).join('');

  const edgeLayers = map.edges.map((edge) => {
    const d = lineToPath(edge.points);
    const selected = edge.id === selectedEdgeId;
    const isCommon = edge.kind === 'common';
    const stroke = selected ? '#ea580c' : isCommon ? '#0d9488' : edge.kind === 'same-face-contact' ? '#7c3aed' : '#64748b';
    const width = selected ? 7 : isCommon ? 5 : edge.kind === 'same-face-contact' ? 4 : 2.5;
    const dash = edge.kind === 'same-face-contact' ? '10 7' : isCommon ? undefined : '3 4';
    const dashAttr = dash ? `stroke-dasharray="${dash}"` : '';
    const highlight = selected
      ? `<path d="${d}" fill="none" stroke="#fb923c" stroke-opacity="0.28" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`
      : '';
    const visible = `<path d="${d}" class="edge-line edge-${escapeHtml(edge.kind)} ${selected ? 'is-selected' : ''}"
      data-edge-id="${escapeHtml(edge.id)}" fill="none" stroke="${stroke}" stroke-width="${width}"
      ${dashAttr} stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>`;
    const hit = interactive
      ? `<path d="${d}" class="edge-hit" data-edge-id="${escapeHtml(edge.id)}" fill="none"
          stroke="transparent" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"
          style="cursor:pointer"/>`
      : '';
    return `${highlight}${visible}${hit}`;
  }).join('');

  const vertexLayer = map.edges.flatMap((edge) => {
    if (!interactive) return [];
    return edge.points.flatMap((point, index) => {
      const nodeId = edge.nodeIds?.[index];
      const internal = index > 0 && index < edge.points.length - 1;
      const isSelected = selectedVertex?.edgeId === edge.id &&
        (selectedVertex.vertexId === nodeId || selectedVertex.pointIndex === index);
      if (!internal || !nodeId) {
        return [`<circle cx="${point[0]}" cy="${point[1]}" r="3.2" fill="#334155" opacity="0.75" pointer-events="none"/>`];
      }
      const handle = `<circle cx="${point[0]}" cy="${point[1]}" r="${isSelected ? 8 : 6.5}"
        class="vertex-handle ${isSelected ? 'is-selected' : ''}"
        data-edge-id="${escapeHtml(edge.id)}" data-vertex-id="${escapeHtml(nodeId)}" data-point-index="${index}"
        fill="${isSelected ? '#f97316' : '#ffffff'}" stroke="#0f172a" stroke-width="2.5" style="cursor:grab"/>`;
      const hit = `<circle cx="${point[0]}" cy="${point[1]}" r="16" class="vertex-hit"
        data-edge-id="${escapeHtml(edge.id)}" data-vertex-id="${escapeHtml(nodeId)}" data-point-index="${index}"
        fill="transparent" style="cursor:grab"/>`;
      return [handle, hit];
    });
  }).join('');

  const selectedEdgeLabel = (() => {
    const edge = map.edges.find((item) => item.id === selectedEdgeId);
    if (!edge || !edge.points.length) return '';
    const mid = edge.points[Math.floor(edge.points.length / 2)];
    return labelAt([mid[0], mid[1] - 18], `${edge.id} · ${edge.kind}`, { size: 13, color: '#9a3412' });
  })();

  const regionLayer = [
    selectedRegion ? `<rect x="${selectedRegion.x}" y="${selectedRegion.y}" width="${selectedRegion.width}" height="${selectedRegion.height}"
      fill="rgba(37,99,235,.08)" stroke="#2563eb" stroke-width="2" stroke-dasharray="8 5" pointer-events="none"/>` : '',
    marquee ? `<rect x="${Math.min(marquee.start.x, marquee.current.x)}" y="${Math.min(marquee.start.y, marquee.current.y)}"
      width="${Math.abs(marquee.current.x - marquee.start.x)}" height="${Math.abs(marquee.current.y - marquee.start.y)}"
      fill="rgba(249,115,22,.12)" stroke="#f97316" stroke-width="2" stroke-dasharray="6 4" pointer-events="none"/>` : '',
  ].join('');

  const svgId = options.svgId ?? (interactive ? 'mapSvg' : '');

  return `<svg xmlns="http://www.w3.org/2000/svg"${svgId ? ` id="${svgId}"` : ''} class="map-svg" viewBox="0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}"
    role="img" aria-label="${escapeHtml(map.name)}">
    <rect x="0" y="0" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" fill="#f8fafc"/>
    <g>${gridLines.join('')}</g>
    <path d="${domainPath}" class="domain-region" fill="rgba(99,102,241,.055)" stroke="#94a3b8" stroke-width="2" stroke-dasharray="12 8"/>
    ${regionLayer}
    <g class="faces-layer">${facePaths}</g>
    <g class="edges-layer">${edgeLayers}</g>
    <g class="vertices-layer">${vertexLayer}</g>
    <g class="labels-layer">${faceLabels}${selectedEdgeLabel}</g>
  </svg>`;
}

export function renderMiniMap(map, options = {}) {
  return `<div class="mini-svg-wrap">${renderMapSvg(map, { interactive: false, ...options })}</div>`;
}
