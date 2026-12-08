import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile } from "remotion";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

type BackdropProps = {
  readonly mode: "paper" | "night" | "sepia" | "terracotta" | "jade";
  readonly glowX?: string;
  readonly glowY?: string;
  readonly gridOpacity?: number;
  readonly frame?: number;
  readonly children?: React.ReactNode;
};

export const Backdrop: React.FC<BackdropProps> = ({
  mode,
  glowX = "50%",
  glowY = "38%",
  gridOpacity = 0.055,
  frame = 0,
  children,
}) => {
  const bgMap: Record<BackdropProps["mode"], string> = {
    paper: COLORS.paperBg,
    sepia: COLORS.sepiaBg,
    night: COLORS.nightBg,
    terracotta: "#8f3d1f",
    jade: "#234a39",
  };

  const isDark = mode === "night" || mode === "terracotta" || mode === "jade";
  const glowColor =
    mode === "night"
      ? "rgba(217, 164, 65, 0.18)"
      : mode === "terracotta"
        ? "rgba(241, 194, 94, 0.24)"
        : mode === "jade"
          ? "rgba(217, 164, 65, 0.2)"
          : "rgba(217, 164, 65, 0.22)";

  const gridLine = isDark
    ? `rgba(247, 241, 228, ${gridOpacity})`
    : `rgba(120, 88, 52, ${gridOpacity})`;

  const drift = Math.sin(frame * 0.03) * 18;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bgMap[mode],
        overflow: "hidden",
        fontFamily: FONTS.sans,
        color: isDark ? COLORS.nightInk : COLORS.ink,
      }}
    >
      {/* Ambient warm editorial spotlight */}
      <div
        style={{
          position: "absolute",
          inset: -120,
          background: `radial-gradient(960px 680px at ${glowX} ${glowY}, ${glowColor}, transparent 72%)`,
          transform: `translate3d(${drift}px, ${drift * 0.5}px, 0)`,
          pointerEvents: "none",
        }}
      />

      {/* Secondary warm counter-glow */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: isDark
            ? "radial-gradient(800px 500px at 85% 90%, rgba(169, 79, 43, 0.14), transparent 70%)"
            : "radial-gradient(760px 480px at 12% 88%, rgba(169, 79, 43, 0.08), transparent 70%)",
          pointerEvents: "none",
        }}
      />

      {/* Fine architectural editorial grid */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage: `linear-gradient(${gridLine} 1px, transparent 1px), linear-gradient(90deg, ${gridLine} 1px, transparent 1px)`,
          backgroundSize: "72px 72px",
          maskImage:
            "radial-gradient(ellipse 85% 85% at 50% 50%, black 45%, transparent 100%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 85% 85% at 50% 50%, black 45%, transparent 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Subtle corner vignette */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: isDark
            ? "radial-gradient(ellipse 100% 100% at 50% 50%, transparent 58%, rgba(0,0,0,0.48) 100%)"
            : "radial-gradient(ellipse 100% 100% at 50% 50%, transparent 64%, rgba(71,51,28,0.09) 100%)",
          pointerEvents: "none",
        }}
      />

      {children}
    </AbsoluteFill>
  );
};

type RevealLineProps = {
  readonly frame: number;
  readonly delay?: number;
  readonly duration?: number;
  readonly style?: React.CSSProperties;
  readonly children: React.ReactNode;
};

/**
 * Masked upward slide-reveal for razor-sharp kinetic typography.
 */
export const RevealLine: React.FC<RevealLineProps> = ({
  frame,
  delay = 0,
  duration = 16,
  style,
  children,
}) => {
  const p = enter(frame, delay, duration, EASE.outExpo);
  const y = interpolate(p, [0, 1], [108, 0], clamp);
  const opacity = interpolate(p, [0, 0.45, 1], [0, 1, 1], clamp);

  return (
    <div style={{ overflow: "hidden", paddingBottom: 4 }}>
      <div
        style={{
          transform: `translate3d(0, ${y}%, 0)`,
          opacity,
          ...style,
        }}
      >
        {children}
      </div>
    </div>
  );
};

type SectionTagProps = {
  readonly index: string;
  readonly label: string;
  readonly frame: number;
  readonly delay?: number;
  readonly dark?: boolean;
};

export const SectionTag: React.FC<SectionTagProps> = ({
  index,
  label,
  frame,
  delay = 0,
  dark = false,
}) => {
  const p = enter(frame, delay, 14, EASE.outExpo);
  const lineW = interpolate(p, [0, 1], [0, 44], clamp);
  const tx = interpolate(p, [0, 1], [-18, 0], clamp);

  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 14,
        opacity: p,
        transform: `translate3d(${tx}px, 0, 0)`,
      }}
    >
      <span
        style={{
          fontFamily: FONTS.mono,
          fontSize: 18,
          fontWeight: 700,
          letterSpacing: "0.14em",
          color: dark ? COLORS.goldBright : COLORS.terracotta,
          padding: "5px 12px",
          borderRadius: 999,
          backgroundColor: dark
            ? "rgba(217, 164, 65, 0.14)"
            : COLORS.terracottaSoft,
          border: `1px solid ${dark ? "rgba(241, 194, 94, 0.32)" : "rgba(169, 79, 43, 0.22)"}`,
        }}
      >
        {index}
      </span>
      <div
        style={{
          width: lineW,
          height: 2,
          borderRadius: 2,
          background: `linear-gradient(90deg, ${COLORS.gold}, transparent)`,
        }}
      />
      <span
        style={{
          fontFamily: FONTS.sans,
          fontSize: 22,
          fontWeight: 600,
          letterSpacing: "0.08em",
          color: dark ? COLORS.nightSoft : COLORS.inkSoft,
        }}
      >
        {label}
      </span>
    </div>
  );
};

type PillProps = {
  readonly text: string;
  readonly accent?: "gold" | "terracotta" | "jade" | "neutral" | "dark";
  readonly frame: number;
  readonly delay?: number;
  readonly size?: "sm" | "md" | "lg";
  readonly mono?: boolean;
};

export const Pill: React.FC<PillProps> = ({
  text,
  accent = "neutral",
  frame,
  delay = 0,
  size = "md",
  mono = false,
}) => {
  const p = enter(frame, delay, 14, EASE.overshoot);
  const scale = interpolate(p, [0, 1], [0.76, 1], clamp);
  const opacity = interpolate(frame, [delay, delay + 8], [0, 1], clamp);

  const palettes = {
    gold: {
      bg: "rgba(217, 164, 65, 0.16)",
      border: "rgba(217, 164, 65, 0.48)",
      color: "#f4cb70",
    },
    terracotta: {
      bg: COLORS.terracottaSoft,
      border: "rgba(169, 79, 43, 0.30)",
      color: COLORS.terracotta,
    },
    jade: {
      bg: COLORS.jadeSoft,
      border: "rgba(63, 122, 95, 0.30)",
      color: COLORS.jade,
    },
    neutral: {
      bg: "rgba(255, 253, 248, 0.88)",
      border: COLORS.lineStrong,
      color: COLORS.ink,
    },
    dark: {
      bg: "rgba(255, 252, 245, 0.08)",
      border: "rgba(247, 241, 228, 0.20)",
      color: COLORS.nightInk,
    },
  };

  const sizes = {
    sm: { fontSize: 18, pad: "7px 16px" },
    md: { fontSize: 22, pad: "10px 22px" },
    lg: { fontSize: 26, pad: "13px 28px" },
  };

  const pal = palettes[accent];
  const sz = sizes[size];

  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: sz.pad,
        borderRadius: 999,
        backgroundColor: pal.bg,
        border: `1.5px solid ${pal.border}`,
        color: pal.color,
        fontFamily: mono ? FONTS.mono : FONTS.sans,
        fontSize: sz.fontSize,
        fontWeight: 600,
        letterSpacing: mono ? "0.06em" : "0.02em",
        boxShadow: "0 4px 16px rgba(28, 22, 14, 0.08)",
        transform: `scale(${scale})`,
        opacity,
        whiteSpace: "nowrap",
      }}
    >
      {text}
    </div>
  );
};

type AppWindowProps = {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly dark?: boolean;
  readonly title?: string;
  readonly imgStyle?: React.CSSProperties;
  readonly style?: React.CSSProperties;
  readonly sheenProgress?: number; // 0..1 diagonal light sheen sweep
  readonly children?: React.ReactNode;
};

/**
 * Crisp desktop app mockup shell showcasing real 2880x1800 Glide screenshots.
 */
export const AppWindow: React.FC<AppWindowProps> = ({
  src,
  width,
  height,
  dark = false,
  imgStyle,
  style,
  sheenProgress = -1,
  children,
}) => {
  return (
    <div
      style={{
        position: "relative",
        width,
        height,
        borderRadius: 20,
        overflow: "hidden",
        backgroundColor: dark ? "#181714" : "#fbf7ef",
        border: dark
          ? "1.5px solid rgba(247, 241, 228, 0.16)"
          : "1.5px solid rgba(169, 134, 88, 0.32)",
        boxShadow: dark
          ? "0 36px 96px rgba(0, 0, 0, 0.65), 0 8px 24px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255,255,255,0.08)"
          : "0 32px 84px rgba(68, 48, 24, 0.22), 0 8px 22px rgba(68, 48, 24, 0.12), inset 0 1px 0 rgba(255,255,255,0.8)",
        ...style,
      }}
    >
      <Img
        src={staticFile(src)}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          display: "block",
          ...imgStyle,
        }}
      />

      {children}

      {/* Optional glossy editorial light sheen */}
      {sheenProgress >= 0 && sheenProgress <= 1 && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            background:
              "linear-gradient(112deg, transparent 35%, rgba(255, 250, 236, 0.34) 50%, transparent 65%)",
            transform: `translateX(${interpolate(sheenProgress, [0, 1], [-120, 120], clamp)}%)`,
          }}
        />
      )}
    </div>
  );
};

export const GoldenStar: React.FC<{
  readonly size: number;
  readonly color?: string;
  readonly style?: React.CSSProperties;
}> = ({ size, color = COLORS.goldBright, style }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 100 100"
    style={{ display: "block", ...style }}
  >
    <path
      d="M50 0 C52 38 62 48 100 50 C62 52 52 62 50 100 C48 62 38 52 0 50 C38 48 48 38 50 0 Z"
      fill={color}
    />
  </svg>
);

/**
 * Hairline progress indicator along bottom edge with subtle chapter ticks.
 */
export const BeatProgressBar: React.FC<{
  readonly frame: number;
  readonly totalFrames: number;
}> = ({ frame, totalFrames }) => {
  const pct = interpolate(frame, [0, totalFrames], [0, 100], clamp);
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: 4,
        backgroundColor: "rgba(217, 164, 65, 0.14)",
        pointerEvents: "none",
        zIndex: 100,
      }}
    >
      <div
        style={{
          width: `${pct}%`,
          height: "100%",
          background: `linear-gradient(90deg, ${COLORS.terracotta}, ${COLORS.goldBright})`,
          boxShadow: "0 0 12px rgba(241, 194, 94, 0.7)",
        }}
      />
    </div>
  );
};
