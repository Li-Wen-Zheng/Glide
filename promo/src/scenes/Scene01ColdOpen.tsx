import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { Backdrop, GoldenStar, RevealLine } from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

const FLASH_WORDS = [
  { num: "01", zh: "查词", en: "DICTIONARY", accent: COLORS.goldBright },
  { num: "02", zh: "翻译", en: "TRANSLATE", accent: COLORS.terracottaBright },
  { num: "03", zh: "AI 精读", en: "DEEP READ", accent: COLORS.goldBright },
  { num: "04", zh: "朗读 · 复习", en: "VOICE & FSRS", accent: COLORS.jadeBright },
] as const;

export const Scene01ColdOpen: React.FC = () => {
  const frame = useCurrentFrame();

  // Phase A: f0..59 editorial hook
  const phaseAOut = interpolate(frame, [52, 60], [1, 0], clamp);
  const hookScale = interpolate(frame, [0, 58], [0.96, 1.03], {
    ...clamp,
    easing: EASE.outQuint,
  });

  // Strike line across "5 个软件"
  const strikeW = interpolate(frame, [30, 44], [0, 100], {
    ...clamp,
    easing: EASE.outExpo,
  });

  // Phase B: f60..119 rapid 1-beat (15f) flash cuts synced to bar 2 909 kicks
  const inPhaseB = frame >= 60;
  const flashIndex = Math.min(3, Math.floor(Math.max(0, frame - 60) / 15));
  const flashLocal = (frame - 60) % 15;
  const flashItem = FLASH_WORDS[flashIndex];

  const flashScale = interpolate(flashLocal, [0, 4, 14], [1.28, 1.0, 0.96], {
    ...clamp,
    easing: EASE.outExpo,
  });
  const flashOpacity = interpolate(flashLocal, [0, 2, 13, 15], [0, 1, 1, 0.7], clamp);

  // Climax star burst right before Bar 3 drop (f108..120)
  const starBurstP = enter(frame, 108, 12, EASE.inOutCubic);
  const starScale = interpolate(starBurstP, [0, 0.7, 1], [0, 1.6, 18], clamp);
  const starRotate = interpolate(starBurstP, [0, 1], [-25, 45], clamp);
  const flashWhite = interpolate(frame, [114, 120], [0, 1], clamp);

  return (
    <Backdrop mode="night" glowX="50%" glowY="46%" frame={frame}>
      {/* Golden arc line drawing horizontally */}
      <svg
        width={1920}
        height={1080}
        viewBox="0 0 1920 1080"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        <path
          d="M 180 760 Q 960 660 1740 760"
          fill="none"
          stroke={COLORS.gold}
          strokeOpacity={inPhaseB ? 0.35 : 0.25}
          strokeWidth={2}
          strokeDasharray={1620}
          strokeDashoffset={interpolate(frame, [4, 48], [1620, 0], {
            ...clamp,
            easing: EASE.outExpo,
          })}
        />
      </svg>

      {/* Phase A: Problem statement */}
      {!inPhaseB && (
        <AbsoluteFill
          style={{
            justifyContent: "center",
            alignItems: "center",
            opacity: phaseAOut,
            transform: `scale(${hookScale})`,
            padding: "0 140px",
          }}
        >
          <div style={{ textAlign: "center" }}>
            <RevealLine frame={frame} delay={2} duration={16}>
              <div
                style={{
                  fontFamily: FONTS.mono,
                  fontSize: 22,
                  letterSpacing: "0.28em",
                  color: COLORS.goldBright,
                  marginBottom: 28,
                }}
              >
                READING ENGLISH ORIGINALS
              </div>
            </RevealLine>

            <RevealLine frame={frame} delay={8} duration={18}>
              <div
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 102,
                  fontWeight: 700,
                  lineHeight: 1.18,
                  color: COLORS.nightInk,
                  letterSpacing: "-0.01em",
                }}
              >
                读一本英文原版书
              </div>
            </RevealLine>

            <RevealLine frame={frame} delay={18} duration={18}>
              <div
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 78,
                  fontWeight: 600,
                  lineHeight: 1.35,
                  color: COLORS.nightSoft,
                  marginTop: 14,
                }}
              >
                不必再在{" "}
                <span
                  style={{
                    position: "relative",
                    display: "inline-block",
                    color: COLORS.terracottaBright,
                    padding: "0 10px",
                  }}
                >
                  5 个软件
                  <span
                    style={{
                      position: "absolute",
                      left: 0,
                      top: "54%",
                      width: `${strikeW}%`,
                      height: 6,
                      borderRadius: 4,
                      backgroundColor: COLORS.goldBright,
                      transform: "rotate(-2.5deg)",
                      boxShadow: "0 0 18px rgba(241, 194, 94, 0.7)",
                    }}
                  />
                </span>{" "}
                之间来回切换
              </div>
            </RevealLine>
          </div>
        </AbsoluteFill>
      )}

      {/* Phase B: High-energy 1-beat kinetic word slams */}
      {inPhaseB && (
        <AbsoluteFill
          style={{
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          {/* Giant faint ghost number behind */}
          <div
            style={{
              position: "absolute",
              fontFamily: FONTS.serif,
              fontSize: 520,
              fontWeight: 900,
              color: "rgba(217, 164, 65, 0.08)",
              transform: `scale(${interpolate(flashLocal, [0, 14], [1.14, 0.96], clamp)})`,
              userSelect: "none",
              lineHeight: 1,
            }}
          >
            {flashItem.num}
          </div>

          <div
            style={{
              textAlign: "center",
              transform: `scale(${flashScale})`,
              opacity: flashOpacity,
            }}
          >
            <div
              style={{
                fontFamily: FONTS.mono,
                fontSize: 28,
                fontWeight: 700,
                letterSpacing: "0.34em",
                color: flashItem.accent,
                marginBottom: 18,
              }}
            >
              {flashItem.num} · {flashItem.en}
            </div>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 168,
                fontWeight: 900,
                color: COLORS.nightInk,
                letterSpacing: "0.04em",
                lineHeight: 1.05,
                textShadow: "0 16px 48px rgba(0, 0, 0, 0.55)",
              }}
            >
              {flashItem.zh}
            </div>
          </div>

          {/* Four beat dots at bottom */}
          <div
            style={{
              position: "absolute",
              bottom: 110,
              display: "flex",
              gap: 20,
            }}
          >
            {FLASH_WORDS.map((w, idx) => (
              <div
                key={w.num}
                style={{
                  width: idx === flashIndex ? 54 : 14,
                  height: 14,
                  borderRadius: 999,
                  backgroundColor:
                    idx <= flashIndex
                      ? COLORS.goldBright
                      : "rgba(247, 241, 228, 0.2)",
                  boxShadow:
                    idx === flashIndex
                      ? "0 0 18px rgba(241, 194, 94, 0.8)"
                      : "none",
                }}
              />
            ))}
          </div>
        </AbsoluteFill>
      )}

      {/* Golden star transition burst into Bar 3 Hero Drop */}
      {starBurstP > 0 && (
        <AbsoluteFill
          style={{
            justifyContent: "center",
            alignItems: "center",
            pointerEvents: "none",
          }}
        >
          <GoldenStar
            size={180}
            color={COLORS.goldBright}
            style={{
              transform: `scale(${starScale}) rotate(${starRotate}deg)`,
              filter: "drop-shadow(0 0 40px rgba(241, 194, 94, 0.9))",
            }}
          />
        </AbsoluteFill>
      )}

      {/* Warm paper flash right at f120 */}
      {flashWhite > 0 && (
        <AbsoluteFill
          style={{
            backgroundColor: COLORS.paperBg,
            opacity: flashWhite,
            pointerEvents: "none",
          }}
        />
      )}
    </Backdrop>
  );
};
