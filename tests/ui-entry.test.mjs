import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { renderMapSvg, renderMiniMap } from '../src/ui/renderMap.js';

async function readProjectFile(relativePath) {
  return readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

async function loadSample(fileName) {
  return JSON.parse(await readFile(new URL(`../samples/${fileName}`, import.meta.url), 'utf8'));
}

test('存在可直接启动的独立图形入口和关键控件', async () => {
  const html = await readProjectFile('index.html');
  assert.match(html, /<title>封闭地块拓扑工作台/);
  assert.match(html, /<script type="module" src="\.\/src\/ui\/app\.js"><\/script>/);
  for (const id of [
    'mapSelect',
    'canvasWrap',
    'zoneTabs',
    'selectionCard',
    'auditCard',
    'traceCard',
    'topologyCard',
    'baselineMini',
    'currentMini',
    'singleInputRange',
    'singleInputValue',
    'projectFileInput',
    'toast'
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少控件 #${id}`);
  }
  for (const action of ['save', 'restore', 'export-project', 'import-project', 'reload-sample', 'audit-region', 'apply-one-change', 'reset-single-input']) {
    assert.match(html, new RegExp(`data-action="${action}"`), `缺少静态动作 ${action}`);
  }

  const appSource = await readProjectFile('src/ui/app.js');
  for (const action of ['export-parcels', 'simplify-edge']) {
    assert.match(appSource, new RegExp(`data-action="${action}"`), `动态面板缺少动作 ${action}`);
    assert.match(appSource, new RegExp(`case '${action}'`), `控制器缺少动作处理 ${action}`);
  }

  const launcher = await readProjectFile('start-gui.sh');
  assert.match(launcher, /scripts\/serve\.mjs/);
  const mode = (await stat(new URL('../start-gui.sh', import.meta.url))).mode;
  assert.notEqual(mode & 0o111, 0, 'start-gui.sh 应具有可执行权限');
});

test('框选工具的指针按下优先于面和边命中选择', async () => {
  const appSource = await readProjectFile('src/ui/app.js');
  const handlerStart = appSource.indexOf('function handleCanvasPointerDown');
  const handlerEnd = appSource.indexOf('function handleVertexDragMove', handlerStart);
  assert.ok(handlerStart !== -1 && handlerEnd > handlerStart);
  const handler = appSource.slice(handlerStart, handlerEnd);

  const regionBranch = handler.indexOf("if (state.tool === 'region')");
  const handleBranch = handler.indexOf("const handle = target.closest");
  const faceBranch = handler.indexOf('const faceShape = target.closest');
  assert.ok(regionBranch !== -1, '框选模式应启动 marquee');
  assert.ok(handleBranch !== -1 && faceBranch !== -1);
  assert.ok(regionBranch < handleBranch, '框选起点落在顶点/边时也应先进入框选模式');
  assert.ok(regionBranch < faceBranch, '框选起点落在面路径上时不能被邻区选择截获');
  assert.match(handler, /addEventListener\('pointermove', handleMarqueeMove\)/);
  assert.match(handler, /addEventListener\('pointerup', handleMarqueeUp, \{ once: true \}\)/);
});

test('默认带飞地双区地图渲染出双区、公共边和可拖动共享顶点', async () => {
  const map = await loadSample('dual-zone-exclave.json');
  const svg = renderMapSvg(map, {
    selectedFaceId: 'ZONE_A',
    selectedEdgeId: 'E_MAIN_AB',
    selectedVertex: { edgeId: 'E_MAIN_AB', vertexId: 'V_MAIN', pointIndex: 1 }
  });

  assert.match(svg, /viewBox="0 0 1000 680"/);
  assert.match(svg, /data-face-id="ZONE_A"/);
  assert.match(svg, /data-face-id="ZONE_B"/);
  assert.match(svg, /data-edge-id="E_MAIN_AB"/);
  assert.match(svg, /data-vertex-id="V_MAIN"/);
  assert.match(svg, /class="vertex-handle is-selected"/);
  assert.match(svg, /甲区（含飞地）/);
  assert.match(svg, /乙区（环绕飞地）/);

  const mini = renderMiniMap(map, { selectedEdgeId: 'E_MAIN_AB' });
  assert.match(mini, /<svg/);
  assert.match(mini, /E_MAIN_AB/);
});

test('狭长飞地素材在画布渲染中保留贴边接触和窄飞地顶点', async () => {
  const map = await loadSample('narrow-exclave-edge.json');
  const svg = renderMapSvg(map, {
    selectedEdgeId: 'E_AB_TOP',
    selectedVertex: { edgeId: 'E_AB_TOP', vertexId: 'V_NARROW', pointIndex: 1 }
  });

  assert.match(svg, /data-edge-id="E_AA_CONTACT"/);
  assert.match(svg, /data-edge-id="E_EX_EAST"/);
  assert.match(svg, /data-vertex-id="V_NARROW"/);
  assert.match(svg, /狭长飞地/);
  assert.match(svg, /stroke-dasharray="10 7"/);
});

test('拼纸模具面板具备留刀缝控件、压合动作与核心模块入口', async () => {
  const html = await readProjectFile('index.html');
  for (const id of ['paperCard', 'paperMode', 'paperWidth', 'paperResult']) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少控件 #${id}`);
  }
  assert.match(html, /地块邻界的拼纸模具/);
  assert.match(html, /内侧留刀缝/);
  assert.match(html, /外侧留刀缝/);
  for (const action of ['press-paper-template', 'export-paper-template', 'export-paper-proof']) {
    assert.match(html, new RegExp(`data-action="${action}"`), `缺少静态动作 ${action}`);
  }

  const appSource = await readProjectFile('src/ui/app.js');
  for (const action of ['press-paper-template', 'export-paper-template', 'export-paper-proof']) {
    assert.match(appSource, new RegExp(`case '${action}'`), `控制器缺少动作处理 ${action}`);
  }

  const module = await import('../src/core/paperTemplate.js');
  for (const name of [
    'buildParcelPaperTemplate',
    'pressPaperTemplate',
    'runParcelPaperTemplatePress',
    'exportPaperTemplateGeoJSON',
    'exportPaperProof',
    'originalParcelShares'
  ]) {
    assert.equal(typeof module[name], 'function', `拼纸模具缺少导出 ${name}`);
  }
  assert.equal(module.SEAM_ALLOWANCE_MODES.INNER, 'inner');
  assert.equal(module.SEAM_ALLOWANCE_MODES.OUTER, 'outer');
  assert.equal(module.SEAM_ALLOWANCE_LABELS.inner, '内侧留刀缝');
  assert.equal(module.SEAM_ALLOWANCE_LABELS.outer, '外侧留刀缝');
});
