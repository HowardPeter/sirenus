import { useId } from "react";
import "./beacon.css";
import { LEVEL2_PERIOD_MS, LEVEL3_PERIOD_MS } from "./constants";
import { patternAt, RED, YELLOW } from "./patterns";
import type { DisplayState, Rgb } from "./patterns";

export interface BeaconLightProps {
  state: DisplayState;
  /** Milliseconds since the state began; the one clock for colour, beam and flashes. */
  elapsedMs: number;
}

const SEGMENT_COLORS: readonly Rgb[] = [YELLOW, RED, RED];
const CX = 150;
const CY = 135;

function css(c: Rgb): string {
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
}

/** Segments lit for a state: the level, and none for level 0, no-data and offline. */
export function litSegments(state: DisplayState): number {
  switch (state) {
    case "level-1":
      return 1;
    case "level-2":
      return 2;
    case "level-3":
      return 3;
    default:
      return 0;
  }
}

/** Beam angle in degrees: one turn per flash period at levels 2 and 3, still otherwise. */
export function beamAngle(state: DisplayState, elapsedMs: number): number {
  const period =
    state === "level-2" ? LEVEL2_PERIOD_MS : state === "level-3" ? LEVEL3_PERIOD_MS : 0;
  if (period === 0) return 0;
  const t = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  return ((t % period) / period) * 360;
}

/**
 * The beacon on screen: glass dome, beam and a three-segment level bar.
 * Pure drawing of (state, elapsedMs). No socket, request, storage or sound.
 */
export function BeaconLight({ state, elapsedMs }: BeaconLightProps) {
  const uid = useId();
  const glassId = `${uid}-glass`;
  const beamId = `${uid}-beam`;
  const { color, intensity } = patternAt(state, elapsedMs);
  const rgb = css(color);
  const angle = beamAngle(state, elapsedMs);
  const lit = litSegments(state);

  return (
    <div
      data-testid="beacon-light"
      data-state={state}
      className="beacon"
    >
      <svg
        viewBox="0 0 300 260"
        role="img"
        aria-label={`Beacon light, ${state}`}
        className="beacon__svg"
      >
        <defs>
          <linearGradient id={beamId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor={rgb} stopOpacity="0.9" />
            <stop offset="1" stopColor={rgb} stopOpacity="0" />
          </linearGradient>
          <linearGradient id={glassId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" className="beacon__stop-a" />
            <stop offset="0.5" className="beacon__stop-b" />
            <stop offset="1" className="beacon__stop-c" />
          </linearGradient>
        </defs>

        <g
          data-testid="beam"
          data-angle={angle}
          transform={`rotate(${angle} ${CX} ${CY})`}
          opacity={0.6 * intensity}
        >
          <polygon points={`${CX},${CY} ${CX + 170},${CY - 45} ${CX + 170},${CY + 45}`} fill={`url(#${beamId})`} />
        </g>

        <path
          d={`M95 215 V120 Q95 55 ${CX} 55 Q205 55 205 120 V215 Z`}
          className="beacon__dome"
          fill={`url(#${glassId})`}
        />
        <path
          data-testid="dome-glow"
          d={`M95 215 V120 Q95 55 ${CX} 55 Q205 55 205 120 V215 Z`}
          fill={rgb}
          opacity={0.12 + 0.6 * intensity}
        />
        {[110, 125, 140, 155, 170, 185].map((x) => (
          <line key={x} x1={x} y1={70} x2={x} y2={215} className="beacon__rib" />
        ))}
        <rect x="90" y="212" width="120" height="6" className="beacon__collar" />
        <rect x="60" y="218" width="180" height="30" rx="4" className="beacon__base" />
        <text x={CX} y="237" className="beacon__brand">
          SIRENUS
        </text>
      </svg>

      <div data-testid="level-bar" className="beacon__bar">
        {SEGMENT_COLORS.map((c, i) => {
          const on = i < lit;
          return (
            <div key={i} className="beacon__seg-wrap" data-lit={on ? "true" : "false"}>
              <div
                data-testid={`level-segment-${i + 1}`}
                data-lit={on ? "true" : "false"}
                className="beacon__seg"
                style={on ? { background: css(c), boxShadow: `0 0 0.5rem ${css(c)}` } : undefined}
              />
              <span className="beacon__seg-num">{i + 1}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
