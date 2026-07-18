"use strict";

const PARSER_VERSION = "6.3.0";

function median(values) {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!finite.length) return 0;
  const middle = Math.floor(finite.length / 2);
  return finite.length % 2 ? finite[middle] : (finite[middle - 1] + finite[middle]) / 2;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeGlyphs(text) {
  return String(text || "")
    .replace(/\u00ad/g, "")
    .replace(/[ﬁ]/g, "fi")
    .replace(/[ﬂ]/g, "fl")
    .replace(/[ﬀ]/g, "ff")
    .replace(/[ﬃ]/g, "ffi")
    .replace(/[ﬄ]/g, "ffl")
    .replace(/[‐‑‒–]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeOutputText(text) {
  return normalizeGlyphs(text)
    .replace(/([A-Za-z])\-\s+(?=[a-z])/g, "$1")
    .replace(/\s+([,.;:!?%\)\]\}，。；：、！？％）】》”’])/gu, "$1")
    .replace(/([\(\[\{（【《“‘])\s+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function countCharacters(text) {
  return Math.max(1, Array.from(text || "").length);
}

function overlapLength(startA, endA, startB, endB) {
  return Math.max(0, Math.min(endA, endB) - Math.max(startA, startB));
}

function isCjk(value) {
  return /[\u3400-\u9fff\uf900-\ufaff]/u.test(value || "");
}

function isOpeningPunctuation(value) {
  return /[\(\[\{（【《“‘]/u.test(value || "");
}

function isClosingPunctuation(value) {
  return /[,.;:!?%\)\]\}，。；：、！？％）】》”’]/u.test(value || "");
}

function uppercaseRatio(text) {
  const letters = String(text || "").match(/[A-Za-z]/g) || [];
  if (!letters.length) return 0;
  return letters.filter((character) => character === character.toUpperCase()).length / letters.length;
}

function alphaRatio(text) {
  const chars = Array.from(String(text || "")).filter((value) => !/\s/u.test(value));
  if (!chars.length) return 0;
  return chars.filter((value) => /[\p{L}\p{N}]/u.test(value)).length / chars.length;
}

function listMarker(text) {
  const value = String(text || "").trim();
  const match = value.match(/^(?:([•●▪◦‣⁃*-])|((?:\(?\d{1,3}|[A-Za-z]|[ivxlcdmIVXLCDM]{1,6})[.)]))\s*/u);
  return match ? match[0] : "";
}

function terminalPunctuation(text) {
  return /[.!?。！？；;:：][\)\]】》”’']?$/u.test(String(text || "").trim());
}

function shouldInsertSpace(previous, current, gap) {
  if (!previous || !current) return false;
  const previousText = previous.text || "";
  const currentText = current.text || "";
  if (!previousText || !currentText) return false;
  const previousLast = Array.from(previousText).at(-1) || "";
  const currentFirst = Array.from(currentText)[0] || "";
  if (isCjk(previousLast) || isCjk(currentFirst)) return false;
  if (isOpeningPunctuation(previousLast) || isClosingPunctuation(currentFirst)) return false;
  if (/[-/]$/u.test(previousText)) return false;
  if (/^['’]/u.test(currentText) && /[A-Za-z]$/u.test(previousText)) return false;

  const characterWidth = median([
    previous.width / countCharacters(previousText),
    current.width / countCharacters(currentText)
  ]) || 4;
  return gap > Math.max(0.45, characterWidth * 0.24);
}

function updateRowMetrics(row) {
  row.left = Math.min(...row.items.map((item) => item.left));
  row.right = Math.max(...row.items.map((item) => item.right));
  row.top = Math.min(...row.items.map((item) => item.top));
  row.bottom = Math.max(...row.items.map((item) => item.bottom));
  row.height = median(row.items.map((item) => item.height)) || Math.max(1, row.bottom - row.top);
  row.baseline = median(row.items.map((item) => item.baseline));
  row.centerY = (row.top + row.bottom) / 2;
}

function clusterRows(items) {
  const rows = [];
  for (const item of items) {
    let best = null;
    let bestScore = Infinity;
    const start = Math.max(0, rows.length - 20);
    for (let index = start; index < rows.length; index += 1) {
      const row = rows[index];
      const overlap = overlapLength(item.top, item.bottom, row.top, row.bottom);
      const overlapRatio = overlap / Math.max(1, Math.min(item.height, row.height));
      const baselineDelta = Math.abs(item.baseline - row.baseline);
      const heightRatio = Math.min(item.height, row.height) / Math.max(item.height, row.height);
      const allowance = heightRatio < 0.72 ? 0.82 : 0.40;
      const baselineLimit = Math.max(1.8, Math.min(item.height, row.height) * allowance);
      const centerDelta = Math.abs(item.centerY - row.centerY);
      const centerLimit = Math.max(2.3, Math.max(item.height, row.height) * 0.56);
      if (overlapRatio < 0.12 && baselineDelta > baselineLimit && centerDelta > centerLimit) continue;
      const score = baselineDelta * 5 + centerDelta * 1.5 - overlapRatio * 9;
      if (score < bestScore) {
        best = row;
        bestScore = score;
      }
    }
    if (!best) {
      best = { items: [item] };
      updateRowMetrics(best);
      rows.push(best);
    } else {
      best.items.push(item);
      updateRowMetrics(best);
    }
  }
  return rows;
}

function splitRow(row, pageWidth) {
  const ordered = [...row.items].sort((a, b) => a.left - b.left);
  const typicalHeight = median(ordered.map((item) => item.height)) || 10;
  const typicalCharacterWidth = median(ordered.map((item) => item.width / countCharacters(item.text))) || typicalHeight * 0.45;
  const hardGap = Math.max(typicalHeight * 1.9, typicalCharacterWidth * 5.2, pageWidth * 0.018);
  const segments = [];
  let current = [];

  for (const item of ordered) {
    const previous = current.at(-1);
    const gap = previous ? item.left - previous.right : 0;
    const shouldSplit = Boolean(previous)
      && gap > hardGap
      && (gap > typicalCharacterWidth * 5.5 || gap > pageWidth * 0.045);
    if (shouldSplit) {
      segments.push(current);
      current = [];
    }
    current.push(item);
  }
  if (current.length) segments.push(current);
  return segments;
}

function buildLineText(items) {
  let text = "";
  const itemRanges = [];
  let previous = null;
  for (const item of items) {
    const value = normalizeGlyphs(item.text);
    if (!value) continue;
    const gap = previous ? Math.max(0, item.left - previous.right) : 0;
    if (text && shouldInsertSpace(previous, item, gap)) text += " ";
    const start = text.length;
    text += value;
    itemRanges.push({ itemId: item.id, start, end: text.length });
    previous = item;
  }
  return { text: text.trim(), itemRanges };
}

function detectColumnModel(lines, pageWidth, bodyHeight) {
  const candidates = lines.filter((line) => line.role === "body" || line.role === "list");
  if (candidates.length < 8) return { type: "single", gutterLeft: pageWidth / 2, gutterRight: pageWidth / 2 };

  const bins = 80;
  const occupancy = new Array(bins).fill(0);
  for (const line of candidates) {
    if (line.width > pageWidth * 0.72) continue;
    const start = clamp(Math.floor((line.left / pageWidth) * bins), 0, bins - 1);
    const end = clamp(Math.ceil((line.right / pageWidth) * bins), 0, bins - 1);
    for (let index = start; index <= end; index += 1) occupancy[index] += 1;
  }

  const centerStart = Math.floor(bins * 0.38);
  const centerEnd = Math.ceil(bins * 0.62);
  let bestStart = -1;
  let bestEnd = -1;
  let currentStart = -1;
  const lowThreshold = Math.max(1, candidates.length * 0.12);
  for (let index = centerStart; index <= centerEnd; index += 1) {
    if (occupancy[index] <= lowThreshold) {
      if (currentStart < 0) currentStart = index;
    } else if (currentStart >= 0) {
      if (bestStart < 0 || index - currentStart > bestEnd - bestStart) {
        bestStart = currentStart;
        bestEnd = index - 1;
      }
      currentStart = -1;
    }
  }
  if (currentStart >= 0 && (bestStart < 0 || centerEnd - currentStart > bestEnd - bestStart)) {
    bestStart = currentStart;
    bestEnd = centerEnd;
  }

  if (bestStart < 0 || bestEnd - bestStart < 2) {
    return { type: "single", gutterLeft: pageWidth / 2, gutterRight: pageWidth / 2 };
  }
  const gutterLeft = (bestStart / bins) * pageWidth;
  const gutterRight = ((bestEnd + 1) / bins) * pageWidth;
  if (gutterRight - gutterLeft < Math.max(bodyHeight * 1.5, pageWidth * 0.025)) {
    return { type: "single", gutterLeft: pageWidth / 2, gutterRight: pageWidth / 2 };
  }
  const leftCount = candidates.filter((line) => line.centerX < gutterLeft).length;
  const rightCount = candidates.filter((line) => line.centerX > gutterRight).length;
  if (leftCount < 3 || rightCount < 3) {
    return { type: "single", gutterLeft: pageWidth / 2, gutterRight: pageWidth / 2 };
  }
  return { type: "double", gutterLeft, gutterRight };
}

function classifyPreliminaryRole(line, bodyHeight, pageHeight) {
  const value = line.text;
  const yRatio = line.centerY / Math.max(1, pageHeight);
  if ((yRatio < 0.055 || yRatio > 0.945) && line.fontHeight <= bodyHeight * 0.94) return "header-footer";
  if (/^(?:fig(?:ure)?\.?|table)\s*\d+/i.test(value)) return "caption";
  if (listMarker(value)) return "list";
  const headingBySize = line.fontHeight >= bodyHeight * 1.22;
  const headingByPattern = /^(?:\d+(?:\.\d+)*\s+|abstract\b|introduction\b|related works?\b|references\b|appendix\b)/i.test(value);
  const headingByCaps = value.length <= 180 && uppercaseRatio(value) > 0.72 && line.fontHeight >= bodyHeight * 0.98;
  if (headingBySize || headingByPattern || headingByCaps) return "heading";
  if (line.fontHeight <= bodyHeight * 0.78 || /@|\b(?:university|institute|laboratory|department|school of|corresponding author)\b/i.test(value)) return "metadata";
  if (alphaRatio(value) < 0.43 && line.width < line.pageWidth * 0.58) return "formula";
  return "body";
}

function assignZone(line, columnModel, pageWidth) {
  if (columnModel.type !== "double") return "single";
  if (line.width >= pageWidth * 0.68) return "wide";
  if (line.right <= columnModel.gutterRight) return "left";
  if (line.left >= columnModel.gutterLeft) return "right";
  return "wide";
}

function buildLines(items, pageWidth, pageHeight) {
  const rows = clusterRows(items);
  const lines = [];
  let counter = 0;
  for (const row of rows) {
    for (const segmentItems of splitRow(row, pageWidth)) {
      const ordered = [...segmentItems].sort((a, b) => a.left - b.left);
      const built = buildLineText(ordered);
      if (!built.text) continue;
      const left = Math.min(...ordered.map((item) => item.left));
      const right = Math.max(...ordered.map((item) => item.right));
      const top = Math.min(...ordered.map((item) => item.top));
      const bottom = Math.max(...ordered.map((item) => item.bottom));
      const fontHeight = median(ordered.map((item) => item.height)) || Math.max(1, bottom - top);
      lines.push({
        id: `line-${counter++}`,
        text: built.text,
        itemIds: ordered.map((item) => item.id),
        itemRanges: built.itemRanges,
        left,
        right,
        top,
        bottom,
        width: Math.max(1, right - left),
        height: Math.max(1, bottom - top),
        centerX: (left + right) / 2,
        centerY: (top + bottom) / 2,
        fontHeight,
        role: "body",
        zone: "single",
        pageWidth,
        blockId: "",
        blockStart: 0,
        blockEnd: 0
      });
    }
  }

  lines.sort((a, b) => a.top - b.top || a.left - b.left);
  const bodyCandidates = lines
    .filter((line) => line.text.length >= 24 && line.width >= pageWidth * 0.16 && line.width <= pageWidth * 0.75)
    .map((line) => line.fontHeight);
  const bodyHeight = median(bodyCandidates) || median(lines.map((line) => line.fontHeight)) || 10;
  for (const line of lines) line.role = classifyPreliminaryRole(line, bodyHeight, pageHeight);
  const columnModel = detectColumnModel(lines, pageWidth, bodyHeight);
  for (const line of lines) line.zone = assignZone(line, columnModel, pageWidth);
  return { lines, bodyHeight, columnModel };
}

function lineCompatibility(previous, current, block, pageWidth, bodyHeight) {
  if (previous.zone !== current.zone) {
    const headingBridge = previous.role === "heading" && current.role === "heading"
      && ["wide", "single"].includes(previous.zone) && ["wide", "single"].includes(current.zone);
    if (!headingBridge) return false;
  }

  const gap = current.top - previous.bottom;
  const normalGap = Math.max(1, Math.min(previous.fontHeight, current.fontHeight));
  if (gap < -normalGap * 0.36) return false;

  const rolePair = `${previous.role}:${current.role}`;
  if (previous.role !== current.role) {
    const listContinuation = block.role === "list" && current.role === "body";
    const metadataContinuation = block.role === "metadata" && current.role === "metadata";
    if (!listContinuation && !metadataContinuation) return false;
  }

  const fontRatio = current.fontHeight / Math.max(1, previous.fontHeight);
  if (fontRatio < 0.70 || fontRatio > 1.43) return false;

  let maximumGap = normalGap * 0.88;
  if (block.role === "heading") maximumGap = normalGap * 1.20;
  if (block.role === "metadata") maximumGap = normalGap * 1.08;
  if (block.role === "list") maximumGap = normalGap * 0.92;
  if (gap > Math.max(3.2, maximumGap)) return false;

  const overlap = overlapLength(previous.left, previous.right, current.left, current.right);
  const overlapRatio = overlap / Math.max(1, Math.min(previous.width, current.width));
  const leftDelta = Math.abs(previous.left - current.left);
  const centerDelta = Math.abs(previous.centerX - current.centerX);

  if (block.role === "heading") return centerDelta <= Math.max(pageWidth * 0.10, bodyHeight * 4.5);
  if (block.role === "metadata") return overlapRatio > 0.18 || centerDelta < pageWidth * 0.09;
  if (block.role === "list") {
    const markerIndent = block.firstLineLeft || previous.left;
    return current.left >= markerIndent - bodyHeight * 0.55
      && current.left <= markerIndent + bodyHeight * 5.5;
  }

  const previousLooksShort = previous.width < block.zoneWidth * 0.62;
  if (terminalPunctuation(previous.text) && previousLooksShort
      && current.left > previous.left + bodyHeight * 0.85) return false;
  if (gap > bodyHeight * 0.52 && terminalPunctuation(previous.text)) return false;
  if (current.left - previous.left > bodyHeight * 1.25 && terminalPunctuation(previous.text)) return false;
  return overlapRatio >= 0.27 || leftDelta <= Math.max(16, bodyHeight * 2.0);
}

function zoneBounds(zone, columnModel, pageWidth) {
  if (zone === "left") return { left: 0, right: columnModel.gutterLeft, width: columnModel.gutterLeft };
  if (zone === "right") return { left: columnModel.gutterRight, right: pageWidth, width: pageWidth - columnModel.gutterRight };
  return { left: 0, right: pageWidth, width: pageWidth };
}

function orderedLinesForReading(lines, columnModel) {
  if (columnModel.type !== "double") return [...lines].sort((a, b) => a.top - b.top || a.left - b.left);

  const wide = lines.filter((line) => line.zone === "wide").sort((a, b) => a.top - b.top || a.left - b.left);
  const left = lines.filter((line) => line.zone === "left").sort((a, b) => a.top - b.top || a.left - b.left);
  const right = lines.filter((line) => line.zone === "right").sort((a, b) => a.top - b.top || a.left - b.left);

  const topWide = wide.filter((line) => line.top < Math.min(left[0]?.top ?? Infinity, right[0]?.top ?? Infinity));
  const bottomWide = wide.filter((line) => !topWide.includes(line));
  return [...topWide, ...left, ...right, ...bottomWide];
}

function buildBlocks(lines, pageWidth, pageHeight, bodyHeight, columnModel) {
  const blocks = [];
  const ordered = orderedLinesForReading(lines, columnModel);
  for (const line of ordered) {
    const previousBlock = blocks.at(-1);
    const previousLine = previousBlock?.lines?.at(-1);
    const startsList = Boolean(listMarker(line.text));
    let role = line.role;
    if (startsList) role = "list";

    const bounds = zoneBounds(line.zone, columnModel, pageWidth);
    const canJoin = previousBlock
      && previousLine
      && !(startsList && previousBlock.role === "list")
      && lineCompatibility(previousLine, line, previousBlock, pageWidth, bodyHeight);

    if (!canJoin) {
      blocks.push({
        id: "",
        role,
        zone: line.zone,
        lines: [line],
        firstLineLeft: line.left,
        zoneWidth: Math.max(1, bounds.width),
        pageWidth,
        pageHeight,
        rawText: "",
        text: "",
        confidence: 0.9,
        sentences: [],
        boxes: []
      });
    } else {
      previousBlock.lines.push(line);
      if (previousBlock.role === "list" && line.role === "body") line.role = "list-continuation";
    }
  }
  return blocks;
}

function sentenceBoundaries(text) {
  const result = [];
  const value = String(text || "");
  const abbreviations = ["e.g.", "i.e.", "fig.", "eq.", "dr.", "mr.", "mrs.", "prof.", "et al."];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (!/[.!?。！？；;]/u.test(character)) continue;
    if (character === ".") {
      const prefix = value.slice(Math.max(0, index - 10), index + 1).toLowerCase();
      if (abbreviations.some((abbr) => prefix.endsWith(abbr))) continue;
      if (/\d\.\d/u.test(value.slice(Math.max(0, index - 1), index + 2))) continue;
    }
    let end = index + 1;
    while (end < value.length && /[\)\]】》”’'\s]/u.test(value[end])) end += 1;
    const segment = normalizeOutputText(value.slice(start, end));
    if (segment) result.push({ start, end, text: segment });
    start = end;
    index = end - 1;
  }
  const tail = normalizeOutputText(value.slice(start));
  if (tail) result.push({ start, end: value.length, text: tail });
  if (!result.length && value.trim()) result.push({ start: 0, end: value.length, text: normalizeOutputText(value) });
  return result;
}

function lineSeparator(previousLine, currentLine, role) {
  const previousLast = Array.from(previousLine?.text || "").at(-1) || "";
  const currentFirst = Array.from(currentLine?.text || "")[0] || "";
  if (/[-]$/u.test(previousLine?.text || "") && /^[a-z]/u.test(currentLine?.text || "")) return "";
  if (role === "heading") return " ";
  if (isCjk(previousLast) || isCjk(currentFirst)) return "";
  return " ";
}

function confidenceForBlock(block, bodyHeight) {
  let score = 0.94;
  if (block.lines.length > 18) score -= 0.14;
  const fontHeights = block.lines.map((line) => line.fontHeight);
  const fontSpread = Math.max(...fontHeights) - Math.min(...fontHeights);
  if (fontSpread > bodyHeight * 0.35) score -= 0.10;
  const gaps = [];
  for (let index = 1; index < block.lines.length; index += 1) gaps.push(block.lines[index].top - block.lines[index - 1].bottom);
  if (gaps.some((gap) => gap > bodyHeight * 0.95)) score -= 0.16;
  if (block.role === "metadata" || block.role === "formula") score -= 0.08;
  return clamp(score, 0.45, 0.99);
}

function boxesForRange(block, start, end) {
  const boxes = [];
  for (const line of block.lines) {
    const overlapStart = Math.max(start, line.blockStart);
    const overlapEnd = Math.min(end, line.blockEnd);
    if (overlapEnd <= overlapStart) continue;
    const lineLength = Math.max(1, line.blockEnd - line.blockStart);
    const startFraction = clamp((overlapStart - line.blockStart) / lineLength, 0, 1);
    const endFraction = clamp((overlapEnd - line.blockStart) / lineLength, 0, 1);
    boxes.push({
      left: line.left + line.width * startFraction,
      right: line.left + line.width * endFraction,
      top: line.top,
      bottom: line.bottom,
      lineId: line.id
    });
  }
  return boxes;
}

function finalizeBlocks(blocks, pageNumber, bodyHeight) {
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    block.id = `${pageNumber}-block-${blockIndex}`;
    let rawText = "";
    for (let index = 0; index < block.lines.length; index += 1) {
      const line = block.lines[index];
      if (rawText) rawText += lineSeparator(block.lines[index - 1], line, block.role);
      line.blockStart = rawText.length;
      rawText += line.text;
      line.blockEnd = rawText.length;
      line.blockId = block.id;
    }
    block.rawText = rawText;
    block.text = normalizeOutputText(rawText).slice(0, 12000);
    block.boxes = block.lines.map((line) => ({
      left: line.left,
      right: line.right,
      top: line.top,
      bottom: line.bottom,
      lineId: line.id
    }));
    block.confidence = confidenceForBlock(block, bodyHeight);
    block.sentences = sentenceBoundaries(rawText).map((sentence, sentenceIndex) => ({
      id: `${block.id}-sentence-${sentenceIndex}`,
      blockId: block.id,
      text: sentence.text,
      start: sentence.start,
      end: sentence.end,
      boxes: boxesForRange(block, sentence.start, sentence.end),
      confidence: clamp(block.confidence - 0.03, 0.4, 0.99)
    }));
    block.lineIds = block.lines.map((line) => line.id);
    delete block.lines;
    delete block.firstLineLeft;
    delete block.zoneWidth;
    delete block.rawText;
  }
}

function makeSpatialIndex(blocks, lines, pageWidth, pageHeight) {
  const cellSize = Math.max(24, Math.min(pageWidth, pageHeight) / 20);
  const cells = Object.create(null);
  function addBox(reference, box) {
    const startX = Math.floor(box.left / cellSize);
    const endX = Math.floor(box.right / cellSize);
    const startY = Math.floor(box.top / cellSize);
    const endY = Math.floor(box.bottom / cellSize);
    for (let y = startY; y <= endY; y += 1) {
      for (let x = startX; x <= endX; x += 1) {
        const key = `${x}:${y}`;
        if (!cells[key]) cells[key] = [];
        if (!cells[key].includes(reference)) cells[key].push(reference);
      }
    }
  }
  for (const block of blocks) for (const box of block.boxes) addBox(`b:${block.id}`, box);
  for (const line of lines) addBox(`l:${line.id}`, line);
  return { cellSize, cells };
}

function parsePage(payload) {
  const pageWidth = Math.max(1, Number(payload.pageWidth) || 1);
  const pageHeight = Math.max(1, Number(payload.pageHeight) || 1);
  const pageNumber = Math.max(1, Number(payload.pageNumber) || 1);
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const items = rawItems
    .map((raw, index) => {
      const text = normalizeGlyphs(raw.text);
      const left = Number(raw.left);
      const top = Number(raw.top);
      const width = Math.max(0.2, Number(raw.width) || 0.2);
      const height = Math.max(0.2, Number(raw.height) || 0.2);
      if (!text || !Number.isFinite(left) || !Number.isFinite(top)) return null;
      const bottom = Number.isFinite(raw.bottom) ? Number(raw.bottom) : top + height;
      return {
        id: `${pageNumber}-item-${index}`,
        sourceIndex: Number.isFinite(raw.sourceIndex) ? raw.sourceIndex : index,
        text,
        left,
        right: Number.isFinite(raw.right) ? Number(raw.right) : left + width,
        top,
        bottom,
        width,
        height,
        baseline: Number.isFinite(raw.baseline) ? Number(raw.baseline) : bottom - height * 0.18,
        centerX: left + width / 2,
        centerY: top + height / 2,
        hasEOL: Boolean(raw.hasEOL),
        fontName: raw.fontName || ""
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.top - b.top || a.left - b.left);

  const { lines, bodyHeight, columnModel } = buildLines(items, pageWidth, pageHeight);
  const blocks = buildBlocks(lines, pageWidth, pageHeight, bodyHeight, columnModel);
  finalizeBlocks(blocks, pageNumber, bodyHeight);
  const spatialIndex = makeSpatialIndex(blocks, lines, pageWidth, pageHeight);

  return {
    parserVersion: PARSER_VERSION,
    pageNumber,
    pageWidth,
    pageHeight,
    bodyHeight,
    columnModel,
    lines,
    blocks,
    spatialIndex,
    statistics: {
      itemCount: items.length,
      lineCount: lines.length,
      blockCount: blocks.length,
      highConfidenceBlocks: blocks.filter((block) => block.confidence >= 0.82).length
    }
  };
}

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type !== "PARSE_PAGE") return;
  try {
    const model = parsePage(message.payload || {});
    self.postMessage({ type: "PARSE_RESULT", requestId: message.requestId, model });
  } catch (error) {
    self.postMessage({
      type: "PARSE_ERROR",
      requestId: message.requestId,
      error: error?.message || String(error)
    });
  }
};
