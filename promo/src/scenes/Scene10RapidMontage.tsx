import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { AppWindow, Backdrop } from "../components/Primitives";
import { FONTS } from "../fonts";
import { COLORS, EASE, beatEnergy, clamp, enter } from "../theme";

const STAT_SLAMS = [
  {
    mode: "terracotta" as const,
    num: "91,429",
    unit: "条离线词条",
    sub: "Open English WordNet 本地秒查 · 词形还原 · 全书溯源",
    shot: "shots/22-dict-panel.webp",
    dark: true,
    accent: COLORS.goldBright,
  },
  {
    mode: "paper" as const,
    num: "44,226",
    unit: "词离线发音",
    sub: "Opus 词包秒开 + Edge 免 Key 神经网络逐词同步朗读",
    shot: "shots/28-tts-bar.webp",
    dark: false,
    accent: COLORS.terracotta,
  },
  {
    mode: "night" as const,
    num: "18 本",
    unit: "经典英文原著",
    sub: "Project Gutenberg 预置开箱即读 · 三档纸色全域同步",
    shot: "shots/05-library-dark.webp",
    dark: true,
    accent: COLORS.goldBright,
  },
  {
    mode: "jade" as const,
    num: "7 种",
    unit: "主流电子书格式",
    sub: "EPUB · PDF · MOBI · AZW3 · FB2 · CBZ · TXT 直拖即读",
    shot: "shots/10-reader-spread-light.webp",
    dark: true,
    accent: COLORS.goldBright,
  },
] as const;

const BENTO_FEATURES = [
  {
    tag: "ZERO KEY",
    title: "免 Key 双引擎翻译",
    desc: "必应 + 有道国内直连，自动切块与 SQLite 本地缓存",
    accent: COLORS.goldBright,
  },
  {
    tag: "AI READING",
    title: "AI 深度精读拆解",
    desc: "语境释义 · 句子主干 · 多轮追问 · safeStorage 加密",
    accent: COLORS.terracottaBright,
  },
  {
    tag: "COMPANION",
    title: "独立磁吸伴读窗",
    desc: "无边框拖出、边缘磁吸同步移动缩放，宽屏一键分栏",
    accent: COLORS.goldBright,
  },
  {
    tag: "WEBGL2",
    title: "仿真卷页 & 六色批注",
    desc: "自动单双栏、Literata 变体字形、全书 Worker 秒搜",
    accent: COLORS.jadeBright,
  },
  {
    tag: "FSRS V5",
    title: "双队列间隔复习",
    desc: "词卡 FSRS v5 + 句卡阶梯，正文再遇见 & 一键回书原位",
    accent: COLORS.goldBright,
  },
  {
    tag: "OWN YOUR DATA",
    title: "导出 & SHA-256 备份",
    desc: "Markdown · CSV · Anki TSV · 原子快照 Zip 无痛迁移",
    accent: COLORS.terracottaBright,
  },
] as const;

export const Scene10RapidMontage: React.FC = () => {
  const frame = useCurrentFrame();
  const isBento = frame >= 120;

  // ---------------- ACT A (f0..119): 4 rapid 30-frame (1.0s) stat slams!
  if (!isBento) {
    const idx = Math.min(3, Math.floor(frame / 30));
    const local = frame % 30;
    const item = STAT_SLAMS[idx];

    const slamP = enter(local, 0, 12, EASE.outExpo);
    const numScale = interpolate(slamP, [0, 1], [1.26, 1], clamp);
    const imgX = interpolate(slamP, [0, 1], [160, 0], clamp);
    const imgRot = idx % 2 === 0 ? -2.4 : 2.4;

    return (
      <Backdrop mode={item.mode} glowX="26%" glowY="50%" frame={frame}>
        <div
          style={{
            position: "absolute",
            inset: "72px 96px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 56,
          }}
        >
          {/* Giant Stat Slam */}
          <div style={{ width: 720, flexShrink: 0 }}>
            <div
              style={{
                fontFamily: FONTS.mono,
                fontSize: 22,
                fontWeight: 700,
                letterSpacing: "0.24em",
                color: item.accent,
                marginBottom: 16,
              }}
            >
              0{idx + 1} / 04 · GLIDE HIGHLIGHTS
            </div>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 164,
                fontWeight: 900,
                lineHeight: 0.94,
                letterSpacing: "-0.03em",
                color: item.dark ? COLORS.nightInk : COLORS.ink,
                transform: `scale(${numScale})`,
                transformOrigin: "left center",
              }}
            >
              {item.num}
            </div>
            <div
              style={{
                fontFamily: FONTS.serif,
                fontSize: 64,
                fontWeight: 800,
                color: item.accent,
                marginTop: 14,
              }}
            >
              {item.unit}
            </div>
            <div
              style={{
                fontSize: 27,
                lineHeight: 1.48,
                color: item.dark ? "rgba(247,241,228,0.82)" : COLORS.inkSoft,
                marginTop: 22,
                fontWeight: 500,
              }}
            >
              {item.sub}
            </div>
          </div>

          {/* Angled Hero Screenshot Card */}
          <div
            style={{
              transform: `translate3d(${imgX}px, 0, 0) rotate(${imgRot}deg)`,
              opacity: slamP,
            }}
          >
            <AppWindow
              src={item.shot}
              width={920}
              height={620}
              dark={item.dark}
              sheenProgress={interpolate(local, [4, 24], [0, 1], clamp)}
            />
          </div>
        </div>
      </Backdrop>
    );
  }

  // ---------------- ACT B (f120..239): 6-Card Bento Wall Assembling On Every Beat!
  const fB = frame - 120;
  const pulse = beatEnergy(frame);

  // Final bar crescendo zoom + golden bloom into Bar 25 Outro (fB=90..120)
  const climaxP = enter(fB, 90, 30, EASE.inOutCubic);
  const wallScale = interpolate(climaxP, [0, 1], [1, 1.09], clamp);
  const bloomOpacity = interpolate(fB, [104, 120], [0, 0.95], clamp);

  return (
    <Backdrop mode="night" glowX="50%" glowY="50%" frame={frame}>
      <AbsoluteFill
        style={{
          padding: "56px 96px 64px",
          transform: `scale(${wallScale})`,
        }}
      >
        {/* Top punchy header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "baseline",
            marginBottom: 34,
          }}
        >
          <div
            style={{
              fontFamily: FONTS.serif,
              fontSize: 64,
              fontWeight: 900,
              color: COLORS.nightInk,
              letterSpacing: "-0.01em",
            }}
          >
            一座真正完整的{" "}
            <span style={{ color: COLORS.goldBright }}>英文精读书房</span>
          </div>
          <div
            style={{
              fontFamily: FONTS.mono,
              fontSize: 22,
              fontWeight: 700,
              color: COLORS.goldBright,
              letterSpacing: "0.14em",
            }}
          >
            ALL IN ONE PAGE · 14 项快捷键
          </div>
        </div>

        {/* 3x2 Bento Feature Grid slamming in on every quarter-note beat (15f apart) */}
        <div
          style={{
            flex: 1,
            display: "grid",
            gridTemplateColumns: "repeat(3, 1fr)",
            gridTemplateRows: "repeat(2, 1fr)",
            gap: 26,
          }}
        >
          {BENTO_FEATURES.map((feat, i) => {
            const start = i * 15;
            const p = enter(fB, start, 13, EASE.overshoot);
            const scale = interpolate(p, [0, 1], [0.78, 1], clamp);
            const ty = interpolate(p, [0, 1], [44, 0], clamp);
            const isRecent = fB >= start && fB < start + 15;
            return (
              <div
                key={feat.tag}
                style={{
                  padding: "34px 36px",
                  borderRadius: 24,
                  backgroundColor: isRecent
                    ? "rgba(217, 164, 65, 0.14)"
                    : "rgba(255, 252, 245, 0.055)",
                  border: `2px solid ${isRecent ? COLORS.goldBright : "rgba(247, 241, 228, 0.14)"}`,
                  boxShadow: isRecent
                    ? `0 20px 60px rgba(217, 164, 65, ${0.22 + pulse * 0.15})`
                    : "0 18px 44px rgba(0, 0, 0, 0.35)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  transform: `translate3d(0, ${ty}px, 0) scale(${scale})`,
                  opacity: interpolate(fB, [start, start + 6], [0, 1], clamp),
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <span
                    style={{
                      fontFamily: FONTS.mono,
                      fontSize: 16,
                      fontWeight: 800,
                      letterSpacing: "0.14em",
                      color: feat.accent,
                      padding: "6px 14px",
                      borderRadius: 999,
                      backgroundColor: "rgba(255,255,255,0.06)",
                    }}
                  >
                    {feat.tag}
                  </span>
                  <span
                    style={{
                      fontFamily: FONTS.serif,
                      fontSize: 32,
                      fontWeight: 800,
                      color: "rgba(247, 241, 228, 0.18)",
                    }}
                  >
                    0{i + 1}
                  </span>
                </div>

                <div>
                  <div
                    style={{
                      fontFamily: FONTS.serif,
                      fontSize: 40,
                      fontWeight: 800,
                      color: COLORS.nightInk,
                      lineHeight: 1.18,
                    }}
                  >
                    {feat.title}
                  </div>
                  <div
                    style={{
                      fontSize: 22,
                      lineHeight: 1.48,
                      color: COLORS.nightSoft,
                      marginTop: 12,
                    }}
                  >
                    {feat.desc}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </AbsoluteFill>

      {/* Radiant golden flash transition into Bar 25 Outro */}
      {bloomOpacity > 0 && (
        <AbsoluteFill
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #fff6dc 0%, #f1c25e 45%, #12110f 100%)",
            opacity: bloomOpacity,
            pointerEvents: "none",
          }}
        />
      )}
    </Backdrop>
  );
};
