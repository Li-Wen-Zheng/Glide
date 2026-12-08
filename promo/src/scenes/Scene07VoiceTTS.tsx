import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import {
  AppWindow,
  Backdrop,
  Pill,
  RevealLine,
  SectionTag,
} from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, beatEnergy, clamp, enter } from "../theme";

const SENTENCE_WORDS = [
  "A",
  "lady’s",
  "imagination",
  "is",
  "very",
  "rapid;",
  "it",
  "jumps",
  "from",
  "admiration",
  "to",
  "love,",
  "from",
  "love",
  "to",
  "matrimony,",
  "in",
  "a",
  "moment.",
] as const;

const BAR_COUNT = 32;

export const Scene07VoiceTTS: React.FC = () => {
  const frame = useCurrentFrame();

  // Active karaoke word marches across all 19 words cleanly over f8..f112
  const activeWordIdx = Math.floor(
    interpolate(frame, [6, 112], [0, SENTENCE_WORDS.length - 0.01], clamp)
  );

  const countP = enter(frame, 4, 28, EASE.outExpo);
  const voiceCount = Math.round(44226 * countP).toLocaleString("en-US");
  const pulse = beatEnergy(frame);

  const cardP = enter(frame, 8, 18, EASE.outExpo);
  const bgWinP = enter(frame, 0, 16, EASE.outExpo);

  return (
    <Backdrop mode="night" glowX="50%" glowY="62%" frame={frame}>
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
          zIndex: 10,
        }}
      >
        <div>
          <SectionTag index="05" label="离线发音 & 神经网络朗读" frame={frame} dark />
          <RevealLine frame={frame} delay={4} duration={16}>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 66,
                fontWeight: 800,
                color: COLORS.nightInk,
                marginTop: 10,
                lineHeight: 1.12,
              }}
            >
              听见每一词的律动 ·{" "}
              <span style={{ color: COLORS.goldBright }}>逐词同步高亮</span>
            </div>
          </RevealLine>
        </div>

        {/* Big Offline Pronunciation Pack Metric */}
        <div
          style={{
            padding: "16px 28px",
            borderRadius: 20,
            backgroundColor: "rgba(217, 164, 65, 0.14)",
            border: "1.5px solid rgba(241, 194, 94, 0.42)",
            textAlign: "right",
          }}
        >
          <div
            style={{
              fontFamily: FONTS.serif,
              fontSize: 54,
              fontWeight: 900,
              color: COLORS.goldBright,
              lineHeight: 1,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {voiceCount}
          </div>
          <div
            style={{
              fontSize: 19,
              color: COLORS.nightSoft,
              marginTop: 6,
              fontWeight: 600,
            }}
          >
            词 Opus 离线发音库 · 秒开
          </div>
        </div>
      </div>

      {/* Real TTS Screenshot backdrop window (elevated upper deck) */}
      <div
        style={{
          position: "absolute",
          top: 220,
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "center",
          opacity: interpolate(bgWinP, [0, 1], [0, 0.92], clamp),
          transform: `scale(${interpolate(frame, [0, 120], [0.97, 1.02], clamp)})`,
        }}
      >
        <AppWindow
          src="shots/28-tts-bar.webp"
          width={1260}
          height={640}
          dark
          imgStyle={{
            objectPosition: "50% 82%",
          }}
        >
          {/* Subtle top/bottom gradient scrim so foreground karaoke card pops */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              background:
                "linear-gradient(180deg, rgba(18,17,15,0.08) 0%, rgba(18,17,15,0.38) 65%, rgba(18,17,15,0.78) 100%)",
            }}
          />
        </AppWindow>
      </div>

      {/* Foreground Hero Live Karaoke + Equalizer Card */}
      <div
        style={{
          position: "absolute",
          left: 140,
          right: 140,
          bottom: 122,
          padding: "36px 46px",
          borderRadius: 26,
          backgroundColor: "rgba(24, 22, 19, 0.94)",
          border: "2px solid rgba(241, 194, 94, 0.45)",
          boxShadow:
            "0 36px 96px rgba(0, 0, 0, 0.72), 0 0 60px rgba(217, 164, 65, 0.16)",
          transform: `translate3d(0, ${interpolate(cardP, [0, 1], [70, 0], clamp)}px, 0)`,
          opacity: cardP,
          zIndex: 20,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 22,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div
              style={{
                width: 14,
                height: 14,
                borderRadius: "50%",
                backgroundColor: COLORS.goldBright,
                boxShadow: `0 0 ${14 + pulse * 16}px rgba(241, 194, 94, 0.95)`,
              }}
            />
            <span
              style={{
                fontFamily: FONTS.mono,
                fontSize: 19,
                fontWeight: 700,
                letterSpacing: "0.1em",
                color: COLORS.goldBright,
              }}
            >
              EDGE NEURAL TTS · WORD {activeWordIdx + 1} / {SENTENCE_WORDS.length}
            </span>
          </div>

          {/* 32-Bar Beat-Reactive Audio Equalizer */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              height: 44,
            }}
          >
            {Array.from({ length: BAR_COUNT }).map((_, i) => {
              const distFromCenter = Math.abs(i - (BAR_COUNT - 1) / 2) / (BAR_COUNT / 2);
              const envelope = 1 - distFromCenter * 0.68;
              const wave =
                0.5 +
                0.5 *
                  Math.sin(frame * 0.42 + i * 0.65) *
                  Math.cos(frame * 0.19 - i * 0.35);
              const h = Math.max(8, (10 + wave * 28 + pulse * 14) * envelope);
              const isHot = distFromCenter < 0.45;
              return (
                <div
                  key={i}
                  style={{
                    width: 6,
                    height: h,
                    borderRadius: 4,
                    background: isHot
                      ? `linear-gradient(180deg, ${COLORS.goldBright}, ${COLORS.terracottaBright})`
                      : "rgba(241, 194, 94, 0.48)",
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* Synchronized Word-by-Word Karaoke Line */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "12px 14px",
            fontFamily: FONTS.serif,
            fontSize: 44,
            lineHeight: 1.32,
          }}
        >
          {SENTENCE_WORDS.map((word, idx) => {
            const isActive = idx === activeWordIdx;
            const isRead = idx < activeWordIdx;
            return (
              <span
                key={`${word}-${idx}`}
                style={{
                  padding: "3px 10px",
                  borderRadius: 10,
                  backgroundColor: isActive
                    ? COLORS.goldBright
                    : isRead
                      ? "rgba(90, 166, 130, 0.22)"
                      : "transparent",
                  color: isActive
                    ? "#141311"
                    : isRead
                      ? COLORS.nightInk
                      : "rgba(247, 241, 228, 0.44)",
                  fontWeight: isActive ? 800 : 500,
                  transform: isActive ? "scale(1.08) translateY(-2px)" : "scale(1)",
                  boxShadow: isActive
                    ? "0 8px 24px rgba(241, 194, 94, 0.45)"
                    : "none",
                }}
              >
                {word}
              </span>
            );
          })}
        </div>
      </div>

      {/* Bottom Feature Chips */}
      <div
        style={{
          position: "absolute",
          bottom: 42,
          left: 100,
          right: 100,
          display: "flex",
          justifyContent: "center",
          gap: 16,
          zIndex: 20,
        }}
      >
        <Pill text="免 Key Edge 神经网络朗读" accent="gold" frame={frame} delay={12} size="md" />
        <Pill text="整句 & 全书连续朗读" accent="dark" frame={frame} delay={18} size="md" />
        <Pill text="语速与音色实时试听" accent="dark" frame={frame} delay={24} size="md" />
        <Pill text="本地 LRU 音频缓存" accent="dark" frame={frame} delay={30} size="md" />
      </div>
    </Backdrop>
  );
};
