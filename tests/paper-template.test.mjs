import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  SEAM_ALLOWANCE_MODES,
  buildParcelPaperTemplate,
  exportPaperProof,
  exportPaperTemplateGeoJSON,
  originalParcelShares,
  paperPieceCoverage,
  pressPaperTemplate,
  runParcelPaperTemplatePress
} from '../src/core/paperTemplate.js';
import {
  auditMap,
  coverageArea,
  inputFingerprint,
  selectEdgeFromFace
} from '../src/core/topology.js';
import { analyzeParcelExport, geoJsonFeatureCoverage } from '../src/core/export.js';

const DEFAULT_SAMPLE = 'dual-zone-exclave.json';
const NARROW_SAMPLE = 'narrow-exclave-edge.json';
const WIDTH = 5;

async function loadSample(fileName) {
  const url = new URL(`../samples/${fileName}`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

function ringPoints(piece, ringId) {
  return piece.rings.find((ring) => ring.ringId === ringId)?.points ?? [];
}

test('地块邻界的拼纸模具：修好翻转版面后两个拼块都吃缝的问题，成套压合结果验边', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const { template, press } = runParcelPaperTemplatePress(map, {
    mode: SEAM_ALLOWANCE_MODES.INNER,
    allowanceWidth: WIDTH
  });

  const pieceA = template.pieces.find((piece) => piece.faceId === 'ZONE_A');
  const pieceB = template.pieces.find((piece) => piece.faceId === 'ZONE_B');
  const aMain = ringPoints(pieceA, 'A_MAIN');
  const bMain = ringPoints(pieceB, 'B_MAIN');

  // 乙区以 '-' 反向引用 E_MAIN_AB（翻转版面）；两件的落刀点必须分居原缝两侧。
  assert.ok(aMain.some(([x, y]) => x === 415 && y === 330), '甲区应沿自己材料一侧落刀 x=415');
  assert.ok(bMain.some(([x, y]) => x === 425 && y === 330), '乙区翻转后仍应沿自己材料一侧落刀 x=425');
  assert.ok(!aMain.some(([x]) => x === 425) && !bMain.some(([x]) => x === 415),
    '两件不得切到同一条缝上（吃缝回归）');

  // 成套压合结果验边：两条邻面都命中同一公共边记录，余隙精确等于 2 × 宽度 × 公共边总长。
  assert.equal(press.edgesValidated, true);
  assert.ok(template.trace.edges.every((entry) => entry.validated && entry.picks.length === 2));
  assert.equal(press.clearanceArea, 12000); // 2 × 5m × (540 + 660) m
  assert.equal(press.overlapArea, 0);
  assert.equal(press.ok, false);
  assert.equal(press.pieceAreas.ZONE_A, 206700); // 212600 - (1200×5 - 4×5²)
  assert.equal(press.pieceAreas.ZONE_B, 256500); // 262600 - (1200×5 + 4×5²)
});

test('地块邻界的拼纸模具：两块都沿内缘切会松动，都沿外缘切在狭长街角叠压', async () => {
  const map = await loadSample(NARROW_SAMPLE);

  const inner = runParcelPaperTemplatePress(map, { mode: 'inner', allowanceWidth: WIDTH });
  assert.equal(inner.press.overlapArea, 0);
  assert.equal(inner.press.clearanceArea, 5870); // 2×5×592 - 2×5²（贴边接触段拐角）
  assert.equal(inner.press.ok, false);
  assert.ok(inner.press.findings.some((finding) => finding.code === 'paper-clearance'));

  const outer = runParcelPaperTemplatePress(map, { mode: 'outer', allowanceWidth: WIDTH });
  assert.equal(outer.press.clearanceArea, 0);
  assert.equal(outer.press.overlapArea, 5970); // 甲件越界 3010 + 乙件越界 2960
  assert.equal(outer.press.ok, false);
  assert.ok(outer.press.findings.some((finding) => finding.code === 'paper-overlap'));
});

test('地块邻界的拼纸模具：印面宽度不能只看某一片，须对照原份额', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);

  // 甲内切、乙外切时两件恰好拼合，成套压合全绿；
  // 单看压合结果或任何一片都发现不了 5m 印面漂移，只有对照原份额才能看穿。
  const mixed = runParcelPaperTemplatePress(map, {
    allowanceWidth: WIDTH,
    faceModes: { ZONE_A: 'inner', ZONE_B: 'outer' }
  });
  assert.equal(mixed.press.clearanceArea, 0);
  assert.equal(mixed.press.overlapArea, 0);
  assert.equal(mixed.press.ok, true);
  assert.equal(mixed.press.sharesBalanced, false);
  assert.equal(mixed.press.shares.ZONE_A.delta, -5900);
  assert.equal(mixed.press.shares.ZONE_B.delta, 5900);
  assert.ok(mixed.press.findings.some((finding) => finding.code === 'paper-share-occupied'));
});

test('地块邻界的拼纸模具：从错件逆查公共边记录', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const { press } = runParcelPaperTemplatePress(map, { mode: 'inner', allowanceWidth: WIDTH });
  assert.equal(press.ok, false, '错件压合必须暴露余隙');

  const findings = Object.fromEntries(press.edgeFindings.map((finding) => [finding.edgeId, finding]));
  assert.deepEqual(Object.keys(findings).sort(), ['E_EX_BOTTOM', 'E_EX_EAST', 'E_EX_TOP', 'E_EX_WEST', 'E_MAIN_AB']);
  for (const finding of Object.values(findings)) {
    assert.deepEqual(finding.faceIds, ['ZONE_A', 'ZONE_B']);
    assert.equal(finding.effect, 'clearance');
    assert.equal(finding.validated, true);
  }
  assert.equal(findings.E_MAIN_AB.clearanceEstimate, 5400); // 2 × 5 × 540
  assert.equal(findings.E_EX_TOP.clearanceEstimate, 700); // 2 × 5 × 70
  assert.equal(findings.E_EX_EAST.clearanceEstimate, 2600); // 2 × 5 × 260
  assert.equal(findings.E_EX_BOTTOM.clearanceEstimate, 700);
  assert.equal(findings.E_EX_WEST.clearanceEstimate, 2600);
  const estimated = Object.values(findings).reduce((sum, finding) => sum + finding.clearanceEstimate, 0);
  assert.equal(estimated, press.clearanceArea, '逆查到每条公共边的余隙须与成套压合总量一致');
});

test('地块邻界的拼纸模具：内侧留刀缝走通真实入口，外侧留刀缝复查取件时的依据', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const fingerprintBefore = inputFingerprint(map);

  // 真实入口：与制图编辑共用同一条 runParcelPaperTemplatePress 通路。
  const inner = runParcelPaperTemplatePress(map, { mode: 'inner', allowanceWidth: WIDTH });
  assert.equal(inner.template.kind, 'parcel-paper-template');
  assert.equal(inner.press.clearanceArea, 12000);

  // 外侧留刀缝复查取件依据：两个邻面仍命中同一条公共边记录，反向引用原样入册。
  const outer = runParcelPaperTemplatePress(map, { mode: 'outer', allowanceWidth: WIDTH });
  const traceByEdge = Object.fromEntries(outer.template.trace.edges.map((entry) => [entry.edgeId, entry]));
  for (const edge of map.edges.filter((item) => item.kind === 'common')) {
    const fromA = selectEdgeFromFace(map, 'ZONE_A', edge.id);
    const fromB = selectEdgeFromFace(map, 'ZONE_B', edge.id);
    assert.equal(fromA.edge, fromB.edge, `${edge.id} 取件必须命中同一记录`);
    const traceEdge = traceByEdge[edge.id];
    assert.ok(traceEdge, `${edge.id} 应进入模具追溯`);
    assert.deepEqual(traceEdge.faceRefs, edge.faceRefs, '取件依据（反向引用）不得被改写');
    assert.equal(traceEdge.picks.length, 2);
    assert.ok(traceEdge.picks.every((pick) => pick.offsetSide === 'exterior'));
  }
  assert.equal(inputFingerprint(map), fingerprintBefore, '查册不得惊动公共边记录');
});

test('地块邻界的拼纸模具：在现有实现中留下内侧留刀缝的失败轨迹', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const { template, press } = runParcelPaperTemplatePress(map, { mode: 'inner', allowanceWidth: WIDTH });

  const exported = exportPaperTemplateGeoJSON(template, press);
  const analysis = analyzeParcelExport(exported, map.domain.points);
  const failureTrace = { press, analysis };

  // 现有实现（analyzeParcelExport）对同一份导出给出失败轨迹。
  assert.equal(failureTrace.analysis.ok, false);
  assert.equal(failureTrace.analysis.gapArea, 12000);
  assert.equal(failureTrace.analysis.overlapArea, 0);
  assert.equal(failureTrace.analysis.fragmentCount, 1);
  assert.ok(failureTrace.press.findings.some((finding) =>
    finding.code === 'paper-clearance' && finding.area === 12000));
  assert.equal(exported.properties.press.clearanceArea, 12000);
});

test('地块邻界的拼纸模具：以拼成的地块余隙验收这笔委托', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);

  const bare = runParcelPaperTemplatePress(map, { mode: 'none', allowanceWidth: 0 });
  assert.equal(bare.press.clearanceArea, 0);
  assert.equal(bare.press.overlapArea, 0);
  assert.equal(bare.press.ok, true);
  assert.equal(bare.press.sharesBalanced, true);

  const inner = runParcelPaperTemplatePress(map, { mode: 'inner', allowanceWidth: WIDTH });
  assert.equal(inner.press.clearanceArea, 12000);
  assert.equal(inner.press.overlapArea, 0);

  const half = runParcelPaperTemplatePress(map, { mode: 'inner', allowanceWidth: WIDTH / 2 });
  assert.equal(half.press.clearanceArea, 6000, '余隙随印面宽度线性变化');

  const outer = runParcelPaperTemplatePress(map, { mode: 'outer', allowanceWidth: WIDTH });
  assert.equal(outer.press.overlapArea, 12000);
  assert.equal(outer.press.clearanceArea, 0);
});

test('地块邻界的拼纸模具：导出余隙结果、撤掉内侧留刀缝再导出、结合外侧留刀缝验算两件差别', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);

  const inner = runParcelPaperTemplatePress(map, { mode: 'inner', allowanceWidth: WIDTH });
  const innerExport = exportPaperTemplateGeoJSON(inner.template, inner.press);
  assert.equal(innerExport.properties.press.clearanceArea, 12000);
  const innerAreas = Object.fromEntries(innerExport.features.map((feature) => [
    feature.properties.faceId,
    coverageArea(geoJsonFeatureCoverage(feature))
  ]));
  assert.equal(innerAreas.ZONE_A, 206700);
  assert.equal(innerAreas.ZONE_B, 256500);

  // 撤掉内侧留刀缝再导出：两块回到原份额，余隙归零。
  const bare = runParcelPaperTemplatePress(map, { mode: 'none', allowanceWidth: 0 });
  const bareExport = exportPaperTemplateGeoJSON(bare.template, bare.press);
  assert.equal(bareExport.properties.press.clearanceArea, 0);
  const bareAreas = Object.fromEntries(bareExport.features.map((feature) => [
    feature.properties.faceId,
    coverageArea(geoJsonFeatureCoverage(feature))
  ]));
  assert.equal(bareAreas.ZONE_A, 212600);
  assert.equal(bareAreas.ZONE_B, 262600);

  // 结合外侧留刀缝的记录验算两件差别：外切件与内切件之差恰为成套余隙/叠压。
  const outer = runParcelPaperTemplatePress(map, { mode: 'outer', allowanceWidth: WIDTH });
  assert.equal(outer.press.pieceAreas.ZONE_A, 218700);
  assert.equal(outer.press.pieceAreas.ZONE_B, 268500);
  for (const faceId of ['ZONE_A', 'ZONE_B']) {
    const difference = outer.press.pieceAreas[faceId] - inner.press.pieceAreas[faceId];
    assert.equal(difference, 12000, `${faceId} 两件差别应等于成套压合的余隙/叠压`);
    assert.equal(difference, inner.press.clearanceArea);
    assert.equal(difference, outer.press.overlapArea);
  }
});

test('地块邻界的拼纸模具：在内侧留刀缝生效前退出窗口，原图原样交给制图编辑', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const fingerprintBefore = inputFingerprint(map);
  const auditBefore = auditMap(map);

  const template = buildParcelPaperTemplate(map, { mode: 'inner', allowanceWidth: WIDTH });
  const pendingArea = coverageArea(paperPieceCoverage(template.pieces.find((piece) => piece.faceId === 'ZONE_A')));
  assert.notEqual(pendingArea, auditBefore.metrics.faceAreas.ZONE_A,
    '模具一旦生效甲区将变为 206700 m²，但此刻只是待决状态');

  // 退出窗口：不应用、不提交，公共边记录与原图保持原样。
  assert.equal(inputFingerprint(map), fingerprintBefore);
  assert.equal(template.sourceHash, fingerprintBefore, '模具必须绑定退出前的原始输入');
  const auditAfter = auditMap(map);
  assert.equal(auditAfter.ok, true);
  assert.deepEqual(auditAfter.metrics.faceAreas, auditBefore.metrics.faceAreas);
  assert.equal(auditAfter.metrics.gapArea, 0);
  assert.equal(auditAfter.metrics.overlapArea, 0);
});

test('地块邻界的拼纸模具：单独调出纸图样张，查看外侧留刀缝是否占用了原份额', async () => {
  const map = await loadSample(DEFAULT_SAMPLE);
  const shares = originalParcelShares(map);
  assert.equal(shares.ZONE_A, 212600);
  assert.equal(shares.ZONE_B, 262600);

  const outer = runParcelPaperTemplatePress(map, { mode: 'outer', allowanceWidth: WIDTH });
  const proofB = exportPaperProof(outer.template, 'ZONE_B');
  assert.equal(proofB.type, 'Feature');
  assert.equal(proofB.properties.paperProof, true);
  assert.equal(proofB.properties.seamAllowance, '外侧留刀缝');
  const proofBArea = coverageArea(geoJsonFeatureCoverage(proofB));
  assert.equal(proofBArea, 268500);
  assert.equal(proofBArea - shares.ZONE_B, 5900, '乙区外侧留刀缝占用了邻件原份额');
  assert.equal(outer.press.shares.ZONE_B.occupiedOriginalShare, true);

  const proofA = exportPaperProof(outer.template, 'ZONE_A');
  assert.equal(coverageArea(geoJsonFeatureCoverage(proofA)) - shares.ZONE_A, 6100);

  // 只给乙区落外刀：占用量以叠压形式出现在成套压合结果里，甲区原份额分毫未动。
  const oneSided = runParcelPaperTemplatePress(map, {
    mode: 'none',
    faceModes: { ZONE_B: 'outer' },
    allowanceWidth: WIDTH
  });
  assert.equal(oneSided.press.overlapArea, 5900);
  assert.equal(oneSided.press.clearanceArea, 0);
  assert.equal(oneSided.press.shares.ZONE_A.delta, 0);
  assert.equal(oneSided.press.shares.ZONE_B.delta, 5900);

  // 不留刀缝的样张与原份额一致，未占用。
  const bare = runParcelPaperTemplatePress(map, { mode: 'none', allowanceWidth: 0 });
  const bareProof = exportPaperProof(bare.template, 'ZONE_B');
  assert.equal(coverageArea(geoJsonFeatureCoverage(bareProof)), shares.ZONE_B);
  assert.equal(bare.press.shares.ZONE_B.occupiedOriginalShare, false);
});
