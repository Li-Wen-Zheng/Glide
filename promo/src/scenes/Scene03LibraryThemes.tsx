import React from "react";
import { Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import {
  AppWindow,
  Backdrop,
  Pill,
  RevealLine,
  SectionTag,
} from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

const FORMATS = ["EPUB", "PDF", "MOBI", "AZW3", "FB2", "CBZ", "TXT"] as const;

export const Scene03LibraryThemes: React.FC = () => {
  const frame = useCurrentFrame();

  // Diagonal theme wipes: Light (0..40) -> Sepia (40..72) -> Night (72..120)
  const sepiaP = enter(frame, 40, 16, EASE.outExpo);
  const darkP = enter(frame, 72, 16, EASE.outExpo);

  const activeTheme = darkP > 0.5 ? 2 : sepiaP > 0.5 ? 1 : 0;
  const isDark = activeTheme === 2;

  const winEnter = enter(frame, 0, 18, EASE.outExpo);
  const winY = interpolate(winEnter, [0, 1], [64, 0], clamp);
  const winScale = interpolate(frame, [0, 120], [0.97, 1.02], clamp);

  const sepiaClip = `polygon(0 0, ${interpolate(sepiaP, [0, 1], [-15, 118], clamp)}% 0, ${interpolate(sepiaP, [0, 1], [-30, 102], clamp)}% 100%, 0 100%)`;
  const darkClip = `polygon(0 0, ${interpolate(darkP, [0, 1], [-15, 118], clamp)}% 0, ${interpolate(darkP, [0, 1], [-30, 102], clamp)}% 100%, 0 100%)`;

  const themeLabels = [
    { name: "白纸", dot: "#fbf7ef", border: "#d8cbb5" },
    { name: "米黄", dot: "#efe3c8", border: "#c9b38c" },
    { name: "夜间", dot: "#1e1d1a", border: "#d9a441" },
  ];

  return (
    <Backdrop
      mode={isDark ? "night" : activeTheme === 1 ? "sepia" : "paper"}
      glowX="62%"
      glowY="55%"
      frame={frame}
    >
      {/* Top header row */}
      <div
        style={{
          position: "absolute",
          top: 56,
          left: 104,
          right: 104,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-end",
          zIndex: 10,
        }}
      >
        <div>
          <SectionTag
            index="01"
            label="书库与三档全域主题"
            frame={frame}
            dark={isDark}
          />
          <RevealLine frame={frame} delay={4} duration={16}>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 68,
                fontWeight: 800,
                marginTop: 12,
                color: isDark ? COLORS.nightInk : COLORS.ink,
                letterSpacing: "-0.015em",
                lineHeight: 1.12,
              }}
            >
              7 种格式直拖导入 · 内置{" "}
              <span style={{ color: isDark ? COLORS.goldBright : COLORS.terracotta }}>
                18 本
              </span>{" "}
              经典原著
            </div>
          </RevealLine>
        </div>

        {/* Live theme switcher pill */}
        <div
          style={{
            display: "flex",
            gap: 10,
            padding: 8,
            borderRadius: 999,
            backgroundColor: isDark
              ? "rgba(255, 252, 245, 0.08)"
              : "rgba(255, 253, 248, 0.88)",
            border: `1.5px solid ${isDark ? "rgba(247,241,228,0.16)" : COLORS.lineStrong}`,
            boxShadow: "0 10px 30px rgba(0,0,0,0.08)",
          }}
        >
          {themeLabels.map((t, i) => {
            const active = i === activeTheme;
            return (
              <div
                key={t.name}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "10px 22px",
                  borderRadius: 999,
                  backgroundColor: active
                    ? isDark
                      ? COLORS.gold
                      : COLORS.ink
                    : "transparent",
                  color: active
                    ? isDark
                      ? "#171614"
                      : COLORS.paperRaised
                    : isDark
                      ? COLORS.nightSoft
                      : COLORS.inkSoft,
                  fontSize: 22,
                  fontWeight: 700,
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: "50%",
                    backgroundColor: t.dot,
                    border: `2px solid ${t.border}`,
                  }}
                />
                {t.name}
              </div>
            );
          })}
        </div>
      </div>

      {/* Main Showcase Window with crisp diagonal 3-theme curtain wipes */}
      <div
        style={{
          position: "absolute",
          top: 228,
          left: 104,
          right: 104,
          display: "flex",
          justifyContent: "center",
          transform: `translate3d(0, ${winY}px, 0) scale(${winScale})`,
        }}
      >
        <AppWindow
          src="shots/01-library-light.webp"
          width={1260}
          height={750}
          dark={isDark}
        >
          {/* Sepia wipe layer */}
          {sepiaP > 0 && (
            <div style={{ position: "absolute", inset: 0, clipPath: sepiaClip }}>
              <Img
                src={staticFile("shots/05-library-sepia.webp")}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            </div>
          )}

          {/* Dark wipe layer */}
          {darkP > 0 && (
            <div style={{ position: "absolute", inset: 0, clipPath: darkClip }}>
              <Img
                src={staticFile("shots/05-library-dark.webp")}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            </div>
          )}
        </AppWindow>
      </div>

      {/* Bottom Format Pills Strip */}
      <div
        style={{
          position: "absolute",
          bottom: 42,
          left: 104,
          right: 104,
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          gap: 14,
          zIndex: 12,
        }}
      >
        {FORMATS.map((fmt, idx) => (
          <Pill
            key={fmt}
            text={fmt}
            mono
            accent={isDark ? "dark" : idx === 0 ? "terracotta" : "neutral"}
            frame={frame}
            delay={6 + idx * 3}
            size="md"
          />
        ))}
        <Pill
          text="哈希自动去重 · 纸页 / 墨染 / 穿页开合动效"
          accent={isDark ? "gold" : "jade"}
          frame={frame}
          delay={28}
          size="md"
        />
      </div>
    </Backdrop>
  );
};
