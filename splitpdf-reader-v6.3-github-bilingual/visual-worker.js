"use strict";

const VISUAL_PARSER_VERSION = "6.3.0";

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function overlaps(a, b, padding = 0) {
  return a.left <= b.right + padding && a.right + padding >= b.left
    && a.top <= b.bottom + padding && a.bottom + padding >= b.top;
}

function unionBoxes(a, b) {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom)
  };
}

function makeMask(width, height, pixels, textBoxes, pageWidth, pageHeight) {
  const mask = new Uint8Array(width * height);
  const textMask = new Uint8Array(width * height);
  const scaleX = width / Math.max(1, pageWidth);
  const scaleY = height / Math.max(1, pageHeight);

  for (const box of textBoxes || []) {
    const padX = Math.max(1, Math.round((box.bottom - box.top) * scaleX * 0.16));
    const padY = Math.max(1, Math.round((box.bottom - box.top) * scaleY * 0.10));
    const left = clamp(Math.floor(box.left * scaleX) - padX, 0, width - 1);
    const right = clamp(Math.ceil(box.right * scaleX) + padX, 0, width - 1);
    const top = clamp(Math.floor(box.top * scaleY) - padY, 0, height - 1);
    const bottom = clamp(Math.ceil(box.bottom * scaleY) + padY, 0, height - 1);
    for (let y = top; y <= bottom; y += 1) {
      const row = y * width;
      for (let x = left; x <= right; x += 1) textMask[row + x] = 1;
    }
  }

  for (let index = 0, pixel = 0; index < mask.length; index += 1, pixel += 4) {
    if (textMask[index]) continue;
    const red = pixels[pixel];
    const green = pixels[pixel + 1];
    const blue = pixels[pixel + 2];
    const alpha = pixels[pixel + 3];
    if (alpha < 20) continue;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
    const chroma = max - min;
    if (luminance < 237 || (chroma > 24 && luminance < 250)) mask[index] = 1;
  }
  return mask;
}

function dilate(mask, width, height, radiusX = 2, radiusY = 1, iterations = 2) {
  let current = mask;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = new Uint8Array(current.length);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (!current[y * width + x]) continue;
        const minY = Math.max(0, y - radiusY);
        const maxY = Math.min(height - 1, y + radiusY);
        const minX = Math.max(0, x - radiusX);
        const maxX = Math.min(width - 1, x + radiusX);
        for (let yy = minY; yy <= maxY; yy += 1) {
          const row = yy * width;
          for (let xx = minX; xx <= maxX; xx += 1) next[row + xx] = 1;
        }
      }
    }
    current = next;
  }
  return current;
}

function connectedComponents(mask, width, height) {
  const visited = new Uint8Array(mask.length);
  const components = [];
  const queueX = new Int32Array(mask.length);
  const queueY = new Int32Array(mask.length);
  const directions = [
    [-1, -1], [0, -1], [1, -1],
    [-1, 0],           [1, 0],
    [-1, 1],  [0, 1],  [1, 1]
  ];

  for (let startY = 0; startY < height; startY += 1) {
    for (let startX = 0; startX < width; startX += 1) {
      const startIndex = startY * width + startX;
      if (!mask[startIndex] || visited[startIndex]) continue;
      let head = 0;
      let tail = 0;
      queueX[tail] = startX;
      queueY[tail] = startY;
      tail += 1;
      visited[startIndex] = 1;
      let left = startX;
      let right = startX;
      let top = startY;
      let bottom = startY;
      let pixels = 0;

      while (head < tail) {
        const x = queueX[head];
        const y = queueY[head];
        head += 1;
        pixels += 1;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;

        for (const [dx, dy] of directions) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
          const index = yy * width + xx;
          if (!mask[index] || visited[index]) continue;
          visited[index] = 1;
          queueX[tail] = xx;
          queueY[tail] = yy;
          tail += 1;
        }
      }

      components.push({ left, right: right + 1, top, bottom: bottom + 1, pixels });
    }
  }
  return components;
}

function mergeComponents(components, width, height) {
  let boxes = components.map((component) => ({ ...component }));
  const gap = Math.max(5, Math.round(Math.min(width, height) * 0.018));
  let changed = true;
  while (changed) {
    changed = false;
    const next = [];
    const used = new Uint8Array(boxes.length);
    for (let index = 0; index < boxes.length; index += 1) {
      if (used[index]) continue;
      let merged = boxes[index];
      used[index] = 1;
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (let other = 0; other < boxes.length; other += 1) {
          if (used[other]) continue;
          const candidate = boxes[other];
          const horizontalGap = Math.max(0, Math.max(merged.left, candidate.left) - Math.min(merged.right, candidate.right));
          const verticalGap = Math.max(0, Math.max(merged.top, candidate.top) - Math.min(merged.bottom, candidate.bottom));
          const xOverlap = Math.max(0, Math.min(merged.right, candidate.right) - Math.max(merged.left, candidate.left));
          const yOverlap = Math.max(0, Math.min(merged.bottom, candidate.bottom) - Math.max(merged.top, candidate.top));
          const near = overlaps(merged, candidate, gap)
            || (horizontalGap <= gap * 2 && yOverlap > Math.min(merged.bottom - merged.top, candidate.bottom - candidate.top) * 0.22)
            || (verticalGap <= gap * 1.5 && xOverlap > Math.min(merged.right - merged.left, candidate.right - candidate.left) * 0.22);
          if (!near) continue;
          merged = { ...unionBoxes(merged, candidate), pixels: (merged.pixels || 0) + (candidate.pixels || 0) };
          used[other] = 1;
          expanded = true;
          changed = true;
        }
      }
      next.push(merged);
    }
    boxes = next;
  }
  return boxes;
}

function parseVisual(payload) {
  const width = Math.max(1, Number(payload.bitmapWidth) || 1);
  const height = Math.max(1, Number(payload.bitmapHeight) || 1);
  const pageWidth = Math.max(1, Number(payload.pageWidth) || 1);
  const pageHeight = Math.max(1, Number(payload.pageHeight) || 1);
  const pixels = new Uint8ClampedArray(payload.pixelBuffer || new ArrayBuffer(0));
  if (pixels.length < width * height * 4) throw new Error("图像像素数据不完整");

  const rawMask = makeMask(width, height, pixels, payload.textBoxes || [], pageWidth, pageHeight);
  const mask = dilate(rawMask, width, height, 2, 1, 2);
  const minPageArea = width * height;
  let components = connectedComponents(mask, width, height).filter((box) => {
    const boxWidth = box.right - box.left;
    const boxHeight = box.bottom - box.top;
    const area = boxWidth * boxHeight;
    const density = box.pixels / Math.max(1, area);
    if (boxWidth < width * 0.055 && boxHeight < height * 0.04) return false;
    if (area < minPageArea * 0.0017) return false;
    if (boxHeight < Math.max(3, height * 0.008) && boxWidth > width * 0.35) return false;
    if (density < 0.015 && area < minPageArea * 0.012) return false;
    return true;
  });

  components = mergeComponents(components, width, height).filter((box) => {
    const boxWidth = box.right - box.left;
    const boxHeight = box.bottom - box.top;
    const area = boxWidth * boxHeight;
    return area >= minPageArea * 0.0035
      && boxWidth >= width * 0.10
      && boxHeight >= height * 0.035;
  });

  const scaleX = pageWidth / width;
  const scaleY = pageHeight / height;
  const regions = components.map((box, index) => {
    const paddingX = Math.max(2, (box.right - box.left) * 0.018);
    const paddingY = Math.max(2, (box.bottom - box.top) * 0.025);
    const left = clamp((box.left - paddingX) * scaleX, 0, pageWidth);
    const right = clamp((box.right + paddingX) * scaleX, 0, pageWidth);
    const top = clamp((box.top - paddingY) * scaleY, 0, pageHeight);
    const bottom = clamp((box.bottom + paddingY) * scaleY, 0, pageHeight);
    const areaRatio = ((right - left) * (bottom - top)) / (pageWidth * pageHeight);
    return {
      id: `visual-${index}`,
      left,
      right,
      top,
      bottom,
      areaRatio,
      confidence: clamp(0.55 + Math.min(0.34, areaRatio * 2.2), 0.55, 0.93)
    };
  }).filter((region) => region.areaRatio < 0.82);

  return {
    parserVersion: VISUAL_PARSER_VERSION,
    pageNumber: Number(payload.pageNumber) || 1,
    pageWidth,
    pageHeight,
    regions
  };
}

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type !== "PARSE_VISUAL") return;
  try {
    const model = parseVisual(message.payload || {});
    self.postMessage({ type: "VISUAL_RESULT", requestId: message.requestId, model });
  } catch (error) {
    self.postMessage({
      type: "VISUAL_ERROR",
      requestId: message.requestId,
      error: error?.message || String(error)
    });
  }
};
