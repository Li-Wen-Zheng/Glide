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

export const Scene04ImmersiveReader: React.FC = () => {
  const frame = useCurrentFrame();

  // Window enters smoothly
  const enterP = enter(frame, 0, 16, EASE.outExpo);
  const winScale = interpolate(enterP, [0, 1], [0.95, 1], clamp);

  // Realistic simulated page turn curl from Light spread -> Sepia annotated spread (f36..62)
  const turnP = enter(frame, 36, 26, EASE.inOutCubic);
  const turnEdgeX = interpolate(turnP, [0, 1], [104, -6], clamp);
  const shadowOpacity = interpolate(turnP, [0, 0.2, 0.8, 1], [0, 0.55, 0.45, 0], clamp);

  // At f70, main book shifts slightly left as Notes/Highlights zoom card slides in from right
  const notesP = enter(frame, 68, 18, EASE.outExpo);
  const bookShiftX = interpolate(notesP, [0, 1], [0, -170], clamp);
  const notesX = interpolate(notesP, [0, 1], [520, 0], clamp);
  const notesRotate = interpolate(notesP, [0, 1], [4, -1.5], clamp);

  return (
    <Backdrop mode="paper" glowX="38%" glowY="48%" frame={frame}>
      {/* Top bar */}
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
          <SectionTag index="02" label="沉浸排版 · 仿真卷页" frame={frame} />
          <RevealLine frame={frame} delay={4} duration={16}>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 68,
                fontWeight: 800,
                marginTop: 10,
                color: COLORS.ink,
                letterSpacing: "-0.015em",
                lineHeight: 1.1,
              }}
            >
              真实纸书手感 ·{" "}
              <span style={{ color: COLORS.terracotta }}>WebGL2 仿真卷页</span>
            </div>
          </RevealLine>
        </div>

        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <Pill text="自动 / 单页 / 双页" accent="neutral" frame={frame} delay={8} size="md" />
          <Pill text="Literata 变体排版" accent="terracotta" frame={frame} delay={13} size="md" />
          <Pill text="全书秒搜 · 目录树" accent="jade" frame={frame} delay={18} size="md" />
        </div>
      </div>

      {/* Main Reader Spread Stage */}
      <div
        style={{
          position: "absolute",
          top: 222,
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "center",
          transform: `translate3d(${bookShiftX}px, 0, 0) scale(${winScale})`,
        }}
      >
        <AppWindow
          src="shots/10-reader-spread-light.webp"
          width={1290}
          height={780}
        >
          {/* New Sepia annotated page revealed behind the curling edge */}
          {turnP > 0 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                clipPath: `inset(0 0 0 ${Math.max(0, turnEdgeX)}%)`,
              }}
            >
              <Img
                src={staticFile("shots/30-reader-sepia.webp")}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            </div>
          )}

          {/* Curved 3D page-curl shadow + paper backside highlight */}
          {turnP > 0.01 && turnP < 0.99 && (
            <div
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${turnEdgeX}%`,
                width: 140,
                transform: "translateX(-60%)",
                background:
                  "linear-gradient(90deg, rgba(40,26,12,0) 0%, rgba(40,26,12,0.34) 38%, rgba(255,250,238,0.94) 55%, rgba(236,222,198,0.85) 70%, rgba(40,26,12,0.22) 84%, transparent 100%)",
                opacity: shadowOpacity + 0.45,
                pointerEvents: "none",
              }}
            />
          )}
        </AppWindow>
      </div>

      {/* Zoomed-in Floating Highlights & Notes Drawer Showcase */}
      {notesP > 0 && (
        <div
          style={{
            position: "absolute",
            right: 88,
            top: 236,
            transform: `translate3d(${notesX}px, 0, 0) rotate(${notesRotate}deg)`,
            opacity: interpolate(notesP, [0, 0.35, 1], [0, 1, 1], clamp),
            zIndex: 15,
          }}
        >
          <div
            style={{
              width: 356,
              height: 750,
              borderRadius: 22,
              overflow: "hidden",
              backgroundColor: COLORS.paperRaised,
              border: `2px solid ${COLORS.gold}`,
              boxShadow:
                "0 36px 90px rgba(48, 30, 12, 0.32), 0 0 0 6px rgba(217, 164, 65, 0.16)",
              position: "relative",
            }}
          >
            {/* Crop strictly onto the right-hand Highlights & Notes drawer of 29-notes-panel.webp */}
            <Img
              src={staticFile("shots/29-notes-panel.webp")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "99.4% 53%",
                transform: "scale(1.24)",
                transformOrigin: "99.2% 53%",
              }}
            />
          </div>

          <div
            style={{
              position: "absolute",
              left: -34,
              bottom: 34,
              padding: "14px 24px",
              borderRadius: 16,
              backgroundColor: COLORS.ink,
              color: COLORS.nightInk,
              fontSize: 23,
              fontWeight: 700,
              boxShadow: "0 16px 36px rgba(0,0,0,0.28)",
              border: `1.5px solid ${COLORS.gold}`,
              whiteSpace: "nowrap",
            }}
          >
            六色四样式高亮 · JSON / CSV / MD 导出
          </div>
        </div>
      )}
    </Backdrop>
  );
};
