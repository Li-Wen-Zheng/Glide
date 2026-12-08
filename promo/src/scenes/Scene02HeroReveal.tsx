import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { AppWindow, Backdrop, Pill, RevealLine } from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

export const Scene02HeroReveal: React.FC = () => {
  const frame = useCurrentFrame();

  // Impact flash fade out right after Bar 3 drop
  const dropFlash = interpolate(frame, [0, 10], [0.85, 0], clamp);
  const ringScale = interpolate(frame, [0, 26], [0.25, 2.4], {
    ...clamp,
    easing: EASE.outExpo,
  });
  const ringOpacity = interpolate(frame, [0, 6, 26], [0, 0.5, 0], clamp);

  // Header moves smoothly from center (f0..46) up to compact top bar (f46..66)
  const liftP = enter(frame, 44, 22, EASE.inOutCubic);
  const headerY = interpolate(liftP, [0, 1], [295, 44], clamp);
  const headerScale = interpolate(liftP, [0, 1], [1, 0.56], clamp);
  const subFade = interpolate(liftP, [0, 0.55], [1, 0], clamp);

  // Icon entrance
  const iconP = enter(frame, 0, 16, EASE.overshoot);
  const iconScale = interpolate(iconP, [0, 1], [0.45, 1], clamp);

  // Hero 3D app window sweeping up from below at f48
  const winP = enter(frame, 48, 22, EASE.outExpo);
  const winY = interpolate(winP, [0, 1], [460, 0], clamp);
  const winRotateX = interpolate(winP, [0, 1], [18, 3], clamp);
  const winScale = interpolate(frame, [48, 120], [0.92, 1.01], {
    ...clamp,
    easing: EASE.outQuint,
  });

  // Cross-wipe from Library (01) to Reader Spread (10) at f82
  const spreadP = enter(frame, 80, 18, EASE.outExpo);
  const spreadClip = interpolate(spreadP, [0, 1], [100, 0], clamp);
  const sheen = interpolate(frame, [74, 104], [0, 1], clamp);

  return (
    <Backdrop mode="paper" glowX="50%" glowY="30%" frame={frame}>
      {/* Golden shockwave ring on Bar 3 Drop */}
      <AbsoluteFill
        style={{
          justifyContent: "center",
          alignItems: "center",
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            width: 520,
            height: 520,
            borderRadius: "50%",
            border: `3px solid ${COLORS.gold}`,
            transform: `scale(${ringScale})`,
            opacity: ringOpacity,
          }}
        />
      </AbsoluteFill>

      {/* Brand Lockup (starts center stage, smoothly lifts to header) */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: headerY,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          transform: `scale(${headerScale})`,
          transformOrigin: "center top",
          zIndex: 10,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 32,
          }}
        >
          <div
            style={{
              width: 136,
              height: 136,
              borderRadius: 32,
              backgroundColor: COLORS.paperRaised,
              border: `2px solid ${COLORS.lineStrong}`,
              boxShadow:
                "0 20px 50px rgba(169, 79, 43, 0.2), 0 0 40px rgba(217, 164, 65, 0.25)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              transform: `scale(${iconScale})`,
            }}
          >
            <Img
              src={staticFile("icon.png")}
              style={{ width: 108, height: 108, objectFit: "contain" }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "baseline", gap: 22 }}>
            <RevealLine frame={frame} delay={2} duration={16}>
              <span
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 132,
                  fontWeight: 800,
                  color: COLORS.ink,
                  letterSpacing: "-0.025em",
                  lineHeight: 1,
                }}
              >
                Glide
              </span>
            </RevealLine>
            <RevealLine frame={frame} delay={6} duration={16}>
              <span
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 64,
                  fontWeight: 700,
                  color: COLORS.terracotta,
                  letterSpacing: "0.08em",
                }}
              >
                · 通阅溯源
              </span>
            </RevealLine>
          </div>
        </div>

        {/* Subheadline & badges (fade cleanly as window enters) */}
        <div
          style={{
            marginTop: 28,
            textAlign: "center",
            opacity: subFade,
          }}
        >
          <RevealLine frame={frame} delay={10} duration={16}>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 44,
                fontWeight: 600,
                color: COLORS.inkSoft,
                letterSpacing: "0.03em",
              }}
            >
              把离线词典、免 Key 翻译、AI 精读、逐词朗读与 FSRS 复习，融进同一张书页
            </div>
          </RevealLine>

          <div
            style={{
              display: "flex",
              justifyContent: "center",
              gap: 16,
              marginTop: 34,
            }}
          >
            <Pill text="Windows 10 / 11" accent="neutral" frame={frame} delay={16} size="lg" />
            <Pill text="开源免费 · MIT" accent="terracotta" frame={frame} delay={20} size="lg" />
            <Pill text="100% 本地优先" accent="jade" frame={frame} delay={24} size="lg" />
            <Pill text="v0.5.2" accent="neutral" frame={frame} delay={28} size="lg" mono />
          </div>
        </div>
      </div>

      {/* 3D Floating Hero Showcase Window */}
      {winP > 0 && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 58,
            display: "flex",
            justifyContent: "center",
            perspective: 1800,
            opacity: interpolate(winP, [0, 0.25, 1], [0, 1, 1], clamp),
          }}
        >
          <div
            style={{
              transform: `translate3d(0, ${winY}px, 0) rotateX(${winRotateX}deg) scale(${winScale})`,
              transformOrigin: "center bottom",
            }}
          >
            <AppWindow
              src="shots/01-library-light.webp"
              width={1360}
              height={812}
              sheenProgress={sheen}
            >
              {/* Smooth left-to-right wipe into Reader Spread */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  clipPath: `inset(0 ${spreadClip}% 0 0)`,
                }}
              >
                <Img
                  src={staticFile("shots/10-reader-spread-light.webp")}
                  style={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
              </div>

              {/* Golden wipe line */}
              {spreadP > 0.02 && spreadP < 0.98 && (
                <div
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: `${100 - spreadClip}%`,
                    width: 4,
                    background: `linear-gradient(180deg, transparent, ${COLORS.goldBright}, transparent)`,
                    boxShadow: "0 0 24px rgba(241, 194, 94, 0.9)",
                  }}
                />
              )}
            </AppWindow>
          </div>
        </div>
      )}

      {/* Drop impact flash */}
      {dropFlash > 0 && (
        <AbsoluteFill
          style={{
            backgroundColor: "#fff8e8",
            opacity: dropFlash,
            pointerEvents: "none",
          }}
        />
      )}
    </Backdrop>
  );
};
