(() => {
  "use strict";

  if (window.__chatgptSplitPdfReaderLoaded) return;
  window.__chatgptSplitPdfReaderLoaded = true;

  const SOURCE = "chatgpt-split-pdf-reader";
  const ROOT_ID = "cpdf-extension-root";
  const FRAME_ID = "cpdf-frame";
  const MIN_ZOOM = 0.70;
  const MAX_ZOOM = 1.50;

  const state = {
    panelOpen: false,
    panelWidthPx: Math.round(window.innerWidth * 0.42),
    zoomMode: "linked",
    pdfZoom: 1,
    chatZoom: 1,
    fileName: "",
    pdfBuffer: null,
    iframeReady: false,
    currentPage: 1,
    appRoot: null,
    savedRootStyles: null,
    savedBodyOverflow: "",
    savedHtmlFontSize: "",
    baseHtmlFontSizePx: 16,
    layoutPreset: "qa",
    toastTimer: null,
    layoutFrame: 0,
    rootRetryTimer: 0,
    centerRepairTimers: [],
    patchedLayoutNodes: new Set()
  };

  if (location.hostname !== "chatgpt.com" && location.hostname !== "chat.openai.com") return;

  function waitForBody() {
    if (document.body) return initialize();
    const observer = new MutationObserver(() => {
      if (!document.body) return;
      observer.disconnect();
      initialize();
    });
    observer.observe(document.documentElement, { childList: true });
  }

  function initialize() {
    if (document.getElementById(ROOT_ID)) return;
    installMessageBridge();
    createUi();
    installUploadCapture();
    installZoomShortcuts();
    restoreSettings();
    window.addEventListener("resize", handleWindowResize);
  }

  function createUi() {
    const root = document.createElement("div");
    root.id = ROOT_ID;

    const panel = document.createElement("aside");
    panel.id = "cpdf-panel";
    panel.setAttribute("aria-label", "PDF 双栏阅读器");

    const frame = document.createElement("iframe");
    frame.id = FRAME_ID;
    frame.title = "PDF 阅读器";
    frame.src = chrome.runtime.getURL("reader.html");
    frame.allow = "clipboard-write";
    frame.addEventListener("load", () => {
      state.iframeReady = true;
      sendReaderState();
      sendPdfToReader();
    });

    const resizer = document.createElement("div");
    resizer.id = "cpdf-resizer";
    resizer.title = "拖动调整左右阅读宽度；双击恢复对话优先布局";
    resizer.setAttribute("role", "separator");
    resizer.setAttribute("aria-orientation", "vertical");

    const grip = document.createElement("div");
    grip.id = "cpdf-resizer-grip";
    grip.textContent = "⋮";
    resizer.appendChild(grip);

    const toggle = document.createElement("button");
    toggle.id = "cpdf-toggle";
    toggle.type = "button";
    toggle.textContent = "PDF 双栏";
    toggle.title = "打开或关闭 PDF 双栏阅读";
    toggle.addEventListener("click", () => setPanelOpen(!state.panelOpen));

    const badge = document.createElement("div");
    badge.id = "cpdf-file-badge";
    badge.dataset.visible = "false";

    const toast = document.createElement("div");
    toast.id = "cpdf-toast";
    toast.setAttribute("role", "status");

    panel.append(frame, resizer);
    root.append(panel, toggle, badge, toast);
    document.body.append(root);
    installResizer(resizer);
  }

  function isExtensionNode(node) {
    return !node || node.id === ROOT_ID || node.closest?.(`#${ROOT_ID}`);
  }

  function findAppRoot() {
    const directChildren = Array.from(document.body?.children || []).filter((node) => !isExtensionNode(node));
    const candidates = [
      document.getElementById("root"),
      document.getElementById("__next"),
      document.querySelector("body > div[data-reactroot]"),
      ...directChildren
    ].filter((node, index, list) => node && !isExtensionNode(node) && list.indexOf(node) === index);

    const explicit = candidates.find((node) => node.id === "root" || node.id === "__next");
    if (explicit) return explicit;

    return candidates.find((node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > Math.max(320, window.innerWidth * 0.45)
        && rect.height > window.innerHeight * 0.55;
    }) || null;
  }

  function saveRootStyles(root) {
    if (state.appRoot === root && state.savedRootStyles) return;
    if (state.appRoot && state.appRoot !== root) restoreAppRoot();

    state.appRoot = root;
    state.savedRootStyles = {
      position: root.style.position,
      inset: root.style.inset,
      top: root.style.top,
      right: root.style.right,
      bottom: root.style.bottom,
      left: root.style.left,
      margin: root.style.margin,
      marginLeft: root.style.marginLeft,
      width: root.style.width,
      height: root.style.height,
      minWidth: root.style.minWidth,
      maxWidth: root.style.maxWidth,
      maxHeight: root.style.maxHeight,
      overflow: root.style.overflow,
      overflowX: root.style.overflowX,
      overflowY: root.style.overflowY,
      transform: root.style.transform,
      transformOrigin: root.style.transformOrigin,
      transition: root.style.transition,
      willChange: root.style.willChange,
      contain: root.style.contain,
      zoom: root.style.zoom,
      boxSizing: root.style.boxSizing,
      zIndex: root.style.zIndex
    };
  }

  function restoreAppRoot() {
    clearTimeout(state.rootRetryTimer);
    state.rootRetryTimer = 0;
    clearCenterRepair();
    cancelAnimationFrame(state.layoutFrame);
    state.layoutFrame = 0;

    if (state.appRoot && state.savedRootStyles) {
      state.appRoot.classList.remove("cpdf-app-root");
      Object.assign(state.appRoot.style, state.savedRootStyles);
    }

    document.body.style.overflow = state.savedBodyOverflow;
    document.documentElement.style.fontSize = state.savedHtmlFontSize;
    document.documentElement.classList.remove("cpdf-compact-right");
    document.documentElement.style.removeProperty("--cpdf-chat-width");
    document.documentElement.style.removeProperty("--cpdf-chat-zoom");
    state.savedRootStyles = null;
    state.appRoot = null;
  }

  function scheduleRootRetry() {
    if (!state.panelOpen || state.rootRetryTimer) return;
    state.rootRetryTimer = window.setTimeout(() => {
      state.rootRetryTimer = 0;
      if (state.panelOpen) applyRootLayout();
    }, 250);
  }

  function applyRootLayout() {
    if (!state.panelOpen) {
      restoreAppRoot();
      return;
    }

    const root = state.appRoot?.isConnected ? state.appRoot : findAppRoot();
    if (!root) {
      scheduleRootRetry();
      return;
    }

    try {
      saveRootStyles(root);
      const rightWidth = Math.max(320, window.innerWidth - state.panelWidthPx);
      const zoom = clampZoom(state.chatZoom);

      root.classList.add("cpdf-app-root");
      Object.assign(root.style, {
        position: "fixed",
        inset: "auto",
        top: "0px",
        right: "0px",
        bottom: "0px",
        left: `${state.panelWidthPx}px`,
        margin: "0px",
        marginLeft: "0px",
        width: `${rightWidth}px`,
        height: `${window.innerHeight}px`,
        minWidth: "0px",
        maxWidth: "none",
        maxHeight: "none",
        overflow: "hidden",
        overflowX: "hidden",
        overflowY: "hidden",
        transform: "none",
        transformOrigin: "initial",
        transition: "none",
        willChange: "auto",
        contain: "none",
        zoom: "1",
        boxSizing: "border-box"
      });

      document.body.style.overflow = "hidden";
      document.documentElement.style.fontSize = `${state.baseHtmlFontSizePx * zoom}px`;
      document.documentElement.classList.toggle("cpdf-compact-right", rightWidth < 960);
      document.documentElement.style.setProperty("--cpdf-chat-width", `${rightWidth}px`);
      document.documentElement.style.setProperty("--cpdf-chat-zoom", String(zoom));
      scheduleCenterRepair();
    } catch (error) {
      console.error("[Split PDF Reader] Safe layout failed", error);
      state.panelOpen = false;
      document.documentElement.classList.remove("cpdf-split-open");
      restoreAppRoot();
      showToast("双栏布局已自动关闭，以避免页面卡死。请刷新后重试。");
    }
  }

  function clearCenterRepair() {
    for (const timer of state.centerRepairTimers) clearTimeout(timer);
    state.centerRepairTimers = [];
    for (const node of state.patchedLayoutNodes) {
      node.classList?.remove(
        "cpdf-width-boundary",
        "cpdf-positioned-boundary",
        "cpdf-fixed-boundary"
      );
    }
    state.patchedLayoutNodes.clear();
  }

  function markLayoutNode(node, className) {
    if (!(node instanceof HTMLElement) || node === state.appRoot || isExtensionNode(node)) return;
    node.classList.add(className);
    state.patchedLayoutNodes.add(node);
  }

  function repairPathToRoot(target, root, rootRect) {
    if (!(target instanceof Element) || !root.contains(target)) return;
    let node = target;
    let depth = 0;
    while (node && node !== root && depth < 14) {
      if (node instanceof HTMLElement) {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const tooWide = rect.width > rootRect.width + 24;
        const outsideLeft = rect.left < rootRect.left - 16;
        const outsideRight = rect.right > rootRect.right + 16;
        const usesViewportWidth = /vw/.test(node.style.width || "")
          || node.classList.contains("w-screen");

        if (style.position === "fixed" && (tooWide || outsideLeft || outsideRight || usesViewportWidth)) {
          markLayoutNode(node, "cpdf-fixed-boundary");
        } else if (["absolute", "sticky"].includes(style.position)
          && (tooWide || outsideLeft || outsideRight || usesViewportWidth)) {
          markLayoutNode(node, "cpdf-positioned-boundary");
        } else if (tooWide || usesViewportWidth) {
          markLayoutNode(node, "cpdf-width-boundary");
        }
      }
      node = node.parentElement;
      depth += 1;
    }
  }

  function repairChatCentering() {
    if (!state.panelOpen || !state.appRoot?.isConnected) return;
    const root = state.appRoot;
    const rootRect = root.getBoundingClientRect();
    if (rootRect.width < 280) return;

    const targets = new Set();
    const main = root.querySelector("main") || root.querySelector('[role="main"]');
    if (main) targets.add(main);

    const editor = findPromptEditor();
    if (editor && root.contains(editor)) {
      targets.add(editor);
      const form = editor.closest("form");
      if (form) targets.add(form);
    }

    for (const selector of [
      '[data-testid*="composer"]',
      '[data-testid^="conversation-turn"]',
      '[class~="w-screen"]',
      '[style*="vw"]'
    ]) {
      const nodes = root.querySelectorAll(selector);
      for (let index = 0; index < Math.min(nodes.length, 16); index += 1) {
        targets.add(nodes[index]);
      }
    }

    for (const target of targets) repairPathToRoot(target, root, rootRect);
  }

  function scheduleCenterRepair() {
    if (!state.panelOpen) return;
    for (const timer of state.centerRepairTimers) clearTimeout(timer);
    state.centerRepairTimers = [];
    for (const delay of [0, 80, 260, 800, 1800]) {
      state.centerRepairTimers.push(window.setTimeout(repairChatCentering, delay));
    }
  }

  function scheduleRootLayout() {
    if (state.layoutFrame) return;
    state.layoutFrame = requestAnimationFrame(() => {
      state.layoutFrame = 0;
      applyRootLayout();
    });
  }

  function persistViewSettings() {
    chrome.storage.local.set({
      cpdfPanelOpen: state.panelOpen,
      cpdfPanelWidthPx: state.panelWidthPx,
      cpdfZoomMode: state.zoomMode,
      cpdfPdfZoom: state.pdfZoom,
      cpdfChatZoom: state.chatZoom,
      cpdfLayoutPreset: state.layoutPreset
    }).catch(() => {});
  }

  function setPanelOpen(open) {
    state.panelOpen = Boolean(open);
    state.panelWidthPx = clampPanelWidth(state.panelWidthPx);
    document.documentElement.classList.toggle("cpdf-split-open", state.panelOpen);
    document.documentElement.style.setProperty("--cpdf-panel-width", `${state.panelWidthPx}px`);
    const toggle = document.getElementById("cpdf-toggle");
    if (toggle) toggle.textContent = state.panelOpen ? "关闭 PDF" : "PDF 双栏";
    scheduleRootLayout();
    sendReaderState();
    persistViewSettings();

    if (state.panelOpen && state.pdfBuffer) sendPdfToReader();
  }

  async function restoreSettings() {
    state.savedBodyOverflow = document.body.style.overflow;
    state.savedHtmlFontSize = document.documentElement.style.fontSize;
    state.baseHtmlFontSizePx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    try {
      const saved = await chrome.storage.local.get([
        "cpdfPanelOpen",
        "cpdfPanelWidthPx",
        "cpdfZoomMode",
        "cpdfPdfZoom",
        "cpdfChatZoom",
        "cpdfSyncZoom",
        "cpdfLayoutPreset"
      ]);
      if (Number.isFinite(saved.cpdfPanelWidthPx)) {
        const legacyWideLeft = !saved.cpdfZoomMode && saved.cpdfPanelWidthPx > window.innerWidth * 0.48;
        state.panelWidthPx = clampPanelWidth(legacyWideLeft ? window.innerWidth * 0.42 : saved.cpdfPanelWidthPx);
      }
      state.zoomMode = saved.cpdfZoomMode === "independent" ? "independent" : "linked";
      state.layoutPreset = ["paper", "balanced", "qa", "custom"].includes(saved.cpdfLayoutPreset)
        ? saved.cpdfLayoutPreset
        : "qa";
      const legacyZoom = Number.isFinite(saved.cpdfSyncZoom) ? saved.cpdfSyncZoom : 1;
      state.pdfZoom = clampZoom(Number.isFinite(saved.cpdfPdfZoom) ? saved.cpdfPdfZoom : legacyZoom);
      state.chatZoom = clampZoom(Number.isFinite(saved.cpdfChatZoom) ? saved.cpdfChatZoom : legacyZoom);
      if (state.zoomMode === "linked") state.chatZoom = state.pdfZoom;
      // v5.2 intentionally starts closed. This prevents a stale layout setting from
      // freezing ChatGPT immediately after refresh or extension installation.
      await chrome.storage.local.set({ cpdfPanelOpen: false });
      setPanelOpen(false);
    } catch {
      setPanelOpen(false);
    }
  }

  function minPaneWidths() {
    const viewport = window.innerWidth;
    const leftMin = viewport >= 1440 ? 540 : viewport >= 1120 ? 470 : viewport >= 900 ? 390 : 300;
    const rightMin = viewport >= 1440 ? 700 : viewport >= 1120 ? 620 : viewport >= 900 ? 500 : 300;
    return { leftMin, rightMin };
  }

  function clampPanelWidth(width) {
    const { leftMin, rightMin } = minPaneWidths();
    const max = Math.max(leftMin, window.innerWidth - rightMin);
    const fallback = window.innerWidth * 0.42;
    return Math.round(Math.min(max, Math.max(leftMin, Number(width) || fallback)));
  }

  function clampZoom(value) {
    return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(value) || 1)) * 20) / 20;
  }

  function zoomLabel(target) {
    const value = target === "pdf" ? state.pdfZoom : state.chatZoom;
    const name = target === "pdf" ? "PDF" : "网页";
    return `${name} ${Math.round(value * 100)}%`;
  }

  function setZoom(target, value, { notifyReader = true, persist = true, toast = true } = {}) {
    const next = clampZoom(value);
    const linked = state.zoomMode === "linked" || target === "linked";
    let changed = false;

    if (linked || target === "pdf") {
      if (Math.abs(state.pdfZoom - next) > 0.001) {
        state.pdfZoom = next;
        changed = true;
      }
    }
    if (linked || target === "chat") {
      if (Math.abs(state.chatZoom - next) > 0.001) {
        state.chatZoom = next;
        changed = true;
      }
    }
    if (!changed) return;

    applyRootLayout();
    if (notifyReader) sendReaderState();
    if (persist) persistViewSettings();
    if (toast) {
      showToast(linked
        ? `双栏联动缩放：${Math.round(next * 100)}%`
        : `${zoomLabel(target)}（独立缩放）`);
    }
  }

  function setZoomMode(mode, { notifyReader = true, persist = true } = {}) {
    const next = mode === "independent" ? "independent" : "linked";
    if (next === state.zoomMode) return;
    state.zoomMode = next;
    if (next === "linked") state.chatZoom = state.pdfZoom;
    applyRootLayout();
    if (notifyReader) sendReaderState();
    if (persist) persistViewSettings();
    showToast(next === "linked"
      ? `已开启联动缩放：PDF 与网页均为 ${Math.round(state.pdfZoom * 100)}%`
      : "已开启独立缩放：PDF 与网页可分别调整");
  }

  function layoutRatio(preset) {
    if (preset === "paper") return 0.58;
    if (preset === "balanced") return 0.50;
    return 0.42;
  }

  function setLayoutPreset(preset) {
    const next = ["paper", "balanced", "qa"].includes(preset) ? preset : "qa";
    state.layoutPreset = next;
    state.panelWidthPx = clampPanelWidth(window.innerWidth * layoutRatio(next));
    document.documentElement.style.setProperty("--cpdf-panel-width", `${state.panelWidthPx}px`);
    scheduleRootLayout();
    sendReaderState();
    persistViewSettings();
    const labels = { paper: "论文优先", balanced: "均衡", qa: "问答优先" };
    showToast(`已切换为${labels[next]}布局`);
  }

  function setConversationWideLayout() {
    setLayoutPreset("qa");
  }

  function handleWindowResize() {
    state.panelWidthPx = clampPanelWidth(state.panelWidthPx);
    document.documentElement.style.setProperty("--cpdf-panel-width", `${state.panelWidthPx}px`);
    scheduleRootLayout();
    sendReaderState();
  }

  function installResizer(resizer) {
    let dragging = false;
    let pendingX = null;
    let dragFrame = 0;
    let readerFrame = null;

    const flushMove = () => {
      dragFrame = 0;
      if (!dragging || pendingX == null) return;
      state.panelWidthPx = clampPanelWidth(pendingX);
      state.layoutPreset = "custom";
      document.documentElement.style.setProperty("--cpdf-panel-width", `${state.panelWidthPx}px`);
      scheduleRootLayout();
      readerFrame ??= document.getElementById(FRAME_ID);
      readerFrame?.contentWindow?.postMessage({ source: SOURCE, type: "CPDF_PANEL_RESIZE" }, "*");
    };

    const onMove = (event) => {
      if (!dragging) return;
      pendingX = event.clientX;
      if (!dragFrame) dragFrame = requestAnimationFrame(flushMove);
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      pendingX = null;
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
      document.body.classList.remove("cpdf-resizing");
      scheduleRootLayout();
      persistViewSettings();
      sendReaderState();
    };

    resizer.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      dragging = true;
      document.body.classList.add("cpdf-resizing");
      resizer.setPointerCapture?.(event.pointerId);
    });
    resizer.addEventListener("dblclick", (event) => {
      event.preventDefault();
      setConversationWideLayout();
    });
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  }

  function installZoomShortcuts() {
    window.addEventListener("wheel", (event) => {
      if (!state.panelOpen || !event.ctrlKey) return;
      event.preventDefault();
      setZoom("chat", state.chatZoom + (event.deltaY < 0 ? 0.05 : -0.05));
    }, { passive: false, capture: true });

    window.addEventListener("keydown", (event) => {
      if (state.panelOpen && event.altKey && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setPanelOpen(false);
        showToast("已通过紧急快捷键关闭 PDF 双栏。");
        return;
      }
      if (!state.panelOpen || !(event.ctrlKey || event.metaKey)) return;
      if (!["+", "=", "-", "0"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "0") setZoom("chat", 1);
      else setZoom("chat", state.chatZoom + (["+", "="].includes(event.key) ? 0.05 : -0.05));
    }, true);
  }

  function installUploadCapture() {
    document.addEventListener("change", async (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
      const pdf = Array.from(input.files || []).find(isPdfFile);
      if (pdf) await capturePdf(pdf);
    }, true);

    document.addEventListener("drop", async (event) => {
      const pdf = Array.from(event.dataTransfer?.files || []).find(isPdfFile);
      if (pdf) await capturePdf(pdf);
    }, true);
  }

  function isPdfFile(file) {
    return file && (file.type === "application/pdf" || file.name?.toLowerCase().endsWith(".pdf"));
  }

  async function capturePdf(file) {
    try {
      const buffer = await file.arrayBuffer();
      state.fileName = file.name || "document.pdf";
      state.pdfBuffer = buffer;
      updateFileBadge();
      setPanelOpen(true);
      sendPdfToReader();
      showToast(`已同步到左侧：${state.fileName}`);
    } catch (error) {
      console.error("[Split PDF Reader] Failed to read PDF", error);
      showToast("无法读取该 PDF，请在左侧阅读器中重新选择文件。");
    }
  }

  function updateFileBadge() {
    const badge = document.getElementById("cpdf-file-badge");
    if (!badge) return;
    badge.textContent = state.fileName ? `当前 PDF：${state.fileName}` : "";
    badge.dataset.visible = state.fileName ? "true" : "false";
  }

  function sendReaderState() {
    if (!state.iframeReady) return;
    document.getElementById(FRAME_ID)?.contentWindow?.postMessage({
      source: SOURCE,
      type: "CPDF_READER_STATE",
      zoomMode: state.zoomMode,
      pdfZoom: state.pdfZoom,
      chatZoom: state.chatZoom,
      panelWidth: state.panelWidthPx,
      viewportWidth: window.innerWidth,
      layoutPreset: state.layoutPreset
    }, "*");
  }

  function sendPdfToReader() {
    if (!state.iframeReady || !state.pdfBuffer) return;
    document.getElementById(FRAME_ID)?.contentWindow?.postMessage({
      source: SOURCE,
      type: "CPDF_LOAD_PDF",
      name: state.fileName,
      buffer: state.pdfBuffer.slice(0)
    }, "*");
  }

  function installMessageBridge() {
    window.addEventListener("message", async (event) => {
      const message = event.data;
      if (!message || message.source !== SOURCE) return;
      const frame = document.getElementById(FRAME_ID);
      const readerOrigin = new URL(chrome.runtime.getURL("reader.html")).origin;
      if (!frame || event.source !== frame.contentWindow || event.origin !== readerOrigin) return;

      if (message.type === "CPDF_READER_READY") {
        state.iframeReady = true;
        sendReaderState();
        sendPdfToReader();
        return;
      }

      if (message.type === "CPDF_SET_ZOOM") {
        const target = ["pdf", "chat", "linked"].includes(message.target) ? message.target : "pdf";
        setZoom(target, message.zoom);
        return;
      }

      if (message.type === "CPDF_SET_ZOOM_MODE") {
        setZoomMode(message.mode);
        return;
      }

      if (message.type === "CPDF_CONVERSATION_WIDE") {
        setConversationWideLayout();
        return;
      }

      if (message.type === "CPDF_SET_LAYOUT") {
        setLayoutPreset(message.preset);
        return;
      }

      if (message.type === "CPDF_LOCAL_PDF") {
        if (message.buffer instanceof ArrayBuffer) {
          state.fileName = message.name || "document.pdf";
          state.pdfBuffer = message.buffer;
          updateFileBadge();
        }
        return;
      }

      if (message.type === "CPDF_PAGE_CHANGED") {
        state.currentPage = Number(message.page) || 1;
        return;
      }

      if (message.type === "CPDF_ACTION") {
        const prompt = buildPrompt(message.action, message.text || "", Number(message.page) || state.currentPage);
        const ok = insertIntoChatGpt(prompt);
        if (ok) {
          showToast(message.action === "ask" ? "已写入问题框，请补充问题后发送。" : "已写入 ChatGPT 输入框。");
        } else {
          try {
            await navigator.clipboard.writeText(prompt);
            showToast("未找到 ChatGPT 输入框，提示词已复制到剪贴板。");
          } catch {
            showToast("未找到 ChatGPT 输入框，请刷新页面后重试。");
          }
        }
        return;
      }

      if (message.type === "CPDF_IMAGE_ACTION") {
        await handleImageAction(message);
        return;
      }

      if (message.type === "CPDF_CLOSE") setPanelOpen(false);
    });

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "CPDF_TOGGLE_PANEL") {
        setPanelOpen(!state.panelOpen);
        sendResponse({ ok: true, open: state.panelOpen });
        return true;
      }
      if (message?.type === "CPDF_OPEN_PANEL") {
        setPanelOpen(true);
        sendResponse({ ok: true, open: true });
        return true;
      }
      return false;
    });
  }


  function imageKindLabel(kind) {
    return ({ figure: "图片或图表", table: "表格", formula: "公式", diagram: "流程图或架构图" })[kind] || "图片";
  }

  function buildImagePrompt(action, { page, kind, caption, context, userQuestion } = {}) {
    const pageLabel = `第 ${Number(page) || state.currentPage || 1} 页`;
    const kindLabel = imageKindLabel(kind);
    const captionText = String(caption || "").trim().slice(0, 1600);
    const contextText = String(context || "").trim().slice(0, 3200);
    const userQuestionText = String(userQuestion || "").replace(/\s+/g, " ").trim().slice(0, 2400);
    const extras = [
      captionText ? `图注或区域文字：
${captionText}` : "",
      contextText ? `附近正文：
${contextText}` : ""
    ].filter(Boolean).join("\n\n");
    const focus = userQuestionText
      ? `我的具体问题：
${userQuestionText}

请优先围绕这个问题作答；必要时再补充图片或表格中的其他关键信息。`
      : "";

    if (action === "extract-image-text") {
      return `请提取我刚附加的 PDF ${pageLabel}${kindLabel}中的全部可见文字。请按阅读顺序排版，保留标题、标签、箭头关系、表格行列和公式符号；看不清的部分标为【无法辨认】，不要猜测。${extras ? `\n\n${extras}` : ""}`;
    }
    if (action === "ask-image-context") {
      return `${focus ? `${focus}

` : ""}请结合我刚附加的 PDF ${pageLabel}${kindLabel}、图注和附近正文进行分析。先概括它表达的核心内容，再逐步解释模块、箭头、变量、坐标轴或行列关系，最后说明它在整篇 PDF 中承担的作用。不要脱离图片和文档上下文猜测。${extras ? `

${extras}` : ""}`;
    }
    return `${focus ? `${focus}

` : ""}请分析我刚附加的 PDF ${pageLabel}${kindLabel}。先说明整体含义，再逐项解释其中的模块、箭头、变量、坐标轴、图例或表格结构；最后给出这张图支持的主要结论。看不清或无法确认的内容请明确说明，不要猜测。${captionText ? `

图注或区域文字：
${captionText}` : ""}`;
  }

  function acceptsImage(input) {
    const accept = String(input.accept || "").toLowerCase();
    return !accept || accept.includes("image") || accept.includes(".png") || accept.includes("*/*");
  }

  function visibleOrUsableFileInput(input) {
    return input instanceof HTMLInputElement && input.type === "file" && !input.disabled && acceptsImage(input);
  }

  function makeDataTransfer(file, input) {
    const transfer = new DataTransfer();
    for (const existing of Array.from(input?.files || [])) transfer.items.add(existing);
    transfer.items.add(file);
    return transfer;
  }

  function dispatchFileInput(input, file) {
    try {
      const transfer = makeDataTransfer(file, input);
      input.files = transfer.files;
      input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      return true;
    } catch (error) {
      console.warn("[Split PDF Reader] direct attachment failed", error);
      return false;
    }
  }

  function dispatchPasteOrDrop(file) {
    const editor = findPromptEditor();
    if (!editor) return false;
    try {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: transfer
      });
      editor.dispatchEvent(pasteEvent);
      const form = editor.closest("form") || editor.parentElement;
      if (form) {
        const dropEvent = new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          composed: true,
          dataTransfer: transfer
        });
        form.dispatchEvent(dropEvent);
      }
      return true;
    } catch (error) {
      console.warn("[Split PDF Reader] paste/drop attachment failed", error);
      return false;
    }
  }

  async function attachImageToChatGpt(file) {
    const candidates = Array.from(document.querySelectorAll("input[type='file']")).filter(visibleOrUsableFileInput);
    const preferred = candidates.find((input) => /image|png/i.test(input.accept || "")) || candidates.at(-1);
    if (preferred && dispatchFileInput(preferred, file)) return true;
    return dispatchPasteOrDrop(file);
  }

  async function copyImageToClipboard(blob) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return false;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    } catch (error) {
      console.warn("[Split PDF Reader] image clipboard fallback failed", error);
      return false;
    }
  }

  async function handleImageAction(message) {
    if (!(message.buffer instanceof ArrayBuffer)) {
      showToast("图片数据无效，请重新选择该图。 ");
      return;
    }
    const mimeType = message.mimeType || "image/png";
    const blob = new Blob([message.buffer], { type: mimeType });
    const file = new File([blob], message.name || `pdf-page-${message.page || state.currentPage}.png`, {
      type: mimeType,
      lastModified: Date.now()
    });
    const prompt = buildImagePrompt(message.action, message);
    const attached = await attachImageToChatGpt(file);
    const inserted = insertIntoChatGpt(prompt);

    if (attached && inserted) {
      showToast("图片和提示词已加入当前对话，请确认后发送。");
      return;
    }

    const copiedImage = attached ? false : await copyImageToClipboard(blob);
    if (!inserted) {
      try { await navigator.clipboard.writeText(prompt); } catch {}
    }

    if (copiedImage && inserted) {
      showToast("提示词已写入；图片已复制，请在输入框按 Ctrl/⌘+V 粘贴。");
    } else if (copiedImage) {
      showToast("图片已复制；提示词也已复制，请手动粘贴到 ChatGPT。");
    } else if (inserted) {
      showToast("提示词已写入，但自动附图失败。请使用左侧“复制”后粘贴图片。");
    } else {
      showToast("未能附图或写入提示词，请刷新 ChatGPT 后重试。");
    }
  }

  function buildPrompt(action, rawText, page) {
    const text = String(rawText || "").replace(/\s+/g, " ").trim().slice(0, 6000);
    const pageLabel = page ? `第 ${page} 页` : "当前页";
    const quoted = text ? `\n\n原文：\n“${text}”` : "";

    switch (action) {
      case "translate":
        return `请结合我刚刚上传到当前对话中的 PDF，把${pageLabel}的以下内容准确翻译成中文。保留术语、公式含义和逻辑关系；必要时在译文后解释关键术语。${quoted}`;
      case "summarize":
        return text
          ? `请结合我刚刚上传到当前对话中的 PDF，总结${pageLabel}的以下内容。先给一句话主旨，再列出关键论点，并说明它在全文中的作用。${quoted}`
          : `我当前正在阅读所上传 PDF 的${pageLabel}。请总结这一页：先给一句话主旨，再列出关键论点，并说明它与全文的关系。`;
      case "ask":
        return `请根据我刚刚上传到当前对话中的 PDF，重点参考${pageLabel}的以下内容回答问题。不要脱离文档猜测；回答时尽量标注依据页码。${quoted}\n\n我的问题：`;
      case "page":
        return `我当前正在阅读所上传 PDF 的${pageLabel}。请解释这一页的核心内容、关键术语和推理过程，并说明它与全文的关系。回答时尽量标注依据页码。`;
      case "cite":
        return "后续回答这份 PDF 的问题时，请尽量在关键结论后标注依据页码，格式为【第 X 页】；无法确认页码时请明确说明，不要编造。";
      case "explain":
      default:
        return `请结合我刚刚上传到当前对话中的 PDF，解释${pageLabel}的以下内容。先用直观语言说明，再解释术语、公式或论证，并说明它在全文中的作用。不要脱离 PDF 猜测。${quoted}`;
    }
  }

  function findPromptEditor() {
    const selectors = [
      "#prompt-textarea",
      "textarea[data-testid*='prompt']",
      "textarea[placeholder]",
      "main textarea",
      "div[contenteditable='true'][data-testid*='prompt']",
      "form div[contenteditable='true']",
      "main div[contenteditable='true']"
    ];
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const visible = nodes.reverse().find((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return rect.width > 80 && rect.height > 18 && style.visibility !== "hidden" && style.display !== "none";
      });
      if (visible) return visible;
    }
    return null;
  }

  function insertIntoChatGpt(text) {
    const editor = findPromptEditor();
    if (!editor) return false;
    editor.focus();

    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      const previous = editor.value || "";
      const next = previous.trim() ? `${previous}\n\n${text}` : text;
      if (setter) setter.call(editor, next);
      else editor.value = next;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      moveCaretToEnd(editor);
      return true;
    }

    if (editor.isContentEditable) {
      const previous = editor.innerText?.trim() || "";
      const next = previous ? `${previous}\n\n${text}` : text;
      selectAllContent(editor);
      let inserted = false;
      try { inserted = document.execCommand("insertText", false, next); } catch { inserted = false; }
      if (!inserted) editor.textContent = next;
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      moveCaretToEnd(editor);
      return true;
    }
    return false;
  }

  function selectAllContent(element) {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function moveCaretToEnd(element) {
    if (typeof element.setSelectionRange === "function") {
      const length = element.value?.length || 0;
      element.setSelectionRange(length, length);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function showToast(message) {
    const toast = document.getElementById("cpdf-toast");
    if (!toast) return;
    toast.textContent = message;
    toast.dataset.show = "true";
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { toast.dataset.show = "false"; }, 2200);
  }

  waitForBody();
})();
