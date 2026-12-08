import React from "react";
import { Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Backdrop, RevealLine, SectionTag } from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

const HEATMAP_COLS = 26;
const HEATMAP_ROWS = 7;

// Deterministic intensity pattern for visual reading consistency
function cellLevel(col: number, row: number): number {
  const hash = Math.sin(col * 12.9898 + row * 78.233) * 43758.5453;
  const v = hash - Math.floor(hash);
  if (col > 22 && row > 4) return 0;
  if (v < 0.16) return 0;
  if (v < 0.38) return 1;
  if (v < 0.65) return 2;
  if (v < 0.86) return 3;
  return 4;
}

const HEAT_COLORS = [
  "rgba(247, 241, 228, 0.08)",
  "rgba(217, 164, 65, 0.30)",
  "rgba(217, 164, 65, 0.58)",
  "rgba(200, 96, 54, 0.80)",
  "#e26c3b",
] as const;

const PRIVACY_CARDS = [
  {
    icon: "DB",
    title: "SQLite 本地落盘",
    desc: "%APPDATA%\\Glide 相对路径，迁移换机永不失效",
  },
  {
    icon: "0%",
    title: "零账号 · 零云上传",
    desc: "书籍、笔记与词库完全归你，离线照常工作",
  },
  {
    icon: "SHA",
    title: "全量 Zip + SHA-256",
    desc: "原子快照一键打包，恢复前自动校验与预览",
  },
] as const;

export const Scene09LocalHeatmap: React.FC = () => {
  const frame = useCurrentFrame();
  const winP = enter(frame, 4, 22, EASE.outExpo);

  return (
    <Backdrop mode="night" glowX="50%" glowY="40%" frame={frame}>
      {/* Top Centered Atmospheric Title */}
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
          <SectionTag index="07" label="本地优先 · 阅读热力图" frame={frame} dark />
          <RevealLine frame={frame} delay={6} duration={18}>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 68,
                fontWeight: 800,
                color: COLORS.nightInk,
                marginTop: 10,
                lineHeight: 1.12,
              }}
            >
              数据 100% 属于你 ·{" "}
              <span style={{ color: COLORS.goldBright }}>每一页都有回响</span>
            </div>
          </RevealLine>
        </div>

        <div
          style={{
            fontFamily: FONTS.mono,
            fontSize: 20,
            color: COLORS.goldBright,
            padding: "10px 22px",
            borderRadius: 999,
            backgroundColor: "rgba(217, 164, 65, 0.12)",
            border: "1px solid rgba(241, 194, 94, 0.34)",
          }}
        >
          LOCAL-FIRST · ZERO LOCK-IN
        </div>
      </div>

      {/* Main Split: Real Heatmap Screenshot + Animated Luminous Heatmap & Privacy Cards */}
      <div
        style={{
          position: "absolute",
          top: 230,
          left: 100,
          right: 100,
          bottom: 64,
          display: "flex",
          gap: 48,
          alignItems: "stretch",
        }}
      >
        {/* Left: Real Book Detail Heatmap Screenshot */}
        <div
          style={{
            width: 820,
            flexShrink: 0,
            borderRadius: 24,
            overflow: "hidden",
            border: "1.5px solid rgba(241, 194, 94, 0.32)",
            boxShadow:
              "0 36px 90px rgba(0, 0, 0, 0.62), 0 0 48px rgba(217, 164, 65, 0.12)",
            transform: `translate3d(0, ${interpolate(winP, [0, 1], [54, 0], clamp)}px, 0)`,
            opacity: winP,
            backgroundColor: COLORS.paperRaised,
          }}
        >
          <Img
            src={staticFile("shots/03-book-detail-heatmap.webp")}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: "50% 48%",
              transform: `scale(${interpolate(frame, [0, 120], [1.1, 1.15], clamp)})`,
              transformOrigin: "50% 48%",
            }}
          />
        </div>

        {/* Right: Glowing Cascading Heatmap Grid + 3 Privacy Pillars */}
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          {/* Luminous Heatmap Panel */}
          <div
            style={{
              padding: "28px 32px",
              borderRadius: 24,
              backgroundColor: "rgba(255, 252, 245, 0.045)",
              border: "1.5px solid rgba(247, 241, 228, 0.14)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                marginBottom: 20,
              }}
            >
              <span
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 30,
                  fontWeight: 700,
                  color: COLORS.nightInk,
                }}
              >
                年 / 月 / 日 24 小时三级阅读热力图
              </span>
              <span
                style={{
                  fontFamily: FONTS.mono,
                  fontSize: 18,
                  color: COLORS.goldBright,
                }}
              >
                155 DAYS · 117H 44M
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${HEATMAP_COLS}, 1fr)`,
                gap: 7,
              }}
            >
              {Array.from({ length: HEATMAP_ROWS }).map((_, row) =>
                Array.from({ length: HEATMAP_COLS }).map((__, col) => {
                  const lvl = cellLevel(col, row);
                  const waveStart = 6 + col * 2.4 + row * 1.4;
                  const cellP = enter(frame, waveStart, 10, EASE.overshoot);
                  return (
                    <div
                      key={`${row}-${col}`}
                      style={{
                        height: 22,
                        borderRadius: 5,
                        backgroundColor: HEAT_COLORS[lvl],
                        transform: `scale(${interpolate(cellP, [0, 1], [0.2, 1], clamp)})`,
                        opacity: cellP,
                        boxShadow:
                          lvl >= 3
                            ? "0 0 12px rgba(226, 108, 59, 0.45)"
                            : "none",
                      }}
                    />
                  );
                })
              )}
            </div>
          </div>

          {/* 3 Local-First Privacy Pillars */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 16,
            }}
          >
            {PRIVACY_CARDS.map((card, i) => {
              const p = enter(frame, 26 + i * 16, 16, EASE.outExpo);
              const ty = interpolate(p, [0, 1], [34, 0], clamp);
              return (
                <div
                  key={card.icon}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 22,
                    padding: "22px 28px",
                    borderRadius: 20,
                    backgroundColor: "rgba(255, 252, 245, 0.055)",
                    border: "1.5px solid rgba(241, 194, 94, 0.22)",
                    transform: `translate3d(0, ${ty}px, 0)`,
                    opacity: p,
                  }}
                >
                  <div
                    style={{
                      width: 68,
                      height: 68,
                      borderRadius: 16,
                      backgroundColor: "rgba(217, 164, 65, 0.16)",
                      border: "1.5px solid rgba(241, 194, 94, 0.4)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontFamily: FONTS.mono,
                      fontSize: 22,
                      fontWeight: 800,
                      color: COLORS.goldBright,
                      flexShrink: 0,
                    }}
                  >
                    {card.icon}
                  </div>
                  <div>
                    <div
                      style={{
                        fontSize: 27,
                        fontWeight: 700,
                        color: COLORS.nightInk,
                      }}
                    >
                      {card.title}
                    </div>
                    <div
                      style={{
                        fontSize: 20,
                        color: COLORS.nightSoft,
                        marginTop: 5,
                      }}
                    >
                      {card.desc}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Backdrop>
  );
};
