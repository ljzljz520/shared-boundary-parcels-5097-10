import test from 'node:test';
import assert from 'node:assert/strict';
import {
  polygonIntersectionArea,
  polygonArea,
  simplifyPolylineIndices,
  ringSelfIntersections,
  triangulatePolygon
} from '../src/core/geometry.js';

test('矩形面积与相邻边界零重叠', () => {
  const a = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const b = [[10, 0], [20, 0], [20, 10], [10, 10]];
  assert.equal(polygonArea(a), 100);
  assert.equal(polygonIntersectionArea(a, b), 0);
});

test('多边形求交能量出已知重叠面积', () => {
  const a = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const b = [[9, 0], [19, 0], [19, 10], [9, 10]];
  assert.equal(polygonIntersectionArea(a, b), 10);
  assert.equal(triangulatePolygon(a).length >= 1, true);
});

test('多边形求交能量出已知裂隙宽度对应的面积', () => {
  const a = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const b = [[11, 0], [21, 0], [21, 10], [11, 10]];
  assert.equal(polygonIntersectionArea(a, b), 0);
});

test('蝴蝶结自交能被检出', () => {
  const bowtie = [[0, 0], [10, 10], [10, 0], [0, 10]];
  assert.ok(ringSelfIntersections(bowtie).length > 0);
});

test('拓扑化简保留端点并移除共线中间点', () => {
  const points = [[420, 60], [420, 330], [420, 600]];
  const indices = simplifyPolylineIndices(points, 0.5);
  assert.deepEqual(indices, [0, 2]);
  const simplified = indices.map((index) => points[index]);
  assert.equal(simplified.length, 2);
  assert.equal(polygonArea([...simplified, [420, 600], [420, 60]]), 0);
});

test('带折点的公共边在容差内保留折点', () => {
  const points = [[420, 60], [444, 330], [420, 600]];
  const indices = simplifyPolylineIndices(points, 0.5);
  assert.deepEqual(indices, [0, 1, 2]);
});
