import React from "react";
import { Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import {
  Backdrop,
  Pill,
  RevealLine,
  SectionTag,
} from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, clamp, enter } from "../theme";

export const Scene08FsrsReview: React.FC = () => {
  const frame = useCurrentFrame();

  // 3D Card Flip from front (40-review-front) -> revealed (41-review-revealed) at f38..62
  const flipP = enter(frame, 38, 24, EASE.inOutCubic);
  const rotateY = interpolate(flipP, [0, 1], [0, 180], clamp);
  const flipScale = interpolate(flipP, [0, 0.5, 1], [1, 0.92, 1], clamp);

  // Card entrance
  const enterP = enter(frame, 0, 18, EASE.outExpo);
  const cardY = interpolate(enterP, [0, 1], [68, 0], clamp);

  // Right-side catalog & "回书中原位" trace panel enters after flip reveals!
  const traceP = enter(frame, 64, 18, EASE.outExpo);
  const cardShiftX = interpolate(traceP, [0, 1], [0, -250], clamp);
  const rightX = interpolate(traceP, [0, 1], [140, 0], clamp);

  return (
    <Backdrop mode="paper" glowX="34%" glowY="50%" frame={frame}>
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
          <SectionTag index="06" label="FSRS v5 间隔复习 · 溯源闭环" frame={frame} />
          <RevealLine frame={frame} delay={4} duration={16}>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 68,
                fontWeight: 800,
                color: COLORS.ink,
                marginTop: 10,
                lineHeight: 1.12,
              }}
            >
              科学遗忘曲线 ·{" "}
              <span style={{ color: COLORS.terracotta }}>一键回书中原位</span>
            </div>
          </RevealLine>
        </div>

        <div style={{ display: "flex", gap: 12 }}>
          <Pill text="FSRS v5 词卡" accent="terracotta" frame={frame} delay={8} size="md" />
          <Pill text="D+1 / D+7 / D+30 句卡" accent="neutral" frame={frame} delay={13} size="md" />
          <Pill text="CSV / Anki TSV" accent="jade" frame={frame} delay={18} size="md" />
        </div>
      </div>

      {/* Main 3D Flip Stage */}
      <div
        style={{
          position: "absolute",
          top: 256,
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "center",
          perspective: 1800,
          transform: `translate3d(${cardShiftX}px, ${cardY}px, 0)`,
          opacity: enterP,
        }}
      >
        <div
          style={{
            width: 980,
            height: 610,
            position: "relative",
            transformStyle: "preserve-3d",
            transform: `rotateY(${rotateY}deg) scale(${flipScale})`,
          }}
        >
          {/* FRONT FACE: Review Prompt */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: 28,
              overflow: "hidden",
              backfaceVisibility: "hidden",
              WebkitBackfaceVisibility: "hidden",
              backgroundColor: COLORS.paperRaised,
              border: `2px solid ${COLORS.lineStrong}`,
              boxShadow:
                "0 36px 90px rgba(68, 48, 24, 0.24), 0 8px 24px rgba(68, 48, 24, 0.12)",
            }}
          >
            <Img
              src={staticFile("shots/40-review-front.webp")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "50% 54%",
                transform: "scale(1.42)",
                transformOrigin: "50% 54%",
              }}
            />
            <div
              style={{
                position: "absolute",
                top: 24,
                right: 26,
                padding: "9px 20px",
                borderRadius: 999,
                backgroundColor: COLORS.ink,
                color: COLORS.goldBright,
                fontFamily: FONTS.mono,
                fontSize: 18,
                fontWeight: 700,
              }}
            >
              SPACE · 翻面核对
            </div>
          </div>

          {/* BACK FACE: Answer Revealed */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: 28,
              overflow: "hidden",
              backfaceVisibility: "hidden",
              WebkitBackfaceVisibility: "hidden",
              transform: "rotateY(180deg)",
              backgroundColor: COLORS.paperRaised,
              border: `2.5px solid ${COLORS.gold}`,
              boxShadow:
                "0 36px 96px rgba(68, 48, 24, 0.28), 0 0 40px rgba(217, 164, 65, 0.22)",
            }}
          >
            <Img
              src={staticFile("shots/41-review-revealed.webp")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "50% 54%",
                transform: "scale(1.4)",
                transformOrigin: "50% 54%",
              }}
            />
            <div
              style={{
                position: "absolute",
                top: 24,
                right: 26,
                padding: "9px 20px",
                borderRadius: 999,
                backgroundColor: COLORS.jade,
                color: "#fff",
                fontSize: 19,
                fontWeight: 700,
              }}
            >
              ✓ 释义 · 原句译文 · 读音全齐
            </div>
          </div>
        </div>
      </div>

      {/* Right Trace-Back + Card Catalog Stack */}
      {traceP > 0 && (
        <div
          style={{
            position: "absolute",
            right: 92,
            top: 256,
            width: 540,
            display: "flex",
            flexDirection: "column",
            gap: 22,
            transform: `translate3d(${rightX}px, 0, 0)`,
            opacity: traceP,
          }}
        >
          {/* Signature "Trace Back" Card */}
          <div
            style={{
              padding: "26px 30px",
              borderRadius: 22,
              backgroundColor: COLORS.ink,
              color: COLORS.nightInk,
              border: `2px solid ${COLORS.gold}`,
              boxShadow: "0 24px 60px rgba(28, 31, 38, 0.28)",
            }}
          >
            <div
              style={{
                fontFamily: FONTS.mono,
                fontSize: 16,
                color: COLORS.goldBright,
                letterSpacing: "0.14em",
              }}
            >
              BIDIRECTIONAL LOOP
            </div>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 34,
                fontWeight: 800,
                marginTop: 8,
                color: COLORS.nightInk,
              }}
            >
              ↺ 一键回到书中原位
            </div>
            <div
              style={{
                fontSize: 20,
                color: COLORS.nightSoft,
                marginTop: 8,
                lineHeight: 1.45,
              }}
            >
              复习卡片直跳原章节并临时高亮原文；正文再遇在学词自动轻提示
            </div>
          </div>

          {/* All Cards Catalog Preview */}
          <div
            style={{
              height: 368,
              borderRadius: 22,
              overflow: "hidden",
              border: `1.5px solid ${COLORS.lineStrong}`,
              boxShadow: "0 24px 60px rgba(68, 48, 24, 0.18)",
              position: "relative",
              backgroundColor: COLORS.paperRaised,
            }}
          >
            <Img
              src={staticFile("shots/44-review-catalog.webp")}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "50% 34%",
                transform: "scale(1.18)",
                transformOrigin: "50% 30%",
              }}
            />
            <div
              style={{
                position: "absolute",
                left: 18,
                bottom: 16,
                padding: "8px 18px",
                borderRadius: 999,
                backgroundColor: "rgba(255, 253, 248, 0.94)",
                border: `1px solid ${COLORS.lineStrong}`,
                color: COLORS.ink,
                fontSize: 18,
                fontWeight: 700,
              }}
            >
              全部卡片筛选 · 分组练习 · 批量管理
            </div>
          </div>
        </div>
      )}

      {/* Bottom accent bar */}
      <div
        style={{
          position: "absolute",
          bottom: 44,
          left: 100,
          right: 100,
          display: "flex",
          justifyContent: "center",
          gap: 16,
        }}
      >
        <Pill text="多语境例句轮换" accent="neutral" frame={frame} delay={14} size="md" />
        <Pill text="每日时长预算控制" accent="neutral" frame={frame} delay={22} size="md" />
        <Pill text="阅读正文「再遇见」高亮提示" accent="terracotta" frame={frame} delay={30} size="md" />
      </div>
    </Backdrop>
  );
};
