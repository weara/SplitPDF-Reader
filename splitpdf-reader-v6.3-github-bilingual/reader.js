import * as pdfjsLib from "./lib/pdf.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("lib/pdf.worker.mjs");

const SOURCE = "chatgpt-split-pdf-reader";
const MIN_ZOOM = 0.70;
const MAX_ZOOM = 1.50;

const elements = {
  fileName: document.getElementById("fileName"),
  status: document.getElementById("status"),
  localFile: document.getElementById("localFile"),
  zoomMode: document.getElementById("zoomMode"),
  pdfZoomOut: document.getElementById("pdfZoomOut"),
  pdfZoomIn: document.getElementById("pdfZoomIn"),
  pdfZoomReset: document.getElementById("pdfZoomReset"),
  chatZoomOut: document.getElementById("chatZoomOut"),
  chatZoomIn: document.getElementById("chatZoomIn"),
  chatZoomReset: document.getElementById("chatZoomReset"),
  layoutButtons: Array.from(document.querySelectorAll("button[data-layout]")),
  hoverMode: document.getElementById("hoverMode"),
  semanticStatus: document.getElementById("semanticStatus"),
  hoverTypeLabel: document.getElementById("hoverTypeLabel"),
  fitWidth: document.getElementById("fitWidth"),
  pageInput: document.getElementById("pageInput"),
  pageTotal: document.getElementById("pageTotal"),
  askPage: document.getElementById("askPage"),
  citeMode: document.getElementById("citeMode"),
  closePanel: document.getElementById("closePanel"),
  scrollContainer: document.getElementById("scrollContainer"),
  pages: document.getElementById("pages"),
  emptyState: document.getElementById("emptyState"),
  selectionBar: document.getElementById("selectionBar"),
  selectionPage: document.getElementById("selectionPage"),
  selectionPreview: document.getElementById("selectionPreview"),
  clearSelection: document.getElementById("clearSelection"),
  hoverToolbar: document.getElementById("hoverToolbar"),
  imageToolbar: document.getElementById("imageToolbar"),
  imageTypeLabel: document.getElementById("imageTypeLabel"),
  imagePreviewDialog: document.getElementById("imagePreviewDialog"),
  imagePreview: document.getElementById("imagePreview"),
  imagePreviewTitle: document.getElementById("imagePreviewTitle"),
  closeImagePreview: document.getElementById("closeImagePreview"),
  imageQuestionDialog: document.getElementById("imageQuestionDialog"),
  imageQuestionForm: document.getElementById("imageQuestionForm"),
  imageQuestionTitle: document.getElementById("imageQuestionTitle"),
  imageQuestionHint: document.getElementById("imageQuestionHint"),
  imageQuestionInput: document.getElementById("imageQuestionInput"),
  closeImageQuestion: document.getElementById("closeImageQuestion"),
  cancelImageQuestion: document.getElementById("cancelImageQuestion"),
  errorToast: document.getElementById("errorToast")
};

const state = {
  pdf: null,
  data: null,
  name: "",
  zoomMode: "linked",
  pdfZoom: 1,
  chatZoom: 1,
  layoutPreset: "qa",
  loadToken: 0,
  currentPage: 1,
  selectedText: "",
  selectedPage: 1,
  pages: new Map(),
  renderObserver: null,
  pageObserver: null,
  resizeObserver: null,
  resizeTimer: null,
  errorTimer: null,
  hoverEnabled: true,
  semanticWorker: null,
  semanticRequests: new Map(),
  semanticRequestId: 0,
  semanticDocumentKey: "",
  semanticReadyPages: 0,
  semanticTotalPages: 0,
  semanticCacheHits: 0,
  semanticDb: null,
  hoverTimer: null,
  hoverHideTimer: null,
  hoverActive: null,
  hoverKey: "",
  hoverPointerDown: false,
  hoverToolbarActive: false,
  visualWorker: null,
  visualRequests: new Map(),
  visualRequestId: 0,
  previewUrl: "",
  previewBlob: null,
  previewActive: null,
  pendingImageQuestion: null
};

function post(type, payload = {}) {
  window.parent.postMessage({ source: SOURCE, type, ...payload }, "*");
}

function normalizeText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function clampZoom(value) {
  return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(value) || 1)) * 20) / 20;
}

function availablePageWidth() {
  const style = getComputedStyle(elements.pages);
  const horizontalPadding = parseFloat(style.paddingLeft || "0") + parseFloat(style.paddingRight || "0");
  return Math.max(220, elements.scrollContainer.clientWidth - horizontalPadding - 6);
}

function effectiveScale(meta) {
  const fitScale = availablePageWidth() / meta.baseWidth;
  return Math.max(0.2, fitScale * state.pdfZoom);
}

function snapshotAnchor() {
  const meta = state.pages.get(state.currentPage);
  if (!meta?.element) return { page: state.currentPage, fraction: 0 };
  const top = meta.element.offsetTop;
  const height = Math.max(1, meta.element.offsetHeight);
  return {
    page: state.currentPage,
    fraction: Math.max(0, Math.min(1, (elements.scrollContainer.scrollTop - top) / height))
  };
}

function restoreAnchor(anchor) {
  const meta = state.pages.get(anchor.page);
  if (!meta?.element) return;
  elements.scrollContainer.scrollTop = meta.element.offsetTop + meta.element.offsetHeight * anchor.fraction;
}

function updateLayoutButtons() {
  for (const button of elements.layoutButtons) {
    const active = button.dataset.layout === state.layoutPreset;
    button.dataset.active = active ? "true" : "false";
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function updateZoomLabels() {
  const linked = state.zoomMode === "linked";
  elements.zoomMode.textContent = linked ? "联动" : "独立";
  elements.zoomMode.dataset.mode = state.zoomMode;
  elements.zoomMode.title = linked
    ? "当前为联动缩放：调整任意一侧会同时缩放 PDF 与网页。点击切换为独立缩放。"
    : "当前为独立缩放：PDF 与网页可分别调整。点击切换为联动缩放。";
  elements.pdfZoomReset.textContent = `PDF ${Math.round(state.pdfZoom * 100)}%`;
  elements.chatZoomReset.textContent = `网页 ${Math.round(state.chatZoom * 100)}%`;
  document.documentElement.dataset.zoomMode = state.zoomMode;
  updateLayoutButtons();
}

async function loadPdf(buffer, name = "document.pdf", notifyParent = false) {
  if (state.pdf && state.name === name && state.data?.byteLength === buffer.byteLength) return;

  const token = ++state.loadToken;
  const stableBuffer = buffer.slice(0);
  state.data = stableBuffer;
  state.name = name;
  state.currentPage = 1;
  clearSelection();
  clearHoverSelection();
  disconnectObservers();
  state.pages.clear();
  elements.fileName.textContent = name;
  elements.status.textContent = "正在加载 PDF…";
  setSemanticStatus("准备解析", "working");
  elements.emptyState.hidden = true;
  elements.pages.innerHTML = "";

  try {
    const task = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
    state.pdf = await task.promise;
    if (token !== state.loadToken) return;

    elements.pageTotal.textContent = String(state.pdf.numPages);
    elements.pageInput.max = String(state.pdf.numPages);
    elements.pageInput.value = "1";

    await buildPageShells(token);
    if (token !== state.loadToken) return;

    installObservers();
    updateAllPageSizes({ preserveAnchor: false });
    elements.status.textContent = `${state.pdf.numPages} 页 · 自动适宽 · ${state.zoomMode === "linked" ? "联动" : "独立"}缩放`;
    renderNearbyPages();
    prepareSemanticDocument(token, stableBuffer.slice(0)).catch((error) => {
      console.error("[Split PDF Reader] semantic preparation failed", error);
      setSemanticStatus("解析异常", "error");
    });

    if (notifyParent) post("CPDF_LOCAL_PDF", { name, buffer: stableBuffer.slice(0) });
  } catch (error) {
    console.error("[Split PDF Reader] PDF load failed", error);
    state.pdf = null;
    elements.emptyState.hidden = false;
    elements.status.textContent = "PDF 加载失败";
    setSemanticStatus("无法解析", "error");
    showError(`无法读取 PDF：${error?.message || error}`);
  }
}

async function buildPageShells(token) {
  for (let pageNumber = 1; pageNumber <= state.pdf.numPages; pageNumber += 1) {
    if (token !== state.loadToken) return;
    elements.status.textContent = `正在建立页面 ${pageNumber}/${state.pdf.numPages}`;

    const page = await state.pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const element = document.createElement("article");
    element.className = "pdf-page";
    element.dataset.page = String(pageNumber);
    element.dataset.rendered = "false";

    const placeholder = document.createElement("div");
    placeholder.className = "page-placeholder";
    placeholder.textContent = `第 ${pageNumber} 页`;

    const badge = document.createElement("div");
    badge.className = "page-badge";
    badge.textContent = `第 ${pageNumber} 页`;

    element.append(placeholder, badge);
    elements.pages.appendChild(element);

    state.pages.set(pageNumber, {
      pageNumber,
      page,
      element,
      baseWidth: baseViewport.width,
      baseHeight: baseViewport.height,
      renderKey: "",
      renderTask: null,
      renderGeneration: 0,
      textContentPromise: null,
      semanticModel: null,
      semanticState: "pending",
      visualModel: null,
      visualState: "pending"
    });
  }
}

function disconnectObservers() {
  state.renderObserver?.disconnect();
  state.pageObserver?.disconnect();
  state.resizeObserver?.disconnect();
  state.renderObserver = null;
  state.pageObserver = null;
  state.resizeObserver = null;
  for (const meta of state.pages.values()) meta.renderTask?.cancel?.();
}

function installObservers() {
  state.renderObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const pageNumber = Number(entry.target.dataset.page);
      renderPage(pageNumber).catch((error) => {
        if (error?.name !== "RenderingCancelledException") console.error(error);
      });
    }
  }, {
    root: elements.scrollContainer,
    rootMargin: "1100px 160px",
    threshold: 0.01
  });

  state.pageObserver = new IntersectionObserver((entries) => {
    const visible = entries
      .filter((entry) => entry.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!visible) return;
    const page = Number(visible.target.dataset.page) || 1;
    if (page === state.currentPage) return;
    state.currentPage = page;
    elements.pageInput.value = String(page);
    post("CPDF_PAGE_CHANGED", { page });
  }, {
    root: elements.scrollContainer,
    rootMargin: "-12% 0px -45% 0px",
    threshold: [0.05, 0.2, 0.45, 0.7]
  });

  for (const meta of state.pages.values()) {
    state.renderObserver.observe(meta.element);
    state.pageObserver.observe(meta.element);
  }

  state.resizeObserver = new ResizeObserver(() => scheduleResponsiveFit());
  state.resizeObserver.observe(elements.scrollContainer);
}

function applyPageSize(meta) {
  const scale = effectiveScale(meta);
  meta.element.style.width = `${Math.round(meta.baseWidth * scale)}px`;
  meta.element.style.height = `${Math.round(meta.baseHeight * scale)}px`;
}

function updateAllPageSizes({ preserveAnchor = true } = {}) {
  if (!state.pdf) return;
  const anchor = preserveAnchor ? snapshotAnchor() : null;
  for (const meta of state.pages.values()) applyPageSize(meta);
  if (anchor) requestAnimationFrame(() => restoreAnchor(anchor));
}

function scheduleResponsiveFit() {
  clearTimeout(state.resizeTimer);
  state.resizeTimer = setTimeout(() => {
    if (!state.pdf) return;
    updateAllPageSizes();
    invalidateVisiblePages();
  }, 90);
}

function invalidateVisiblePages() {
  const viewportTop = elements.scrollContainer.scrollTop - 1200;
  const viewportBottom = elements.scrollContainer.scrollTop + elements.scrollContainer.clientHeight + 1200;
  for (const meta of state.pages.values()) {
    const top = meta.element.offsetTop;
    const bottom = top + meta.element.offsetHeight;
    if (bottom >= viewportTop && top <= viewportBottom) renderPage(meta.pageNumber, true).catch(() => {});
  }
}

function renderNearbyPages() {
  for (let page = 1; page <= Math.min(3, state.pdf?.numPages || 0); page += 1) {
    renderPage(page).catch(() => {});
  }
}

async function renderPage(pageNumber, force = false) {
  const meta = state.pages.get(pageNumber);
  if (!meta) return;

  const scale = effectiveScale(meta);
  const outputScale = Math.min(2, window.devicePixelRatio || 1);
  const renderKey = `${scale.toFixed(4)}:${outputScale.toFixed(2)}`;
  if (!force && meta.renderKey === renderKey && meta.element.dataset.rendered === "true") return;

  const generation = ++meta.renderGeneration;
  meta.renderTask?.cancel?.();

  if (state.hoverActive?.meta === meta) clearHoverSelection();
  const oldCanvas = meta.element.querySelector("canvas");
  const oldTextLayer = meta.element.querySelector(".textLayer");
  oldCanvas?.remove();
  oldTextLayer?.remove();
  meta.element.dataset.rendered = "false";

  const viewport = meta.page.getViewport({ scale });
  meta.element.style.width = `${Math.round(viewport.width)}px`;
  meta.element.style.height = `${Math.round(viewport.height)}px`;

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false, desynchronized: true });
  canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
  canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  const textLayerElement = document.createElement("div");
  textLayerElement.className = "textLayer";

  const badge = meta.element.querySelector(".page-badge");
  meta.element.insertBefore(canvas, badge);
  meta.element.insertBefore(textLayerElement, badge);

  const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null;
  meta.renderTask = meta.page.render({ canvasContext: context, transform, viewport });

  try {
    await meta.renderTask.promise;
    if (generation !== meta.renderGeneration) return;

    const textContent = await getPageTextContent(meta);
    if (generation !== meta.renderGeneration) return;

    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container: textLayerElement,
      viewport
    });
    await textLayer.render();
    if (generation !== meta.renderGeneration) return;

    meta.renderKey = renderKey;
    meta.element.dataset.rendered = "true";
    requestVisualAnalysis(meta, canvas).catch((error) => {
      console.warn(`[Split PDF Reader] page ${pageNumber} visual analysis failed`, error);
      meta.visualState = "error";
      meta.element.dataset.visualState = "error";
    });
  } catch (error) {
    if (error?.name !== "RenderingCancelledException") throw error;
  } finally {
    if (generation === meta.renderGeneration) meta.renderTask = null;
  }
}


const SEMANTIC_CACHE_VERSION = "6.3.0";
const SEMANTIC_DB_NAME = "cpdf-semantic-cache";
const SEMANTIC_DB_VERSION = 1;
const SEMANTIC_STORE = "pages";
const SEMANTIC_ROLE_LABELS = {
  body: "段落",
  list: "列表项",
  heading: "标题",
  caption: "图注",
  formula: "公式",
  metadata: "信息",
  "header-footer": "页眉页脚",
  line: "文本行",
  sentence: "句子"
};

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function setSemanticStatus(text, stateName = "working") {
  elements.semanticStatus.textContent = text;
  elements.semanticStatus.dataset.state = stateName;
}

function ensureSemanticWorker() {
  if (state.semanticWorker) return state.semanticWorker;
  const worker = new Worker(chrome.runtime.getURL("semantic-worker.js"));
  worker.addEventListener("message", (event) => {
    const message = event.data || {};
    const pending = state.semanticRequests.get(message.requestId);
    if (!pending) return;
    state.semanticRequests.delete(message.requestId);
    if (message.type === "PARSE_RESULT") pending.resolve(message.model);
    else pending.reject(new Error(message.error || "语义解析失败"));
  });
  worker.addEventListener("error", (event) => {
    console.error("[Split PDF Reader] semantic worker error", event);
    for (const pending of state.semanticRequests.values()) pending.reject(new Error("语义解析进程异常"));
    state.semanticRequests.clear();
    state.semanticWorker = null;
    setSemanticStatus("解析异常", "error");
  });
  state.semanticWorker = worker;
  return worker;
}

function parseSemanticPage(payload) {
  const worker = ensureSemanticWorker();
  const requestId = ++state.semanticRequestId;
  return new Promise((resolve, reject) => {
    state.semanticRequests.set(requestId, { resolve, reject });
    worker.postMessage({ type: "PARSE_PAGE", requestId, payload });
  });
}

function openSemanticDb() {
  if (state.semanticDb) return Promise.resolve(state.semanticDb);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SEMANTIC_DB_NAME, SEMANTIC_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SEMANTIC_STORE)) {
        const store = db.createObjectStore(SEMANTIC_STORE, { keyPath: "key" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
    };
    request.onsuccess = () => {
      state.semanticDb = request.result;
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error("无法打开语义缓存"));
  });
}

async function getCachedSemanticPage(key) {
  try {
    const db = await openSemanticDb();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(SEMANTIC_STORE, "readonly");
      const request = transaction.objectStore(SEMANTIC_STORE).get(key);
      request.onsuccess = () => resolve(request.result?.model || null);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  }
}

async function putCachedSemanticPage(key, model) {
  try {
    const db = await openSemanticDb();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(SEMANTIC_STORE, "readwrite");
      transaction.objectStore(SEMANTIC_STORE).put({ key, model, updatedAt: Date.now() });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } catch (error) {
    console.warn("[Split PDF Reader] semantic cache write failed", error);
  }
}

async function semanticDocumentFingerprint(buffer) {
  const bytes = new Uint8Array(buffer);
  const sampleSize = Math.min(524288, bytes.length);
  const tailStart = Math.max(0, bytes.length - sampleSize);
  const lengthBytes = new TextEncoder().encode(`:${bytes.length}:`);
  const sample = new Uint8Array(sampleSize + (bytes.length > sampleSize ? sampleSize : 0) + lengthBytes.length);
  sample.set(bytes.subarray(0, sampleSize), 0);
  let offset = sampleSize;
  if (bytes.length > sampleSize) {
    sample.set(bytes.subarray(tailStart), offset);
    offset += sampleSize;
  }
  sample.set(lengthBytes, offset);
  const digest = await crypto.subtle.digest("SHA-256", sample);
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, "0")).join("");
}

function getPageTextContent(meta) {
  if (!meta.textContentPromise) meta.textContentPromise = meta.page.getTextContent({ includeMarkedContent: false });
  return meta.textContentPromise;
}

function textContentToSemanticPayload(meta, textContent) {
  const viewport = meta.page.getViewport({ scale: 1 });
  const styles = textContent.styles || {};
  const items = [];
  for (let sourceIndex = 0; sourceIndex < textContent.items.length; sourceIndex += 1) {
    const source = textContent.items[sourceIndex];
    if (!source?.str?.trim?.()) continue;
    const transform = pdfjsLib.Util.transform(viewport.transform, source.transform);
    const fontHeight = Math.max(0.5, Math.hypot(transform[2], transform[3]) || Number(source.height) || 1);
    const style = styles[source.fontName] || {};
    const ascent = Number.isFinite(style.ascent)
      ? style.ascent
      : Number.isFinite(style.descent)
        ? 1 + style.descent
        : 0.82;
    const width = Math.max(0.5, Math.abs(Number(source.width) || Math.hypot(transform[0], transform[1])));
    const baseline = transform[5];
    const top = baseline - fontHeight * clamp(ascent, 0.55, 1.15);
    const left = source.dir === "rtl" ? transform[4] - width : transform[4];
    items.push({
      sourceIndex,
      text: source.str,
      left,
      right: left + width,
      top,
      bottom: top + fontHeight,
      width,
      height: fontHeight,
      baseline,
      hasEOL: Boolean(source.hasEOL),
      fontName: source.fontName || ""
    });
  }
  return {
    pageNumber: meta.pageNumber,
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    items
  };
}

function hydrateSemanticModel(model) {
  if (!model) return null;
  model.blockMap = new Map((model.blocks || []).map((block) => [block.id, block]));
  model.lineMap = new Map((model.lines || []).map((line) => [line.id, line]));
  return model;
}

async function prepareSemanticDocument(token, buffer) {
  state.semanticReadyPages = 0;
  state.semanticCacheHits = 0;
  state.semanticTotalPages = state.pdf?.numPages || 0;
  setSemanticStatus(`解析 0/${state.semanticTotalPages}`, "working");

  try {
    state.semanticDocumentKey = await semanticDocumentFingerprint(buffer);
  } catch {
    state.semanticDocumentKey = `${buffer.byteLength}-${state.name}`;
  }
  if (token !== state.loadToken || !state.pdf) return;

  const order = Array.from({ length: state.pdf.numPages }, (_, index) => index + 1);
  for (const pageNumber of order) {
    if (token !== state.loadToken || !state.pdf) return;
    const meta = state.pages.get(pageNumber);
    if (!meta) continue;
    const cacheKey = `${SEMANTIC_CACHE_VERSION}:${state.semanticDocumentKey}:${pageNumber}`;
    try {
      let model = await getCachedSemanticPage(cacheKey);
      if (token !== state.loadToken) return;
      if (model?.parserVersion === SEMANTIC_CACHE_VERSION) {
        state.semanticCacheHits += 1;
      } else {
        const textContent = await getPageTextContent(meta);
        if (token !== state.loadToken) return;
        model = await parseSemanticPage(textContentToSemanticPayload(meta, textContent));
        if (token !== state.loadToken) return;
        putCachedSemanticPage(cacheKey, model);
      }
      meta.semanticModel = hydrateSemanticModel(model);
      meta.semanticState = "ready";
      const renderedCanvas = meta.element.querySelector("canvas");
      if (renderedCanvas) requestVisualAnalysis(meta, renderedCanvas).catch(() => {});
    } catch (error) {
      console.warn(`[Split PDF Reader] page ${pageNumber} semantic parse failed`, error);
      meta.semanticState = "error";
    }

    state.semanticReadyPages += 1;
    const cached = state.semanticCacheHits ? ` · 缓存 ${state.semanticCacheHits}` : "";
    setSemanticStatus(`解析 ${state.semanticReadyPages}/${state.semanticTotalPages}${cached}`, "working");
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (token !== state.loadToken) return;
  const failed = [...state.pages.values()].filter((meta) => meta.semanticState === "error").length;
  if (failed) setSemanticStatus(`已完成 · ${failed} 页降级`, "warning");
  else if (state.semanticCacheHits === state.semanticTotalPages) setSemanticStatus("语义已缓存", "ready");
  else setSemanticStatus("语义就绪", "ready");
}



const VISUAL_ROLE_LABELS = {
  figure: "图片",
  table: "表格",
  formula: "公式",
  diagram: "图示"
};

function ensureVisualWorker() {
  if (state.visualWorker) return state.visualWorker;
  const worker = new Worker(chrome.runtime.getURL("visual-worker.js"));
  worker.addEventListener("message", (event) => {
    const message = event.data || {};
    const pending = state.visualRequests.get(message.requestId);
    if (!pending) return;
    state.visualRequests.delete(message.requestId);
    if (message.type === "VISUAL_RESULT") pending.resolve(message.model);
    else pending.reject(new Error(message.error || "图片区域识别失败"));
  });
  worker.addEventListener("error", (event) => {
    console.error("[Split PDF Reader] visual worker error", event);
    for (const pending of state.visualRequests.values()) pending.reject(new Error("图片识别进程异常"));
    state.visualRequests.clear();
    state.visualWorker = null;
  });
  state.visualWorker = worker;
  return worker;
}

function parseVisualPage(payload, transfer = []) {
  const worker = ensureVisualWorker();
  const requestId = ++state.visualRequestId;
  return new Promise((resolve, reject) => {
    state.visualRequests.set(requestId, { resolve, reject });
    worker.postMessage({ type: "PARSE_VISUAL", requestId, payload }, transfer);
  });
}

function boundsFromBoxes(boxes = []) {
  if (!boxes.length) return null;
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    right: Math.max(...boxes.map((box) => box.right)),
    top: Math.min(...boxes.map((box) => box.top)),
    bottom: Math.max(...boxes.map((box) => box.bottom))
  };
}

function regionArea(region) {
  return Math.max(0, region.right - region.left) * Math.max(0, region.bottom - region.top);
}

function horizontalOverlapRatio(a, b) {
  const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  return overlap / Math.max(1, Math.min(a.right - a.left, b.right - b.left));
}

function visualCaptionType(text) {
  const value = normalizeText(text);
  if (/^(?:figure|fig\.?|图)\s*\d+/i.test(value)) return "figure";
  if (/^(?:table|表)\s*[\divxlcdm]+/i.test(value)) return "table";
  if (/^(?:algorithm|算法)\s*\d+/i.test(value)) return "diagram";
  return "";
}

function blockBounds(block) {
  return boundsFromBoxes(block?.boxes || []);
}


function verticalGap(a, b) {
  if (a.bottom < b.top) return b.top - a.bottom;
  if (b.bottom < a.top) return a.top - b.bottom;
  return 0;
}

function verticalOverlapRatio(a, b) {
  const overlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return overlap / Math.max(1, Math.min(a.bottom - a.top, b.bottom - b.top));
}

function intersectionRatio(a, b) {
  const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const intersection = width * height;
  return intersection / Math.max(1, Math.min(regionArea(a), regionArea(b)));
}

function horizontalGap(a, b) {
  if (a.right < b.left) return b.left - a.right;
  if (b.right < a.left) return a.left - b.right;
  return 0;
}

function mathSignalForText(text, parts = []) {
  const value = normalizeText(text);
  const operators = value.match(/[=+\-−×÷*/^_∑Σ∏∫√≤≥≈≠∞]/g) || [];
  const brackets = value.match(/[(){}\[\]]/g) || [];
  const equationNumberCue = /\(\s*\d{1,3}\s*\)\s*$/.test(value);
  const functionCue = /\b(?:min|max|mean|std|clip|sim|argmin|argmax|log|exp|softmax|loss)\s*\(/i.test(value);
  const scriptCue = /(?:_[A-Za-z0-9({]|\^[A-Za-z0-9({]|[A-Za-z]\s*[ijtk]\b)/.test(value);
  const relationCue = /(?:<=|>=|≈|≃|∝|∈|∀|∑|Σ|∫|√)/.test(value);
  const wordCount = (value.match(/[A-Za-z]{3,}/g) || []).length;
  const compactParts = parts.filter((part) => normalizeText(part).length <= 8).length;
  const mathScore = operators.length * 0.9
    + Math.min(2.2, brackets.length * 0.18)
    + (equationNumberCue ? 2.4 : 0)
    + (functionCue ? 1.8 : 0)
    + (scriptCue ? 1.1 : 0)
    + (relationCue ? 1.5 : 0)
    + (compactParts >= 2 ? 0.7 : 0)
    - Math.min(2.4, wordCount * 0.12);
  const mathLike = mathScore >= 3.1
    || (equationNumberCue && operators.length >= 1)
    || (functionCue && operators.length >= 2);
  return { mathLike, mathScore, equationNumberCue, operatorCount: operators.length };
}

function groupSemanticRows(lines, bodyHeight) {
  const source = (lines || [])
    .filter((line) => line && line.role !== "header-footer" && line.role !== "caption")
    .map((line) => ({ ...line, centerY: Number(line.centerY) || (line.top + line.bottom) / 2 }))
    .sort((a, b) => a.centerY - b.centerY || a.left - b.left);
  const groups = [];
  const threshold = Math.max(1.5, bodyHeight * 0.34);
  for (const line of source) {
    let target = null;
    for (let index = groups.length - 1; index >= Math.max(0, groups.length - 8); index -= 1) {
      const group = groups[index];
      const centerDelta = Math.abs(line.centerY - group.centerY);
      const overlap = Math.max(0, Math.min(line.bottom, group.bottom) - Math.max(line.top, group.top));
      const overlapRatio = overlap / Math.max(1, Math.min(line.bottom - line.top, group.bottom - group.top));
      if (centerDelta <= threshold || overlapRatio >= 0.28) {
        target = group;
        break;
      }
    }
    if (!target) {
      target = { lines: [], left: line.left, right: line.right, top: line.top, bottom: line.bottom, centerY: line.centerY };
      groups.push(target);
    }
    target.lines.push(line);
    target.left = Math.min(target.left, line.left);
    target.right = Math.max(target.right, line.right);
    target.top = Math.min(target.top, line.top);
    target.bottom = Math.max(target.bottom, line.bottom);
    target.centerY = target.lines.reduce((sum, item) => sum + item.centerY, 0) / target.lines.length;
  }
  for (const group of groups) group.lines.sort((a, b) => a.left - b.left);
  return groups.sort((a, b) => a.top - b.top || a.left - b.left);
}

function tableRowMetrics(row, pageWidth, bodyHeight) {
  const parts = row.lines.map((line) => normalizeText(line.text)).filter(Boolean);
  const combined = parts.join(" | ");
  const tokens = combined.match(/[A-Za-z]+(?:-[A-Za-z]+)*|\d+(?:\.\d+)?%?|[^\s]/g) || [];
  const numericTokens = tokens.filter((token) => /^[-+]?\d+(?:\.\d+)?%?$/.test(token)).length;
  const numericRatio = numericTokens / Math.max(1, tokens.length);
  const shortRatio = parts.filter((part) => part.length <= 20).length / Math.max(1, parts.length);
  const averageLength = parts.reduce((sum, part) => sum + part.length, 0) / Math.max(1, parts.length);
  const coverage = (row.right - row.left) / Math.max(1, pageWidth);
  const headerCue = /\b(?:method|model|dataset|setting|retrieval|naive|complex|comp\.?|llm|asr|accuracy|precision|recall|f1|nq|hotpotqa|ms-?marco|mean|avg|ours|baseline|defen[cs]e|m\s*=|k\s*=)\b/i.test(combined);
  const proseLike = parts.length <= 2 && averageLength > 58 && numericRatio < 0.12;
  const math = mathSignalForText(combined, parts);
  const effectiveHeaderCue = headerCue && (!math.mathLike || (parts.length >= 3 && !math.equationNumberCue));
  let score = 0;
  if (parts.length >= 4) score += 3.2;
  else if (parts.length === 3) score += 2.6;
  else if (parts.length === 2) score += 1.0;
  if (numericRatio >= 0.48) score += 2.5;
  else if (numericRatio >= 0.28) score += 1.7;
  else if (numericRatio >= 0.14) score += 0.8;
  if (shortRatio >= 0.68) score += 1.4;
  else if (shortRatio >= 0.45) score += 0.7;
  if (coverage >= 0.48) score += 1.0;
  else if (coverage >= 0.28) score += 0.45;
  if (effectiveHeaderCue) score += 1.4;
  if (row.bottom - row.top <= bodyHeight * 1.8) score += 0.25;
  if (proseLike) score -= 3.0;
  if (math.mathLike && !effectiveHeaderCue) score = Math.min(-1.0, score - 4.8);
  if (math.equationNumberCue && !effectiveHeaderCue) score -= 1.4;
  if (parts.length === 1 && numericRatio < 0.25 && !effectiveHeaderCue) score -= 1.2;
  return { ...row, parts, text: combined, numericRatio, shortRatio, coverage, proseLike, headerCue: effectiveHeaderCue, score, ...math };
}

function alignedColumnCount(rows, pageWidth, bodyHeight) {
  const binSize = Math.max(bodyHeight * 1.7, pageWidth * 0.018);
  const rowBins = rows.map((row) => new Set(row.lines.map((line) => Math.round(((line.left + line.right) / 2) / binSize))));
  const counts = new Map();
  for (const bins of rowBins) for (const bin of bins) counts.set(bin, (counts.get(bin) || 0) + 1);
  const needed = Math.max(2, Math.ceil(rows.length * 0.34));
  return Array.from(counts.values()).filter((count) => count >= needed).length;
}

function detectSemanticTableRegions(meta, captions) {
  const semantic = meta.semanticModel;
  if (!semantic?.lines?.length) return [];
  const pageWidth = semantic.pageWidth;
  const pageHeight = semantic.pageHeight;
  const bodyHeight = semantic.bodyHeight || 10;
  const rows = groupSemanticRows(semantic.lines, bodyHeight)
    .map((row) => tableRowMetrics(row, pageWidth, bodyHeight));
  const clusters = [];
  let current = [];
  let weakAllowance = 0;
  const flush = () => {
    if (current.length) clusters.push(current);
    current = [];
    weakAllowance = 0;
  };

  for (const row of rows) {
    if (!current.length) {
      if (row.score >= 2.35) current = [row];
      continue;
    }
    const previous = current.at(-1);
    const gap = row.top - previous.bottom;
    const commonWidth = Math.max(0, Math.min(previous.right, row.right) - Math.max(previous.left, row.left));
    const overlap = commonWidth / Math.max(1, Math.min(previous.right - previous.left, row.right - row.left));
    const close = gap <= Math.max(bodyHeight * 2.0, pageHeight * 0.014);
    const acceptable = row.score >= 1.15 || (row.score >= 0.35 && overlap >= 0.36);
    if (close && acceptable) {
      current.push(row);
      if (row.score < 1.15) weakAllowance += 1;
      if (weakAllowance <= 1) continue;
    }
    flush();
    if (row.score >= 2.35) current = [row];
  }
  flush();

  const tableCaptions = captions.filter((caption) => caption.type === "table");
  const results = [];
  for (const cluster of clusters) {
    const expanded = [...cluster];
    const firstIndex = rows.indexOf(cluster[0]);
    const lastIndex = rows.indexOf(cluster.at(-1));
    for (let step = 1; step <= 2; step += 1) {
      const above = rows[firstIndex - step];
      const anchor = expanded[0];
      if (above) {
        const gap = anchor.top - above.bottom;
        const overlap = horizontalOverlapRatio(anchor, above);
        if (gap <= bodyHeight * 1.75 && overlap >= 0.42 && !above.proseLike && !above.mathLike) expanded.unshift(above);
      }
      const below = rows[lastIndex + step];
      const tail = expanded.at(-1);
      if (below) {
        const gap = below.top - tail.bottom;
        const overlap = horizontalOverlapRatio(tail, below);
        if (gap <= bodyHeight * 1.75 && overlap >= 0.42 && !below.proseLike && !below.mathLike) expanded.push(below);
      }
    }
    const strongRows = expanded.filter((row) => row.score >= 2.35).length;
    const bounds = {
      left: Math.min(...expanded.map((row) => row.left)),
      right: Math.max(...expanded.map((row) => row.right)),
      top: Math.min(...expanded.map((row) => row.top)),
      bottom: Math.max(...expanded.map((row) => row.bottom))
    };
    const coverage = (bounds.right - bounds.left) / pageWidth;
    const columns = alignedColumnCount(expanded, pageWidth, bodyHeight);
    const mathRows = expanded.filter((row) => row.mathLike).length;
    const nearCaption = tableCaptions.find((caption) => {
      const gap = verticalGap(bounds, caption.bounds);
      return gap <= pageHeight * 0.14 && horizontalOverlapRatio(bounds, caption.bounds) >= 0.12;
    });
    const formulaDominant = mathRows >= 2 && mathRows / Math.max(1, expanded.length) >= 0.45;
    const validByRows = expanded.length >= 3 && strongRows >= 2 && columns >= 2 && coverage >= 0.20 && !formulaDominant;
    const validByCaption = Boolean(nearCaption && expanded.length >= 2 && strongRows >= 1 && columns >= 2);
    if ((!validByRows && !validByCaption) || (formulaDominant && !nearCaption)) continue;
    const padX = Math.max(bodyHeight * 0.9, pageWidth * 0.012);
    const padY = Math.max(bodyHeight * 0.48, pageHeight * 0.004);
    const region = {
      id: `${meta.pageNumber}-semantic-table-${results.length}`,
      kind: "table",
      source: "semantic-table",
      left: clamp(bounds.left - padX, 0, pageWidth),
      right: clamp(bounds.right + padX, 0, pageWidth),
      top: clamp(bounds.top - padY, 0, pageHeight),
      bottom: clamp(bounds.bottom + padY, 0, pageHeight),
      confidence: nearCaption ? 0.94 : 0.87,
      page: meta.pageNumber,
      rowCount: expanded.length,
      columnCount: columns,
      caption: nearCaption?.block?.text || "",
      captionBounds: nearCaption?.bounds || null
    };
    results.push(region);
  }
  return results;
}

function detectFormulaRegions(meta) {
  const semantic = meta.semanticModel;
  if (!semantic?.lines?.length) return [];
  const pageWidth = semantic.pageWidth;
  const pageHeight = semantic.pageHeight;
  const bodyHeight = semantic.bodyHeight || 10;
  const rows = groupSemanticRows(semantic.lines, bodyHeight);
  const results = [];
  for (const row of rows) {
    const parts = row.lines.map((line) => normalizeText(line.text)).filter(Boolean);
    const text = parts.join(" ");
    const signal = mathSignalForText(text, parts);
    const roleFormula = row.lines.some((line) => line.role === "formula");
    if (!roleFormula && !signal.mathLike) continue;
    if (visualCaptionType(text)) continue;
    const wordCount = (text.match(/[A-Za-z]{4,}/g) || []).length;
    if (!signal.mathLike && wordCount > 8) continue;
    const padX = Math.max(bodyHeight * 0.55, (row.right - row.left) * 0.018);
    const padY = Math.max(bodyHeight * 0.20, 1.5);
    results.push({
      id: `${meta.pageNumber}-formula-line-${results.length}`,
      kind: "formula",
      source: "semantic-formula-line",
      caption: text,
      captionBounds: null,
      left: clamp(row.left - padX, 0, pageWidth),
      right: clamp(row.right + padX, 0, pageWidth),
      top: clamp(row.top - padY, 0, pageHeight),
      bottom: clamp(row.bottom + padY, 0, pageHeight),
      confidence: signal.mathLike ? 0.91 : 0.80,
      page: meta.pageNumber,
      equationNumberCue: signal.equationNumberCue
    });
  }
  return results;
}

function mergeAlignedFigureRegions(regions, bodyHeight, pageWidth, pageHeight) {
  const candidates = regions
    .filter((region) => region.source === "visual-worker" && region.kind === "figure")
    .sort((a, b) => a.top - b.top || a.left - b.left);
  if (candidates.length < 2) return regions;
  const used = new Set();
  const groups = [];
  for (const seed of candidates) {
    if (used.has(seed)) continue;
    const members = [seed];
    used.add(seed);
    let bounds = { ...seed };
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const candidate of candidates) {
        if (used.has(candidate)) continue;
        const overlapY = verticalOverlapRatio(bounds, candidate);
        const heightA = Math.max(1, bounds.bottom - bounds.top);
        const heightB = Math.max(1, candidate.bottom - candidate.top);
        const centerDelta = Math.abs((bounds.top + bounds.bottom) / 2 - (candidate.top + candidate.bottom) / 2);
        const aligned = overlapY >= 0.34 || centerDelta <= Math.max(heightA, heightB) * 0.48;
        const gapX = horizontalGap(bounds, candidate);
        const close = gapX <= Math.max(pageWidth * 0.16, bodyHeight * 5.5);
        const similarScale = Math.min(heightA, heightB) / Math.max(heightA, heightB) >= 0.30;
        const union = {
          left: Math.min(bounds.left, candidate.left),
          right: Math.max(bounds.right, candidate.right),
          top: Math.min(bounds.top, candidate.top),
          bottom: Math.max(bounds.bottom, candidate.bottom)
        };
        const unionArea = regionArea(union) / Math.max(1, pageWidth * pageHeight);
        if (!aligned || !close || !similarScale || unionArea > 0.72) continue;
        members.push(candidate);
        used.add(candidate);
        bounds = union;
        expanded = true;
      }
    }
    if (members.length >= 2 && (bounds.right - bounds.left) >= pageWidth * 0.28) {
      groups.push({ members, bounds });
    } else {
      for (const member of members) used.delete(member);
    }
  }
  if (!groups.length) return regions;
  const consumed = new Set(groups.flatMap((group) => group.members));
  const composites = groups.map((group, index) => ({
    id: `visual-group-${index}`,
    kind: "figure",
    source: "visual-group",
    left: clamp(group.bounds.left - pageWidth * 0.008, 0, pageWidth),
    right: clamp(group.bounds.right + pageWidth * 0.008, 0, pageWidth),
    top: clamp(group.bounds.top - bodyHeight * 0.28, 0, pageHeight),
    bottom: clamp(group.bounds.bottom + bodyHeight * 0.28, 0, pageHeight),
    confidence: Math.min(0.95, Math.max(...group.members.map((item) => item.confidence || 0.55)) + 0.05),
    memberIds: group.members.map((item) => item.id),
    caption: "",
    captionBounds: null,
    page: group.members[0]?.page || 1
  }));
  return [...regions.filter((region) => !consumed.has(region)), ...composites];
}

function mergeTableRegions(regions, bodyHeight, pageWidth, pageHeight) {
  const tables = regions.filter((region) => region.kind === "table").sort((a, b) => a.top - b.top || a.left - b.left);
  const others = regions.filter((region) => region.kind !== "table");
  const merged = [];
  for (const table of tables) {
    const existing = merged.find((candidate) => {
      const overlap = intersectionRatio(candidate, table);
      const gap = verticalGap(candidate, table);
      return overlap >= 0.28 || (gap <= bodyHeight * 1.1 && horizontalOverlapRatio(candidate, table) >= 0.62);
    });
    if (!existing) {
      merged.push({ ...table });
      continue;
    }
    existing.left = Math.min(existing.left, table.left);
    existing.right = Math.max(existing.right, table.right);
    existing.top = Math.min(existing.top, table.top);
    existing.bottom = Math.max(existing.bottom, table.bottom);
    existing.caption = existing.caption || table.caption;
    existing.captionBounds = existing.captionBounds || table.captionBounds;
    existing.confidence = Math.max(existing.confidence || 0, table.confidence || 0);
    existing.source = existing.source === "semantic-table" || table.source === "semantic-table" ? "semantic-table" : existing.source;
  }

  const consumed = new Set();
  for (const table of merged) {
    for (const region of others) {
      if (region.source !== "visual-worker") continue;
      const overlap = intersectionRatio(region, table);
      const horizontal = horizontalOverlapRatio(region, table);
      const vertical = verticalOverlapRatio(region, table);
      const close = verticalGap(region, table) <= bodyHeight * 0.85;
      if (overlap < 0.16 && !(close && horizontal >= 0.55) && !(horizontal >= 0.38 && vertical >= 0.42)) continue;
      table.left = Math.min(table.left, region.left);
      table.right = Math.max(table.right, region.right);
      table.top = Math.min(table.top, region.top);
      table.bottom = Math.max(table.bottom, region.bottom);
      consumed.add(region);
    }
  }

  const fullTables = merged.map((table, index) => ({
    ...table,
    id: table.id || `table-${index}`,
    left: clamp(table.left, 0, pageWidth),
    right: clamp(table.right, 0, pageWidth),
    top: clamp(table.top, 0, pageHeight),
    bottom: clamp(table.bottom, 0, pageHeight)
  }));
  const filteredOthers = others.filter((region) => !consumed.has(region)
    && !fullTables.some((table) => intersectionRatio(region, table) >= 0.30));
  return [...filteredOthers, ...fullTables];
}

function nearbyContextForRegion(meta, region) {
  const blocks = meta.semanticModel?.blocks || [];
  if (!blocks.length) return { caption: region.caption || "", context: "" };
  const centerY = (region.top + region.bottom) / 2;
  const withBounds = blocks.map((block) => ({ block, bounds: blockBounds(block) })).filter((item) => item.bounds);
  const nearby = withBounds
    .map((item) => ({
      ...item,
      distance: item.bounds.bottom < region.top
        ? region.top - item.bounds.bottom
        : item.bounds.top > region.bottom
          ? item.bounds.top - region.bottom
          : 0
    }))
    .filter((item) => item.block.role !== "header-footer")
    .sort((a, b) => a.distance - b.distance || Math.abs((a.bounds.top + a.bounds.bottom) / 2 - centerY) - Math.abs((b.bounds.top + b.bounds.bottom) / 2 - centerY));

  const heading = nearby.find((item) => item.block.role === "heading" && item.bounds.bottom <= region.bottom)?.block?.text || "";
  const prose = nearby
    .filter((item) => ["body", "list", "caption"].includes(item.block.role))
    .slice(0, 4)
    .map((item) => item.block.text)
    .filter(Boolean);
  const context = normalizeText([heading, ...prose].join("\n")).slice(0, 2600);
  return { caption: region.caption || "", context };
}

function enrichVisualRegions(meta, model) {
  const semantic = meta.semanticModel;
  if (!semantic) return { ...model, regions: [] };
  const pageWidth = semantic.pageWidth;
  const pageHeight = semantic.pageHeight;
  const bodyHeight = semantic.bodyHeight || 10;
  const captions = (semantic.blocks || [])
    .map((block) => ({ block, type: visualCaptionType(block.text), bounds: blockBounds(block) }))
    .filter((item) => item.type && item.bounds);

  let regions = (model.regions || []).map((raw, index) => ({
    ...raw,
    id: `${meta.pageNumber}-visual-${index}`,
    kind: "figure",
    source: "visual-worker",
    caption: "",
    captionBounds: null,
    page: meta.pageNumber
  }));

  regions = mergeAlignedFigureRegions(regions, bodyHeight, pageWidth, pageHeight);
  regions.push(...detectSemanticTableRegions(meta, captions));
  regions.push(...detectFormulaRegions(meta));

  const absorbedVisualIds = new Set();
  for (const caption of captions) {
    let best = null;
    let bestScore = -Infinity;
    for (const region of regions) {
      if (absorbedVisualIds.has(region.id) || region.kind === "formula") continue;
      const overlap = horizontalOverlapRatio(region, caption.bounds);
      if (overlap < 0.10) continue;
      const captionBelowGap = caption.bounds.top - region.bottom;
      const captionAboveGap = region.top - caption.bounds.bottom;
      const distance = verticalGap(region, caption.bounds);
      if (distance > pageHeight * 0.30) continue;
      let directionBonus = 0;
      let typeBonus = 0;
      if (caption.type === "table") {
        if (region.kind === "table") typeBonus += 42;
        if (captionBelowGap >= -bodyHeight * 0.9) directionBonus += 34;
        else if (captionAboveGap >= -bodyHeight * 0.9) directionBonus += 18;
      } else {
        if (captionBelowGap >= -bodyHeight * 0.9) directionBonus += 30;
        else if (captionAboveGap >= -bodyHeight * 0.9) directionBonus += 8;
      }
      const sourceBonus = region.source === "semantic-table" && caption.type === "table" ? 16 : 0;
      const score = overlap * 92 + directionBonus + typeBonus + sourceBonus - distance / Math.max(1, bodyHeight) * 2.2;
      if (score > bestScore) {
        best = region;
        bestScore = score;
      }
    }

    if (best && bestScore > 14) {
      best.kind = caption.type;
      best.caption = caption.block.text;
      best.captionBounds = caption.bounds;
      best.confidence = Math.max(best.confidence || 0.55, caption.type === "table" ? 0.91 : 0.84);
      if (["figure", "diagram"].includes(caption.type)) {
        for (const sibling of regions) {
          if (sibling === best || absorbedVisualIds.has(sibling.id) || sibling.kind !== "figure") continue;
          if (!["visual-worker", "visual-group"].includes(sibling.source)) continue;
          const captionDistance = verticalGap(sibling, caption.bounds);
          if (captionDistance > pageHeight * 0.34) continue;
          const overlapY = verticalOverlapRatio(best, sibling);
          const heightA = Math.max(1, best.bottom - best.top);
          const heightB = Math.max(1, sibling.bottom - sibling.top);
          const centerDelta = Math.abs((best.top + best.bottom) / 2 - (sibling.top + sibling.bottom) / 2);
          const aligned = overlapY >= 0.20 || centerDelta <= Math.max(heightA, heightB) * 0.62;
          const gapX = horizontalGap(best, sibling);
          if (!aligned || gapX > pageWidth * 0.22) continue;
          const union = {
            left: Math.min(best.left, sibling.left),
            right: Math.max(best.right, sibling.right),
            top: Math.min(best.top, sibling.top),
            bottom: Math.max(best.bottom, sibling.bottom)
          };
          if (regionArea(union) > pageWidth * pageHeight * 0.74) continue;
          best.left = union.left;
          best.right = union.right;
          best.top = union.top;
          best.bottom = union.bottom;
          best.source = "visual-group";
          best.memberIds = [...new Set([...(best.memberIds || [best.id]), ...(sibling.memberIds || [sibling.id])])];
          absorbedVisualIds.add(sibling.id);
        }
      }
      continue;
    }

    const nearestRaw = regions
      .filter((region) => region.source === "visual-worker")
      .map((region) => ({ region, distance: verticalGap(region, caption.bounds), overlap: horizontalOverlapRatio(region, caption.bounds) }))
      .filter((item) => item.distance <= pageHeight * 0.24 && item.overlap >= 0.08)
      .sort((a, b) => a.distance - b.distance || b.overlap - a.overlap)[0]?.region;
    if (nearestRaw) {
      nearestRaw.kind = caption.type;
      nearestRaw.caption = caption.block.text;
      nearestRaw.captionBounds = caption.bounds;
      if (caption.type === "table") {
        const captionBelow = caption.bounds.top >= nearestRaw.bottom - bodyHeight;
        const captionAbove = caption.bounds.bottom <= nearestRaw.top + bodyHeight;
        nearestRaw.left = clamp(Math.min(nearestRaw.left, caption.bounds.left - pageWidth * 0.16), 0, pageWidth);
        nearestRaw.right = clamp(Math.max(nearestRaw.right, caption.bounds.right + pageWidth * 0.16), 0, pageWidth);
        if (captionBelow) {
          nearestRaw.top = Math.max(bodyHeight, Math.min(nearestRaw.top, caption.bounds.top - pageHeight * 0.31));
          nearestRaw.bottom = Math.min(pageHeight, Math.max(nearestRaw.bottom, caption.bounds.top - bodyHeight * 0.18));
        } else if (captionAbove) {
          nearestRaw.top = Math.max(0, Math.min(nearestRaw.top, caption.bounds.bottom + bodyHeight * 0.18));
          nearestRaw.bottom = Math.min(pageHeight - bodyHeight, Math.max(nearestRaw.bottom, caption.bounds.bottom + pageHeight * 0.31));
        }
      }
      nearestRaw.confidence = Math.max(nearestRaw.confidence || 0.55, caption.type === "table" ? 0.79 : 0.76);
      continue;
    }

    const columnPadding = pageWidth * 0.035;
    let top;
    let bottom;
    if (caption.type === "table") {
      bottom = caption.bounds.top - bodyHeight * 0.25;
      top = Math.max(bodyHeight, bottom - pageHeight * 0.30);
    } else {
      bottom = caption.bounds.top - bodyHeight * 0.30;
      top = Math.max(bodyHeight, bottom - pageHeight * 0.28);
    }
    if (bottom - top > pageHeight * 0.055) {
      regions.push({
        id: `${meta.pageNumber}-caption-visual-${regions.length}`,
        kind: caption.type,
        source: "caption-fallback",
        caption: caption.block.text,
        captionBounds: caption.bounds,
        left: Math.max(columnPadding, caption.bounds.left - pageWidth * 0.16),
        right: Math.min(pageWidth - columnPadding, caption.bounds.right + pageWidth * 0.16),
        top,
        bottom,
        confidence: 0.62,
        page: meta.pageNumber
      });
    }
  }



  regions = regions.filter((region) => !absorbedVisualIds.has(region.id));
  regions = mergeTableRegions(regions, bodyHeight, pageWidth, pageHeight);
  const filtered = regions
    .filter((region) => region.right > region.left && region.bottom > region.top)
    .filter((region) => regionArea(region) < pageWidth * pageHeight * 0.84)
    .sort((a, b) => regionArea(a) - regionArea(b));

  for (const region of filtered) Object.assign(region, nearbyContextForRegion(meta, region));
  return { ...model, parserVersion: "6.3.0", regions: filtered };
}

async function requestVisualAnalysis(meta, sourceCanvas) {
  if (!meta || !sourceCanvas || meta.semanticState !== "ready") return;
  if (meta.visualState === "ready" || meta.visualState === "working") return;
  meta.visualState = "working";
  meta.element.dataset.visualState = "working";

  const maxWidth = 360;
  const maxHeight = 500;
  const scale = Math.min(1, maxWidth / Math.max(1, sourceCanvas.width), maxHeight / Math.max(1, sourceCanvas.height));
  const width = Math.max(120, Math.round(sourceCanvas.width * scale));
  const height = Math.max(120, Math.round(sourceCanvas.height * scale));
  const sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = width;
  sampleCanvas.height = height;
  const context = sampleCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(sourceCanvas, 0, 0, width, height);
  const imageData = context.getImageData(0, 0, width, height);
  const semantic = meta.semanticModel;
  const payload = {
    pageNumber: meta.pageNumber,
    pageWidth: semantic.pageWidth,
    pageHeight: semantic.pageHeight,
    bitmapWidth: width,
    bitmapHeight: height,
    textBoxes: (semantic.lines || []).map((line) => ({
      left: line.left,
      right: line.right,
      top: line.top,
      bottom: line.bottom
    })),
    pixelBuffer: imageData.data.buffer
  };
  try {
    const rawModel = await parseVisualPage(payload, [payload.pixelBuffer]);
    if (meta.pageNumber !== rawModel.pageNumber || !state.pages.has(meta.pageNumber)) return;
    meta.visualModel = enrichVisualRegions(meta, rawModel);
    meta.visualState = "ready";
    meta.element.dataset.visualState = "ready";
  } catch (error) {
    meta.visualState = "error";
    meta.element.dataset.visualState = "error";
    throw error;
  }
}

function visualRegionForPoint(meta, clientX, clientY) {
  const model = meta.visualModel;
  if (!model?.regions?.length) return null;
  const pageRect = meta.element.getBoundingClientRect();
  const x = (clientX - pageRect.left) * model.pageWidth / Math.max(1, pageRect.width);
  const y = (clientY - pageRect.top) * model.pageHeight / Math.max(1, pageRect.height);
  return model.regions
    .filter((region) => pointInsideBox(x, y, region, Math.max(1.5, (meta.semanticModel?.bodyHeight || 8) * 0.18)))
    .sort((a, b) => {
      const priority = (region) => {
        if (region.source === "semantic-formula-line") return 0;
        if (region.kind === "table" && region.source === "semantic-table") return 0;
        if (region.source === "visual-group") return 1;
        if (region.kind === "table") return 2;
        return 3;
      };
      const priorityA = priority(a);
      const priorityB = priority(b);
      if (priorityA !== priorityB) return priorityA - priorityB;
      return regionArea(a) - regionArea(b);
    })[0] || null;
}

function visualRegionGeometry(meta, region) {
  const model = meta.visualModel;
  const pageRect = meta.element.getBoundingClientRect();
  if (!model) return null;
  const scaleX = pageRect.width / Math.max(1, model.pageWidth);
  const scaleY = pageRect.height / Math.max(1, model.pageHeight);
  return {
    left: pageRect.left + region.left * scaleX,
    right: pageRect.left + region.right * scaleX,
    top: pageRect.top + region.top * scaleY,
    bottom: pageRect.top + region.bottom * scaleY
  };
}

function drawVisualHighlight(meta, region, geometry) {
  meta.element.querySelector(".visual-region-overlay")?.remove();
  const pageRect = meta.element.getBoundingClientRect();
  const overlay = document.createElement("div");
  overlay.className = "visual-region-overlay";
  overlay.dataset.kind = region.kind || "figure";
  overlay.style.left = `${geometry.left - pageRect.left}px`;
  overlay.style.top = `${geometry.top - pageRect.top}px`;
  overlay.style.width = `${Math.max(2, geometry.right - geometry.left)}px`;
  overlay.style.height = `${Math.max(2, geometry.bottom - geometry.top)}px`;
  meta.element.appendChild(overlay);
}

function positionFloatingToolbar(toolbar, geometry) {
  toolbar.hidden = false;
  toolbar.style.visibility = "hidden";
  toolbar.style.left = "0px";
  toolbar.style.top = "0px";
  const width = toolbar.offsetWidth;
  const height = toolbar.offsetHeight;
  const center = (geometry.left + geometry.right) / 2;
  let left = center - width / 2;
  let top = geometry.bottom + 9;
  if (top + height > window.innerHeight - 10) top = geometry.top - height - 9;
  left = Math.max(8, Math.min(window.innerWidth - width - 8, left));
  top = Math.max(8, Math.min(window.innerHeight - height - 8, top));
  toolbar.style.left = `${Math.round(left)}px`;
  toolbar.style.top = `${Math.round(top)}px`;
  toolbar.style.visibility = "visible";
}

function activateVisualRegion(meta, region) {
  if (!state.hoverEnabled || !region || state.hoverPointerDown) return;
  if (normalizeText(window.getSelection()?.toString())) return;
  const geometry = visualRegionGeometry(meta, region);
  if (!geometry) return;
  clearTimeout(state.hoverHideTimer);
  state.hoverHideTimer = null;
  state.hoverKey = region.id;
  state.hoverActive?.meta?.element?.querySelector(".hover-selection-overlay")?.remove();
  state.hoverActive = { kind: "visual", meta, region };
  const visualLabel = VISUAL_ROLE_LABELS[region.kind] || "图片";
  elements.imageTypeLabel.textContent = visualLabel;
  elements.imageTypeLabel.title = region.caption || `识别置信度 ${Math.round((region.confidence || 0) * 100)}%`;
  const askButton = elements.imageToolbar.querySelector('[data-image-action="ask-image"]');
  const contextButton = elements.imageToolbar.querySelector('[data-image-action="ask-image-context"]');
  if (askButton) askButton.textContent = region.kind === "table" ? "提问表格" : region.kind === "formula" ? "提问公式" : "提问图片";
  if (contextButton) contextButton.textContent = region.kind === "table" ? "表格+正文" : "联合提问";
  elements.hoverToolbar.hidden = true;
  elements.hoverToolbar.style.visibility = "hidden";
  drawVisualHighlight(meta, region, geometry);
  positionFloatingToolbar(elements.imageToolbar, geometry);
}

function scheduleSmartTarget(pageElement, clientX, clientY) {
  if (!state.hoverEnabled || state.hoverPointerDown) return;
  const pageNumber = Number(pageElement?.dataset.page);
  const meta = state.pages.get(pageNumber);
  if (!meta) return;
  const visual = meta.visualState === "ready" ? visualRegionForPoint(meta, clientX, clientY) : null;
  if (visual) {
    if (state.hoverKey === visual.id && state.hoverActive?.kind === "visual") return;
    clearTimeout(state.hoverTimer);
    state.hoverTimer = setTimeout(() => activateVisualRegion(meta, visual), 105);
    return;
  }
  scheduleSemanticTarget(pageElement, clientX, clientY);
}

function canvasToBlob(canvas, type = "image/png", quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法生成图片")), type, quality);
  });
}

async function cropVisualRegion(meta, region) {
  await renderPage(meta.pageNumber);
  const source = meta.element.querySelector("canvas");
  if (!source) throw new Error("当前页面尚未完成渲染");
  const pageWidth = meta.visualModel?.pageWidth || meta.baseWidth;
  const pageHeight = meta.visualModel?.pageHeight || meta.baseHeight;
  const table = region.kind === "table";
  const compositeFigure = region.source === "visual-group";
  const padX = Math.max(3, (region.right - region.left) * (table ? 0.045 : compositeFigure ? 0.035 : 0.025));
  const padY = Math.max(3, (region.bottom - region.top) * (table ? 0.055 : compositeFigure ? 0.050 : 0.035));
  let left = clamp(region.left - padX, 0, pageWidth);
  let right = clamp(region.right + padX, 0, pageWidth);
  let top = clamp(region.top - padY, 0, pageHeight);
  let bottom = clamp(region.bottom + padY, 0, pageHeight);
  if (region.kind !== "formula" && region.captionBounds && verticalGap(region, region.captionBounds) <= pageHeight * 0.075) {
    left = clamp(Math.min(left, region.captionBounds.left - padX * 0.5), 0, pageWidth);
    right = clamp(Math.max(right, region.captionBounds.right + padX * 0.5), 0, pageWidth);
    top = clamp(Math.min(top, region.captionBounds.top - padY * 0.35), 0, pageHeight);
    bottom = clamp(Math.max(bottom, region.captionBounds.bottom + padY * 0.35), 0, pageHeight);
  }
  const sx = Math.floor(left / pageWidth * source.width);
  const sy = Math.floor(top / pageHeight * source.height);
  const sw = Math.max(2, Math.ceil((right - left) / pageWidth * source.width));
  const sh = Math.max(2, Math.ceil((bottom - top) / pageHeight * source.height));
  const upscale = Math.min(2, Math.max(1, 1200 / Math.max(sw, sh)));
  const target = document.createElement("canvas");
  target.width = Math.min(2600, Math.max(2, Math.round(sw * upscale)));
  target.height = Math.min(2200, Math.max(2, Math.round(sh * upscale)));
  const context = target.getContext("2d", { alpha: false });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, target.width, target.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, sx, sy, sw, sh, 0, 0, target.width, target.height);
  return canvasToBlob(target, "image/png");
}

async function copyImageBlob(blob) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("当前浏览器不支持复制图片");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

function closeImagePreview() {
  if (elements.imagePreviewDialog.open) elements.imagePreviewDialog.close();
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = "";
  state.previewBlob = null;
  state.previewActive = null;
  elements.imagePreview.removeAttribute("src");
}

async function openImagePreview(active, blob) {
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewBlob = blob;
  state.previewActive = active;
  state.previewUrl = URL.createObjectURL(blob);
  elements.imagePreview.src = state.previewUrl;
  const label = VISUAL_ROLE_LABELS[active.region.kind] || "图片";
  elements.imagePreviewTitle.textContent = `第 ${active.meta.pageNumber} 页 · ${label}`;
  const previewAsk = elements.imagePreviewDialog.querySelector('[data-preview-action="ask-image"]');
  const previewContext = elements.imagePreviewDialog.querySelector('[data-preview-action="ask-image-context"]');
  if (previewAsk) previewAsk.textContent = active.region.kind === "table" ? "提问表格" : active.region.kind === "formula" ? "提问公式" : "提问图片";
  if (previewContext) previewContext.textContent = active.region.kind === "table" ? "表格+正文" : "联合提问";
  if (!elements.imagePreviewDialog.open) elements.imagePreviewDialog.showModal();
}

function imageQuestionPlaceholder(kind) {
  if (kind === "table") return "例如：请重点比较各方法在复杂检索设置下的 ASR，指出最高值、最低值和 RIPRAG 的稳定性。";
  if (kind === "formula") return "例如：请解释每个变量的含义、公式的优化目标，以及它与前后算法步骤的关系。";
  if (kind === "diagram") return "例如：请重点解释反馈回路、各模块的输入输出，以及不同颜色箭头分别代表什么。";
  return "例如：请重点说明这张图最重要的趋势、对比结果和作者据此得出的结论。";
}

function closeImageQuestionDialog() {
  if (elements.imageQuestionDialog.open) elements.imageQuestionDialog.close();
  state.pendingImageQuestion = null;
}

function openImageQuestionDialog(action, activeOverride = null) {
  const active = activeOverride || state.hoverActive;
  if (active?.kind !== "visual" || !active.region) return;
  const label = VISUAL_ROLE_LABELS[active.region.kind] || "图片";
  const actionLabel = action === "ask-image-context" ? `${label}联合提问` : `提问${label}`;
  state.pendingImageQuestion = { action, active };
  elements.imageQuestionTitle.textContent = actionLabel;
  elements.imageQuestionHint.textContent = `第 ${active.meta.pageNumber} 页 · ${label}${active.region.caption ? ` · ${normalizeText(active.region.caption).slice(0, 70)}` : ""}`;
  elements.imageQuestionInput.value = "";
  elements.imageQuestionInput.placeholder = imageQuestionPlaceholder(active.region.kind);
  if (!elements.imageQuestionDialog.open) elements.imageQuestionDialog.showModal();
  requestAnimationFrame(() => elements.imageQuestionInput.focus());
}

async function submitImageQuestion() {
  const pending = state.pendingImageQuestion;
  if (!pending) return;
  const question = normalizeText(elements.imageQuestionInput.value).slice(0, 2400);
  if (elements.imageQuestionDialog.open) elements.imageQuestionDialog.close();
  state.pendingImageQuestion = null;
  await runImageAction(pending.action, pending.active, question);
}

async function runImageAction(action, activeOverride = null, userQuestion = "") {
  const active = activeOverride || state.hoverActive;
  if (active?.kind !== "visual" || !active.region) return;
  try {
    const usePreviewBlob = Boolean(state.previewBlob && activeOverride && state.previewActive === activeOverride);
    const blob = usePreviewBlob ? state.previewBlob : await cropVisualRegion(active.meta, active.region);
    if (action === "preview-image") {
      await openImagePreview(active, blob);
      return;
    }
    if (action === "copy-image") {
      await copyImageBlob(blob);
      showError("图片已复制，可直接粘贴到对话或其他应用。", 1800, "notice");
      return;
    }
    const buffer = await blob.arrayBuffer();
    post("CPDF_IMAGE_ACTION", {
      action,
      page: active.meta.pageNumber,
      kind: active.region.kind || "figure",
      caption: active.region.caption || "",
      context: active.region.context || "",
      userQuestion: normalizeText(userQuestion).slice(0, 2400),
      name: `${state.name.replace(/\.pdf$/i, "") || "document"}-p${active.meta.pageNumber}-${active.region.kind || "figure"}.png`,
      mimeType: "image/png",
      buffer
    });
  } catch (error) {
    console.error("[Split PDF Reader] image action failed", error);
    showError(error?.message || "图片处理失败，请重试。", 3000);
  }
}

function pointInsideBox(x, y, box, padding = 0) {
  return x >= box.left - padding && x <= box.right + padding
    && y >= box.top - padding && y <= box.bottom + padding;
}

function referenceCandidates(model, x, y) {
  const cellSize = model.spatialIndex?.cellSize || 32;
  const cellX = Math.floor(x / cellSize);
  const cellY = Math.floor(y / cellSize);
  const references = new Set();
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const values = model.spatialIndex?.cells?.[`${cellX + dx}:${cellY + dy}`] || [];
      for (const value of values) references.add(value);
    }
  }
  return references;
}

function lineAtPoint(model, x, y, references) {
  const lines = [];
  for (const reference of references) {
    if (!reference.startsWith("l:")) continue;
    const line = model.lineMap.get(reference.slice(2));
    if (line && pointInsideBox(x, y, line, Math.max(1.5, model.bodyHeight * 0.18))) lines.push(line);
  }
  if (!lines.length) {
    for (const line of model.lines || []) {
      const verticalDistance = y < line.top ? line.top - y : y > line.bottom ? y - line.bottom : 0;
      const horizontalDistance = x < line.left ? line.left - x : x > line.right ? x - line.right : 0;
      if (verticalDistance <= model.bodyHeight * 0.55 && horizontalDistance <= model.bodyHeight * 0.8) lines.push(line);
    }
  }
  return lines.sort((a, b) => {
    const areaA = a.width * a.height;
    const areaB = b.width * b.height;
    return areaA - areaB;
  })[0] || null;
}

function blockAtPoint(model, x, y, references, line) {
  if (line?.blockId) return model.blockMap.get(line.blockId) || null;
  const blocks = [];
  for (const reference of references) {
    if (!reference.startsWith("b:")) continue;
    const block = model.blockMap.get(reference.slice(2));
    if (!block) continue;
    if (block.boxes?.some((box) => pointInsideBox(x, y, box, Math.max(1.5, model.bodyHeight * 0.16)))) blocks.push(block);
  }
  return blocks.sort((a, b) => (a.boxes?.length || 0) - (b.boxes?.length || 0))[0] || null;
}

function sentenceForPoint(block, x, y, line) {
  const sentence = (block?.sentences || []).find((candidate) => candidate.boxes?.some((box) => {
    if (line && box.lineId !== line.id) return false;
    return pointInsideBox(x, y, box, 2);
  }));
  return sentence || block?.sentences?.find((candidate) => candidate.boxes?.some((box) => box.lineId === line?.id)) || null;
}

function semanticUnitForPoint(meta, clientX, clientY) {
  const model = meta.semanticModel;
  if (!model) return null;
  const pageRect = meta.element.getBoundingClientRect();
  if (!pointInsideBox(clientX, clientY, { left: pageRect.left, right: pageRect.right, top: pageRect.top, bottom: pageRect.bottom })) return null;
  const x = (clientX - pageRect.left) * model.pageWidth / Math.max(1, pageRect.width);
  const y = (clientY - pageRect.top) * model.pageHeight / Math.max(1, pageRect.height);
  const references = referenceCandidates(model, x, y);
  const line = lineAtPoint(model, x, y, references);
  const block = blockAtPoint(model, x, y, references, line);
  if (!line && !block) return null;

  if (!block || block.confidence < 0.58 || ["metadata", "header-footer"].includes(block.role)) {
    return line ? {
      id: `${line.id}-line-unit`,
      level: "line",
      role: "line",
      text: line.text,
      boxes: [{ left: line.left, right: line.right, top: line.top, bottom: line.bottom, lineId: line.id }],
      confidence: block?.confidence || 0.55
    } : null;
  }

  const shouldUseSentence = block.role === "body"
    && (block.text.length > 1800 || block.boxes.length > 18);
  if (shouldUseSentence) {
    const sentence = sentenceForPoint(block, x, y, line);
    if (sentence?.text) return {
      id: `${sentence.id}-unit`,
      level: "sentence",
      role: "sentence",
      text: sentence.text,
      boxes: sentence.boxes,
      confidence: sentence.confidence
    };
  }

  return {
    id: `${block.id}-unit`,
    level: "semantic",
    role: block.role,
    text: block.text,
    boxes: block.boxes,
    confidence: block.confidence
  };
}

function unitViewportGeometry(meta, unit) {
  const model = meta.semanticModel;
  const pageRect = meta.element.getBoundingClientRect();
  if (!model || !unit?.boxes?.length) return null;
  const scaleX = pageRect.width / Math.max(1, model.pageWidth);
  const scaleY = pageRect.height / Math.max(1, model.pageHeight);
  const rects = unit.boxes.map((box) => ({
    left: pageRect.left + box.left * scaleX,
    right: pageRect.left + box.right * scaleX,
    top: pageRect.top + box.top * scaleY,
    bottom: pageRect.top + box.bottom * scaleY
  })).filter((rect) => rect.right > rect.left && rect.bottom > rect.top);
  if (!rects.length) return null;
  return {
    rects,
    left: Math.min(...rects.map((rect) => rect.left)),
    right: Math.max(...rects.map((rect) => rect.right)),
    top: Math.min(...rects.map((rect) => rect.top)),
    bottom: Math.max(...rects.map((rect) => rect.bottom))
  };
}

function drawHoverHighlight(meta, unit, geometry) {
  meta.element.querySelector(".hover-selection-overlay")?.remove();
  const pageRect = meta.element.getBoundingClientRect();
  const overlay = document.createElement("div");
  overlay.className = "hover-selection-overlay";
  overlay.dataset.scope = unit.role || unit.level;
  overlay.dataset.confidence = unit.confidence >= 0.82 ? "high" : unit.confidence >= 0.65 ? "medium" : "low";
  for (const rect of geometry.rects) {
    const marker = document.createElement("div");
    marker.className = "hover-selection-rect";
    marker.style.left = `${rect.left - pageRect.left - 2}px`;
    marker.style.top = `${rect.top - pageRect.top - 1}px`;
    marker.style.width = `${rect.right - rect.left + 4}px`;
    marker.style.height = `${rect.bottom - rect.top + 2}px`;
    overlay.appendChild(marker);
  }
  meta.element.appendChild(overlay);
}

function positionHoverToolbar(geometry) {
  const toolbar = elements.hoverToolbar;
  toolbar.hidden = false;
  toolbar.style.visibility = "hidden";
  toolbar.style.left = "0px";
  toolbar.style.top = "0px";
  const width = toolbar.offsetWidth;
  const height = toolbar.offsetHeight;
  const center = (geometry.left + geometry.right) / 2;
  let left = center - width / 2;
  let top = geometry.bottom + 9;
  if (top + height > window.innerHeight - 10) top = geometry.top - height - 9;
  left = Math.max(8, Math.min(window.innerWidth - width - 8, left));
  top = Math.max(8, Math.min(window.innerHeight - height - 8, top));
  toolbar.style.left = `${Math.round(left)}px`;
  toolbar.style.top = `${Math.round(top)}px`;
  toolbar.style.visibility = "visible";
}

function activateSemanticUnit(meta, unit) {
  if (!state.hoverEnabled || !unit?.text || state.hoverPointerDown) return;
  if (normalizeText(window.getSelection()?.toString())) return;
  const geometry = unitViewportGeometry(meta, unit);
  if (!geometry) return;
  clearTimeout(state.hoverHideTimer);
  state.hoverHideTimer = null;
  state.hoverKey = unit.id;
  state.hoverActive?.meta?.element?.querySelector(".visual-region-overlay")?.remove();
  state.hoverActive = { kind: "text", meta, unit };
  elements.imageToolbar.hidden = true;
  elements.imageToolbar.style.visibility = "hidden";
  elements.hoverTypeLabel.textContent = SEMANTIC_ROLE_LABELS[unit.role] || SEMANTIC_ROLE_LABELS[unit.level] || "文本";
  elements.hoverTypeLabel.title = `解析置信度 ${Math.round((unit.confidence || 0) * 100)}%`;
  elements.hoverTypeLabel.dataset.confidence = unit.confidence >= 0.82 ? "high" : unit.confidence >= 0.65 ? "medium" : "low";
  drawHoverHighlight(meta, unit, geometry);
  positionHoverToolbar(geometry);
}

function scheduleSemanticTarget(pageElement, clientX, clientY) {
  if (!state.hoverEnabled || state.hoverPointerDown) return;
  const pageNumber = Number(pageElement?.dataset.page);
  const meta = state.pages.get(pageNumber);
  if (!meta) return;
  if (meta.semanticState !== "ready") {
    if (meta.semanticState === "pending") setSemanticStatus(`第 ${pageNumber} 页解析中`, "working");
    return;
  }
  const unit = semanticUnitForPoint(meta, clientX, clientY);
  if (!unit) {
    scheduleHideHover(150);
    return;
  }
  if (state.hoverKey === unit.id && state.hoverActive) return;
  clearTimeout(state.hoverTimer);
  state.hoverTimer = setTimeout(() => activateSemanticUnit(meta, unit), 120);
}

function scheduleHideHover(delay = 240) {
  clearTimeout(state.hoverTimer);
  clearTimeout(state.hoverHideTimer);
  state.hoverHideTimer = setTimeout(() => {
    if (!state.hoverToolbarActive) clearHoverSelection();
  }, delay);
}

function clearHoverSelection() {
  clearTimeout(state.hoverTimer);
  clearTimeout(state.hoverHideTimer);
  state.hoverTimer = null;
  state.hoverHideTimer = null;
  const pageElement = state.hoverActive?.meta?.element;
  pageElement?.querySelector(".hover-selection-overlay")?.remove();
  pageElement?.querySelector(".visual-region-overlay")?.remove();
  state.hoverActive = null;
  state.hoverKey = "";
  elements.hoverToolbar.hidden = true;
  elements.hoverToolbar.style.visibility = "hidden";
  elements.imageToolbar.hidden = true;
  elements.imageToolbar.style.visibility = "hidden";
}

function setHoverMode(enabled, persist = true) {
  state.hoverEnabled = Boolean(enabled);
  elements.hoverMode.dataset.enabled = state.hoverEnabled ? "true" : "false";
  elements.hoverMode.textContent = state.hoverEnabled ? "智能点读" : "点读关闭";
  elements.hoverMode.setAttribute("aria-pressed", state.hoverEnabled ? "true" : "false");
  if (!state.hoverEnabled) clearHoverSelection();
  if (persist) chrome.storage.local.set({ cpdfHoverEnabled: state.hoverEnabled }).catch(() => {});
}

async function restoreHoverPreferences() {
  try {
    const saved = await chrome.storage.local.get(["cpdfHoverEnabled"]);
    setHoverMode(saved.cpdfHoverEnabled !== false, false);
  } catch {
    setHoverMode(true, false);
  }
}

async function runHoverAction(action) {
  const active = state.hoverActive;
  if (!active?.unit?.text) return;
  if (action === "copy") {
    try {
      await navigator.clipboard.writeText(active.unit.text);
      showError(`已复制当前${SEMANTIC_ROLE_LABELS[active.unit.role] || "文本"}。`, 1500, "notice");
    } catch {
      showError("复制失败，请改用拖选复制。", 2200);
    }
    return;
  }
  post("CPDF_ACTION", {
    action,
    text: active.unit.text,
    page: active.meta.pageNumber
  });
}



function applyReaderState({ zoomMode, pdfZoom, chatZoom, layoutPreset } = {}) {
  const previousPdfZoom = state.pdfZoom;
  state.zoomMode = zoomMode === "independent" ? "independent" : "linked";
  state.pdfZoom = clampZoom(pdfZoom);
  state.chatZoom = clampZoom(chatZoom);
  state.layoutPreset = ["paper", "balanced", "qa", "custom"].includes(layoutPreset)
    ? layoutPreset
    : "qa";
  updateZoomLabels();
  if (Math.abs(previousPdfZoom - state.pdfZoom) > 0.001) {
    updateAllPageSizes();
    invalidateVisiblePages();
  }
  if (state.pdf) {
    elements.status.textContent = `${state.pdf.numPages} 页 · 自动适宽 · ${state.zoomMode === "linked" ? "联动" : "独立"}缩放`;
  }
}

function requestZoom(target, value) {
  const next = clampZoom(value);
  if (state.zoomMode === "linked") {
    state.pdfZoom = next;
    state.chatZoom = next;
  } else if (target === "chat") {
    state.chatZoom = next;
  } else {
    state.pdfZoom = next;
  }
  updateZoomLabels();
  if (target !== "chat" || state.zoomMode === "linked") {
    updateAllPageSizes();
    invalidateVisiblePages();
  }
  post("CPDF_SET_ZOOM", { target, zoom: next });
}

function toggleZoomMode() {
  const mode = state.zoomMode === "linked" ? "independent" : "linked";
  if (mode === "linked") state.chatZoom = state.pdfZoom;
  state.zoomMode = mode;
  updateZoomLabels();
  post("CPDF_SET_ZOOM_MODE", { mode });
}

function jumpToPage(page, smooth = true) {
  if (!state.pdf) return;
  const targetPage = Math.max(1, Math.min(state.pdf.numPages, Number(page) || 1));
  const target = state.pages.get(targetPage)?.element;
  if (!target) return;
  target.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
  state.currentPage = targetPage;
  elements.pageInput.value = String(targetPage);
  post("CPDF_PAGE_CHANGED", { page: targetPage });
  renderPage(targetPage).catch(() => {});
}

function getSelectionPage(selection) {
  const node = selection?.anchorNode;
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return Number(element?.closest?.(".pdf-page")?.dataset.page) || state.currentPage || 1;
}

function updateSelectionFromWindow() {
  const selection = window.getSelection();
  const text = normalizeText(selection?.toString()).slice(0, 6000);
  if (!text) return;
  state.selectedText = text;
  state.selectedPage = getSelectionPage(selection);
  elements.selectionPage.textContent = `第 ${state.selectedPage} 页`;
  elements.selectionPreview.textContent = text;
  elements.selectionBar.hidden = false;
}

function clearSelection() {
  state.selectedText = "";
  elements.selectionBar.hidden = true;
  window.getSelection()?.removeAllRanges();
}

function sendAction(action) {
  const requiresSelection = ["explain", "translate", "summarize", "ask"].includes(action);
  if (requiresSelection && !state.selectedText) {
    showError("请先在 PDF 中选择一段文字。");
    return;
  }
  post("CPDF_ACTION", {
    action,
    text: state.selectedText,
    page: state.selectedText ? state.selectedPage : state.currentPage
  });
}

function showError(message, duration = 3200, kind = "error") {
  elements.errorToast.textContent = message;
  elements.errorToast.dataset.kind = kind;
  elements.errorToast.hidden = false;
  clearTimeout(state.errorTimer);
  state.errorTimer = setTimeout(() => { elements.errorToast.hidden = true; }, duration);
}

elements.localFile.addEventListener("change", async () => {
  const file = elements.localFile.files?.[0];
  if (!file) return;
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    showError("请选择 PDF 文件。");
    return;
  }
  await loadPdf(await file.arrayBuffer(), file.name, true);
  elements.localFile.value = "";
});

elements.zoomMode.addEventListener("click", toggleZoomMode);
elements.pdfZoomOut.addEventListener("click", () => requestZoom("pdf", state.pdfZoom - 0.05));
elements.pdfZoomIn.addEventListener("click", () => requestZoom("pdf", state.pdfZoom + 0.05));
elements.pdfZoomReset.addEventListener("click", () => requestZoom("pdf", 1));
elements.chatZoomOut.addEventListener("click", () => requestZoom("chat", state.chatZoom - 0.05));
elements.chatZoomIn.addEventListener("click", () => requestZoom("chat", state.chatZoom + 0.05));
elements.chatZoomReset.addEventListener("click", () => requestZoom("chat", 1));
for (const button of elements.layoutButtons) {
  button.addEventListener("click", () => {
    state.layoutPreset = button.dataset.layout || "qa";
    updateLayoutButtons();
    post("CPDF_SET_LAYOUT", { preset: state.layoutPreset });
  });
}
elements.hoverMode.addEventListener("click", () => setHoverMode(!state.hoverEnabled));
elements.fitWidth.addEventListener("click", () => requestZoom("pdf", 1));
elements.pageInput.addEventListener("change", () => jumpToPage(elements.pageInput.value));
elements.pageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") jumpToPage(elements.pageInput.value);
});
elements.askPage.addEventListener("click", () => sendAction("page"));
elements.citeMode.addEventListener("click", () => sendAction("cite"));
elements.closePanel.addEventListener("click", () => post("CPDF_CLOSE"));
elements.clearSelection.addEventListener("click", clearSelection);

elements.selectionBar.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (button) sendAction(button.dataset.action);
});


elements.pages.addEventListener("pointermove", (event) => {
  if (!state.hoverEnabled || event.buttons !== 0 || state.hoverPointerDown) return;
  const pageElement = event.target.closest?.(".pdf-page");
  if (pageElement) scheduleSmartTarget(pageElement, event.clientX, event.clientY);
  else if (!event.target.closest?.(".hover-selection-overlay")) scheduleHideHover(160);
});

elements.pages.addEventListener("pointerdown", () => {
  state.hoverPointerDown = true;
  clearHoverSelection();
});

document.addEventListener("pointerup", () => {
  state.hoverPointerDown = false;
});

elements.pages.addEventListener("pointerleave", () => scheduleHideHover(240));
elements.scrollContainer.addEventListener("scroll", () => clearHoverSelection(), { passive: true });

elements.hoverToolbar.addEventListener("pointerenter", () => {
  state.hoverToolbarActive = true;
  clearTimeout(state.hoverHideTimer);
});

elements.hoverToolbar.addEventListener("pointerleave", () => {
  state.hoverToolbarActive = false;
  scheduleHideHover(220);
});

elements.hoverToolbar.addEventListener("pointerdown", (event) => event.stopPropagation());
elements.hoverToolbar.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-hover-action]");
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  runHoverAction(button.dataset.hoverAction);
});

elements.imageToolbar.addEventListener("pointerenter", () => {
  state.hoverToolbarActive = true;
  clearTimeout(state.hoverHideTimer);
});

elements.imageToolbar.addEventListener("pointerleave", () => {
  state.hoverToolbarActive = false;
  scheduleHideHover(260);
});

elements.imageToolbar.addEventListener("pointerdown", (event) => event.stopPropagation());
elements.imageToolbar.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-image-action]");
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  const action = button.dataset.imageAction;
  if (action === "ask-image" || action === "ask-image-context") openImageQuestionDialog(action);
  else runImageAction(action);
});

elements.closeImagePreview.addEventListener("click", closeImagePreview);
elements.imagePreviewDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeImagePreview();
});
elements.imagePreviewDialog.addEventListener("click", (event) => {
  if (event.target === elements.imagePreviewDialog) closeImagePreview();
  const button = event.target.closest?.("button[data-preview-action]");
  if (!button || !state.previewActive) return;
  event.preventDefault();
  const action = button.dataset.previewAction;
  if (action === "ask-image" || action === "ask-image-context") openImageQuestionDialog(action, state.previewActive);
  else runImageAction(action, state.previewActive);
});

elements.closeImageQuestion.addEventListener("click", closeImageQuestionDialog);
elements.cancelImageQuestion.addEventListener("click", closeImageQuestionDialog);
elements.imageQuestionDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeImageQuestionDialog();
});
elements.imageQuestionDialog.addEventListener("click", (event) => {
  if (event.target === elements.imageQuestionDialog) closeImageQuestionDialog();
  const preset = event.target.closest?.("button[data-question-preset]");
  if (!preset) return;
  const value = preset.dataset.questionPreset || "";
  const current = elements.imageQuestionInput.value.trim();
  elements.imageQuestionInput.value = current ? `${current}
${value}` : value;
  elements.imageQuestionInput.focus();
});
elements.imageQuestionForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitImageQuestion();
});
elements.imageQuestionInput.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    submitImageQuestion();
  }
});

document.addEventListener("mouseup", () => setTimeout(updateSelectionFromWindow, 0));
document.addEventListener("keyup", (event) => {
  if (event.key === "Escape") {
    clearSelection();
    clearHoverSelection();
  }
  else setTimeout(updateSelectionFromWindow, 0);
});

window.addEventListener("wheel", (event) => {
  if (!event.ctrlKey) return;
  event.preventDefault();
  requestZoom("pdf", state.pdfZoom + (event.deltaY < 0 ? 0.05 : -0.05));
}, { passive: false, capture: true });

window.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || !["+", "=", "-", "0"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "0") requestZoom("pdf", 1);
  else requestZoom("pdf", state.pdfZoom + (["+", "="].includes(event.key) ? 0.05 : -0.05));
}, true);

window.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || message.source !== SOURCE || event.source !== window.parent) return;

  if (message.type === "CPDF_LOAD_PDF" && message.buffer instanceof ArrayBuffer) {
    loadPdf(message.buffer, message.name || "document.pdf");
  } else if (message.type === "CPDF_JUMP_PAGE") {
    jumpToPage(message.page);
  } else if (message.type === "CPDF_READER_STATE") {
    applyReaderState(message);
    scheduleResponsiveFit();
  } else if (message.type === "CPDF_PANEL_RESIZE") {
    scheduleResponsiveFit();
  }
});

updateZoomLabels();
setSemanticStatus("等待 PDF", "idle");
restoreHoverPreferences();
post("CPDF_READER_READY");
