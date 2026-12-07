import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  applySingleInputChange,
  auditMap,
  findCoordinateDifferences,
  selectEdgeFromFace,
  SharedEdgeTransaction,
  simplifyEdge
} from '../src/core/topology.js';
import { analyzeParcelExport, auditExportedAdjacentPair } from '../src/core/export.js';
import {
  createProject,
  MemoryStorage,
  restoreProject,
  saveProject
} from '../src/core/persistence.js';

const DEFAULT_SAMPLE = 'dual-zone-exclave.json';
const NARROW_SAMPLE = 'narrow-exclave-edge.json';
const STORAGE_KEY = 'closed-parcel-regression';

async function loadSample(fileName) {
  const url = new URL(`../samples/${fileName}`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

function flattenCoordinates(geojson) {
  return JSON.stringify(geojson);
}

test('回归素材覆盖带飞地双区地图和狭长飞地紧贴边缘', async () => {
  const dual = await loadSample(DEFAULT_SAMPLE);
  const narrow = await loadSample(NARROW_SAMPLE);

  assert.equal(dual.format, 'closed-parcel-map');
  assert.equal(dual.faces.length, 2);
  assert.ok(dual.faces.some((face) => face.rings.some((ring) => ring.id.includes('EXCLAVE'))));
  assert.equal(auditMap(dual).ok, true);

  assert.equal(narrow.id, 'narrow-exclave-edge');
  assert.ok(narrow.description.includes('狭长飞地紧贴边缘'));
  assert.equal(auditMap(narrow).ok, true);

  const narrowContact = narrow.edges.find((edge) => edge.id === 'E_AA_CONTACT');
  assert.equal(narrowContact.kind, 'same-face-contact');
  assert.deepEqual(narrowContact.faceRefs.map((ref) => ref.faceId), ['ZONE_A', 'ZONE_A']);
  assert.equal(narrowContact.points[0][0], narrowContact.points[1][0]);
  assert.equal(narrowContact.points[1][1] - narrowContact.points[0][1], 260);
  const exTop = narrow.edges.find((edge) => edge.id === 'E_EX_TOP');
  const exEast = narrow.edges.find((edge) => edge.id === 'E_EX_EAST');
  assert.equal(exTop.points[1][0] - exTop.points[0][0], 26);
  assert.equal(exEast.points[1][1] - exEast.points[0][1], 260);
});

test('从两个相邻面选取同一公共边必须命中同一条几何记录', async () => {
  for (const fileName of [DEFAULT_SAMPLE, NARROW_SAMPLE]) {
    const map = await loadSample(fileName);
    const commonEdges = map.edges.filter((edge) => edge.kind === 'common');
    assert.ok(commonEdges.length >= 3);

    for (const edge of commonEdges) {
      const fromA = selectEdgeFromFace(map, 'ZONE_A', edge.id);
      const fromB = selectEdgeFromFace(map, 'ZONE_B', edge.id);
      assert.equal(fromA.edge, fromB.edge, `${fileName}:${edge.id} 不是同一对象记录`);
      assert.equal(fromA.edge.id, edge.id);
      assert.equal(fromB.edge.id, edge.id);
      assert.deepEqual(fromA.edge.points, fromB.edge.points);
      assert.equal(fromA.recordKey, fromB.recordKey);
      assert.equal(fromA.edge.faceRefs.length, 2);
    }

    const mainId = map.ui.defaultEdgeId;
    const mainA = selectEdgeFromFace(map, 'ZONE_A', mainId);
    const mainB = selectEdgeFromFace(map, 'ZONE_B', mainId);
    assert.equal(mainA.edge, mainB.edge);
    assert.equal(mainA.edge.kind, 'common');
  }
});

test('公共边在文档中只存储一次并被两面反向引用', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const ids = map.edges.map((edge) => edge.id);
  assert.equal(new Set(ids).size, ids.length);

  const mainEdge = map.edges.find((edge) => edge.id === 'E_MAIN_AB');
  assert.equal(mainEdge, map.edges.find((edge) => edge.id === 'E_MAIN_AB'));
  assert.deepEqual(mainEdge.faceRefs.map((ref) => [ref.faceId, ref.ringId]), [
    ['ZONE_A', 'A_MAIN'],
    ['ZONE_B', 'B_MAIN']
  ]);

  const aRing = map.faces[0].rings.find((ring) => ring.id === 'A_MAIN');
  const bRing = map.faces[1].rings.find((ring) => ring.id === 'B_MAIN');
  assert.ok(aRing.edgeRefs.some((ref) => ref.edgeId === 'E_MAIN_AB' && ref.orientation === '+'));
  assert.ok(bRing.edgeRefs.some((ref) => ref.edgeId === 'E_MAIN_AB' && ref.orientation === '-'));
});

test('狭长飞地紧贴边缘时邻区之间不产生碎缝', async () => {
  const map = await loadSample(NARROW_SAMPLE);
  const audit = auditMap(map);
  const exported = auditExportedAdjacentPair(map);

  assert.equal(audit.ok, true);
  assert.equal(audit.metrics.overlapArea, 0);
  assert.equal(audit.metrics.gapArea, 0);
  assert.equal(audit.metrics.fragmentCount, 0);
  assert.ok(audit.seams.every((seam) => seam.matched && seam.maxDeviation === 0));
  assert.equal(exported.analysis.ok, true);
  assert.equal(exported.analysis.overlapArea, 0);
  assert.equal(exported.analysis.gapArea, 0);
});

test('只改共享顶点后导出两块相邻地，面积统计正确并追溯同步邻面', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const beforeAudit = auditMap(map);
  const transaction = new SharedEdgeTransaction(map, '回归：只改 E_MAIN_AB 的 V_MAIN');

  const trace = transaction.updateVertex({
    edgeId: 'E_MAIN_AB',
    vertexId: 'V_MAIN',
    x: 444,
    y: 330
  });
  const pendingAudit = transaction.audit();
  assert.equal(pendingAudit.ok, true, JSON.stringify(pendingAudit.validation.errors));
  transaction.commit();

  const afterAudit = auditMap(map);
  const exported = auditExportedAdjacentPair(map);

  assert.equal(afterAudit.ok, true);
  assert.equal(afterAudit.metrics.overlapArea, 0);
  assert.equal(afterAudit.metrics.gapArea, 0);
  assert.equal(afterAudit.metrics.fragmentCount, 0);
  assert.equal(exported.analysis.overlapArea, 0);
  assert.equal(exported.analysis.gapArea, 0);
  assert.equal(exported.exported.features.length, 2);

  assert.deepEqual(trace.updatedEdgeIds, ['E_MAIN_AB']);
  assert.deepEqual(trace.updatedFaceIds.sort(), ['ZONE_A', 'ZONE_B']);
  assert.deepEqual(trace.updatedRingIds.sort(), ['A_MAIN', 'B_MAIN']);
  assert.equal(trace.before[0], 420);
  assert.equal(trace.after[0], 444);

  const areaDelta = 0.5 * 540 * (444 - 420);
  assert.equal(afterAudit.metrics.faceAreas.ZONE_A,
    beforeAudit.metrics.faceAreas.ZONE_A + areaDelta);
  assert.equal(afterAudit.metrics.faceAreas.ZONE_B,
    beforeAudit.metrics.faceAreas.ZONE_B - areaDelta);
  assert.match(flattenCoordinates(exported.exported), /444/);
});

test('无效共享顶点修改触发整体回滚，不留下半提交邻面', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const transaction = new SharedEdgeTransaction(map, '回归：制造自交的越界共享顶点');
  transaction.updateVertex({ edgeId: 'E_MAIN_AB', vertexId: 'V_MAIN', x: 1000, y: 330 });
  const invalidAudit = auditMap(map);
  assert.equal(invalidAudit.ok, false);
  assert.ok(invalidAudit.validation.errors.some((message) => message.includes('自交')));

  transaction.rollback();
  const restoredAudit = auditMap(map);
  const vertex = map.edges.find((edge) => edge.id === 'E_MAIN_AB').points[1];
  assert.deepEqual(vertex, [420, 330]);
  assert.equal(restoredAudit.ok, true);
  assert.equal(restoredAudit.metrics.overlapArea, 0);
  assert.equal(restoredAudit.metrics.gapArea, 0);
});

test('保存并恢复封闭地块项目后拓扑与原始输入绑定保持一致', async () => {
  const original = await loadSample(DEFAULT_SAMPLE);
  const edited = structuredClone(original);
  const trace = applySingleInputChange(edited, {
    edgeId: 'E_MAIN_AB',
    vertexId: 'V_MAIN',
    axis: 'x',
    value: 448
  });

  const storage = new MemoryStorage();
  const project = createProject(edited, { originalInput: original });
  project.selection = {
    faceId: 'ZONE_A',
    edgeId: 'E_MAIN_AB',
    vertex: { edgeId: 'E_MAIN_AB', vertexId: 'V_MAIN' },
    lastTrace: trace
  };
  saveProject(storage, STORAGE_KEY, project);

  const restored = restoreProject(storage, STORAGE_KEY);
  assert.ok(restored);
  assert.equal(restored.format, 'closed-parcel-project');
  assert.deepEqual(restored.map, edited);
  assert.deepEqual(restored.originalInput, original);
  assert.equal(restored.selection.edgeId, 'E_MAIN_AB');

  const audit = auditMap(restored.map);
  assert.equal(audit.ok, true);
  assert.equal(audit.metrics.overlapArea, 0);
  assert.equal(audit.metrics.gapArea, 0);

  const fromA = selectEdgeFromFace(restored.map, 'ZONE_A', 'E_MAIN_AB');
  const fromB = selectEdgeFromFace(restored.map, 'ZONE_B', 'E_MAIN_AB');
  assert.equal(fromA.edge, fromB.edge);
  assert.equal(audit.binding.sourceRevision, original.source.revision);
});

test('再次载入示例时共享边缝隙绑定的仍是原先输入', async () => {
  const firstLoad = await loadSample(DEFAULT_SAMPLE);
  const reloaded = await loadSample(DEFAULT_SAMPLE);
  const firstAudit = auditMap(firstLoad);
  const reloadAudit = auditMap(reloaded);

  assert.deepEqual(reloaded, firstLoad);
  assert.equal(reloaded.source.id, 'sample-dual-zone-exclave-v1');
  assert.equal(reloaded.source.revision, 'sample-input-2026-12-07-01');
  assert.equal(reloadAudit.binding.inputHash, firstAudit.binding.inputHash);
  assert.deepEqual(reloadAudit.binding.commonEdgeIds, firstAudit.binding.commonEdgeIds);

  const reloadedA = selectEdgeFromFace(reloaded, 'ZONE_A', 'E_MAIN_AB');
  const reloadedB = selectEdgeFromFace(reloaded, 'ZONE_B', 'E_MAIN_AB');
  assert.equal(reloadedA.edge, reloadedB.edge);
  assert.deepEqual(reloadedA.edge.points, firstLoad.edges.find((e) => e.id === 'E_MAIN_AB').points);
  assert.equal(reloadAudit.metrics.gapArea, 0);
});

test('只改双区地图一处输入时可并排核对且差异路径唯一', async () => {
  const baseline = await loadSample(DEFAULT_SAMPLE);
  const current = structuredClone(baseline);
  const trace = applySingleInputChange(current, {
    edgeId: 'E_MAIN_AB',
    vertexId: 'V_MAIN',
    axis: 'x',
    value: 444
  });
  const differences = findCoordinateDifferences(baseline, current);
  const baselineAudit = auditMap(baseline);
  const currentAudit = auditMap(current);

  assert.equal(differences.length, 1);
  assert.equal(differences[0].path, 'edges.E_MAIN_AB.points[1].x');
  assert.equal(differences[0].before, 420);
  assert.equal(differences[0].after, 444);
  assert.equal(trace.inputPath, 'edges.E_MAIN_AB.points[1].x');
  assert.deepEqual(trace.updatedFaceIds.sort(), ['ZONE_A', 'ZONE_B']);
  assert.equal(baselineAudit.ok, true);
  assert.equal(currentAudit.ok, true);
  assert.equal(baselineAudit.metrics.gapArea, 0);
  assert.equal(currentAudit.metrics.gapArea, 0);
  assert.equal(currentAudit.metrics.overlapArea, 0);
  assert.notEqual(baselineAudit.binding.inputHash, currentAudit.binding.inputHash);
});

test('狭长飞地单输入修改后仍无碎缝且面积转移精确', async () => {
  const baseline = await loadSample(NARROW_SAMPLE);
  const current = structuredClone(baseline);
  const before = auditMap(baseline);
  applySingleInputChange(current, {
    edgeId: 'E_AB_TOP',
    vertexId: 'V_NARROW',
    axis: 'x',
    value: 320
  });
  const after = auditMap(current);
  const differences = findCoordinateDifferences(baseline, current);

  assert.equal(differences.length, 1);
  assert.equal(after.ok, true);
  assert.equal(after.metrics.gapArea, 0);
  assert.equal(after.metrics.overlapArea, 0);
  assert.equal(after.metrics.fragmentCount, 0);
  assert.equal(after.metrics.faceAreas.ZONE_A, before.metrics.faceAreas.ZONE_A + 1200);
  assert.equal(after.metrics.faceAreas.ZONE_B, before.metrics.faceAreas.ZONE_B - 1200);
});

test('拓扑化简保留公共边记录、反向引用和覆盖拓扑', async () => {
  for (const [fileName, edgeId, expectedBefore] of [
    [DEFAULT_SAMPLE, 'E_MAIN_AB', 3],
    [NARROW_SAMPLE, 'E_AB_TOP', 3]
  ]) {
    const map = await loadSample(fileName);
    const result = simplifyEdge(map, edgeId, 0.5);
    assert.equal(result.beforePointCount, expectedBefore);
    assert.equal(result.afterPointCount, 2);
    assert.equal(result.edgeRecordId, edgeId);
    assert.equal(result.faceRefs.length, 2);

    const audit = auditMap(map);
    assert.equal(audit.ok, true, JSON.stringify(audit.validation.errors));
    assert.equal(audit.metrics.overlapArea, 0);
    assert.equal(audit.metrics.gapArea, 0);

    const fromA = selectEdgeFromFace(map, 'ZONE_A', edgeId);
    const fromB = selectEdgeFromFace(map, 'ZONE_B', edgeId);
    assert.equal(fromA.edge, fromB.edge);
    assert.equal(auditExportedAdjacentPair(map).analysis.ok, true);
  }
});

test('导出成图分析能统计已知重叠和裂隙面积', () => {
  const adjacent = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { faceId: 'A' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] } },
      { type: 'Feature', properties: { faceId: 'B' }, geometry: { type: 'Polygon', coordinates: [[[10, 0], [20, 0], [20, 10], [10, 10], [10, 0]]] } }
    ]
  };
  const domain = [[0, 0], [20, 0], [20, 10], [0, 10]];
  const adjacentResult = analyzeParcelExport(adjacent, domain);
  assert.equal(adjacentResult.overlapArea, 0);
  assert.equal(adjacentResult.gapArea, 0);
  assert.equal(adjacentResult.ok, true);

  const gapMap = {
    ...adjacent,
    features: [
      adjacent.features[0],
      { type: 'Feature', properties: { faceId: 'B' }, geometry: { type: 'Polygon', coordinates: [[[11, 0], [21, 0], [21, 10], [11, 10], [11, 0]]] } }
    ]
  };
  const gapDomain = [[0, 0], [21, 0], [21, 10], [0, 10]];
  const gapResult = analyzeParcelExport(gapMap, gapDomain);
  assert.equal(gapResult.overlapArea, 0);
  assert.equal(gapResult.gapArea, 10);

  const overlapMap = {
    ...adjacent,
    features: [
      adjacent.features[0],
      { type: 'Feature', properties: { faceId: 'B' }, geometry: { type: 'Polygon', coordinates: [[[9, 0], [19, 0], [19, 10], [9, 10], [9, 0]]] } }
    ]
  };
  const overlapResult = analyzeParcelExport(overlapMap, domain);
  assert.equal(overlapResult.overlapArea, 10);
  assert.equal(overlapResult.gapArea, 10);
  assert.equal(overlapResult.ok, false);
});
