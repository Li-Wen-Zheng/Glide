import React from "react";
import { Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Backdrop, RevealLine, SectionTag } from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

const CALLOUTS = [
  {
    badge: "ALT",
    title: "Alt 悬停微型气泡",
    desc: "鼠标轻掠即显释义，不打断心流",
  },
  {
    badge: "LEMMA",
    title: "词形还原 · 同源联想",
    desc: "复杂变形自动归原，串联同根词",
  },
  {
    badge: "TRACE",
    title: "本书出现一键溯源",
    desc: "点击词频记录，直达全书任意上下文",
  },
] as const;

export const Scene05OfflineDict: React.FC = () => {
  const frame = useCurrentFrame();

  // Animated 0 -> 91,429 counter
  const countP = enter(frame, 4, 34, EASE.outExpo);
  const wordCount = Math.round(91429 * countP).toLocaleString("en-US");

  // Zoom in on dictionary panel (f0..58 -> 22-dict-panel; f58..120 -> 23-dict-occurrences)
  const showOccurrences = frame >= 58;
  const occP = enter(frame, 58, 16, EASE.outExpo);
  const cardEnter = enter(frame, 4, 20, EASE.outExpo);
  const cardY = interpolate(cardEnter, [0, 1], [60, 0], clamp);

  // Subtle camera punch into the floating dictionary card area
  const imgScale = showOccurrences
    ? interpolate(occP, [0, 1], [1.42, 1.5], clamp)
    : interpolate(frame, [0, 58], [1.34, 1.44], clamp);

  // Golden pulse badge when occurrences expands
  const traceBadgeScale = interpolate(
    enter(frame, 62, 14, EASE.overshoot),
    [0, 1],
    [0.7, 1],
    clamp
  );

  return (
    <Backdrop mode="paper" glowX="72%" glowY="46%" frame={frame}>
      <div
        style={{
          position: "absolute",
          inset: "64px 96px",
          display: "flex",
          gap: 64,
          alignItems: "center",
        }}
      >
        {/* Left editorial column */}
        <div style={{ width: 690, flexShrink: 0 }}>
          <SectionTag index="03" label="本地离线英汉词典" frame={frame} />

          {/* Big kinetic counter */}
          <div style={{ marginTop: 22 }}>
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 18,
              }}
            >
              <span
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 126,
                  fontWeight: 900,
                  color: COLORS.terracotta,
                  lineHeight: 0.96,
                  letterSpacing: "-0.03em",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {wordCount}
              </span>
              <span
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 38,
                  fontWeight: 700,
                  color: COLORS.ink,
                }}
              >
                词条
              </span>
            </div>

            <RevealLine frame={frame} delay={10} duration={16}>
              <div
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 52,
                  fontWeight: 700,
                  color: COLORS.ink,
                  marginTop: 14,
                  lineHeight: 1.2,
                }}
              >
                断网 0ms 瞬查 · 零延迟
              </div>
            </RevealLine>
            <RevealLine frame={frame} delay={16} duration={16}>
              <div
                style={{
                  fontSize: 26,
                  color: COLORS.inkSoft,
                  marginTop: 10,
                }}
              >
                基于 Open English WordNet 本地构建，个人释义沉淀复用
              </div>
            </RevealLine>
          </div>

          {/* 3 tactile feature rows */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 18,
              marginTop: 42,
            }}
          >
            {CALLOUTS.map((item, idx) => {
              const p = enter(frame, 20 + idx * 12, 16, EASE.outExpo);
              const tx = interpolate(p, [0, 1], [-36, 0], clamp);
              const active = idx === 2 && showOccurrences;
              return (
                <div
                  key={item.badge}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 20,
                    padding: "20px 26px",
                    borderRadius: 18,
                    backgroundColor: active
                      ? COLORS.ink
                      : "rgba(255, 253, 248, 0.88)",
                    border: `1.5px solid ${active ? COLORS.gold : COLORS.lineStrong}`,
                    boxShadow: active
                      ? "0 18px 42px rgba(28, 31, 38, 0.24)"
                      : "0 8px 24px rgba(71, 51, 28, 0.08)",
                    transform: `translate3d(${tx}px, 0, 0)`,
                    opacity: p,
                  }}
                >
                  <span
                    style={{
                      fontFamily: FONTS.mono,
                      fontSize: 16,
                      fontWeight: 700,
                      letterSpacing: "0.08em",
                      padding: "7px 14px",
                      borderRadius: 10,
                      backgroundColor: active
                        ? COLORS.gold
                        : COLORS.terracottaSoft,
                      color: active ? COLORS.ink : COLORS.terracotta,
                      minWidth: 84,
                      textAlign: "center",
                    }}
                  >
                    {item.badge}
                  </span>
                  <div>
                    <div
                      style={{
                        fontSize: 26,
                        fontWeight: 700,
                        color: active ? COLORS.nightInk : COLORS.ink,
                      }}
                    >
                      {item.title}
                    </div>
                    <div
                      style={{
                        fontSize: 20,
                        color: active ? COLORS.nightSoft : COLORS.inkSoft,
                        marginTop: 4,
                      }}
                    >
                      {item.desc}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right zoomed live UI showcase */}
        <div
          style={{
            flex: 1,
            position: "relative",
            transform: `translate3d(0, ${cardY}px, 0)`,
            opacity: cardEnter,
          }}
        >
          <div
            style={{
              width: "100%",
              height: 820,
              borderRadius: 24,
              overflow: "hidden",
              border: `2px solid ${COLORS.lineStrong}`,
              boxShadow:
                "0 36px 96px rgba(68, 48, 24, 0.24), 0 10px 26px rgba(68, 48, 24, 0.14)",
              backgroundColor: COLORS.paper,
              position: "relative",
            }}
          >
            <Img
              src={staticFile(
                showOccurrences
                  ? "shots/23-dict-occurrences.webp"
                  : "shots/22-dict-panel.webp"
              )}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "34% 62%",
                transform: `scale(${imgScale})`,
                transformOrigin: "36% 62%",
              }}
            />

            {/* Highlight ring around "本书出现 6 次" when expanded */}
            {showOccurrences && (
              <div
                style={{
                  position: "absolute",
                  right: 32,
                  bottom: 32,
                  padding: "16px 26px",
                  borderRadius: 16,
                  backgroundColor: COLORS.ink,
                  color: COLORS.goldBright,
                  fontSize: 24,
                  fontWeight: 700,
                  border: `1.5px solid ${COLORS.gold}`,
                  boxShadow: "0 16px 40px rgba(0,0,0,0.34)",
                  transform: `scale(${traceBadgeScale})`,
                }}
              >
                ✦ 本书出现 6 次 · 点击原位秒跳
              </div>
            )}
          </div>
        </div>
      </div>
    </Backdrop>
  );
};
