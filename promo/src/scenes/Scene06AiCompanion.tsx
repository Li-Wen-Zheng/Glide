import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import {
  AppWindow,
  Backdrop,
  Pill,
  RevealLine,
  SectionTag,
} from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

const STREAM_LINES = [
  "▸ 原文：A lady's imagination is very rapid; it jumps from admiration to love, from love to matrimony, in a moment.",
  "▸ 译文：女士的想象力总是跑得飞快，一瞬间就从仰慕跳到爱情，又从爱情跳到婚姻。",
  "▸ 结构：主谓主干 + 分号并列补充，三重 from ... to ... 渐进递进。",
] as const;

export const Scene06AiCompanion: React.FC = () => {
  const frame = useCurrentFrame();
  const isActB = frame >= 120;
  const fB = Math.max(0, frame - 120);

  // ---------------- ACT A (f0..119): Zero-Key Translate + AI Deep Reading
  const actAOut = interpolate(frame, [112, 120], [1, 0], clamp);
  const scanP = enter(frame, 18, 62, EASE.outQuint);
  const scanRevealPct = interpolate(scanP, [0, 1], [100, 0], clamp);
  const aiPanelEnter = enter(frame, 4, 18, EASE.outExpo);

  // ---------------- ACT B (f120..239): Magnetic Snap Companion Window
  const actBIn = interpolate(fB, [0, 8], [0, 1], clamp);
  const mainEnter = enter(fB, 4, 18, EASE.outExpo);
  // Companion starts floating 160px away on the right, then snaps flush to main window at fB=46!
  const snapP = enter(fB, 24, 22, EASE.outExpo);
  const gapPx = interpolate(snapP, [0, 1], [164, 0], clamp);
  const companionTilt = interpolate(snapP, [0, 1], [3.5, 0], clamp);
  const isLocked = fB >= 45;

  // Magnetic spark flash right at snap moment (fB=46)
  const sparkOpacity = interpolate(fB, [44, 48, 66], [0, 1, 0], clamp);
  const sparkScaleY = interpolate(fB, [44, 52], [0.2, 1.05], clamp);

  // After snap lock (fB=56..118), BOTH windows move smoothly together as one synced unit!
  const syncMoveP = enter(fB, 56, 36, EASE.inOutCubic);
  const syncShiftX = interpolate(syncMoveP, [0, 0.5, 1], [0, -34, 14], clamp);
  const syncShiftY = interpolate(syncMoveP, [0, 0.5, 1], [0, -14, 0], clamp);
  const lockBadgeP = enter(fB, 46, 14, EASE.overshoot);

  return (
    <Backdrop
      mode={isActB ? "paper" : "night"}
      glowX={isActB ? "68%" : "72%"}
      glowY="45%"
      frame={frame}
    >
      {/* ==================== ACT A: FREE TRANSLATE + AI DEEP READ ==================== */}
      {!isActB && (
        <AbsoluteFill style={{ opacity: actAOut }}>
          <div
            style={{
              position: "absolute",
              inset: "62px 92px",
              display: "flex",
              gap: 58,
              alignItems: "center",
            }}
          >
            {/* Left Copy + Live Streaming Preview */}
            <div style={{ width: 690, flexShrink: 0 }}>
              <SectionTag index="04" label="免 Key 翻译 & AI 精读" frame={frame} dark />

              <RevealLine frame={frame} delay={4} duration={16}>
                <div
                  style={{
                    fontFamily: FONTS.serif,
                    fontSize: 66,
                    fontWeight: 800,
                    color: COLORS.nightInk,
                    marginTop: 18,
                    lineHeight: 1.15,
                  }}
                >
                  不配 Key 点句即译
                </div>
              </RevealLine>
              <RevealLine frame={frame} delay={10} duration={16}>
                <div
                  style={{
                    fontFamily: FONTS.serif,
                    fontSize: 66,
                    fontWeight: 800,
                    color: COLORS.goldBright,
                    lineHeight: 1.18,
                  }}
                >
                  AI 逐层拆解长难句
                </div>
              </RevealLine>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 12,
                  marginTop: 28,
                }}
              >
                <Pill text="必应 + 有道免 Key 直连" accent="gold" frame={frame} delay={14} size="md" />
                <Pill text="任意 OpenAI 协议" accent="dark" frame={frame} delay={19} size="md" />
                <Pill text="safeStorage 加密密钥" accent="dark" frame={frame} delay={24} size="md" />
              </div>

              {/* Live streaming text breakdown card */}
              <div
                style={{
                  marginTop: 34,
                  padding: "26px 30px",
                  borderRadius: 20,
                  backgroundColor: "rgba(255, 252, 245, 0.055)",
                  border: "1.5px solid rgba(241, 194, 94, 0.28)",
                  boxShadow: "0 20px 50px rgba(0, 0, 0, 0.35)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 16,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontFamily: FONTS.mono,
                    fontSize: 16,
                    color: COLORS.goldBright,
                    letterSpacing: "0.1em",
                  }}
                >
                  <span>✦ STREAMING MARKDOWN · SQLITE CACHE</span>
                  <span>1.3s</span>
                </div>

                {STREAM_LINES.map((line, i) => {
                  const start = 20 + i * 20;
                  const chars = Math.floor(
                    interpolate(frame, [start, start + 24], [0, line.length], clamp)
                  );
                  const visible = line.slice(0, chars);
                  const showCaret = frame >= start && frame < start + 24;
                  return (
                    <div
                      key={i}
                      style={{
                        fontSize: i === 0 ? 19 : 22,
                        lineHeight: 1.5,
                        color:
                          i === 0
                            ? COLORS.nightSoft
                            : i === 1
                              ? COLORS.nightInk
                              : COLORS.goldBright,
                        fontWeight: i === 1 ? 600 : 400,
                        minHeight: 32,
                      }}
                    >
                      {visible}
                      {showCaret && (
                        <span
                          style={{
                            display: "inline-block",
                            width: 10,
                            height: 22,
                            marginLeft: 4,
                            backgroundColor: COLORS.goldBright,
                            verticalAlign: "middle",
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Real AI Panel Screenshot with vertical scan-reveal */}
            <div
              style={{
                flex: 1,
                transform: `translate3d(0, ${interpolate(aiPanelEnter, [0, 1], [54, 0], clamp)}px, 0)`,
                opacity: aiPanelEnter,
              }}
            >
              <AppWindow
                src="shots/27-ai-panel-done.webp"
                width={990}
                height={800}
                dark
                imgStyle={{
                  objectPosition: "100% 50%",
                }}
              >
                {/* Dark shroud retreating downward as AI streams in */}
                {scanRevealPct > 0.5 && (
                  <div
                    style={{
                      position: "absolute",
                      left: "52%",
                      right: 0,
                      bottom: 0,
                      height: `${scanRevealPct}%`,
                      background:
                        "linear-gradient(180deg, rgba(22,20,17,0.92), rgba(22,20,17,0.98))",
                      borderTop: `3px solid ${COLORS.goldBright}`,
                      boxShadow: "0 -12px 30px rgba(241, 194, 94, 0.55)",
                    }}
                  />
                )}
              </AppWindow>
            </div>
          </div>
        </AbsoluteFill>
      )}

      {/* ==================== ACT B: MAGNETIC SNAP COMPANION WINDOW ==================== */}
      {isActB && (
        <AbsoluteFill style={{ opacity: actBIn }}>
          {/* Top Header */}
          <div
            style={{
              position: "absolute",
              top: 52,
              left: 100,
              right: 100,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "flex-end",
            }}
          >
            <div>
              <SectionTag index="04B" label="独立伴读窗口 · 磁吸贴边" frame={fB} />
              <RevealLine frame={fB} delay={3} duration={15}>
                <div
                  style={{
                    fontFamily: FONTS.serif,
                    fontSize: 66,
                    fontWeight: 800,
                    color: COLORS.ink,
                    marginTop: 10,
                    lineHeight: 1.12,
                  }}
                >
                  查词翻译独立成窗 ·{" "}
                  <span style={{ color: COLORS.terracotta }}>左右边缘磁吸随动</span>
                </div>
              </RevealLine>
            </div>

            <div style={{ display: "flex", gap: 12 }}>
              <Pill text="无边框拖出" accent="neutral" frame={fB} delay={8} size="md" />
              <Pill text="同步移动 / 缩放" accent="terracotta" frame={fB} delay={13} size="md" />
              <Pill text="宽屏一键右侧分栏" accent="jade" frame={fB} delay={18} size="md" />
            </div>
          </div>

          {/* Interactive Dual-Window Magnetic Snap Stage */}
          <div
            style={{
              position: "absolute",
              top: 248,
              left: 0,
              right: 0,
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              transform: `translate3d(${syncShiftX}px, ${syncShiftY}px, 0)`,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "stretch",
                position: "relative",
              }}
            >
              {/* Main Reader Window */}
              <div
                style={{
                  transform: `translate3d(${interpolate(mainEnter, [0, 1], [-80, 0], clamp)}px, 0, 0)`,
                  opacity: mainEnter,
                  position: "relative",
                }}
              >
                <AppWindow
                  src="shots/10-reader-spread-light.webp"
                  width={1020}
                  height={670}
                  style={{
                    borderTopRightRadius: isLocked ? 6 : 20,
                    borderBottomRightRadius: isLocked ? 6 : 20,
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: 24,
                    bottom: 22,
                    padding: "8px 18px",
                    borderRadius: 999,
                    backgroundColor: "rgba(28, 31, 38, 0.86)",
                    color: COLORS.nightInk,
                    fontSize: 19,
                    fontWeight: 600,
                  }}
                >
                  主阅读窗口
                </div>
              </div>

              {/* Magnetic Seam Glow Flash */}
              <div
                style={{
                  position: "relative",
                  width: gapPx,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {!isLocked && gapPx > 28 && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 8,
                      color: COLORS.terracotta,
                      fontFamily: FONTS.mono,
                      fontSize: 16,
                      fontWeight: 700,
                    }}
                  >
                    <span>◄── 磁吸 ──►</span>
                  </div>
                )}

                {sparkOpacity > 0 && (
                  <div
                    style={{
                      position: "absolute",
                      top: -16,
                      bottom: -16,
                      left: -6,
                      width: 12,
                      borderRadius: 999,
                      background: `linear-gradient(180deg, transparent, ${COLORS.goldBright}, ${COLORS.terracottaBright}, ${COLORS.goldBright}, transparent)`,
                      boxShadow: "0 0 36px rgba(241, 194, 94, 0.95)",
                      opacity: sparkOpacity,
                      transform: `scaleY(${sparkScaleY})`,
                      zIndex: 30,
                    }}
                  />
                )}
              </div>

              {/* Detached Frameless Companion Window */}
              <div
                style={{
                  width: 368,
                  height: 670,
                  borderRadius: 20,
                  borderTopLeftRadius: isLocked ? 6 : 20,
                  borderBottomLeftRadius: isLocked ? 6 : 20,
                  overflow: "hidden",
                  border: `2.5px solid ${isLocked ? COLORS.gold : COLORS.terracotta}`,
                  boxShadow: isLocked
                    ? "0 30px 80px rgba(68, 48, 24, 0.24), 0 0 30px rgba(217, 164, 65, 0.28)"
                    : "0 42px 96px rgba(68, 48, 24, 0.34)",
                  backgroundColor: COLORS.paperRaised,
                  transform: `rotate(${companionTilt}deg)`,
                  position: "relative",
                }}
              >
                <Img
                  src={staticFile("shots/27-ai-panel-done.webp")}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                    objectPosition: "99.4% 52%",
                    transform: "scale(1.12)",
                    transformOrigin: "99.2% 52%",
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: 18,
                    bottom: 22,
                    padding: "8px 18px",
                    borderRadius: 999,
                    backgroundColor: isLocked ? COLORS.terracotta : COLORS.ink,
                    color: COLORS.nightInk,
                    fontSize: 19,
                    fontWeight: 700,
                  }}
                >
                  {isLocked ? "✦ 伴读窗 · 已磁吸" : "独立伴读浮窗"}
                </div>
              </div>

              {/* Center Snap-Locked Pill */}
              {isLocked && (
                <div
                  style={{
                    position: "absolute",
                    left: 1020,
                    top: -28,
                    transform: `translateX(-50%) scale(${interpolate(lockBadgeP, [0, 1], [0.6, 1], clamp)})`,
                    padding: "12px 26px",
                    borderRadius: 999,
                    backgroundColor: COLORS.ink,
                    color: COLORS.goldBright,
                    fontSize: 22,
                    fontWeight: 700,
                    border: `2px solid ${COLORS.gold}`,
                    boxShadow: "0 14px 36px rgba(0, 0, 0, 0.3)",
                    whiteSpace: "nowrap",
                    zIndex: 40,
                  }}
                >
                  ⚡ 边缘磁吸锁定 · 同步移动与缩放
                </div>
              )}
            </div>
          </div>
        </AbsoluteFill>
      )}
    </Backdrop>
  );
};
