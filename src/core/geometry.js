export const GEOM_EPS = 1e-8;
export const AREA_EPS = 1e-6;

export function samePoint(a, b, eps = GEOM_EPS) {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

export function cross(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

export function signedArea(points) {
  let twice = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return twice / 2;
}

export function polygonArea(points) {
  return Math.abs(signedArea(points));
}

export function roundNumber(value, digits = 6) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function roundArea(value) {
  return roundNumber(Math.max(0, value), 6);
}

export function boundingBox(points) {
  if (!points.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function polylineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return length;
}

function onSegment(a, b, p, eps = GEOM_EPS) {
  return Math.abs(cross(a, b, p)) <= eps &&
    p[0] >= Math.min(a[0], b[0]) - eps &&
    p[0] <= Math.max(a[0], b[0]) + eps &&
    p[1] >= Math.min(a[1], b[1]) - eps &&
    p[1] <= Math.max(a[1], b[1]) + eps;
}

export function segmentsIntersect(a, b, c, d, eps = GEOM_EPS) {
  const o1 = cross(a, b, c);
  const o2 = cross(a, b, d);
  const o3 = cross(c, d, a);
  const o4 = cross(c, d, b);
  if (Math.abs(o1) <= eps && onSegment(a, b, c, eps)) return true;
  if (Math.abs(o2) <= eps && onSegment(a, b, d, eps)) return true;
  if (Math.abs(o3) <= eps && onSegment(c, d, a, eps)) return true;
  if (Math.abs(o4) <= eps && onSegment(c, d, b, eps)) return true;
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
    ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
}

export function ringSelfIntersections(points) {
  const clean = closeRing(points);
  const segments = [];
  for (let i = 0; i < clean.length - 1; i += 1) {
    segments.push([clean[i], clean[i + 1]]);
  }
  const hits = [];
  for (let i = 0; i < segments.length; i += 1) {
    for (let j = i + 1; j < segments.length; j += 1) {
      if (j === i + 1 || (i === 0 && j === segments.length - 1)) continue;
      const [a, b] = segments[i];
      const [c, d] = segments[j];
      if (segmentsIntersect(a, b, c, d)) {
        hits.push({ segmentIndexes: [i, j], points: [a, b, c, d] });
      }
    }
  }
  return hits;
}

export function closeRing(points) {
  const result = points.map((p) => [...p]);
  if (result.length > 1 && samePoint(result[0], result[result.length - 1])) result.pop();
  result.push([...result[0]]);
  return result;
}

export function stripCollinear(points, eps = 1e-7) {
  let result = points.map((p) => [...p]);
  if (result.length > 1 && samePoint(result[0], result[result.length - 1])) result.pop();
  let changed = true;
  while (changed && result.length > 3) {
    changed = false;
    for (let i = 0; i < result.length; i += 1) {
      const prev = result[(i - 1 + result.length) % result.length];
      const cur = result[i];
      const next = result[(i + 1) % result.length];
      if (Math.abs(cross(prev, cur, next)) <= eps && onSegment(prev, next, cur, eps)) {
        result.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return result;
}

export function pointToSegmentDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function simplifyPolylineIndices(points, tolerance) {
  if (points.length < 3) return points.map((_, index) => index);
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop();
    let maxDistance = -1;
    let farthest = -1;
    for (let i = start + 1; i < end; i += 1) {
      const distance = pointToSegmentDistance(points[i], points[start], points[end]);
      if (distance > maxDistance) {
        maxDistance = distance;
        farthest = i;
      }
    }
    if (farthest !== -1 && maxDistance > tolerance) {
      keep.add(farthest);
      stack.push([start, farthest], [farthest, end]);
    }
  }
  return [...keep].sort((a, b) => a - b);
}

function pointInTriangle(p, triangle, eps = GEOM_EPS) {
  const [a, b, c] = triangle;
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const hasNegative = d1 < -eps || d2 < -eps || d3 < -eps;
  const hasPositive = d1 > eps || d2 > eps || d3 > eps;
  return !(hasNegative && hasPositive);
}

export function triangulatePolygon(inputPoints) {
  const points = stripCollinear(inputPoints);
  if (points.length < 3) return [];
  const orientation = Math.sign(signedArea(points)) || 1;
  const triangles = [];
  let guard = 0;
  while (points.length > 3 && guard < 10000) {
    guard += 1;
    let earIndex = -1;
    for (let i = 0; i < points.length; i += 1) {
      const prevIndex = (i - 1 + points.length) % points.length;
      const nextIndex = (i + 1) % points.length;
      const prev = points[prevIndex];
      const cur = points[i];
      const next = points[nextIndex];
      if (orientation * cross(prev, cur, next) < -GEOM_EPS) continue;
      const triangle = [prev, cur, next];
      let blocked = false;
      for (let j = 0; j < points.length; j += 1) {
        if (j === i || j === prevIndex || j === nextIndex) continue;
        if (pointInTriangle(points[j], triangle)) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        earIndex = i;
        break;
      }
    }
    if (earIndex === -1) {
      for (let i = 0; i < points.length; i += 1) {
        const prev = points[(i - 1 + points.length) % points.length];
        const next = points[(i + 1) % points.length];
        if (orientation * cross(prev, points[i], next) >= -GEOM_EPS) {
          earIndex = i;
          break;
        }
      }
    }
    if (earIndex === -1) throw new Error('无法对简单多边形执行三角化');
    const prev = points[(earIndex - 1 + points.length) % points.length];
    const cur = points[earIndex];
    const next = points[(earIndex + 1) % points.length];
    triangles.push([[...prev], [...cur], [...next]]);
    points.splice(earIndex, 1);
  }
  if (points.length === 3) triangles.push(points.map((p) => [...p]));
  return triangles;
}

function segmentLineIntersection(p1, p2, p3, p4) {
  const x1 = p1[0];
  const y1 = p1[1];
  const x2 = p2[0];
  const y2 = p2[1];
  const x3 = p3[0];
  const y3 = p3[1];
  const x4 = p4[0];
  const y4 = p4[1];
  const denominator = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denominator) < GEOM_EPS) return [...p2];
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denominator;
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
}

function insideHalfPlane(p, a, b, ccw) {
  const value = cross(a, b, p);
  return ccw ? value >= -GEOM_EPS : value <= GEOM_EPS;
}

function clipConvexPolygon(subject, clip) {
  if (subject.length < 3 || clip.length < 3) return [];
  const clipOrientation = Math.sign(signedArea(clip)) || 1;
  const clipPoints = clipOrientation > 0 ? clip.map((p) => [...p]) : [...clip].reverse();
  let output = subject.map((p) => [...p]);
  for (let i = 0; i < clipPoints.length; i += 1) {
    const a = clipPoints[i];
    const b = clipPoints[(i + 1) % clipPoints.length];
    const input = output;
    output = [];
    if (!input.length) break;
    let start = input[input.length - 1];
    for (const end of input) {
      const startInside = insideHalfPlane(start, a, b, true);
      const endInside = insideHalfPlane(end, a, b, true);
      if (endInside) {
        if (!startInside) output.push(segmentLineIntersection(start, end, a, b));
        output.push([...end]);
      } else if (startInside) {
        output.push(segmentLineIntersection(start, end, a, b));
      }
      start = end;
    }
  }
  return output;
}

export function triangleIntersectionArea(triangleA, triangleB) {
  const clipped = clipConvexPolygon(triangleA, triangleB);
  if (clipped.length < 3) return 0;
  return roundArea(polygonArea(clipped));
}

export function polygonIntersectionArea(polygonA, polygonB) {
  const trianglesA = triangulatePolygon(polygonA);
  const trianglesB = triangulatePolygon(polygonB);
  let total = 0;
  for (const triangleA of trianglesA) {
    for (const triangleB of trianglesB) {
      total += triangleIntersectionArea(triangleA, triangleB);
    }
  }
  return roundArea(total);
}

export function averagePoint(points) {
  if (!points.length) return [0, 0];
  const sum = points.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1]], [0, 0]);
  return [sum[0] / points.length, sum[1] / points.length];
}
