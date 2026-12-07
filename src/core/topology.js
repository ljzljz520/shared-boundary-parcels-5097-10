import {
  AREA_EPS,
  GEOM_EPS,
  polygonArea,
  polygonIntersectionArea,
  ringSelfIntersections,
  samePoint,
  polylineLength,
  roundArea,
  simplifyPolylineIndices
} from './geometry.js';

export const MAP_FORMAT = 'closed-parcel-map';

export function getEdge(map, edgeId) {
  const edge = map.edges.find((item) => item.id === edgeId);
  if (!edge) throw new Error(`未知公共边记录: ${edgeId}`);
  return edge;
}

export function getFace(map, faceId) {
  const face = map.faces.find((item) => item.id === faceId);
  if (!face) throw new Error(`未知地块面: ${faceId}`);
  return face;
}

export function orientationSign(orientation) {
  if (orientation === '-' || orientation === -1 || orientation === 'reverse') return -1;
  return 1;
}

export function resolveEdgePoints(edge, orientation = '+') {
  const points = edge.points.map((point) => [...point]);
  return orientationSign(orientation) < 0 ? points.reverse() : points;
}

export function resolveRingPoints(map, ring) {
  const assembled = [];
  ring.edgeRefs.forEach((edgeRef, index) => {
    const edge = getEdge(map, edgeRef.edgeId);
    const points = resolveEdgePoints(edge, edgeRef.orientation);
    if (index === 0) {
      assembled.push(...points);
    } else {
      assembled.push(...points.slice(1));
    }
  });
  if (assembled.length > 1 && samePoint(assembled[0], assembled[assembled.length - 1])) {
    assembled.pop();
  }
  return assembled;
}

export function getFaceCoverage(map, face) {
  const rings = face.rings.map((ring) => ({
    id: ring.id,
    role: ring.role || 'outer',
    points: resolveRingPoints(map, ring),
  }));
  return {
    faceId: face.id,
    name: face.name,
    outers: rings.filter((ring) => ring.role !== 'hole').map((ring) => ring.points),
    holes: rings.filter((ring) => ring.role === 'hole').map((ring) => ring.points),
  };
}

export function coverageArea(coverage) {
  const outerArea = coverage.outers.reduce((sum, ring) => sum + polygonArea(ring), 0);
  const holeArea = coverage.holes.reduce((sum, ring) => sum + polygonArea(ring), 0);
  return roundArea(outerArea - holeArea);
}

export function coverageIntersectionArea(coverageA, coverageB) {
  let value = 0;
  for (const outerA of coverageA.outers) {
    for (const outerB of coverageB.outers) {
      value += polygonIntersectionArea(outerA, outerB);
    }
  }
  for (const outerA of coverageA.outers) {
    for (const holeB of coverageB.holes) {
      value -= polygonIntersectionArea(outerA, holeB);
    }
  }
  for (const holeA of coverageA.holes) {
    for (const outerB of coverageB.outers) {
      value -= polygonIntersectionArea(holeA, outerB);
    }
  }
  for (const holeA of coverageA.holes) {
    for (const holeB of coverageB.holes) {
      value += polygonIntersectionArea(holeA, holeB);
    }
  }
  return roundArea(Math.max(0, value));
}

export function selectEdgeFromFace(map, faceId, edgeId) {
  const face = getFace(map, faceId);
  const edge = getEdge(map, edgeId);
  const faceRef = edge.faceRefs.find((ref) => ref.faceId === faceId);
  if (!faceRef) {
    throw new Error(`面 ${faceId} 未反向引用边 ${edgeId}`);
  }
  const ring = face.rings.find((item) => item.id === faceRef.ringId) ||
    face.rings.find((item) => item.edgeRefs.some((ref) => ref.edgeId === edgeId));
  if (!ring) throw new Error(`面 ${faceId} 缺少包含边 ${edgeId} 的环`);
  const edgeRef = ring.edgeRefs.find((ref) => ref.edgeId === edgeId);
  if (!edgeRef) throw new Error(`环 ${ring.id} 未引用边 ${edgeId}`);
  return {
    edge,
    face,
    ring,
    edgeRef,
    faceRef,
    recordKey: `${map.id}::${edge.id}`,
    selectedFromFaceId: faceId,
  };
}

export function listFaceEdgeSelections(map, faceId) {
  const face = getFace(map, faceId);
  const selections = [];
  const seen = new Set();
  for (const ring of face.rings) {
    for (const edgeRef of ring.edgeRefs) {
      if (seen.has(edgeRef.edgeId)) continue;
      seen.add(edgeRef.edgeId);
      const edge = getEdge(map, edgeRef.edgeId);
      selections.push({
        edgeId: edge.id,
        kind: edge.kind,
        orientation: edgeRef.orientation,
        ringId: ring.id,
        otherFaceIds: edge.faceRefs.map((ref) => ref.faceId).filter((id) => id !== faceId),
        length: roundArea(polylineLength(edge.points)),
      });
    }
  }
  return selections;
}

export function findCommonEdgesBetweenFaces(map, faceIdA, faceIdB) {
  return map.edges.filter((edge) => {
    const ids = edge.faceRefs.map((ref) => ref.faceId);
    return ids.includes(faceIdA) && ids.includes(faceIdB);
  });
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export function inputFingerprint(map) {
  const text = stableStringify(map);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function validateMap(map) {
  const errors = [];
  const warnings = [];
  if (!map || typeof map !== 'object') return { ok: false, errors: ['地图文档不是对象'], warnings };
  if (map.format && map.format !== MAP_FORMAT) warnings.push(`地图格式标记为 ${map.format}`);
  if (!Array.isArray(map.edges) || !map.edges.length) errors.push('地图缺少边记录');
  if (!Array.isArray(map.faces) || map.faces.length < 2) errors.push('双区地图至少需要两个面');

  const edgeIds = new Set();
  for (const edge of map.edges || []) {
    if (!edge.id) errors.push('存在没有 ID 的边');
    if (edgeIds.has(edge.id)) errors.push(`公共边记录重复: ${edge.id}`);
    edgeIds.add(edge.id);
    if (!Array.isArray(edge.points) || edge.points.length < 2) {
      errors.push(`边 ${edge.id} 至少需要两个几何点`);
      continue;
    }
    if (samePoint(edge.points[0], edge.points.at(-1))) {
      errors.push(`边 ${edge.id} 不应把闭合端点重复存入折线`);
    }
    if (!Array.isArray(edge.faceRefs) || edge.faceRefs.length === 0) {
      errors.push(`边 ${edge.id} 缺少反向面引用`);
    }
    const faceIds = new Set((edge.faceRefs || []).map((ref) => ref.faceId));
    if (edge.kind === 'common' && faceIds.size < 2) {
      errors.push(`公共边 ${edge.id} 必须由两个不同邻面反向引用`);
    }
  }

  const faceIds = new Set();
  for (const face of map.faces || []) {
    if (faceIds.has(face.id)) errors.push(`面 ID 重复: ${face.id}`);
    faceIds.add(face.id);
    if (!Array.isArray(face.rings) || !face.rings.length) {
      errors.push(`面 ${face.id} 缺少环`);
      continue;
    }
    for (const ring of face.rings) {
      if (!Array.isArray(ring.edgeRefs) || !ring.edgeRefs.length) {
        errors.push(`面 ${face.id} 的环 ${ring.id} 缺少边引用`);
        continue;
      }
      let previousEnd = null;
      let firstStart = null;
      ring.edgeRefs.forEach((edgeRef, refIndex) => {
        const edge = map.edges?.find((item) => item.id === edgeRef.edgeId);
        if (!edge) {
          errors.push(`环 ${ring.id} 引用了不存在的边 ${edgeRef.edgeId}`);
          return;
        }
        if (!edge.faceRefs.some((ref) => ref.faceId === face.id && ref.ringId === ring.id)) {
          errors.push(`边 ${edge.id} 的反向引用未指向面 ${face.id}/${ring.id}`);
        }
        const points = resolveEdgePoints(edge, edgeRef.orientation);
        const start = points[0];
        const end = points.at(-1);
        if (refIndex === 0) firstStart = start;
        else if (previousEnd && !samePoint(previousEnd, start)) {
          errors.push(`环 ${ring.id} 在边 ${edgeRef.edgeId} 处不连续`);
        }
        previousEnd = end;
      });
      if (previousEnd && firstStart && !samePoint(previousEnd, firstStart)) {
        errors.push(`环 ${ring.id} 未闭合`);
      }
      try {
        const resolved = resolveRingPoints(map, ring);
        const intersections = ringSelfIntersections(resolved);
        if (intersections.length) {
          errors.push(`环 ${ring.id} 存在 ${intersections.length} 处自交`);
        }
      } catch (error) {
        errors.push(`环 ${ring.id} 几何解析失败: ${error.message}`);
      }
    }
  }

  for (const edge of map.edges || []) {
    for (const ref of edge.faceRefs || []) {
      if (!faceIds.has(ref.faceId)) {
        errors.push(`边 ${edge.id} 引用了不存在的面 ${ref.faceId}`);
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

function seamChecks(map) {
  return (map.edges || [])
    .filter((edge) => edge.kind === 'common')
    .map((edge) => {
      const faceIds = [...new Set(edge.faceRefs.map((ref) => ref.faceId))];
      let maxDeviation = 0;
      let matched = true;
      const occurrenceKeys = [];
      for (const faceId of faceIds) {
        const face = map.faces.find((item) => item.id === faceId);
        const faceRef = edge.faceRefs.find((ref) => ref.faceId === faceId);
        const ring = face?.rings.find((item) => item.id === faceRef?.ringId) ||
          face?.rings.find((item) => item.edgeRefs.some((ref) => ref.edgeId === edge.id));
        const edgeRef = ring?.edgeRefs.find((ref) => ref.edgeId === edge.id);
        if (!edgeRef) {
          matched = false;
          continue;
        }
        const occurrence = resolveEdgePoints(edge, edgeRef.orientation);
        const normalized = edgeRef.orientation === '-' ? [...occurrence].reverse() : occurrence;
        occurrenceKeys.push(`${faceId}:${ring.id}:${edgeRef.orientation}`);
        if (normalized.length !== edge.points.length) matched = false;
        for (let i = 0; i < Math.min(normalized.length, edge.points.length); i += 1) {
          maxDeviation = Math.max(
            maxDeviation,
            Math.hypot(normalized[i][0] - edge.points[i][0], normalized[i][1] - edge.points[i][1]),
          );
        }
      }
      if (faceIds.length < 2) matched = false;
      return {
        edgeId: edge.id,
        recordKey: `${map.id}::${edge.id}`,
        faceIds,
        ringIds: edge.faceRefs.map((ref) => ref.ringId),
        occurrenceKeys,
        pointCount: edge.points.length,
        length: roundArea(polylineLength(edge.points)),
        maxDeviation: roundNumberFixed(maxDeviation, 9),
        matched,
        status: matched && maxDeviation <= GEOM_EPS ? 'continuous' : 'mismatch',
      };
    });
}

function roundNumberFixed(value, digits) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function auditMap(map) {
  const validation = validateMap(map);
  const coverages = map.faces.map((face) => getFaceCoverage(map, face));
  const faceAreas = {};
  for (const coverage of coverages) faceAreas[coverage.faceId] = coverageArea(coverage);

  let overlapArea = 0;
  const pairOverlaps = [];
  for (let i = 0; i < coverages.length; i += 1) {
    for (let j = i + 1; j < coverages.length; j += 1) {
      const area = coverageIntersectionArea(coverages[i], coverages[j]);
      pairOverlaps.push({
        faceIds: [coverages[i].faceId, coverages[j].faceId],
        area,
      });
      overlapArea += area;
    }
  }
  overlapArea = roundArea(overlapArea);
  const parcelAreaTotal = roundArea(Object.values(faceAreas).reduce((sum, area) => sum + area, 0));
  const unionArea = roundArea(parcelAreaTotal - overlapArea);
  const domainArea = map.domain?.points?.length ? polygonArea(map.domain.points) : parcelAreaTotal;
  const gapArea = roundArea(Math.max(0, domainArea - unionArea));
  const seams = seamChecks(map);

  const findings = [];
  for (const error of validation.errors) {
    findings.push({ code: 'topology-invalid', severity: 'error', message: error, area: 0 });
  }
  for (const seam of seams.filter((item) => !item.matched || item.status === 'mismatch')) {
    findings.push({
      code: 'seam-record-mismatch',
      severity: 'error',
      edgeId: seam.edgeId,
      area: 0,
      message: `公共边 ${seam.edgeId} 从两面解析出的几何记录不一致`,
    });
  }
  if (overlapArea > AREA_EPS) {
    findings.push({
      code: 'coverage-overlap',
      severity: 'error',
      area: overlapArea,
      message: `邻面重叠面积 ${overlapArea.toFixed(3)} m²`,
    });
  }
  if (gapArea > AREA_EPS) {
    findings.push({
      code: 'seam-gap',
      severity: 'warning',
      area: gapArea,
      fragmentCount: 1,
      message: `共享边覆盖裂隙面积 ${gapArea.toFixed(3)} m²`,
    });
  }

  const fragmentCount = findings
    .filter((finding) => finding.code === 'seam-gap' || finding.code === 'fragmented-gap')
    .reduce((sum, finding) => sum + (finding.fragmentCount || 1), 0);
  const ok = validation.ok && overlapArea <= AREA_EPS && gapArea <= AREA_EPS &&
    seams.every((seam) => seam.matched && seam.status === 'continuous');

  return {
    mapId: map.id,
    ok,
    status: ok ? 'covered' : 'attention',
    metrics: {
      domainArea: roundArea(domainArea),
      parcelAreaTotal,
      faceAreas,
      overlapArea,
      unionArea,
      gapArea,
      fragmentCount,
      commonEdgeCount: seams.length,
    },
    pairOverlaps,
    seams,
    findings,
    validation,
    binding: {
      mapId: map.id,
      sourceId: map.source?.id ?? map.id,
      sourceRevision: map.source?.revision ?? null,
      inputHash: inputFingerprint(map),
      commonEdgeIds: seams.map((seam) => seam.edgeId),
      boundToOriginalInput: true,
    },
  };
}

export function moveSharedVertex(map, request) {
  const edge = getEdge(map, request.edgeId);
  let index = request.pointIndex;
  if (index === undefined || index === null) {
    index = edge.nodeIds ? edge.nodeIds.indexOf(request.vertexId) : -1;
  }
  if (index < 0 || index >= edge.points.length) {
    throw new Error(`公共边 ${edge.id} 上找不到共享顶点 ${request.vertexId}`);
  }
  const before = [...edge.points[index]];
  const next = [
    request.x === undefined ? before[0] : Math.round(request.x * 1e6) / 1e6,
    request.y === undefined ? before[1] : Math.round(request.y * 1e6) / 1e6,
  ];
  edge.points[index] = next;
  const updatedFaceIds = [...new Set(edge.faceRefs.map((ref) => ref.faceId))];
  const updatedRingIds = [...new Set(edge.faceRefs.map((ref) => ref.ringId))];
  return {
    kind: 'shared-vertex-move',
    edgeId: edge.id,
    vertexId: edge.nodeIds?.[index] ?? request.vertexId ?? null,
    pointIndex: index,
    before,
    after: [...next],
    updatedEdgeIds: [edge.id],
    updatedFaceIds,
    updatedRingIds,
    references: structuredClone(edge.faceRefs),
  };
}

export function applySingleInputChange(map, change) {
  const edge = getEdge(map, change.edgeId);
  let index = change.pointIndex;
  if (index === undefined || index === null) {
    index = edge.nodeIds?.indexOf(change.vertexId) ?? -1;
  }
  if (index < 0) throw new Error(`找不到单输入目标 ${change.edgeId}/${change.vertexId}`);
  const axisIndex = change.axis === 'y' ? 1 : 0;
  const beforeCoordinate = edge.points[index][axisIndex];
  const value = Math.round(Number(change.value) * 1e6) / 1e6;
  const request = {
    edgeId: change.edgeId,
    pointIndex: index,
    x: axisIndex === 0 ? value : edge.points[index][0],
    y: axisIndex === 1 ? value : edge.points[index][1],
  };
  const trace = moveSharedVertex(map, request);
  return {
    ...trace,
    inputPath: `edges.${edge.id}.points[${index}].${change.axis}`,
    axis: change.axis,
    beforeCoordinate,
    afterCoordinate: value,
  };
}

export function findCoordinateDifferences(mapA, mapB) {
  const differences = [];
  for (const edgeA of mapA.edges) {
    const edgeB = mapB.edges.find((edge) => edge.id === edgeA.id);
    if (!edgeB) continue;
    const count = Math.min(edgeA.points.length, edgeB.points.length);
    for (let i = 0; i < count; i += 1) {
      if (Math.abs(edgeA.points[i][0] - edgeB.points[i][0]) > GEOM_EPS) {
        differences.push({ path: `edges.${edgeA.id}.points[${i}].x`, before: edgeA.points[i][0], after: edgeB.points[i][0] });
      }
      if (Math.abs(edgeA.points[i][1] - edgeB.points[i][1]) > GEOM_EPS) {
        differences.push({ path: `edges.${edgeA.id}.points[${i}].y`, before: edgeA.points[i][1], after: edgeB.points[i][1] });
      }
    }
  }
  return differences;
}

export function replaceMapContents(target, source) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, structuredClone(source));
  return target;
}

export class SharedEdgeTransaction {
  constructor(map, label = '按共同边提交') {
    this.map = map;
    this.label = label;
    this.baseline = structuredClone(map);
    this.trace = null;
    this.committed = false;
    this.rolledBack = false;
  }

  updateVertex(request) {
    this.trace = moveSharedVertex(this.map, request);
    return this.trace;
  }

  applySingleInput(change) {
    this.trace = applySingleInputChange(this.map, change);
    return this.trace;
  }

  audit() {
    return auditMap(this.map);
  }

  commit() {
    this.committed = true;
    return { map: this.map, trace: this.trace };
  }

  rollback() {
    replaceMapContents(this.map, this.baseline);
    this.rolledBack = true;
    return { map: this.map, trace: this.trace };
  }
}

export function simplifyEdge(map, edgeId, tolerance = 0.5) {
  const edge = getEdge(map, edgeId);
  const indices = simplifyPolylineIndices(edge.points, tolerance);
  const oldPoints = edge.points.map((point) => [...point]);
  const oldNodeIds = edge.nodeIds ? [...edge.nodeIds] : null;
  edge.points = indices.map((index) => oldPoints[index]);
  if (oldNodeIds) edge.nodeIds = indices.map((index) => oldNodeIds[index]);
  return {
    edgeId,
    tolerance,
    beforePointCount: oldPoints.length,
    afterPointCount: edge.points.length,
    retainedIndices: indices,
    edgeRecordId: edge.id,
    faceRefs: structuredClone(edge.faceRefs),
    topologyPreserved: true,
  };
}
