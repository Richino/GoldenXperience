import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";

/** A filled time/price rectangle drawn behind the candles. */
export interface ChartBox {
  key: string;
  startTime: string;
  endTime: string;
  top: number;
  bottom: number;
  /** Solid colour; the fill and border alphas are applied here. */
  color: string;
  label?: string;
  /** Lighter fill and a dashed edge, for boxes that only partly qualify. */
  faded?: boolean;
  projectionBars?: number;
  interactive?: boolean;
  /** Fill only, no outline. */
  borderless?: boolean;
  /** Draw only the fill arrow: no fill, outline or label. */
  arrowOnly?: boolean;
  /**
   * An MT5-style deal arrow at the fill: up (blue) for a buy, down (red) for a
   * sell, its tip on `price` at the first bar, sized from the bar spacing so it
   * scales with zoom.
   */
  fillArrow?: { price: number; direction: "long" | "short" };
}

type RenderTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface PixelArrow { x: number; y: number; size: number; color: string; up: boolean }
interface PixelBox { key: string; interactive?: boolean; x1: number; x2: number; y1: number; y2: number; color: string; label?: string; faded?: boolean; borderless?: boolean; arrowOnly?: boolean; arrow?: PixelArrow }

// MT5 deal colours: blue buys, red sells.
const ARROW_LONG = "#1e6fff";
const ARROW_SHORT = "#e5322d";

function withAlpha(hex: string, alpha: number) {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

class BoxRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly boxes: PixelBox[]) {}

  draw() {}

  drawArrows(target: RenderTarget) {
    target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: h, verticalPixelRatio: v }) => {
      for (const box of this.boxes) {
        const arrow = box.arrow;
        if (!arrow) continue;
        // A buy points up from below the fill price, a sell points down from
        // above it; the tip touches the price on the fill candle. A thin white
        // outline keeps it readable over candles, like MT5's deal arrows.
        const x = arrow.x * h;
        const tipY = arrow.y * v;
        const dir = arrow.up ? 1 : -1; // +1 draws the body below the tip.
        const headHalf = arrow.size * 0.5 * h;
        const headLength = arrow.size * 0.6 * v;
        const stemHalf = arrow.size * 0.17 * h;
        const totalLength = arrow.size * 1.1 * v;
        context.beginPath();
        context.moveTo(x, tipY);
        context.lineTo(x + headHalf, tipY + dir * headLength);
        context.lineTo(x + stemHalf, tipY + dir * headLength);
        context.lineTo(x + stemHalf, tipY + dir * totalLength);
        context.lineTo(x - stemHalf, tipY + dir * totalLength);
        context.lineTo(x - stemHalf, tipY + dir * headLength);
        context.lineTo(x - headHalf, tipY + dir * headLength);
        context.closePath();
        context.fillStyle = arrow.color;
        context.fill();
        context.lineJoin = "round";
        context.lineWidth = Math.max(1, Math.round(1.5 * h));
        context.strokeStyle = "rgba(255, 255, 255, 0.95)";
        context.stroke();
        context.fill();
      }
    });
  }

  drawBackground(target: RenderTarget) {
    target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: h, verticalPixelRatio: v }) => {
      for (const box of this.boxes) {
        if (box.arrowOnly) continue;
        const x = Math.round(box.x1 * h);
        const y = Math.round(Math.min(box.y1, box.y2) * v);
        const width = Math.max(1, Math.round((box.x2 - box.x1) * h));
        const height = Math.max(1, Math.round(Math.abs(box.y2 - box.y1) * v));
        context.fillStyle = withAlpha(box.color, box.faded ? 0.05 : 0.14);
        context.fillRect(x, y, width, height);
        if (!box.borderless) {
          context.strokeStyle = withAlpha(box.color, box.faded ? 0.45 : 0.7);
          context.lineWidth = Math.max(1, Math.round(h));
          context.setLineDash(box.faded ? [4 * h, 3 * h] : []);
          context.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
          context.setLineDash([]);
        }
        // Labels draw even on narrow boxes (a one- or two-candle sweep).
        if (box.label) {
          context.fillStyle = withAlpha(box.color, 0.95);
          context.font = `600 ${Math.round(10 * v)}px sans-serif`;
          context.textBaseline = "top";
          context.fillText(box.label, x + 3 * h, y + 2 * v);
        }
      }
    });
  }
}

/**
 * Draws ChartBox rectangles on a series. Box times are snapped to the series'
 * own bars, so M15-timed boxes still line up on 1H/4H charts.
 */
export class ChartBoxPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private boxes: ChartBox[] = [];
  private pixels: PixelBox[] = [];

  setBoxes(boxes: ChartBox[]) {
    this.boxes = boxes;
    this.requestUpdate?.();
  }

  attached(param: SeriesAttachedParameter<Time, SeriesType>) {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  updateAllViews() {
    const chart = this.chart;
    const series = this.series;
    this.pixels = [];
    if (!chart || !series || !this.boxes.length) return;
    const times = series.data().map((bar) => Number(bar.time)).filter(Number.isFinite);
    if (times.length < 2) return;
    const barSeconds = times[times.length - 1]! - times[times.length - 2]!;
    const timeScale = chart.timeScale();
    const halfBar = timeScale.options().barSpacing / 2;
    // First bar whose span reaches `seconds`, i.e. the bar containing it.
    const barAt = (seconds: number) => {
      let lo = 0;
      let hi = times.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (times[mid]! <= seconds) lo = mid; else hi = mid - 1;
      }
      return times[lo]!;
    };
    for (const box of this.boxes) {
      const start = Math.floor(Date.parse(box.startTime) / 1000);
      const end = Math.floor(Date.parse(box.endTime) / 1000);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= times[0]! || start > times[times.length - 1]! + barSeconds) continue;
      const x1 = timeScale.timeToCoordinate(barAt(Math.max(start, times[0]!)) as Time);
      const startLogical = x1 === null ? null : timeScale.coordinateToLogical(x1);
      // The end time is exclusive: the last bar is the one before it.
      const x2 = box.projectionBars === undefined
        ? timeScale.timeToCoordinate(barAt(Math.max(start, end - 1)) as Time)
        : startLogical === null ? null : timeScale.logicalToCoordinate((startLogical + box.projectionBars - 1) as import("lightweight-charts").Logical);
      const y1 = series.priceToCoordinate(box.top);
      const y2 = series.priceToCoordinate(box.bottom);
      if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
      const arrowY = box.fillArrow ? series.priceToCoordinate(box.fillArrow.price) : null;
      const arrow = box.fillArrow && arrowY !== null
        ? {
          x: x1,
          y: arrowY,
          up: box.fillArrow.direction === "long",
          // Grows and shrinks with the candles, within readable bounds.
          size: Math.min(20, Math.max(10, timeScale.options().barSpacing * 1.4)),
          color: box.fillArrow.direction === "long" ? ARROW_LONG : ARROW_SHORT,
        }
        : undefined;
      this.pixels.push({ key: box.key, interactive: box.interactive, x1: x1 - halfBar, x2: x2 + halfBar, y1, y2, color: box.color, label: box.label, faded: box.faded, borderless: box.borderless, arrowOnly: box.arrowOnly, arrow });
    }
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const pixels = this.pixels;
    const renderer = new BoxRenderer(pixels);
    // Zones sit behind the candles; fill arrows sit on top of them and the
    // entry line, like MT5 deal arrows.
    return [
      { zOrder: () => "bottom", renderer: () => renderer },
      { zOrder: () => "top", renderer: () => ({ draw: (target: RenderTarget) => renderer.drawArrows(target) }) },
    ];
  }

  hitTest(x: number, y: number): import("lightweight-charts").PrimitiveHoveredItem | null {
    const box = [...this.pixels].reverse().find(b => b.interactive && x >= b.x1 && x <= b.x2 && y >= Math.min(b.y1, b.y2) && y <= Math.max(b.y1, b.y2));
    return box ? { externalId: box.key, zOrder: "bottom", cursorStyle: "pointer" } : null;
  }
}
