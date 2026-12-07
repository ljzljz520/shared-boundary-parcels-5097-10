import {
  coverageArea,
  coverageIntersectionArea,
  getFace,
  resolveRingPoints
} from './topology.js';
import { polygonArea, roundArea } from './geometry.js';

function closedRing(points) {
  const ring = points.map((point) => [Math.round(point[0] * 1e6) / 1e6, Math.round(point[1] * 1e6) / 1e6]);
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

export function exportFaceGeoJSON(map, faceId) {
  const face = getFace(map, faceId);
  const rings = face.rings.map((ring) => ({
    id: ring.id,
    role: ring.role || 'outer',
    coordinates: closedRing(resolveRingPoints(map, ring)),
  }));
  const outers = rings.filter((ring) => ring.role !== 'hole');
  const holes = rings.filter((ring) => ring.role === 'hole');
  const sharedEdgeIds = [...new Set(
    face.rings.flatMap((ring) => ring.edgeRefs.map((ref) => ref.edgeId)),
  )];

  let geometry;
  if (outers.length === 1) {
    geometry = {
      type: 'Polygon',
      coordinates: [
        outers[0].coordinates,
        ...holes.map((hole) => hole.coordinates),
      ],
    };
  } else {
    const polygons = outers.map((outer) => {
      const assignedHoles = holes.filter((hole) => {
        const center = hole.coordinates[Math.floor(hole.coordinates.length / 2)];
        return ringContainsPoint(outer.coordinates, center);
      });
      return [outer.coordinates, ...assignedHoles.map((hole) => hole.coordinates)];
    });
    geometry = { type: 'MultiPolygon', coordinates: polygons };
  }

  return {
    type: 'Feature',
    properties: {
      mapId: map.id,
      faceId: face.id,
      name: face.name,
      color: face.color || null,
      sourceRevision: map.source?.revision ?? null,
      edgeIds: sharedEdgeIds,
      exportedAt: new Date().toISOString(),
    },
    geometry,
  };
}

export function exportAdjacentPair(map) {
  const features = map.faces.map((face) => exportFaceGeoJSON(map, face.id));
  return {
    type: 'FeatureCollection',
    name: `${map.id}-adjacent-parcels`,
    properties: {
      mapId: map.id,
      sourceRevision: map.source?.revision ?? null,
      sharedEdgeIds: map.edges.filter((edge) => edge.kind === 'common').map((edge) => edge.id),
    },
    features,
  };
}

export function geoJsonFeatureCoverage(feature) {
  const geometry = feature.geometry;
  const polygons = geometry?.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry?.type === 'MultiPolygon'
      ? geometry.coordinates
      : [];
  const outers = [];
  const holes = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || !polygon.length) continue;
    outers.push(polygon[0].map((p) => [...p]));
    for (let i = 1; i < polygon.length; i += 1) {
      holes.push(polygon[i].map((p) => [...p]));
    }
  }
  return {
    faceId: feature.properties?.faceId ?? feature.id ?? 'unknown',
    name: feature.properties?.name ?? feature.properties?.faceId ?? '未命名面',
    outers,
    holes,
  };
}

export function analyzeParcelExport(geojson, domainPoints = null) {
  const features = geojson.features || [];
  const coverages = features.map(geoJsonFeatureCoverage);
  const faceAreas = Object.fromEntries(coverages.map((coverage) => [coverage.faceId, coverageArea(coverage)]));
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
  const totalArea = roundArea(Object.values(faceAreas).reduce((sum, area) => sum + area, 0));
  const unionArea = roundArea(totalArea - overlapArea);
  const domainArea = domainPoints?.length ? polygonArea(domainPoints) : totalArea;
  const gapArea = roundArea(Math.max(0, domainArea - unionArea));
  return {
    faceAreas,
    overlapArea,
    unionArea,
    domainArea: roundArea(domainArea),
    gapArea,
    fragmentCount: gapArea > 1e-6 ? 1 : 0,
    pairOverlaps,
    ok: overlapArea <= 1e-6 && gapArea <= 1e-6,
  };
}

export function auditExportedAdjacentPair(map) {
  const exported = exportAdjacentPair(map);
  const result = analyzeParcelExport(exported, map.domain?.points);
  const trace = {
    exportedFaceIds: exported.features.map((feature) => feature.properties.faceId),
    synchronizedEdgeIds: map.edges.filter((edge) => edge.kind === 'common').map((edge) => edge.id),
    reverseReferences: map.edges
      .filter((edge) => edge.kind === 'common')
      .map((edge) => ({ edgeId: edge.id, faceIds: edge.faceRefs.map((ref) => ref.faceId) })),
  };
  return { exported, analysis: result, trace };
}
