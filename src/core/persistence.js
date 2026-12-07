export const PROJECT_FORMAT = 'closed-parcel-project';
export const PROJECT_VERSION = 1;
export const DEFAULT_STORAGE_KEY = 'closed-parcel-project.v1';

export class MemoryStorage {
  constructor() {
    this.values = new Map();
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }

  clear() {
    this.values.clear();
  }
}

export function createProject(map, options = {}) {
  const now = new Date().toISOString();
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    id: options.id ?? `project-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
    createdAt: options.createdAt ?? now,
    updatedAt: now,
    map: structuredClone(map),
    originalInput: structuredClone(options.originalInput ?? map),
    selection: options.selection ?? null,
    ui: options.ui ?? null,
  };
}

export function serializeProject(project) {
  return JSON.stringify(project, null, 2);
}

export function parseProject(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`项目文件不是合法 JSON: ${error.message}`);
  }
  if (!data || data.format !== PROJECT_FORMAT) {
    throw new Error('不是封闭地块项目文件（缺少 closed-parcel-project 格式标记）');
  }
  if (!data.map || !Array.isArray(data.map.edges) || !Array.isArray(data.map.faces)) {
    throw new Error('项目文件缺少地图拓扑数据');
  }
  if (!data.originalInput || !Array.isArray(data.originalInput.edges)) {
    data.originalInput = structuredClone(data.map);
  }
  return data;
}

export function saveProject(storage, key, project) {
  const payload = {
    ...project,
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    updatedAt: new Date().toISOString(),
  };
  storage.setItem(key, serializeProject(payload));
  return payload;
}

export function restoreProject(storage, key) {
  const text = storage.getItem(key);
  if (!text) return null;
  return parseProject(text);
}

export function downloadTextFile(filename, text, mimeType = 'application/json') {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    throw new Error('当前环境不支持浏览器下载');
  }
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'));
    reader.readAsText(file);
  });
}
