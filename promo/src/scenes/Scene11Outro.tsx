import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import {
  Backdrop,
  GoldenStar,
  Pill,
  RevealLine,
} from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

export const Scene11Outro: React.FC = () => {
  const frame = useCurrentFrame();

  // Golden impact flash fades out cleanly on Bar 25 beat 1
  const entryFlash = interpolate(frame, [0, 14], [0.88, 0], clamp);
  const logoP = enter(frame, 0, 20, EASE.overshoot);
  const logoScale = interpolate(logoP, [0, 1], [0.62, 1], clamp);
  const ringRot = interpolate(frame, [0, 180], [0, 32], clamp);

  // Subtle floating breath on icon
  const floatY = Math.sin(frame * 0.065) * 6;

  // Smooth dignified cinema fade-out over final 34 frames (syncs to music 3s fade)
  const outroFade = interpolate(frame, [146, 178], [1, 0], {
    ...clamp,
    easing: EASE.inOutCubic,
  });

  return (
    <Backdrop mode="night" glowX="50%" glowY="42%" frame={frame}>
      <AbsoluteFill style={{ opacity: outroFade }}>
        {/* Orbital Golden Rings */}
        <AbsoluteFill
          style={{
            justifyContent: "center",
            alignItems: "center",
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              width: 780,
              height: 780,
              borderRadius: "50%",
              border: "1px solid rgba(217, 164, 65, 0.22)",
              transform: `rotate(${ringRot}deg)`,
              position: "relative",
            }}
          >
            <GoldenStar
              size={28}
              style={{ position: "absolute", top: -14, left: "50%", marginLeft: -14 }}
            />
            <GoldenStar
              size={18}
              style={{ position: "absolute", bottom: -9, left: "50%", marginLeft: -9 }}
            />
          </div>
          <div
            style={{
              position: "absolute",
              width: 1080,
              height: 1080,
              borderRadius: "50%",
              border: "1px dashed rgba(217, 164, 65, 0.12)",
              transform: `rotate(${-ringRot * 0.6}deg)`,
            }}
          />
        </AbsoluteFill>

        {/* Center Brand Lockup */}
        <AbsoluteFill
          style={{
            justifyContent: "center",
            alignItems: "center",
            padding: "0 120px",
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
            }}
          >
            {/* Glowing Book & Star Icon Medallion */}
            <div
              style={{
                width: 176,
                height: 176,
                borderRadius: 42,
                backgroundColor: "rgba(255, 250, 240, 0.08)",
                border: "2px solid rgba(241, 194, 94, 0.55)",
                boxShadow:
                  "0 30px 90px rgba(0, 0, 0, 0.6), 0 0 80px rgba(217, 164, 65, 0.32)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                transform: `scale(${logoScale}) translate3d(0, ${floatY}px, 0)`,
              }}
            >
              <Img
                src={staticFile("icon.png")}
                style={{ width: 138, height: 138, objectFit: "contain" }}
              />
            </div>

            {/* Brand Name */}
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 26,
                marginTop: 36,
              }}
            >
              <RevealLine frame={frame} delay={6} duration={18}>
                <span
                  style={{
                    fontFamily: FONTS.serif,
                    fontSize: 146,
                    fontWeight: 900,
                    color: COLORS.nightInk,
                    letterSpacing: "-0.025em",
                    lineHeight: 1,
                  }}
                >
                  Glide
                </span>
              </RevealLine>
              <RevealLine frame={frame} delay={12} duration={18}>
                <span
                  style={{
                    fontFamily: FONTS.serif,
                    fontSize: 68,
                    fontWeight: 700,
                    color: COLORS.goldBright,
                    letterSpacing: "0.1em",
                  }}
                >
                  · 通阅溯源
                </span>
              </RevealLine>
            </div>

            {/* Tagline */}
            <RevealLine frame={frame} delay={18} duration={18}>
              <div
                style={{
                  fontFamily: FONTS.serif,
                  fontSize: 44,
                  fontWeight: 600,
                  color: COLORS.nightSoft,
                  marginTop: 22,
                  letterSpacing: "0.06em",
                }}
              >
                把整座英文书房，装进同一张书页
              </div>
            </RevealLine>

            {/* Key Badges */}
            <div
              style={{
                display: "flex",
                gap: 16,
                marginTop: 38,
              }}
            >
              <Pill text="Windows 10 / 11" accent="gold" frame={frame} delay={24} size="lg" />
              <Pill text="MIT 开源免费" accent="dark" frame={frame} delay={29} size="lg" />
              <Pill text="完全本地优先" accent="dark" frame={frame} delay={34} size="lg" />
              <Pill text="v0.5.2" accent="gold" frame={frame} delay={39} size="lg" mono />
            </div>

            {/* Links Strip */}
            <div
              style={{
                marginTop: 48,
                padding: "16px 34px",
                borderRadius: 999,
                backgroundColor: "rgba(255, 252, 245, 0.06)",
                border: "1px solid rgba(247, 241, 228, 0.16)",
                display: "flex",
                alignItems: "center",
                gap: 28,
                fontFamily: FONTS.mono,
                fontSize: 22,
                color: COLORS.nightInk,
                opacity: enter(frame, 36, 18),
              }}
            >
              <span>github.com/Li-Wen-Zheng/Glide</span>
              <span style={{ color: COLORS.goldBright }}>✦</span>
              <span style={{ color: COLORS.goldBright }}>
                li-wen-zheng.github.io/glide-site
              </span>
            </div>
          </div>
        </AbsoluteFill>
      </AbsoluteFill>

      {/* Bar 25 arrival golden glow flash */}
      {entryFlash > 0 && (
        <AbsoluteFill
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #fff8e6 0%, #f1c25e 50%, transparent 100%)",
            opacity: entryFlash,
            pointerEvents: "none",
          }}
        />
      )}
    </Backdrop>
  );
};
