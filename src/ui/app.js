import {
  auditMap,
  applySingleInputChange,
  findCoordinateDifferences,
  getEdge,
  getFace,
  inputFingerprint,
  listFaceEdgeSelections,
  replaceMapContents,
  selectEdgeFromFace,
  SharedEdgeTransaction,
  simplifyEdge
} from '../core/topology.js';
import { boundingBox } from '../core/geometry.js';
import { auditExportedAdjacentPair } from '../core/export.js';
import {
  buildParcelPaperTemplate,
  exportPaperProof,
  exportPaperTemplateGeoJSON,
  runParcelPaperTemplatePress
} from '../core/paperTemplate.js';
import {
  createProject,
  DEFAULT_STORAGE_KEY,
  downloadTextFile,
  MemoryStorage,
  parseProject,
  readFileAsText,
  restoreProject,
  saveProject,
  serializeProject
} from '../core/persistence.js';
import { renderMapSvg, renderMiniMap, CANVAS_WIDTH, CANVAS_HEIGHT, escapeHtml } from './renderMap.js';

const SAMPLES = [
  { id: 'dual-zone-exclave', label: '带飞地的双区地图', file: './samples/dual-zone-exclave.json' },
  { id: 'narrow-exclave-edge', label: '狭长飞地紧贴边缘', file: './samples/narrow-exclave-edge.json' }
];

const storage = globalThis.localStorage ?? new MemoryStorage();
const $ = (selector, root = document) => root.querySelector(selector);

const state = {
  map: null,
  baseline: null,
  project: null,
  selectedFaceId: 'ZONE_A',
  selectedEdgeId: 'E_MAIN_AB',
  selectedVertex: null,
  tool: 'select',
  marquee: null,
  selectedRegion: null,
  regionEdgeIds: [],
  drag: null,
  lastTrace: null,
  lastAudit: null,
  baselineAudit: null,
  lastExport: null,
  paperTemplate: null,
  paperPress: null
};

let toastTimer = null;

function toast(message, type = 'info') {
  const element = $('#toast');
  element.textContent = message;
  element.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    element.className = 'toast';
  }, 3800);
}

function formatArea(value) {
  return Number(value || 0).toLocaleString('zh-CN', { maximumFractionDigits: 3 });
}

function defaultVertexForEdge(edge) {
  const index = edge.points.findIndex((point, i) =>
    i > 0 && i < edge.points.length - 1 && edge.nodeIds?.[i]);
  return index >= 0
    ? { edgeId: edge.id, vertexId: edge.nodeIds[index], pointIndex: index }
    : null;
}

function chooseEdge(edgeId, vertex = null) {
  const edge = getEdge(state.map, edgeId);
  state.selectedEdgeId = edgeId;
  state.selectedVertex = vertex ?? defaultVertexForEdge(edge);
  if (!edge.faceRefs.some((ref) => ref.faceId === state.selectedFaceId)) {
    state.selectedFaceId = edge.faceRefs[0]?.faceId ?? state.selectedFaceId;
  }
}

function populateMapSelect(currentId) {
  const select = $('#mapSelect');
  const knownIds = new Set(SAMPLES.map((sample) => sample.id));
  const customOption = state.map && !knownIds.has(state.map.id)
    ? `<option value="${escapeHtml(state.map.id)}">${escapeHtml(state.map.name)}（导入）</option>`
    : '';
  select.innerHTML = SAMPLES
    .map((sample) => `<option value="${sample.id}">${escapeHtml(sample.label)}</option>`)
    .join('') + customOption;
  select.value = currentId || state.map?.id || SAMPLES[0].id;
}

function loadMapDocument(documentData) {
  state.map = structuredClone(documentData);
  state.baseline = structuredClone(documentData);
  state.project = createProject(state.map, { originalInput: state.baseline });
  state.project.map = state.map;
  state.project.originalInput = state.baseline;

  const ui = state.map.ui || {};
  state.selectedFaceId = ui.defaultFaceId || state.map.faces[0]?.id || 'ZONE_A';
  state.selectedEdgeId = ui.defaultEdgeId || state.map.edges.find((edge) => edge.kind === 'common')?.id || state.map.edges[0]?.id;
  const edge = getEdge(state.map, state.selectedEdgeId);
  state.selectedVertex = ui.defaultVertexId && edge.nodeIds?.includes(ui.defaultVertexId)
    ? { edgeId: edge.id, vertexId: ui.defaultVertexId, pointIndex: edge.nodeIds.indexOf(ui.defaultVertexId) }
    : defaultVertexForEdge(edge);

  state.tool = 'select';
  state.marquee = null;
  state.selectedRegion = null;
  state.regionEdgeIds = [];
  state.drag = null;
  state.lastTrace = null;
  state.lastExport = null;
  state.paperTemplate = null;
  state.paperPress = null;
  populateMapSelect(state.map.id);
  renderAll();
}

async function loadSampleById(id, announce = true) {
  const sample = SAMPLES.find((item) => item.id === id);
  if (!sample) throw new Error(`未知示例: ${id}`);
  const response = await fetch(sample.file, { cache: 'no-store' });
  if (!response.ok) throw new Error(`示例素材加载失败: ${response.status}`);
  const documentData = await response.json();
  loadMapDocument(documentData);
  if (announce) toast(`已打开“${state.map.name}”，可直接拖动共享顶点开始核对`, 'success');
}

function loadProjectData(projectData) {
  state.project = projectData;
  state.map = projectData.map;
  state.baseline = projectData.originalInput || structuredClone(projectData.map);
  const selection = projectData.selection || {};
  const ui = state.map.ui || {};
  state.selectedFaceId = selection.faceId || ui.defaultFaceId || state.map.faces[0]?.id;
  state.selectedEdgeId = selection.edgeId || ui.defaultEdgeId || state.map.edges.find((edge) => edge.kind === 'common')?.id;
  const edge = getEdge(state.map, state.selectedEdgeId);
  state.selectedVertex = selection.vertex ||
    (ui.defaultVertexId && edge.nodeIds?.includes(ui.defaultVertexId)
      ? { edgeId: edge.id, vertexId: ui.defaultVertexId, pointIndex: edge.nodeIds.indexOf(ui.defaultVertexId) }
      : defaultVertexForEdge(edge));
  state.selectedRegion = selection.region || null;
  state.lastTrace = selection.lastTrace || null;
  state.marquee = null;
  state.drag = null;
  populateMapSelect(state.map.id);
  renderAll();
}

function renderCanvas() {
  $('#canvasWrap').innerHTML = renderMapSvg(state.map, {
    selectedFaceId: state.selectedFaceId,
    selectedEdgeId: state.selectedEdgeId,
    selectedVertex: state.selectedVertex,
    marquee: state.marquee,
    selectedRegion: state.selectedRegion
  });
  $('#canvasWrap').classList.toggle('region-mode', state.tool === 'region');
}

function renderZoneTabs() {
  $('#zoneTabs').innerHTML = state.map.faces.map((face) => `
    <button type="button" class="zone-tab ${face.id === state.selectedFaceId ? 'active' : ''}"
      data-face-select="${escapeHtml(face.id)}"
      style="--face-color:${escapeHtml(face.color || '#1d4ed8')}"
      aria-pressed="${face.id === state.selectedFaceId}">
      ${escapeHtml(face.shortName || face.name.replace(/[（(].*$/, ''))}区
    </button>
  `).join('');
}

function kindLabel(kind) {
  return {
    common: '两面临接公共边',
    boundary: '外部行政边界',
    'same-face-contact': '同面双环接触边'
  }[kind] || kind;
}

function renderSelection() {
  const face = getFace(state.map, state.selectedFaceId);
  const selections = listFaceEdgeSelections(state.map, state.selectedFaceId);
  const edge = state.map.edges.find((item) => item.id === state.selectedEdgeId);

  let identityHtml = '<p class="muted-note">当前选中的是外部边界或同面接触边；切换到两面临接公共边后，可从两个相邻面分别选取并验证同一条几何记录。</p>';
  if (edge?.kind === 'common') {
    try {
      const fromA = selectEdgeFromFace(state.map, 'ZONE_A', edge.id);
      const fromB = selectEdgeFromFace(state.map, 'ZONE_B', edge.id);
      const sameRecord = fromA.edge === fromB.edge;
      identityHtml = `
        <div class="identity-box ${sameRecord ? '' : 'error'}">
          <div><span class="same-badge">${sameRecord ? '● 同一几何记录' : '● 记录不一致'}</span></div>
          <div>从甲区选取：<code>${escapeHtml(fromA.edge.id)}</code> · ${escapeHtml(fromA.occurrenceKey || fromA.recordKey)}</div>
          <div>从乙区选取：<code>${escapeHtml(fromB.edge.id)}</code> · ${escapeHtml(fromB.recordKey)}</div>
          <div>几何指纹：<code>${escapeHtml(inputFingerprint(fromA.edge))}</code> / <code>${escapeHtml(inputFingerprint(fromB.edge))}</code></div>
          <div class="edge-actions">
            <button type="button" class="btn small" data-edge-from="ZONE_A" data-edge-id="${escapeHtml(edge.id)}">从甲区选取</button>
            <button type="button" class="btn small" data-edge-from="ZONE_B" data-edge-id="${escapeHtml(edge.id)}">从乙区选取</button>
          </div>
        </div>`;
    } catch (error) {
      identityHtml = `<div class="identity-box error">公共边身份核对失败：${escapeHtml(error.message)}</div>`;
    }
  }

  const referenceRows = edge?.faceRefs.map((ref) => {
    const refFace = state.map.faces.find((item) => item.id === ref.faceId);
    return `<tr>
      <td>${escapeHtml(refFace?.name || ref.faceId)}</td>
      <td><code>${escapeHtml(ref.ringId)}</code></td>
      <td>${ref.orientation === '-' ? '反向引用 (-)' : '正向引用 (+)'}</td>
    </tr>`;
  }).join('') || '';

  $('#selectionCard').innerHTML = `
    <div class="card-title"><h2>邻区切换与公共边身份</h2></div>
    <p class="muted-note" style="margin-top:0">当前邻区：<strong>${escapeHtml(face.name)}</strong>。点击画布边或下方边列表；公共边在数据中只保存一次。</p>
    ${identityHtml}
    <h3>当前面引用的边（${selections.length}）</h3>
    <ul class="edge-list">
      ${selections.map((item) => `
        <li>
          <button type="button" class="edge-item ${item.edgeId === state.selectedEdgeId ? 'active' : ''}" data-edge-select="${escapeHtml(item.edgeId)}">
            <span class="edge-id">${escapeHtml(item.edgeId)}</span>
            <span class="edge-meta">${escapeHtml(kindLabel(item.kind))} · 长度 ${formatArea(item.length)} m · 反向邻面：${item.otherFaceIds.map(escapeHtml).join('、') || '同面环'}</span>
          </button>
        </li>`).join('')}
    </ul>
    ${edge ? `
      <h3>选中记录 ${escapeHtml(edge.id)}</h3>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>反向面</th><th>环</th><th>方向</th></tr></thead>
        <tbody>${referenceRows}</tbody>
      </table></div>
      <p class="muted-note">${state.selectedVertex ? `可拖动顶点 <code>${escapeHtml(state.selectedVertex.vertexId || state.selectedVertex.pointIndex)}</code>；拖动会通过该边记录同步更新所有反向引用面。` : '该边没有可拖动的内部共享顶点。'}</p>
    ` : ''}
  `;
}

function metricCards(audit) {
  const metrics = audit.metrics;
  return `
    <div class="metric-grid">
      <div class="metric ${metrics.overlapArea > 1e-6 ? 'bad' : 'good'}">
        <span class="label">重叠面积 (m²)</span><span class="value">${formatArea(metrics.overlapArea)}</span>
      </div>
      <div class="metric ${metrics.gapArea > 1e-6 ? 'bad' : 'good'}">
        <span class="label">共享边裂隙 (m²)</span><span class="value">${formatArea(metrics.gapArea)}</span>
      </div>
      <div class="metric ${metrics.fragmentCount > 0 ? 'warn' : 'good'}">
        <span class="label">碎缝数量</span><span class="value">${metrics.fragmentCount}</span>
      </div>
      <div class="metric">
        <span class="label">甲区面积 (m²)</span><span class="value">${formatArea(metrics.faceAreas.ZONE_A || 0)}</span>
      </div>
      <div class="metric">
        <span class="label">乙区面积 (m²)</span><span class="value">${formatArea(metrics.faceAreas.ZONE_B || 0)}</span>
      </div>
      <div class="metric ${audit.ok ? 'good' : 'bad'}">
        <span class="label">覆盖核验</span><span class="value" style="font-size:16px">${audit.ok ? '覆盖无重' : '需处理'}</span>
      </div>
    </div>`;
}

function renderAudit() {
  const audit = state.lastAudit || auditMap(state.map);
  const regionText = state.selectedRegion
    ? `绘制区域：[${formatArea(state.selectedRegion.x)}, ${formatArea(state.selectedRegion.y)}] ${formatArea(state.selectedRegion.width)}×${formatArea(state.selectedRegion.height)}；命中边 ${state.regionEdgeIds.length} 条。`
    : '尚未框选绘制区域；当前按整张地图域核对。';
  const findings = audit.findings.length
    ? `<ul class="findings">${audit.findings.map((finding) => `
        <li class="${finding.severity === 'error' ? 'error' : 'warning'}">${escapeHtml(finding.message)}</li>`).join('')}</ul>`
    : `<div class="empty-ok">核验通过：公共边两侧几何一致，邻区之间重叠为 0、裂隙为 0，未产生碎缝。</div>`;

  $('#auditCard').innerHTML = `
    <div class="card-title">
      <h2>共享边缝隙核对</h2>
      <span class="status-pill ${audit.ok ? 'ok' : 'attention'}"><span class="dot"></span>${audit.ok ? '成图有效' : '事务需回滚/修正'}</span>
    </div>
    ${metricCards(audit)}
    <p class="muted-note">${escapeHtml(regionText)}</p>
    ${findings}
    <h3>逐条公共边</h3>
    <div class="table-wrap">
      <table class="data">
        <thead><tr><th>公共边</th><th>长度 m</th><th>最大偏差</th><th>状态</th></tr></thead>
        <tbody>
          ${audit.seams.map((seam) => `
            <tr>
              <td><code>${escapeHtml(seam.edgeId)}</code></td>
              <td>${formatArea(seam.length)}</td>
              <td>${formatArea(seam.maxDeviation)}</td>
              <td class="${seam.matched ? 'seam-ok' : 'seam-bad'}">${seam.matched ? '连续' : '不一致'}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="edge-actions">
      <button type="button" class="btn small primary" data-action="export-parcels">导出两块相邻地 GeoJSON</button>
      <button type="button" class="btn small" data-action="audit-region">重新核对成图</button>
    </div>
  `;
}

function renderTrace() {
  const trace = state.lastTrace;
  let body;
  if (!trace) {
    body = `<div class="trace-box">拖动画布中的共享顶点，或在下方执行“只改一处输入”。这里会记录被同步更新的公共边、邻面和环。</div>`;
  } else if (trace.kind === 'topology-simplify') {
    body = `
      <div class="trace-box">
        <div><strong>拓扑化简已应用：</strong><code>${escapeHtml(trace.edgeId)}</code>，采样点 ${trace.beforePointCount} → ${trace.afterPointCount}。</div>
        <div>边记录 ID 与反向引用保持不变，覆盖拓扑维持。</div>
        <div class="badge-row">${trace.faceRefs.map((ref) => `<span class="badge ${ref.faceId === 'ZONE_A' ? 'face-a' : 'face-b'}">${escapeHtml(ref.faceId)} / ${escapeHtml(ref.ringId)}</span>`).join('')}</div>
      </div>`;
  } else {
    body = `
      <div class="trace-box">
        <div><strong>同步追溯：</strong><code>${escapeHtml(trace.edgeId)}</code> / 顶点 <code>${escapeHtml(trace.vertexId || trace.pointIndex)}</code></div>
        <div>坐标：[${formatArea(trace.before[0])}, ${formatArea(trace.before[1])}] → [${formatArea(trace.after[0])}, ${formatArea(trace.after[1])}]</div>
        ${trace.inputPath ? `<div>单一输入路径：<code>${escapeHtml(trace.inputPath)}</code>（${formatArea(trace.beforeCoordinate)} → ${formatArea(trace.afterCoordinate)}）</div>` : ''}
        <div>被同步更新的邻面：</div>
        <div class="badge-row">${trace.updatedFaceIds.map((faceId) => `<span class="badge ${faceId === 'ZONE_A' ? 'face-a' : 'face-b'}">${escapeHtml(faceId)}</span>`).join('')}</div>
        <div>被同步更新的环：${trace.updatedRingIds.map(escapeHtml).join('、')}</div>
      </div>`;
  }
  $('#traceCard').innerHTML = `
    <div class="card-title"><h2>邻面同步追溯</h2></div>
    ${body}
  `;
}

function renderTopology() {
  const commonCount = state.map.edges.filter((edge) => edge.kind === 'common').length;
  $('#topologyCard').innerHTML = `
    <div class="card-title"><h2>公共边存储与事务</h2></div>
    <p class="muted-note">当前地图有 <strong>${state.map.edges.length}</strong> 条边记录，其中 <strong>${commonCount}</strong> 条两面临接公共边。每条公共边只存储一次几何，由两个面的环反向引用。</p>
    <p class="muted-note">拖动有效时按共同边提交并同步两面；若造成自交或覆盖异常，事务整体回滚到拖动前输入。化简只减少采样点，不改变边记录和引用拓扑。</p>
    <div class="edge-actions">
      <button type="button" class="btn small" data-action="simplify-edge">化简选中公共边（容差 0.5m）</button>
    </div>
  `;
}

function getComparisonTarget() {
  const target = state.map.ui?.comparison;
  if (!target) return null;
  const edge = state.map.edges.find((item) => item.id === target.edgeId);
  const index = edge?.nodeIds?.indexOf(target.vertexId) ?? -1;
  const axisIndex = target.axis === 'y' ? 1 : 0;
  return { ...target, edge, index, axisIndex, coordinate: index >= 0 ? edge.points[index][axisIndex] : null };
}

function comparisonMetricTable(audit) {
  const metrics = audit.metrics;
  return `
    <div class="metric-grid">
      <div class="metric ${metrics.overlapArea > 1e-6 ? 'bad' : 'good'}"><span class="label">重叠</span><span class="value">${formatArea(metrics.overlapArea)}</span></div>
      <div class="metric ${metrics.gapArea > 1e-6 ? 'bad' : 'good'}"><span class="label">裂隙</span><span class="value">${formatArea(metrics.gapArea)}</span></div>
      <div class="metric ${metrics.fragmentCount ? 'warn' : 'good'}"><span class="label">碎缝</span><span class="value">${metrics.fragmentCount}</span></div>
    </div>
    <div class="metric-grid" style="margin-top:8px">
      <div class="metric"><span class="label">甲区</span><span class="value" style="font-size:15px">${formatArea(metrics.faceAreas.ZONE_A || 0)}</span></div>
      <div class="metric"><span class="label">乙区</span><span class="value" style="font-size:15px">${formatArea(metrics.faceAreas.ZONE_B || 0)}</span></div>
      <div class="metric ${audit.ok ? 'good' : 'bad'}"><span class="label">绑定</span><span class="value" style="font-size:13px">${audit.binding.sourceRevision || audit.binding.sourceId}</span></div>
    </div>
  `;
}

function renderComparison() {
  state.baselineAudit = auditMap(state.baseline);
  const currentAudit = state.lastAudit || auditMap(state.map);
  $('#baselineHash').textContent = state.baselineAudit.binding.inputHash;
  $('#currentHash').textContent = currentAudit.binding.inputHash;

  const target = getComparisonTarget();
  const selectedOption = target
    ? { selectedEdgeId: target.edgeId, selectedVertex: { edgeId: target.edgeId, vertexId: target.vertexId } }
    : { selectedEdgeId: state.selectedEdgeId, selectedVertex: state.selectedVertex };
  $('#baselineMini').innerHTML = renderMiniMap(state.baseline, selectedOption);
  $('#currentMini').innerHTML = renderMiniMap(state.map, selectedOption);
  $('#baselineMetrics').innerHTML = comparisonMetricTable(state.baselineAudit);
  $('#currentMetrics').innerHTML = comparisonMetricTable(currentAudit);

  const range = $('#singleInputRange');
  const label = $('#singleInputLabel');
  const output = $('#singleInputValue');
  if (target && target.index >= 0) {
    range.disabled = false;
    range.min = target.min ?? 0;
    range.max = target.max ?? CANVAS_WIDTH;
    range.step = target.step ?? 1;
    range.value = target.coordinate;
    output.textContent = `${formatArea(target.coordinate)} m`;
    label.textContent = `${target.edgeId} · ${target.vertexId} · ${target.axis.toUpperCase()}`;
  } else {
    range.disabled = true;
    output.textContent = '目标已化简';
    label.textContent = '单输入目标顶点已被化简移除；请重新载入示例';
  }

  const differences = findCoordinateDifferences(state.baseline, state.map);
  const diffLine = $('#comparisonDiff');
  diffLine.classList.remove('same', 'changed');
  if (differences.length === 0) {
    diffLine.classList.add('same');
    diffLine.textContent = '当前输入与重新载入的原始素材完全一致；两侧公共边记录、缝隙面积和输入指纹相同。';
  } else if (differences.length === 1) {
    diffLine.classList.add('changed');
    const diff = differences[0];
    diffLine.innerHTML = `仅一处输入发生变化：<code>${escapeHtml(diff.path)}</code>，${formatArea(diff.before)} → ${formatArea(diff.after)}。公共边 ID 仍为 <code>${escapeHtml(target?.edgeId || state.selectedEdgeId)}</code>，甲乙两面反向引用同步命中同一条记录。`;
  } else {
    diffLine.classList.add('changed');
    diffLine.innerHTML = `当前与原始输入有 ${differences.length} 个坐标差异（可能来自画布拖动或导入恢复）。并排缝隙指标仍按同一公共边记录计算；执行“恢复原始输入”后可做严格单变量对照。`;
  }
}

function renderStatus() {
  const status = $('#canvasStatus');
  if (state.tool === 'region') {
    status.textContent = '框选模式：在画布空白处按住并拖出绘制区域；松开后自动统计所选区域关联公共边的缝隙。';
  } else {
    const selected = state.selectedVertex ? `当前顶点 ${state.selectedVertex.vertexId || state.selectedVertex.pointIndex}` : '未选择可拖顶点';
    status.textContent = `${state.map.name} · 坐标单位 m · ${selected}。拖动共享顶点会实时更新右侧缝隙指标；无效修改将整体回滚。`;
  }
}

function paperOptionsFromUi() {
  const mode = $('#paperMode')?.value ?? 'inner';
  const width = Number($('#paperWidth')?.value ?? 0);
  return { mode, allowanceWidth: Number.isFinite(width) ? Math.max(0, width) : 0 };
}

function renderPaperResult() {
  const host = $('#paperResult');
  if (!host) return;
  const press = state.paperPress;
  if (!press) {
    host.innerHTML = '<p class="muted-note">选好留刀缝方式与印面宽度后点击“成套压合验边”；模具只读不写，退出窗口即恢复原图。</p>';
    return;
  }
  const shareRows = Object.entries(press.shares).map(([faceId, share]) => {
    const face = state.map.faces.find((item) => item.id === faceId);
    const deltaClass = Math.abs(share.delta) > 1e-6 ? 'seam-bad' : 'seam-ok';
    return `<tr>
      <td>${escapeHtml(face?.shortName ? `${face.shortName}区` : faceId)}</td>
      <td>${formatArea(share.originalArea)}</td>
      <td>${formatArea(share.pieceArea)}</td>
      <td class="${deltaClass}">${share.delta > 0 ? '+' : ''}${formatArea(share.delta)}</td>
    </tr>`;
  }).join('');
  const findings = press.findings.length
    ? `<ul class="findings">${press.findings.map((finding) => `
        <li class="${finding.severity === 'error' ? 'error' : 'warning'}">${escapeHtml(finding.message)}</li>`).join('')}</ul>`
    : '<div class="empty-ok">成套压合通过：余隙与叠压均为 0，纸图样张与原份额一致。</div>';
  host.innerHTML = `
    <div class="metric-grid" style="margin-top:10px">
      <div class="metric ${press.clearanceArea > 1e-6 ? 'bad' : 'good'}">
        <span class="label">拼成的地块余隙 (m²)</span><span class="value">${formatArea(press.clearanceArea)}</span>
      </div>
      <div class="metric ${press.overlapArea > 1e-6 ? 'bad' : 'good'}">
        <span class="label">拼块叠压 (m²)</span><span class="value">${formatArea(press.overlapArea)}</span>
      </div>
      <div class="metric ${press.edgesValidated ? 'good' : 'bad'}">
        <span class="label">成套验边</span><span class="value" style="font-size:15px">${press.edgesValidated ? '两面同记录' : '取件异常'}</span>
      </div>
      <div class="metric ${press.sharesBalanced ? 'good' : 'warn'}">
        <span class="label">原份额核对</span><span class="value" style="font-size:15px">${press.sharesBalanced ? '份额一致' : '份额漂移'}</span>
      </div>
    </div>
    ${findings}
    <h3>纸图样张 vs 原份额（印面宽度不能只看某一片）</h3>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>拼块</th><th>原份额 m²</th><th>样张 m²</th><th>差别 m²</th></tr></thead>
      <tbody>${shareRows}</tbody>
    </table></div>
  `;
}

function runPaperTemplatePress(announce = true) {
  try {
    const { template, press } = runParcelPaperTemplatePress(state.map, paperOptionsFromUi());
    state.paperTemplate = template;
    state.paperPress = press;
    renderPaperResult();
    if (announce) {
      toast(
        press.ok
          ? `成套压合通过：余隙 ${formatArea(press.clearanceArea)} m²，叠压 ${formatArea(press.overlapArea)} m²`
          : `成套压合未过：余隙 ${formatArea(press.clearanceArea)} m²，叠压 ${formatArea(press.overlapArea)} m²`,
        press.ok ? 'success' : 'error'
      );
    }
  } catch (error) {
    toast(`拼纸模具压合失败：${error.message}`, 'error');
  }
}

function exportPaperTemplate() {
  try {
    const { template, press } = runParcelPaperTemplatePress(state.map, paperOptionsFromUi());
    state.paperTemplate = template;
    state.paperPress = press;
    downloadTextFile(
      `closed-parcel-${state.map.id}-paper-template.geojson`,
      JSON.stringify(exportPaperTemplateGeoJSON(template, press), null, 2),
      'application/geo+json'
    );
    renderPaperResult();
    toast(`已导出拼纸模具：余隙 ${formatArea(press.clearanceArea)} m²，叠压 ${formatArea(press.overlapArea)} m²`, press.ok ? 'success' : 'warning');
  } catch (error) {
    toast(`导出拼纸模具失败：${error.message}`, 'error');
  }
}

function exportPaperProofForSelectedFace() {
  try {
    const template = state.paperTemplate ?? buildParcelPaperTemplate(state.map, paperOptionsFromUi());
    const proof = exportPaperProof(template, state.selectedFaceId);
    const share = state.paperPress?.shares?.[state.selectedFaceId];
    downloadTextFile(
      `closed-parcel-${state.map.id}-paper-proof-${state.selectedFaceId}.geojson`,
      JSON.stringify(proof, null, 2),
      'application/geo+json'
    );
    const deltaText = share && Math.abs(share.delta) > 1e-6
      ? `；外侧留刀缝占用原份额 ${formatArea(Math.abs(share.delta))} m²`
      : '；与原份额一致';
    toast(`已调出 ${state.selectedFaceId} 纸图样张（${proof.properties.seamAllowance}）${deltaText}`, 'success');
  } catch (error) {
    toast(`调出纸图样张失败：${error.message}`, 'error');
  }
}

function renderAll() {
  state.lastAudit = auditMap(state.map);
  renderCanvas();
  renderZoneTabs();
  renderSelection();
  renderAudit();
  renderTrace();
  renderTopology();
  renderComparison();
  renderStatus();
  renderPaperResult();
}

function eventToCanvasPoint(event) {
  const svg = $('#mapSvg');
  const rect = svg.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
    y: ((event.clientY - rect.top) / rect.height) * CANVAS_HEIGHT
  };
}

function handleCanvasPointerDown(event) {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  if (state.tool === 'region') {
    const point = eventToCanvasPoint(event);
    state.marquee = { start: point, current: point };
    window.addEventListener('pointermove', handleMarqueeMove);
    window.addEventListener('pointerup', handleMarqueeUp, { once: true });
    event.preventDefault();
    return;
  }
  const target = event.target;
  const handle = target.closest?.('.vertex-handle, .vertex-hit');
  if (handle) {
    const edgeId = handle.dataset.edgeId;
    const vertex = {
      edgeId,
      vertexId: handle.dataset.vertexId,
      pointIndex: Number(handle.dataset.pointIndex)
    };
    chooseEdge(edgeId, vertex);
    const transaction = new SharedEdgeTransaction(state.map, '拖动共享顶点');
    state.drag = { transaction, edgeId, vertex };
    state.lastTrace = null;
    document.body.classList.add('dragging-boundary');
    window.addEventListener('pointermove', handleVertexDragMove);
    window.addEventListener('pointerup', handleVertexDragUp, { once: true });
    event.preventDefault();
    renderAll();
    return;
  }

  const edgeHit = target.closest?.('.edge-hit, .edge-line');
  if (edgeHit) {
    chooseEdge(edgeHit.dataset.edgeId);
    renderAll();
    return;
  }

  const faceShape = target.closest?.('.face-shape');
  if (faceShape) {
    state.selectedFaceId = faceShape.dataset.faceId;
    const selections = listFaceEdgeSelections(state.map, state.selectedFaceId);
    if (!selections.some((item) => item.edgeId === state.selectedEdgeId)) {
      const preferred = selections.find((item) => item.kind === 'common') || selections[0];
      if (preferred) chooseEdge(preferred.edgeId);
    }
    renderAll();
    return;
  }
}

function handleVertexDragMove(event) {
  if (!state.drag) return;
  const point = eventToCanvasPoint(event);
  const { transaction, edgeId, vertex } = state.drag;
  state.lastTrace = transaction.updateVertex({
    edgeId,
    vertexId: vertex.vertexId,
    pointIndex: vertex.pointIndex,
    x: point.x,
    y: point.y
  });
  renderAll();
}

function handleVertexDragUp() {
  if (!state.drag) return;
  const { transaction, edgeId } = state.drag;
  window.removeEventListener('pointermove', handleVertexDragMove);
  document.body.classList.remove('dragging-boundary');
  const audit = auditMap(state.map);
  state.lastAudit = audit;
  if (audit.ok) {
    transaction.commit();
    toast(`共同边 ${edgeId} 已提交，甲、乙两面已同步更新且覆盖无重`, 'success');
  } else {
    transaction.rollback();
    state.lastTrace = null;
    const reason = audit.validation.errors[0] || audit.findings[0]?.message || '覆盖核验未通过';
    toast(`本面局部有效不代表邻面可用；已按共同边事务整体回滚：${reason}`, 'error');
  }
  state.drag = null;
  renderAll();
}

function handleMarqueeMove(event) {
  if (!state.marquee) return;
  state.marquee.current = eventToCanvasPoint(event);
  renderCanvas();
}

function handleMarqueeUp() {
  window.removeEventListener('pointermove', handleMarqueeMove);
  const marquee = state.marquee;
  state.marquee = null;
  if (!marquee) return;
  const x = Math.min(marquee.start.x, marquee.current.x);
  const y = Math.min(marquee.start.y, marquee.current.y);
  const width = Math.abs(marquee.current.x - marquee.start.x);
  const height = Math.abs(marquee.current.y - marquee.start.y);
  if (width < 12 || height < 12) {
    renderAll();
    return;
  }
  state.selectedRegion = { x, y, width, height };
  state.tool = 'select';
  document.querySelectorAll('[data-tool]').forEach((button) => {
    button.classList.toggle('active', button.dataset.tool === 'select');
  });
  const audit = auditMap(state.map);
  state.lastAudit = audit;
  state.regionEdgeIds = state.map.edges.filter((edge) => {
    const mid = edge.points[Math.floor(edge.points.length / 2)];
    return mid[0] >= x && mid[0] <= x + width && mid[1] >= y && mid[1] <= y + height;
  }).map((edge) => edge.id);
  renderAll();
  toast(`绘制区域已选取；用共享边缝隙核对：重叠 ${formatArea(audit.metrics.overlapArea)} m²，裂隙 ${formatArea(audit.metrics.gapArea)} m²，碎缝 ${audit.metrics.fragmentCount}`, audit.ok ? 'success' : 'error');
}

function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll('[data-tool]').forEach((button) => {
    button.classList.toggle('active', button.dataset.tool === tool);
  });
  $('#canvasWrap').classList.toggle('region-mode', tool === 'region');
  renderStatus();
}

function projectPayload() {
  return {
    ...state.project,
    map: state.map,
    originalInput: state.baseline,
    selection: {
      faceId: state.selectedFaceId,
      edgeId: state.selectedEdgeId,
      vertex: state.selectedVertex,
      region: state.selectedRegion,
      lastTrace: state.lastTrace
    }
  };
}

function saveCurrentProject() {
  try {
    saveProject(storage, DEFAULT_STORAGE_KEY, projectPayload());
    toast('封闭地块项目已保存，包含地图、原始输入绑定和当前选择', 'success');
  } catch (error) {
    toast(`保存失败：${error.message}`, 'error');
  }
}

function restoreCurrentProject() {
  try {
    const data = restoreProject(storage, DEFAULT_STORAGE_KEY);
    if (!data) {
      toast('浏览器中没有已保存的封闭地块项目', 'warning');
      return;
    }
    loadProjectData(data);
    toast('项目已恢复；共享边缝隙仍绑定恢复出的原始输入记录', 'success');
  } catch (error) {
    toast(`恢复失败：${error.message}`, 'error');
  }
}

function exportCurrentProject() {
  try {
    downloadTextFile(
      `closed-parcel-${state.map.id}-project.json`,
      serializeProject(projectPayload()),
      'application/json'
    );
    toast('已导出封闭地块项目 JSON', 'success');
  } catch (error) {
    toast(`导出失败：${error.message}`, 'error');
  }
}

async function importCurrentProjectFile(file) {
  try {
    const text = await readFileAsText(file);
    const data = parseProject(text);
    loadProjectData(data);
    toast('导入项目已恢复，可继续拖动边界和核对缝隙', 'success');
  } catch (error) {
    toast(`导入失败：${error.message}`, 'error');
  }
}

function exportAdjacentParcels() {
  try {
    const result = auditExportedAdjacentPair(state.map);
    state.lastExport = result.analysis;
    downloadTextFile(
      `closed-parcel-${state.map.id}-adjacent-two-faces.geojson`,
      JSON.stringify(result.exported, null, 2),
      'application/geo+json'
    );
    renderAudit();
    toast(`已导出两块相邻地：重叠 ${formatArea(result.analysis.overlapArea)} m²，裂隙 ${formatArea(result.analysis.gapArea)} m²`, result.analysis.ok ? 'success' : 'warning');
  } catch (error) {
    toast(`导出相邻地失败：${error.message}`, 'error');
  }
}

function runRegionAudit() {
  if (!state.selectedRegion && state.map.domain?.points?.length) {
    const box = boundingBox(state.map.domain.points);
    state.selectedRegion = { x: box.minX, y: box.minY, width: box.width, height: box.height };
  }
  const audit = auditMap(state.map);
  state.lastAudit = audit;
  if (state.selectedRegion) {
    const region = state.selectedRegion;
    state.regionEdgeIds = state.map.edges.filter((edge) => {
      const mid = edge.points[Math.floor(edge.points.length / 2)];
      return mid[0] >= region.x && mid[0] <= region.x + region.width &&
        mid[1] >= region.y && mid[1] <= region.y + region.height;
    }).map((edge) => edge.id);
  }
  renderAll();
  toast(`成图核对完成：${audit.ok ? '覆盖无重且无共享边碎缝' : '发现拓扑或覆盖问题'}`, audit.ok ? 'success' : 'error');
}

function applyOneExampleChange() {
  try {
    const target = state.map.ui?.comparison;
    if (!target) throw new Error('当前地图没有单输入对照目标');
    const baselineEdge = getEdge(state.baseline, target.edgeId);
    const baselineIndex = baselineEdge.nodeIds.indexOf(target.vertexId);
    if (baselineIndex < 0) throw new Error('原始素材中找不到目标顶点');
    const axisIndex = target.axis === 'y' ? 1 : 0;
    const baseValue = baselineEdge.points[baselineIndex][axisIndex];
    replaceMapContents(state.map, state.baseline);
    const transaction = new SharedEdgeTransaction(state.map, '单输入并排核对');
    const value = baseValue + (target.baseOffset ?? 24);
    const trace = transaction.applySingleInput({
      edgeId: target.edgeId,
      vertexId: target.vertexId,
      axis: target.axis,
      value
    });
    transaction.commit();
    state.lastTrace = trace;
    chooseEdge(target.edgeId, { edgeId: target.edgeId, vertexId: target.vertexId, pointIndex: trace.pointIndex });
    renderAll();
    toast(`只修改一处输入 ${trace.inputPath}：${formatArea(baseValue)} → ${formatArea(value)}；公共边与两面引用同步`, 'success');
  } catch (error) {
    toast(`单输入修改失败：${error.message}`, 'error');
  }
}

function resetCurrentToBaseline() {
  replaceMapContents(state.map, state.baseline);
  state.lastTrace = null;
  const ui = state.map.ui || {};
  if (ui.defaultEdgeId) chooseEdge(ui.defaultEdgeId);
  renderAll();
  toast('当前地图已恢复为重新载入的原始输入', 'success');
}

function handleSingleInputRange(event) {
  try {
    const target = getComparisonTarget();
    if (!target || target.index < 0) return;
    const trace = applySingleInputChange(state.map, {
      edgeId: target.edgeId,
      vertexId: target.vertexId,
      axis: target.axis,
      value: Number(event.target.value)
    });
    state.lastTrace = trace;
    chooseEdge(target.edgeId, { edgeId: target.edgeId, vertexId: target.vertexId, pointIndex: trace.pointIndex });
    renderAll();
  } catch (error) {
    toast(`单输入调整失败：${error.message}`, 'error');
  }
}

function simplifySelectedEdge() {
  try {
    const before = structuredClone(state.map);
    const result = simplifyEdge(state.map, state.selectedEdgeId, 0.5);
    const audit = auditMap(state.map);
    if (!audit.ok) {
      replaceMapContents(state.map, before);
      renderAll();
      toast('化简后拓扑核验失败，已撤销化简', 'error');
      return;
    }
    state.lastTrace = { kind: 'topology-simplify', ...result };
    renderAll();
    toast(`公共边 ${result.edgeId} 已拓扑化简：${result.beforePointCount} → ${result.afterPointCount} 点，记录与反向引用不变`, 'success');
  } catch (error) {
    toast(`化简失败：${error.message}`, 'error');
  }
}

function handleDocumentClick(event) {
  const toolButton = event.target.closest?.('[data-tool]');
  if (toolButton) {
    setTool(toolButton.dataset.tool);
    return;
  }

  const faceButton = event.target.closest?.('[data-face-select]');
  if (faceButton) {
    state.selectedFaceId = faceButton.dataset.faceSelect;
    const selections = listFaceEdgeSelections(state.map, state.selectedFaceId);
    if (!selections.some((item) => item.edgeId === state.selectedEdgeId)) {
      const preferred = selections.find((item) => item.kind === 'common') || selections[0];
      if (preferred) chooseEdge(preferred.edgeId);
    }
    renderAll();
    return;
  }

  const edgeButton = event.target.closest?.('[data-edge-select]');
  if (edgeButton) {
    const selection = selectEdgeFromFace(state.map, state.selectedFaceId, edgeButton.dataset.edgeSelect);
    chooseEdge(selection.edge.id, defaultVertexForEdge(selection.edge));
    renderAll();
    return;
  }

  const fromButton = event.target.closest?.('[data-edge-from]');
  if (fromButton) {
    const selection = selectEdgeFromFace(state.map, fromButton.dataset.edgeFrom, fromButton.dataset.edgeId);
    state.selectedFaceId = fromButton.dataset.edgeFrom;
    chooseEdge(selection.edge.id, defaultVertexForEdge(selection.edge));
    renderAll();
    const other = selectEdgeFromFace(state.map, fromButton.dataset.edgeFrom === 'ZONE_A' ? 'ZONE_B' : 'ZONE_A', selection.edge.id);
    toast(`从 ${fromButton.dataset.edgeFrom} 选取 ${selection.edge.id}；与从 ${other.selectedFromFaceId} 选取命中同一记录：${selection.edge === other.edge ? '是' : '否'}`, selection.edge === other.edge ? 'success' : 'error');
    return;
  }

  const actionButton = event.target.closest?.('[data-action]');
  if (!actionButton) return;
  switch (actionButton.dataset.action) {
    case 'save': saveCurrentProject(); break;
    case 'restore': restoreCurrentProject(); break;
    case 'export-project': exportCurrentProject(); break;
    case 'import-project': $('#projectFileInput').click(); break;
    case 'reload-sample':
      if (window.confirm('重新载入示例将放弃当前画布修改（已保存项目不受影响），是否继续？')) {
        loadSampleById($('#mapSelect').value).catch((error) => toast(error.message, 'error'));
      }
      break;
    case 'audit-region': runRegionAudit(); break;
    case 'export-parcels': exportAdjacentParcels(); break;
    case 'press-paper-template': runPaperTemplatePress(); break;
    case 'export-paper-template': exportPaperTemplate(); break;
    case 'export-paper-proof': exportPaperProofForSelectedFace(); break;
    case 'apply-one-change': applyOneExampleChange(); break;
    case 'reset-single-input': resetCurrentToBaseline(); break;
    case 'simplify-edge': simplifySelectedEdge(); break;
    default: break;
  }
}

function init() {
  $('#canvasWrap').addEventListener('pointerdown', handleCanvasPointerDown);
  document.addEventListener('click', handleDocumentClick);
  $('#singleInputRange').addEventListener('input', handleSingleInputRange);
  $('#paperMode').addEventListener('change', () => runPaperTemplatePress(false));
  $('#paperWidth').addEventListener('change', () => runPaperTemplatePress(false));
  $('#mapSelect').addEventListener('change', (event) => {
    const id = event.target.value;
    if (SAMPLES.some((sample) => sample.id === id)) {
      loadSampleById(id).catch((error) => toast(error.message, 'error'));
    }
  });
  $('#projectFileInput').addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) importCurrentProjectFile(file);
    event.target.value = '';
  });

  let saved = null;
  try {
    saved = restoreProject(storage, DEFAULT_STORAGE_KEY);
  } catch {
    saved = null;
  }

  loadSampleById(SAMPLES[0].id, false)
    .then(() => {
      if (saved) toast('检测到本机已保存的封闭地块项目，可点击“恢复项目”继续', 'info');
    })
    .catch((error) => {
      $('#canvasWrap').innerHTML = `<div class="canvas-error"><strong>示例素材加载失败：</strong>${escapeHtml(error.message)}<br>请使用 <code>npm start</code> 或 <code>./start-gui.sh</code> 启动图形入口。</div>`;
    });
}

init();
