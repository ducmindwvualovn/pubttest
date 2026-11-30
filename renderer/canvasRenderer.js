/**
 * Bộ vẽ HTML5 Canvas 2D tối ưu độ trễ thấp trên macOS:
 * - Bật hint `desynchronized: true` giảm độ trễ compositing.
 * - Quản lý trạng thái nội suy (lerp) bằng Map theo ID và dọn rác O(N) bằng bộ đếm tick.
 * - Tách riêng từng lớp vẽ (Grid, Đường nối, Bounding Box, Vector hướng, Nhãn).
 */

const STATUS_COLORS = {
  normal: { stroke: '#38bdf8', fill: 'rgba(56, 189, 248, 0.10)', badge: '#0284c7' },
  moving: { stroke: '#34d399', fill: 'rgba(52, 211, 153, 0.10)', badge: '#059669' },
  alert:  { stroke: '#fb7185', fill: 'rgba(251, 113, 133, 0.14)', badge: '#e11d48' }
};

export class StageCanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', {
      alpha: true,
      desynchronized: true
    });

    this.width = 1;
    this.height = 1;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.mirrorActive = false;

    this.layers = {
      grid: true,
      tracers: true,
      boxes: true,
      vectors: true,
      labels: true,
      smoothing: true
    };

    this.originMode = 'bottom'; // 'bottom' | 'center'

    // Lưu trạng thái hiển thị hiện tại theo ID để nội suy mượt mà giữa các gói tin
    this.visualStates = new Map();
    this.snapshotTick = 0;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));

    const pixelW = Math.floor(this.width * this.dpr);
    const pixelH = Math.floor(this.height * this.dpr);

    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }
  }

  setLayer(name, enabled) {
    if (name in this.layers) {
      this.layers[name] = Boolean(enabled);
    }
  }

  setOriginMode(mode) {
    this.originMode = mode;
  }

  setMirrorActive(active) {
    this.mirrorActive = Boolean(active);
  }

  /**
   * Nạp gói dữ liệu mới từ Worker mà không block khung vẽ
   */
  ingestSnapshot(objects) {
    const tick = ++this.snapshotTick;

    for (let i = 0; i < objects.length; i++) {
      const obj = objects[i];
      const existing = this.visualStates.get(obj.id);

      if (existing) {
        existing.tx = obj.x;
        existing.ty = obj.y;
        existing.tw = obj.w;
        existing.th = obj.h;
        existing.heading = obj.heading;
        existing.distance = obj.distance;
        existing.status = obj.status;
        existing.label = obj.label;
        existing.seenTick = tick;
      } else {
        this.visualStates.set(obj.id, {
          id: obj.id,
          label: obj.label,
          cx: obj.x,
          cy: obj.y,
          cw: obj.w,
          ch: obj.h,
          tx: obj.x,
          ty: obj.y,
          tw: obj.w,
          th: obj.h,
          heading: obj.heading,
          distance: obj.distance,
          status: obj.status,
          seenTick: tick
        });
      }
    }

    // Xóa ngay các đối tượng không còn xuất hiện trong gói mới (an toàn khi biến thiên số lượng)
    for (const [id, state] of this.visualStates.entries()) {
      if (state.seenTick !== tick) {
        this.visualStates.delete(id);
      }
    }
  }

  clearAll() {
    this.visualStates.clear();
  }

  renderFrame(dtSeconds) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Nền trong suốt khi chiếu màn hình iPhone qua USB, hoặc nền tối độ tương phản cao
    if (this.mirrorActive) {
      ctx.clearRect(0, 0, w, h);
    } else {
      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);
    }

    // 2. Lớp lưới tọa độ (Grid)
    if (this.layers.grid) {
      this.drawGrid(ctx, w, h);
    }

    const originX = w * 0.5;
    const originY = this.originMode === 'center' ? h * 0.5 : h - 18;

    // Hệ số nội suy phụ thuộc delta-time (độc lập tần số màn hình 60Hz / 120Hz)
    const lerpFactor = this.layers.smoothing
      ? 1 - Math.exp(-22 * Math.min(0.05, Math.max(0.001, dtSeconds)))
      : 1;

    // Cập nhật vị trí hiển thị của tất cả đối tượng
    for (const state of this.visualStates.values()) {
      if (lerpFactor >= 0.999) {
        state.cx = state.tx;
        state.cy = state.ty;
        state.cw = state.tw;
        state.ch = state.th;
      } else {
        state.cx += (state.tx - state.cx) * lerpFactor;
        state.cy += (state.ty - state.cy) * lerpFactor;
        state.cw += (state.tw - state.cw) * lerpFactor;
        state.ch += (state.th - state.ch) * lerpFactor;
      }
    }

    // 3. Lớp đường nối từ điểm gốc (Tracer Lines)
    if (this.layers.tracers) {
      ctx.lineWidth = 1;
      for (const state of this.visualStates.values()) {
        const theme = STATUS_COLORS[state.status] || STATUS_COLORS.normal;
        const px = state.cx * w;
        const py = (state.cy + state.ch * 0.5) * h;

        ctx.strokeStyle = theme.stroke;
        ctx.globalAlpha = state.status === 'alert' ? 0.55 : 0.26;
        ctx.beginPath();
        ctx.moveTo(originX, originY);
        ctx.lineTo(px, py);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Điểm neo gốc
      ctx.fillStyle = '#94a3b8';
      ctx.beginPath();
      ctx.arc(originX, originY, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. Lớp khung Bounding Box
    if (this.layers.boxes) {
      ctx.lineWidth = 1.5;
      for (const state of this.visualStates.values()) {
        const theme = STATUS_COLORS[state.status] || STATUS_COLORS.normal;
        const bw = Math.max(14, state.cw * w);
        const bh = Math.max(20, state.ch * h);
        const bx = state.cx * w - bw * 0.5;
        const by = state.cy * h - bh * 0.5;

        ctx.fillStyle = theme.fill;
        ctx.fillRect(bx, by, bw, bh);

        ctx.strokeStyle = theme.stroke;
        ctx.strokeRect(bx, by, bw, bh);

        // Vẽ góc nhấn nhẹ ở 4 đầu khung để dễ nhận diện kích thước
        const corner = Math.min(7, bw * 0.28, bh * 0.28);
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(bx, by + corner);
        ctx.lineTo(bx, by);
        ctx.lineTo(bx + corner, by);

        ctx.moveTo(bx + bw - corner, by);
        ctx.lineTo(bx + bw, by);
        ctx.lineTo(bx + bw, by + corner);

        ctx.moveTo(bx, by + bh - corner);
        ctx.lineTo(bx, by + bh);
        ctx.lineTo(bx + corner, by + bh);

        ctx.moveTo(bx + bw - corner, by + bh);
        ctx.lineTo(bx + bw, by + bh);
        ctx.lineTo(bx + bw, by + bh - corner);
        ctx.stroke();
        ctx.lineWidth = 1.5;
      }
    }

    // 5. Lớp chỉ báo hướng di chuyển (Heading Vector)
    if (this.layers.vectors) {
      ctx.lineWidth = 1.6;
      for (const state of this.visualStates.values()) {
        if (typeof state.heading !== 'number') continue;
        const theme = STATUS_COLORS[state.status] || STATUS_COLORS.normal;
        const cx = state.cx * w;
        const cy = state.cy * h;
        const len = 20;
        const ex = cx + Math.cos(state.heading) * len;
        const ey = cy + Math.sin(state.heading) * len;

        ctx.strokeStyle = theme.stroke;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(ex, ey);

        // Đầu mũi tên
        const headLen = 5.5;
        ctx.lineTo(
          ex - headLen * Math.cos(state.heading - 0.5),
          ey - headLen * Math.sin(state.heading - 0.5)
        );
        ctx.moveTo(ex, ey);
        ctx.lineTo(
          ex - headLen * Math.cos(state.heading + 0.5),
          ey - headLen * Math.sin(state.heading + 0.5)
        );
        ctx.stroke();
      }
    }

    // 6. Lớp nhãn thông tin (Tên / Khoảng cách / Trạng thái)
    if (this.layers.labels) {
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Mono", Menlo, monospace';
      ctx.textBaseline = 'middle';

      for (const state of this.visualStates.values()) {
        const theme = STATUS_COLORS[state.status] || STATUS_COLORS.normal;
        const bw = Math.max(14, state.cw * w);
        const bh = Math.max(20, state.ch * h);
        const bx = state.cx * w - bw * 0.5;
        const by = state.cy * h - bh * 0.5;

        const distText = state.distance !== null && state.distance !== undefined ? `${state.distance}m` : '--';
        const text = `${state.label} · ${distText} · ${state.status.toUpperCase()}`;
        const padX = 5;
        const tagH = 17;
        const textW = ctx.measureText(text).width + padX * 2;
        const tagX = Math.max(4, Math.min(w - textW - 4, bx + bw * 0.5 - textW * 0.5));
        const tagY = Math.max(4, by - tagH - 4);

        ctx.fillStyle = 'rgba(11, 15, 25, 0.84)';
        ctx.fillRect(tagX, tagY, textW, tagH);

        ctx.fillStyle = theme.badge;
        ctx.fillRect(tagX, tagY, 3, tagH);

        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(text, tagX + padX + 2, tagY + tagH * 0.5 + 0.5);
      }
    }

    ctx.restore();
    return this.visualStates.size;
  }

  drawGrid(ctx, w, h) {
    const step = 64;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let x = step; x < w; x += step) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }
    ctx.stroke();

    // Đường trục trung tâm mờ
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(w * 0.5, 0);
    ctx.lineTo(w * 0.5, h);
    ctx.moveTo(0, h * 0.5);
    ctx.lineTo(w, h * 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
