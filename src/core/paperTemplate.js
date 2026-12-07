import {
  coverageArea,
  coverageIntersectionArea,
  getEdge,
  getFaceCoverage,
  inputFingerprint,
  resolveEdgePoints,
  resolveRingPoints
} from './topology.js';
import {
  AREA_EPS,
  GEOM_EPS,
  polygonArea,
  polylineLength,
  roundArea,
  roundNumber,
  samePoint,
  signedArea
} from './geometry.js';

export const PAPER_TEMPLATE_KIND = 'parcel-paper-template';

export const SEAM_ALLOWANCE_MODES = Object.freeze({
  NONE: 'none',
  INNER: 'inner',
  OUTER: 'outer'
});

export const SEAM_ALLOWANCE_LABELS = Object.freeze({
  none: '不留刀缝',
  inner: '内侧留刀缝',
  outer: '外侧留刀缝'
});

function round6(value) {
  return Math.round((value + Number.EPSILON) * 1e6) / 1e6;
}

function normalizeMode(mode) {
  if (mode === undefined || mode === null) return SEAM_ALLOWANCE_MODES.NONE;
  if (Object.values(SEAM_ALLOWANCE_MODES).includes(mode)) return mode;
  throw new Error(`未知留刀缝方式: ${mode}`);
}

function segmentLeftNormal(a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length <= GEOM_EPS) return [0, 0];
  return [-dy / length, dx / length];
}

// 沿环行进方向求材料侧法向：反向引用（翻转版面）的边在环中已被反向解析，
// 因此两个邻面各自朝自己的材料一侧落刀，不会切到同一条缝上。
function offsetPolyline(points, width, direction, materialOnLeft) {
  if (width <= 0 || direction === 0) return points.map((point) => [...point]);
  const segmentNormals = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    segmentNormals.push(segmentLeftNormal(points[i], points[i + 1]));
  }
  const sideSign = materialOnLeft ? 1 : -1;
  const scale = direction * width * sideSign;
  return points.map((point, index) => {
    const prev = segmentNormals[index - 1] ?? null;
    const next = segmentNormals[index] ?? null;
    let nx = (prev?.[0] ?? 0) + (next?.[0] ?? 0);
    let ny = (prev?.[1] ?? 0) + (next?.[1] ?? 0);
    const length = Math.hypot(nx, ny);
    if (length <= GEOM_EPS) {
      nx = (next ?? prev)?.[0] ?? 0;
      ny = (next ?? prev)?.[1] ?? 0;
    } else {
      nx /= length;
      ny /= length;
    }
    return [round6(point[0] + nx * scale), round6(point[1] + ny * scale)];
  });
}

function lineIntersection(a1, a2, b1, b2) {
  const denominator = (a1[0] - a2[0]) * (b1[1] - b2[1]) - (a1[1] - a2[1]) * (b1[0] - b2[0]);
  if (Math.abs(denominator) <= GEOM_EPS) return null;
  const t = ((a1[0] - b1[0]) * (b1[1] - b2[1]) - (a1[1] - b1[1]) * (b1[0] - b2[0])) / denominator;
  return [round6(a1[0] + t * (a2[0] - a1[0])), round6(a1[1] + t * (a2[1] - a1[1]))];
}

function assembleTemplateRing(entries) {
  const assembled = [];
  entries.forEach((entry, index) => {
    const points = entry.points;
    if (index === 0) {
      assembled.push(...points);
      return;
    }
    const previous = entries[index - 1];
    let joined = false;
    if (previous.offset && entry.offset && previous.points.length >= 2 && points.length >= 2) {
      const miter = lineIntersection(
        previous.points[previous.points.length - 2],
        previous.points[previous.points.length - 1],
        points[0],
        points[1]
      );
      if (miter) {
        assembled[assembled.length - 1] = miter;
        assembled.push(...points.slice(1));
        joined = true;
      }
    }
    if (!joined) {
      if (samePoint(assembled[assembled.length - 1], points[0])) assembled.push(...points.slice(1));
      else assembled.push(...points);
    }
  });
  if (entries.length > 1) {
    const first = entries[0];
    const last = entries[entries.length - 1];
    if (first.offset && last.offset && first.points.length >= 2 && last.points.length >= 2) {
      const miter = lineIntersection(
        last.points[last.points.length - 2],
        last.points[last.points.length - 1],
        first.points[0],
        first.points[1]
      );
      if (miter && assembled.length > 1) {
        assembled[assembled.length - 1] = miter;
        assembled[0] = miter;
      }
    }
  }
  if (assembled.length > 1 && samePoint(assembled[0], assembled[assembled.length - 1])) assembled.pop();
  return assembled;
}

function ensureTraceEdge(traceEdges, map, edge) {
  if (!traceEdges.has(edge.id)) {
    traceEdges.set(edge.id, {
      edgeId: edge.id,
      recordKey: `${map.id}::${edge.id}`,
      kind: edge.kind,
      length: roundArea(polylineLength(edge.points)),
      faceRefs: structuredClone(edge.faceRefs),
      picks: []
    });
  }
  return traceEdges.get(edge.id);
}

function summarizePicks(entry) {
  const faceIds = new Set(entry.picks.map((pick) => pick.faceId));
  const sides = entry.picks.map((pick) => pick.offsetSide);
  const paired = faceIds.size >= 2;
  let effect = 'none';
  if (sides.length && sides.every((side) => side === 'interior')) effect = 'clearance';
  else if (sides.length && sides.every((side) => side === 'exterior')) effect = 'overlap';
  else if (sides.some((side) => side !== 'none')) effect = 'shift';
  return { paired, effect, validated: paired };
}

function buildTemplateRingPoints(map, face, ring, mode, width, traceEdges) {
  const direction = mode === SEAM_ALLOWANCE_MODES.INNER
    ? 1
    : mode === SEAM_ALLOWANCE_MODES.OUTER
      ? -1
      : 0;
  const ringSignedArea = signedArea(resolveRingPoints(map, ring));
  const interiorOnLeft = ringSignedArea > 0;
  const materialOnLeft = (ring.role === 'hole') ? !interiorOnLeft : interiorOnLeft;

  const entries = ring.edgeRefs.map((edgeRef) => {
    const edge = getEdge(map, edgeRef.edgeId);
    const resolved = resolveEdgePoints(edge, edgeRef.orientation);
    const cut = edge.kind === 'common' && direction !== 0 && width > 0;
    if (edge.kind === 'common') {
      const traceEdge = ensureTraceEdge(traceEdges, map, edge);
      traceEdge.picks.push({
        faceId: face.id,
        ringId: ring.id,
        orientation: edgeRef.orientation,
        mode,
        offsetWidth: cut ? width : 0,
        offsetSide: cut ? (direction > 0 ? 'interior' : 'exterior') : 'none'
      });
    }
    return {
      edge,
      offset: cut,
      points: cut ? offsetPolyline(resolved, width, direction, materialOnLeft) : resolved
    };
  });
  return assembleTemplateRing(entries);
}

export function buildParcelPaperTemplate(map, options = {}) {
  const allowanceWidth = roundNumber(Math.abs(Number(options.allowanceWidth ?? 0)), 6);
  const globalMode = normalizeMode(options.mode ?? SEAM_ALLOWANCE_MODES.NONE);
  const faceModes = options.faceModes ?? null;
  const faceIds = options.faceIds ?? map.faces.map((face) => face.id);
  const modeForFace = (faceId) => normalizeMode(faceModes?.[faceId] ?? globalMode);

  const traceEdges = new Map();
  const pieces = [];
  for (const face of map.faces) {
    if (!faceIds.includes(face.id)) continue;
    const mode = modeForFace(face.id);
    const rings = face.rings.map((ring) => ({
      ringId: ring.id,
      role: ring.role || 'outer',
      name: ring.name ?? null,
      points: buildTemplateRingPoints(map, face, ring, mode, allowanceWidth, traceEdges)
    }));
    const sharedEdgeIds = [...new Set(
      face.rings.flatMap((ring) => ring.edgeRefs
        .map((ref) => getEdge(map, ref.edgeId))
        .filter((edge) => edge.kind === 'common')
        .map((edge) => edge.id))
    )];
    pieces.push({
      faceId: face.id,
      name: face.name,
      color: face.color ?? null,
      mode,
      seamAllowance: SEAM_ALLOWANCE_LABELS[mode],
      allowanceWidth: mode === SEAM_ALLOWANCE_MODES.NONE ? 0 : allowanceWidth,
      rings,
      sharedEdgeIds
    });
  }

  return {
    kind: PAPER_TEMPLATE_KIND,
    mapId: map.id,
    mode: globalMode,
    seamAllowance: SEAM_ALLOWANCE_LABELS[globalMode],
    allowanceWidth,
    sourceHash: inputFingerprint(map),
    pieces,
    trace: {
      kind: 'paper-template-trace',
      edges: [...traceEdges.values()].map((entry) => ({ ...entry, ...summarizePicks(entry) }))
    }
  };
}

export function paperPieceCoverage(piece) {
  return {
    faceId: piece.faceId,
    name: piece.name,
    outers: piece.rings.filter((ring) => ring.role !== 'hole').map((ring) => ring.points.map((point) => [...point])),
    holes: piece.rings.filter((ring) => ring.role === 'hole').map((ring) => ring.points.map((point) => [...point]))
  };
}

export function originalParcelShares(map) {
  const shares = {};
  for (const face of map.faces) {
    shares[face.id] = coverageArea(getFaceCoverage(map, face));
  }
  return shares;
}

export function pressPaperTemplate(template, options = {}) {
  const coverages = template.pieces.map(paperPieceCoverage);
  const pieceAreas = {};
  for (const coverage of coverages) pieceAreas[coverage.faceId] = coverageArea(coverage);

  let overlapArea = 0;
  const pairOverlaps = [];
  for (let i = 0; i < coverages.length; i += 1) {
    for (let j = i + 1; j < coverages.length; j += 1) {
      const area = coverageIntersectionArea(coverages[i], coverages[j]);
      pairOverlaps.push({ faceIds: [coverages[i].faceId, coverages[j].faceId], area });
      overlapArea += area;
    }
  }
  overlapArea = roundArea(overlapArea);
  const totalArea = roundArea(Object.values(pieceAreas).reduce((sum, area) => sum + area, 0));
  const unionArea = roundArea(totalArea - overlapArea);
  const domainArea = options.domainPoints?.length ? polygonArea(options.domainPoints) : totalArea;
  const clearanceArea = roundArea(Math.max(0, domainArea - unionArea));

  const shares = {};
  const originalAreas = options.originalAreas ?? null;
  if (originalAreas) {
    for (const [faceId, pieceArea] of Object.entries(pieceAreas)) {
      const originalArea = originalAreas[faceId] ?? pieceArea;
      const delta = roundNumber(pieceArea - originalArea, 6);
      shares[faceId] = {
        originalArea,
        pieceArea,
        delta,
        occupiedOriginalShare: delta > AREA_EPS
      };
    }
  }
  const sharesBalanced = Object.values(shares).every((share) => Math.abs(share.delta) <= AREA_EPS);

  const edgeFindings = template.trace.edges.map((entry) => {
    const innerWidth = entry.picks
      .filter((pick) => pick.offsetSide === 'interior')
      .reduce((sum, pick) => sum + pick.offsetWidth, 0);
    const outerWidth = entry.picks
      .filter((pick) => pick.offsetSide === 'exterior')
      .reduce((sum, pick) => sum + pick.offsetWidth, 0);
    return {
      edgeId: entry.edgeId,
      recordKey: entry.recordKey,
      faceIds: entry.faceRefs.map((ref) => ref.faceId),
      length: entry.length,
      effect: entry.effect,
      validated: entry.validated,
      clearanceEstimate: roundArea(innerWidth * entry.length),
      overlapEstimate: roundArea(outerWidth * entry.length)
    };
  });

  const findings = [];
  if (clearanceArea > AREA_EPS) {
    findings.push({
      code: 'paper-clearance',
      severity: 'error',
      area: clearanceArea,
      message: `拼成的地块余隙 ${clearanceArea.toFixed(3)} m²：两块都沿内缘落刀，拼缝松动`
    });
  }
  if (overlapArea > AREA_EPS) {
    findings.push({
      code: 'paper-overlap',
      severity: 'error',
      area: overlapArea,
      message: `拼块叠压 ${overlapArea.toFixed(3)} m²：两块都沿外缘落刀，狭长街角互压`
    });
  }
  for (const [faceId, share] of Object.entries(shares)) {
    if (share.occupiedOriginalShare) {
      findings.push({
        code: 'paper-share-occupied',
        severity: 'warning',
        area: share.delta,
        message: `${faceId} 的外侧留刀缝占用邻件原份额 ${share.delta.toFixed(3)} m²`
      });
    }
  }

  const edgesValidated = template.trace.edges.every((entry) => entry.validated);
  const ok = clearanceArea <= AREA_EPS && overlapArea <= AREA_EPS && edgesValidated;

  return {
    kind: 'paper-template-press',
    mapId: template.mapId,
    mode: template.mode,
    seamAllowance: template.seamAllowance,
    allowanceWidth: template.allowanceWidth,
    pieceAreas,
    pairOverlaps,
    shares,
    sharesBalanced,
    overlapArea,
    clearanceArea,
    unionArea,
    domainArea: roundArea(domainArea),
    totalArea,
    fragmentCount: clearanceArea > AREA_EPS ? 1 : 0,
    edgeFindings,
    edgesValidated,
    findings,
    ok,
    binding: {
      mapId: template.mapId,
      sourceHash: template.sourceHash
    }
  };
}

export function runParcelPaperTemplatePress(map, options = {}) {
  const template = buildParcelPaperTemplate(map, options);
  const press = pressPaperTemplate(template, {
    domainPoints: map.domain?.points ?? null,
    originalAreas: originalParcelShares(map)
  });
  return { template, press };
}

function closedRing(points) {
  const ring = points.map((point) => [round6(point[0]), round6(point[1])]);
  if (ring.length && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) {
    ring.push([...ring[0]]);
  }
  return ring;
}

function ringContainsPoint(ring, point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = ((yi > point[1]) !== (yj > point[1])) &&
      (point[0] < ((xj - xi) * (point[1] - yi)) / ((yj - yi) || Number.EPSILON) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

export function paperPieceToGeoJSON(template, piece) {
  const outers = piece.rings.filter((ring) => ring.role !== 'hole');
  const holes = piece.rings.filter((ring) => ring.role === 'hole');
  let geometry;
  if (outers.length === 1) {
    geometry = {
      type: 'Polygon',
      coordinates: [
        closedRing(outers[0].points),
        ...holes.map((hole) => closedRing(hole.points))
      ]
    };
  } else {
    const polygons = outers.map((outer) => {
      const outerRing = closedRing(outer.points);
      const assignedHoles = holes.filter((hole) => {
        const holeRing = closedRing(hole.points);
        const probe = holeRing[Math.floor(holeRing.length / 2)];
        return ringContainsPoint(outerRing, probe);
      });
      return [outerRing, ...assignedHoles.map((hole) => closedRing(hole.points))];
    });
    geometry = { type: 'MultiPolygon', coordinates: polygons };
  }
  return {
    type: 'Feature',
    properties: {
      mapId: template.mapId,
      faceId: piece.faceId,
      name: piece.name,
      color: piece.color,
      mode: piece.mode,
      seamAllowance: piece.seamAllowance,
      allowanceWidth: piece.allowanceWidth,
      edgeIds: piece.sharedEdgeIds
    },
    geometry
  };
}

export function exportPaperTemplateGeoJSON(template, press = null) {
  return {
    type: 'FeatureCollection',
    name: `${template.mapId}-paper-template`,
    properties: {
      kind: PAPER_TEMPLATE_KIND,
      mapId: template.mapId,
      mode: template.mode,
      seamAllowance: template.seamAllowance,
      allowanceWidth: template.allowanceWidth,
      sourceHash: template.sourceHash,
      sharedEdgeIds: template.trace.edges.map((entry) => entry.edgeId),
      press: press
        ? {
            clearanceArea: press.clearanceArea,
            overlapArea: press.overlapArea,
            unionArea: press.unionArea,
            domainArea: press.domainArea,
            sharesBalanced: press.sharesBalanced,
            edgesValidated: press.edgesValidated,
            ok: press.ok
          }
        : null,
      exportedAt: new Date().toISOString()
    },
    features: template.pieces.map((piece) => paperPieceToGeoJSON(template, piece))
  };
}

export function exportPaperProof(template, faceId) {
  const piece = template.pieces.find((item) => item.faceId === faceId);
  if (!piece) throw new Error(`拼纸模具中找不到面 ${faceId} 的纸图样张`);
  const feature = paperPieceToGeoJSON(template, piece);
  feature.properties.paperProof = true;
  feature.properties.pieceArea = coverageArea(paperPieceCoverage(piece));
  return feature;
}
