/**
 * 3D 书脊居中斜向圆柱卷曲仿真翻页（WebGL + 2D Canvas 保底）。
 *
 * 设计要点：
 *   1. 中心书脊与单双栏统一：双栏下书脊固定在水平中线 spineX = W * 0.5（单栏退至侧边 spineX = 0），
 *      翻动侧页面沿着第一版斜向圆柱折线 n · P = C（平铺 / φ = d/R 圆弧 / 切向反折悬垂）实时卷起；
 *      随着进度接近落页（p -> 1），倾角归零且半径收拢至书脊槽，折痕自然平落对齐 spineX，
 *      全程以 maxSpineDot 约束保证书脊边缘不脱离中心轴。
 *   2. 阴影与高光层次：
 *      - Pass 0（仅双栏）：对向未翻侧保持旧半页并接住跨过书脊的纸舌柔和乘法落影；
 *      - Pass 1（翻动侧底面）：沿卷轴透视投影外缘投射紧贴的接触影与柔和半影，并随抬起高度平滑淡入；
 *      - Pass 2（3D 曲面）：GPU 静态 64×28 网格实时变形，正面带连续折痕压暗与纸舌投影，
 *        背面使用离屏光栅化的真实正向文字 u_backTex（未就绪/单栏回退透字底色），采用 wrap diffuse
 *        漫反射 + 曲率包络柔和高光（保护墨色字迹不被洗淡），并在末段平滑归零色差。
 *   3. 拖拽防抖与零闪烁退场：setDragPose 通过 rAF 合帧防抖；结束由 dissolveToDom 平滑退场。
 */

import type { ReaderTheme } from '@core/types'
import { clamp } from '@core/utils'

const GRID_COLS = 64
const GRID_ROWS = 28
const PI = Math.PI

const VERT_STATIC_QUAD = `
precision highp float;
attribute vec2 a_unit;
uniform vec2 u_size;
uniform vec4 u_bounds;
varying vec2 v_cssPos;

void main() {
  vec2 pos = mix(u_bounds.xy, u_bounds.zw, a_unit);
  v_cssPos = pos;
  vec2 ndc = vec2(pos.x / u_size.x * 2.0 - 1.0, 1.0 - pos.y / u_size.y * 2.0);
  gl_Position = vec4(ndc, 0.96, 1.0);
}
`

/** Pass 0：双栏静止未翻侧保留翻前旧页，并承接跨过中线书脊的纸页柔和投影 */
const FRAG_BASE_HALF = `
precision highp float;
varying vec2 v_cssPos;

uniform sampler2D u_frontTex;
uniform vec2 u_size;
uniform float u_dir;
uniform float u_foldC;
uniform vec2 u_foldN;
uniform float u_radius;
uniform float u_spineX;
uniform float u_outerX;
uniform float u_progress;
uniform vec3 u_shadowColor;
uniform float u_isDark;

void main() {
  vec2 uv = v_cssPos / u_size;
  vec3 col = texture2D(u_frontTex, uv).rgb;

  float cx = (u_dir > 0.0) ? v_cssPos.x : (u_size.x - v_cssPos.x);
  float cy = v_cssPos.y;
  float r = max(u_radius, 6.0);
  float piR = 3.14159265 * r;
  float dEdge = u_outerX * u_foldN.x + cy * u_foldN.y - u_foldC;
  float fade = smoothstep(0.05, 0.20, u_progress) * (1.0 - smoothstep(0.86, 1.0, u_progress));

  if (fade > 0.001 && dEdge > piR) {
    float edgeX = u_outerX + (piR - 2.0 * dEdge) * u_foldN.x;
    if (edgeX < u_spineX) {
      // 翻页外缘跨过中线进入对向半页：外缘之外投柔和半影，纸底仅作轻微乘法压暗以保持字迹锐利
      float crossFade = smoothstep(0.0, 20.0, u_spineX - edgeX);
      float outside = edgeX - cx;
      float baseDepth = (u_isDark > 0.5) ? 0.26 : 0.10;
      float shadow = (outside <= 0.0)
        ? baseDepth
        : baseDepth * exp(-outside / (0.48 * r + 10.0));
      float amt = clamp(shadow * crossFade * fade, 0.0, 0.34);
      col *= mix(vec3(1.0), u_shadowColor, amt);
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`

const VERT_SHADOW = `
precision highp float;
attribute vec2 a_unit;
uniform vec2 u_size;
uniform vec4 u_bounds;
varying vec2 v_cssPos;

void main() {
  vec2 pos = mix(u_bounds.xy, u_bounds.zw, a_unit);
  v_cssPos = pos;
  vec2 ndc = vec2(pos.x / u_size.x * 2.0 - 1.0, 1.0 - pos.y / u_size.y * 2.0);
  gl_Position = vec4(ndc, 0.94, 1.0);
}
`

/** Pass 1：新露出底层页面上沿卷轴实际轮廓线投射核心接触影与柔和半影 */
const FRAG_SHADOW = `
precision highp float;
varying vec2 v_cssPos;

uniform vec2 u_size;
uniform float u_dir;
uniform float u_foldC;
uniform vec2 u_foldN;
uniform float u_radius;
uniform float u_outerX;
uniform float u_progress;
uniform vec3 u_shadowColor;
uniform float u_shadowAlpha;

void main() {
  float cx = (u_dir > 0.0) ? v_cssPos.x : (u_size.x - v_cssPos.x);
  float cy = v_cssPos.y;
  float d = cx * u_foldN.x + cy * u_foldN.y - u_foldC;
  float dEdge = u_outerX * u_foldN.x + cy * u_foldN.y - u_foldC;

  if (dEdge <= 0.5 || u_progress <= 0.001 || u_progress >= 0.999) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float r = max(u_radius, 8.0);
  float halfPiR = 1.5707963 * r;
  float phiEdge = min(dEdge, halfPiR) / r;
  float sSil = r * sin(phiEdge);
  float zSil = r * (1.0 - cos(phiEdge));
  float liftFrac = clamp(zSil / r, 0.0, 1.0);

  // 对齐 VERT_PAGE 的透视位移，让接触影贴紧卷轴在屏幕上的实际外缘
  float camDist = max(u_size.x, u_size.y) * 2.55;
  float pScale = camDist / max(camDist - zSil, camDist * 0.35);
  float sSilProj = sSil + (u_foldC + sSil - dot(u_size * 0.5, u_foldN)) * (pScale - 1.0);

  if (d <= sSilProj - 3.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float dist = max(d - sSilProj, 0.0);
  float spread = 0.35 + 0.65 * liftFrac;
  float contact = exp(-dist / ((0.22 * r + 2.5) * spread)) * 0.56;
  float penumbra = exp(-dist / ((0.82 * r + 8.0) * spread)) * 0.44;

  float liftGain = smoothstep(0.0, 0.30, liftFrac);
  float fadeIn = smoothstep(0.0, 0.06, u_progress);
  float fadeOut = 1.0 - smoothstep(0.84, 0.99, u_progress);
  float edgeFeather = smoothstep(sSilProj - 3.0, sSilProj + 1.5, d);

  float alpha = (contact + penumbra) * u_shadowAlpha * liftGain * fadeIn * fadeOut * edgeFeather;
  alpha = clamp(alpha, 0.0, 0.65);
  gl_FragColor = vec4(u_shadowColor * alpha, alpha);
}
`

const VERT_PAGE = `
precision highp float;
attribute vec2 a_unit;

uniform vec2 u_size;
uniform float u_dir;
uniform float u_spineX;
uniform float u_outerX;
uniform float u_foldC;
uniform vec2 u_foldN;
uniform float u_radius;
uniform float u_progress;

varying vec2 v_uv;
varying vec2 v_backUv;
varying vec3 v_normal;
varying float v_d;
varying float v_curlPhi;
varying float v_rowOverhang;
varying vec2 v_leafUnit;

void main() {
  float cx = mix(u_spineX, u_outerX, a_unit.x);
  float cy = a_unit.y * u_size.y;
  v_leafUnit = a_unit;

  float spineFrac = u_spineX / max(u_size.x, 1.0);
  float outerFrac = u_outerX / max(u_size.x, 1.0);
  float texU = (u_dir > 0.0)
    ? mix(spineFrac, outerFrac, a_unit.x)
    : mix(1.0 - spineFrac, 1.0 - outerFrac, a_unit.x);
  v_uv = vec2(texU, a_unit.y);

  // 翻过中线书脊落到对向半页时：dir=+1 外缘落地 bookLeft、书脊在 spineX，故 U 为 1 - a_unit.x
  float backU = (u_dir > 0.0) ? (1.0 - a_unit.x) : a_unit.x;
  v_backUv = vec2(backU, a_unit.y);

  float d = cx * u_foldN.x + cy * u_foldN.y - u_foldC;
  v_d = d;

  float edgeDot = u_outerX * u_foldN.x + cy * u_foldN.y;
  float dEdge = edgeDot - u_foldC;
  float r = max(u_radius, 0.001);
  v_rowOverhang = max(0.0, dEdge - 3.14159265 * r);

  float px = cx;
  float py = cy;
  float pz = 0.0;
  vec3 normalCanon = vec3(0.0, 0.0, 1.0);
  v_curlPhi = 0.0;

  if (d > 0.0) {
    float piR = 3.14159265 * r;
    if (d <= piR) {
      float phi = d / r;
      v_curlPhi = phi;
      float s = r * sin(phi);
      float delta = s - d;
      px = cx + delta * u_foldN.x;
      py = cy + delta * u_foldN.y;
      pz = r * (1.0 - cos(phi));
      normalCanon = normalize(vec3(-sin(phi) * u_foldN.x, -sin(phi) * u_foldN.y, cos(phi)));
    } else {
      v_curlPhi = 3.14159265;
      float past = d - piR;
      float delta = -past - d;
      px = cx + delta * u_foldN.x;
      py = cy + delta * u_foldN.y;
      pz = max(0.0, 2.0 * r - past * 0.025);
      normalCanon = normalize(vec3(0.025 * u_foldN.x, 0.025 * u_foldN.y, -1.0));
    }
  }

  // 末段平滑压平贴合纸面（progress=1 时与底层 DOM 1:1 像素重合）
  pz *= (1.0 - smoothstep(0.90, 1.0, u_progress));

  float screenX = (u_dir > 0.0) ? px : (u_size.x - px);
  float screenY = py;
  v_normal = vec3((u_dir > 0.0) ? normalCanon.x : -normalCanon.x, normalCanon.y, normalCanon.z);

  float camDist = max(u_size.x, u_size.y) * 2.55;
  float scale = camDist / max(camDist - pz, camDist * 0.35);
  vec2 halfSize = u_size * 0.5;
  vec2 proj = halfSize + (vec2(screenX, screenY) - halfSize) * scale;

  vec2 ndc = vec2(proj.x / halfSize.x - 1.0, 1.0 - proj.y / halfSize.y);
  float maxZ = max(2.2 * 48.0, 120.0);
  float ndcZ = 0.85 - clamp(pz / maxZ, 0.0, 1.0) * 1.7;
  gl_Position = vec4(ndc, ndcZ, 1.0);
}
`

const FRAG_PAGE = `
precision highp float;

varying vec2 v_uv;
varying vec2 v_backUv;
varying vec3 v_normal;
varying float v_d;
varying float v_curlPhi;
varying float v_rowOverhang;
varying vec2 v_leafUnit;

uniform sampler2D u_tex;
uniform sampler2D u_backTex;
uniform float u_hasBackTex;
uniform float u_dir;
uniform float u_radius;
uniform float u_progress;
uniform vec3 u_backColor;
uniform vec3 u_shadowColor;
uniform float u_bleed;
uniform float u_isDark;

void main() {
  vec4 frontSample = texture2D(u_tex, v_uv);
  bool isFront = (u_dir > 0.0) ? gl_FrontFacing : !gl_FrontFacing;

  vec3 N = normalize(v_normal);
  if (!isFront) {
    N = -N;
  }

  // 柔和顶前偏左漫反射阅读光 + 纸面环境反弹（wrap lighting），避免暗部发灰发脏
  vec3 L = normalize(vec3(-0.22 * u_dir, -0.30, 0.93));
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 H = normalize(L + V);

  float rawNdotL = dot(N, L);
  float wrap = clamp((rawNdotL + 0.60) / 1.60, 0.0, 1.0);
  wrap = wrap * wrap * (3.0 - 2.0 * wrap);
  float flatWrap = clamp((L.z + 0.60) / 1.60, 0.0, 1.0);
  flatWrap = flatWrap * flatWrap * (3.0 - 2.0 * flatWrap);
  float normWrap = clamp(wrap / max(flatWrap, 0.001), 0.0, 1.0);

  // 丝滑纸纤维光泽：由曲率包络控制，平铺部分零高光以保证与 DOM 无缝衔接
  float specRaw = pow(clamp(dot(N, H), 0.0, 1.0), 4.5);
  float curveMask = sin(clamp(v_curlPhi, 0.0, 3.14159265));

  if (isFront) {
    vec3 col = frontSample.rgb;

    float r = max(u_radius, 8.0);
    float fade = smoothstep(0.0, 0.08, u_progress) * (1.0 - smoothstep(0.86, 1.0, u_progress));

    // 折痕处 C0 连续微弱环境光遮蔽（d=0 两侧平滑衔接，不出现硬边）
    float creasePeak = (u_isDark > 0.5) ? 0.11 : 0.05;
    float creaseAmt = (v_d <= 0.0)
      ? exp(v_d / (0.22 * r + 2.0)) * creasePeak * fade
      : (1.0 - smoothstep(0.0, 0.36, v_curlPhi)) * creasePeak * fade;

    // 悬空纸舌投射到下方平铺旧页的柔和落影（乘法压暗保字迹锐度）
    float flapAmt = 0.0;
    if (v_d <= 0.0 && v_rowOverhang > 0.5 && fade > 0.001) {
      float under = -v_d;
      float edgeDist = under - v_rowOverhang;
      float overhangGain = smoothstep(0.0, 0.45 * r + 4.0, v_rowOverhang);
      float peakFlap = (u_isDark > 0.5) ? 0.22 : 0.09;
      float bodyShadow = (edgeDist <= 0.0)
        ? peakFlap
        : peakFlap * exp(-edgeDist / (0.42 * r + 8.0));
      flapAmt = bodyShadow * overhangGain * fade;
    }

    float totalFlatShadow = clamp(max(creaseAmt, flapAmt) + min(creaseAmt, flapAmt) * 0.30, 0.0, 0.32);
    vec3 flatShadowTint = (u_isDark > 0.5) ? vec3(0.08, 0.09, 0.12) : vec3(0.18, 0.14, 0.09);
    col *= mix(vec3(1.0), flatShadowTint, totalFlatShadow);

    if (v_curlPhi > 0.001) {
      float curveRatio = smoothstep(0.0, 0.55, v_curlPhi);
      float minShade = (u_isDark > 0.5) ? 0.76 : 0.88;
      vec3 curveTint = (u_isDark > 0.5) ? vec3(0.92, 0.94, 1.0) : vec3(0.98, 0.95, 0.90);
      col *= mix(vec3(1.0), mix(curveTint * minShade, vec3(1.0), normWrap), curveRatio * fade);

      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      float specGain = (u_isDark > 0.5) ? 0.08 : 0.075;
      float inkGuard = (u_isDark > 0.5) ? 1.0 : mix(0.24, 1.0, smoothstep(0.25, 0.85, lum));
      col += vec3(1.0, 0.985, 0.95) * (specRaw * curveMask * specGain * inkGuard * fade);
    }

    gl_FragColor = vec4(col, 1.0);
  } else {
    // 纸背优先显示真实正向文字 u_backTex；未就绪或单栏退回透字纸背
    vec3 backBase = (u_hasBackTex > 0.5)
      ? texture2D(u_backTex, v_backUv).rgb
      : mix(u_backColor, frontSample.rgb, u_bleed);

    // 末段归零光照与卷边压暗，让落页瞬间与底层真实书页零色差对齐
    float settleFade = 1.0 - smoothstep(0.82, 0.99, u_progress);
    float minBackShade = (u_isDark > 0.5) ? 0.72 : 0.86;
    vec3 backTint = (u_isDark > 0.5) ? vec3(0.92, 0.94, 1.0) : vec3(0.97, 0.94, 0.89);
    vec3 backCol = backBase * mix(vec3(1.0), mix(backTint * minBackShade, vec3(1.0), normWrap), settleFade);

    // 仅在极窄的卷轴轮廓边缘做轻柔压暗，让翻页侧缘干净利落
    float limb = (1.0 - smoothstep(1.57, 2.15, v_curlPhi)) * ((u_isDark > 0.5) ? 0.08 : 0.045) * settleFade;
    backCol *= (1.0 - limb);

    // 曲面高光柔和落在弧腹上，保护浅色主题黑字不被洗淡
    float backLum = dot(backBase, vec3(0.299, 0.587, 0.114));
    float backSpecGain = (u_isDark > 0.5) ? 0.07 : 0.11;
    float backInkGuard = (u_isDark > 0.5) ? 1.0 : mix(0.22, 1.0, smoothstep(0.25, 0.85, backLum));
    backCol += vec3(1.0, 0.99, 0.96) * (specRaw * curveMask * backSpecGain * backInkGuard * settleFade);

    // 极细外缘切纸线，取消生硬脏边框
    float foreEdge = 1.0 - smoothstep(0.0, 0.0035, 1.0 - v_leafUnit.x);
    backCol *= (1.0 - foreEdge * ((u_isDark > 0.5) ? 0.12 : 0.055) * settleFade);

    gl_FragColor = vec4(backCol, 1.0);
  }
}
`

export interface CurlPose {
  progress: number
  angle: number
  radius: number
  foldC: number
  nx: number
  ny: number
  maxEdgeDot: number
}

interface CurlThemePalette {
  backColor: [number, number, number]
  shadowColor: [number, number, number]
  shadowAlpha: number
  bleed: number
  isDark: number
}

const THEME_PALETTES: Record<ReaderTheme, CurlThemePalette> = {
  light: {
    backColor: [0.965, 0.945, 0.906],
    shadowColor: [0.08, 0.06, 0.04],
    shadowAlpha: 0.28,
    bleed: 0.11,
    isDark: 0
  },
  sepia: {
    backColor: [0.922, 0.875, 0.788],
    shadowColor: [0.09, 0.065, 0.035],
    shadowAlpha: 0.30,
    bleed: 0.12,
    isDark: 0
  },
  dark: {
    backColor: [0.105, 0.114, 0.138],
    shadowColor: [0.01, 0.012, 0.02],
    shadowAlpha: 0.58,
    bleed: 0.18,
    isDark: 1
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function easeOutCubic(t: number): number {
  const k = 1 - t
  return 1 - k * k * k
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

function baseRadiusForWidth(width: number): number {
  return clamp(width * 0.056, 24, 46)
}

function spineMaxDot(spineX: number, height: number, nx: number, ny: number): number {
  return Math.max(spineX * nx, spineX * nx + height * ny)
}

function poseFromProgress(
  progress: number,
  height: number,
  spineX: number,
  outerX: number,
  centerMode: boolean,
  tiltHint: number
): CurlPose {
  const p = clamp(progress, 0, 1)
  const endAngleFade = centerMode ? 1 - smoothstep(0.68, 0.94, p) : 1
  const angle = clamp(tiltHint, -0.34, 0.34) * Math.sin(p * PI) * endAngleFade
  const nx = Math.cos(angle)
  const ny = Math.sin(angle)

  const leafW = Math.max(1, outerX - spineX)
  const bookW = centerMode ? leafW * 2 : leafW
  const rMax = baseRadiusForWidth(bookW)
  const rStartGrow = p < 0.14 ? 8 + (rMax - 8) * (p / 0.14) : rMax
  const rEndShrink = centerMode ? smoothstep(0.76, 1.0, p) : 0
  const r = p <= 0 ? 8 : rStartGrow * (1 - rEndShrink) + 0.001 * rEndShrink

  const dots = [spineX * nx, outerX * nx, spineX * nx + height * ny, outerX * nx + height * ny]
  const minDot = Math.min(...dots)
  const maxDot = Math.max(...dots)

  if (centerMode) {
    const endFold = spineMaxDot(spineX, height, nx, ny)
    const foldC = maxDot - p * (maxDot - endFold)
    return { progress: p, angle, radius: r, foldC, nx, ny, maxEdgeDot: maxDot }
  }

  const span = maxDot - minDot + Math.max(leafW * 0.62, PI * r + 40)
  const foldC = maxDot - p * span
  return { progress: p, angle, radius: r, foldC, nx, ny, maxEdgeDot: maxDot }
}

function solveEdgeArcLength(travelAlongN: number, r: number, maxSpan: number): number {
  if (travelAlongN <= 0.001) return 0
  const piR = PI * r
  if (travelAlongN >= piR) {
    return 0.5 * (travelAlongN + piR)
  }
  let lo = 0
  let hi = piR
  for (let i = 0; i < 12; i++) {
    const mid = 0.5 * (lo + hi)
    const val = mid - r * Math.sin(mid / r)
    if (val < travelAlongN) lo = mid
    else hi = mid
  }
  return clamp(0.5 * (lo + hi), 0, maxSpan)
}

function poseFromPointer(
  pointerX: number,
  pointerY: number,
  grabY: number,
  width: number,
  height: number,
  spineX: number,
  outerX: number,
  centerMode: boolean,
  dir: 1 | -1
): CurlPose {
  const pxCanon = dir === 1 ? pointerX : width - pointerX
  const leafW = Math.max(1, outerX - spineX)
  const bookW = centerMode ? leafW * 2 : leafW
  const maxTravel = centerMode ? bookW * 1.04 : bookW * 1.45
  const travel = clamp(outerX - pxCanon, 0, maxTravel)

  const anchorY = clamp(grabY, 0, height)
  const curY = clamp(pointerY, 0, height)
  const posBias = (curY / Math.max(height, 1) - 0.5) * 0.48
  const dragBias = ((anchorY - curY) / Math.max(height, 1)) * 0.24
  const progressRaw = clamp(travel / Math.max(bookW, 1), 0, 1)
  const endTaper = centerMode
    ? 1 - smoothstep(0.68, 0.96, progressRaw)
    : 1 - clamp((progressRaw - 0.78) / 0.22, 0, 1) * 0.85
  const angle = clamp(posBias + dragBias, -0.32, 0.32) * endTaper

  const nx = Math.cos(angle)
  const ny = Math.sin(angle)

  const rMax = baseRadiusForWidth(bookW)
  const startGrow = clamp(8 + travel * 0.34, 8, rMax)
  const settleShrink = centerMode ? smoothstep(0.76, 1.0, progressRaw) : 0
  const r = startGrow * (1 - settleShrink) + 0.001 * settleShrink

  const grabbedDot = outerX * nx + curY * ny
  const travelAlongN = travel / Math.max(nx, 0.45)
  const maxArc = centerMode ? leafW + PI * r : leafW * 3.5
  const dEdge = solveEdgeArcLength(travelAlongN, r, maxArc)
  const minFold = centerMode ? spineMaxDot(spineX, height, nx, ny) : spineX * nx - leafW * 3.5
  const foldC = Math.max(grabbedDot - dEdge, minFold)

  const maxEdgeDot = Math.max(outerX * nx, outerX * nx + height * ny)
  let progress: number
  if (centerMode) {
    progress = clamp((maxEdgeDot - foldC) / Math.max(maxEdgeDot - minFold, 1), 0, 1)
  } else {
    const minDot = Math.min(spineX * nx, spineX * nx + height * ny)
    const fullSpan = maxEdgeDot - minDot + Math.max(leafW * 0.62, PI * r + 40)
    progress = clamp((maxEdgeDot - foldC) / Math.max(fullSpan, 1), 0, 1)
  }

  return { progress, angle, radius: r, foldC, nx, ny, maxEdgeDot }
}

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function linkProgram(
  gl: WebGLRenderingContext,
  vsSource: string,
  fsSource: string
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource)
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    return null
  }
  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  return program
}

interface GlRendererState {
  gl: WebGLRenderingContext
  baseProg: WebGLProgram
  shadowProg: WebGLProgram
  pageProg: WebGLProgram
  baseAttr: number
  shadowAttr: number
  pageAttr: number
  quadVbo: WebGLBuffer
  meshVbo: WebGLBuffer
  meshIbo: WebGLBuffer
  meshIndexCount: number
  frontTex: WebGLTexture
  backTex: WebGLTexture
  hasBackTex: boolean
  baseLocs: {
    size: WebGLUniformLocation | null
    bounds: WebGLUniformLocation | null
    frontTex: WebGLUniformLocation | null
    dir: WebGLUniformLocation | null
    foldC: WebGLUniformLocation | null
    foldN: WebGLUniformLocation | null
    radius: WebGLUniformLocation | null
    spineX: WebGLUniformLocation | null
    outerX: WebGLUniformLocation | null
    progress: WebGLUniformLocation | null
    shadowColor: WebGLUniformLocation | null
    isDark: WebGLUniformLocation | null
  }
  shadowLocs: {
    size: WebGLUniformLocation | null
    bounds: WebGLUniformLocation | null
    dir: WebGLUniformLocation | null
    foldC: WebGLUniformLocation | null
    foldN: WebGLUniformLocation | null
    radius: WebGLUniformLocation | null
    outerX: WebGLUniformLocation | null
    progress: WebGLUniformLocation | null
    shadowColor: WebGLUniformLocation | null
    shadowAlpha: WebGLUniformLocation | null
  }
  pageLocs: {
    size: WebGLUniformLocation | null
    dir: WebGLUniformLocation | null
    spineX: WebGLUniformLocation | null
    outerX: WebGLUniformLocation | null
    foldC: WebGLUniformLocation | null
    foldN: WebGLUniformLocation | null
    radius: WebGLUniformLocation | null
    tex: WebGLUniformLocation | null
    backTex: WebGLUniformLocation | null
    hasBackTex: WebGLUniformLocation | null
    progress: WebGLUniformLocation | null
    backColor: WebGLUniformLocation | null
    shadowColor: WebGLUniformLocation | null
    bleed: WebGLUniformLocation | null
    isDark: WebGLUniformLocation | null
  }
}

export interface CurlFinishOptions {
  /** px/ms，正值朝翻页完成方向甩出，负值朝取消滑回 */
  velocityPxMs?: number
  minMs?: number
  maxMs?: number
}

interface PooledCurlGl {
  canvas: HTMLCanvasElement
  state: GlRendererState
  inUse: boolean
}

/** 复用单份 WebGL2 上下文与静态着色器/网格缓冲，消除每次翻页重编 Shader 的 ~29ms 停顿 */
let pooledCurlGl: PooledCurlGl | null = null

/** 预热仿真翻页 WebGL 着色器（空闲时可提前编译，首次翻页即零编译延迟） */
export function prewarmPageCurlGl(): void {
  if (pooledCurlGl && !pooledCurlGl.state.gl.isContextLost()) return
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 2
  const state = createGlRendererState(canvas)
  if (state) pooledCurlGl = { canvas, state, inUse: false }
}

function initTexParams(gl: WebGLRenderingContext, unit: number, tex: WebGLTexture): void {
  gl.activeTexture(unit)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
}

function createGlRendererState(canvas: HTMLCanvasElement): GlRendererState | null {
  const attrs: WebGLContextAttributes = {
    alpha: true,
    antialias: true,
    depth: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false
  }
  const gl =
    (canvas.getContext('webgl2', attrs) as WebGLRenderingContext | null) ??
    (canvas.getContext('webgl', attrs) as WebGLRenderingContext | null)
  if (!gl) return null

  const baseProg = linkProgram(gl, VERT_STATIC_QUAD, FRAG_BASE_HALF)
  const shadowProg = linkProgram(gl, VERT_SHADOW, FRAG_SHADOW)
  const pageProg = linkProgram(gl, VERT_PAGE, FRAG_PAGE)
  if (!baseProg || !shadowProg || !pageProg) {
    if (baseProg) gl.deleteProgram(baseProg)
    if (shadowProg) gl.deleteProgram(shadowProg)
    if (pageProg) gl.deleteProgram(pageProg)
    return null
  }

  const quadVbo = gl.createBuffer()
  const meshVbo = gl.createBuffer()
  const meshIbo = gl.createBuffer()
  const frontTex = gl.createTexture()
  const backTex = gl.createTexture()
  if (!quadVbo || !meshVbo || !meshIbo || !frontTex || !backTex) {
    if (quadVbo) gl.deleteBuffer(quadVbo)
    if (meshVbo) gl.deleteBuffer(meshVbo)
    if (meshIbo) gl.deleteBuffer(meshIbo)
    if (frontTex) gl.deleteTexture(frontTex)
    if (backTex) gl.deleteTexture(backTex)
    gl.deleteProgram(baseProg)
    gl.deleteProgram(shadowProg)
    gl.deleteProgram(pageProg)
    return null
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)

  const cols = GRID_COLS
  const rows = GRID_ROWS
  const vertices = new Float32Array((cols + 1) * (rows + 1) * 2)
  let vPtr = 0
  for (let r = 0; r <= rows; r++) {
    const v = r / rows
    for (let c = 0; c <= cols; c++) {
      vertices[vPtr++] = c / cols
      vertices[vPtr++] = v
    }
  }
  const indices = new Uint16Array(cols * rows * 6)
  let iPtr = 0
  const stride = cols + 1
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i00 = r * stride + c
      const i10 = i00 + 1
      const i01 = i00 + stride
      const i11 = i01 + 1
      indices[iPtr++] = i00
      indices[iPtr++] = i01
      indices[iPtr++] = i10
      indices[iPtr++] = i10
      indices[iPtr++] = i01
      indices[iPtr++] = i11
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, meshVbo)
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, meshIbo)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)

  initTexParams(gl, gl.TEXTURE0, frontTex)
  initTexParams(gl, gl.TEXTURE1, backTex)

  return {
    gl,
    baseProg,
    shadowProg,
    pageProg,
    baseAttr: gl.getAttribLocation(baseProg, 'a_unit'),
    shadowAttr: gl.getAttribLocation(shadowProg, 'a_unit'),
    pageAttr: gl.getAttribLocation(pageProg, 'a_unit'),
    quadVbo,
    meshVbo,
    meshIbo,
    meshIndexCount: indices.length,
    frontTex,
    backTex,
    hasBackTex: false,
    baseLocs: {
      size: gl.getUniformLocation(baseProg, 'u_size'),
      bounds: gl.getUniformLocation(baseProg, 'u_bounds'),
      frontTex: gl.getUniformLocation(baseProg, 'u_frontTex'),
      dir: gl.getUniformLocation(baseProg, 'u_dir'),
      foldC: gl.getUniformLocation(baseProg, 'u_foldC'),
      foldN: gl.getUniformLocation(baseProg, 'u_foldN'),
      radius: gl.getUniformLocation(baseProg, 'u_radius'),
      spineX: gl.getUniformLocation(baseProg, 'u_spineX'),
      outerX: gl.getUniformLocation(baseProg, 'u_outerX'),
      progress: gl.getUniformLocation(baseProg, 'u_progress'),
      shadowColor: gl.getUniformLocation(baseProg, 'u_shadowColor'),
      isDark: gl.getUniformLocation(baseProg, 'u_isDark')
    },
    shadowLocs: {
      size: gl.getUniformLocation(shadowProg, 'u_size'),
      bounds: gl.getUniformLocation(shadowProg, 'u_bounds'),
      dir: gl.getUniformLocation(shadowProg, 'u_dir'),
      foldC: gl.getUniformLocation(shadowProg, 'u_foldC'),
      foldN: gl.getUniformLocation(shadowProg, 'u_foldN'),
      radius: gl.getUniformLocation(shadowProg, 'u_radius'),
      outerX: gl.getUniformLocation(shadowProg, 'u_outerX'),
      progress: gl.getUniformLocation(shadowProg, 'u_progress'),
      shadowColor: gl.getUniformLocation(shadowProg, 'u_shadowColor'),
      shadowAlpha: gl.getUniformLocation(shadowProg, 'u_shadowAlpha')
    },
    pageLocs: {
      size: gl.getUniformLocation(pageProg, 'u_size'),
      dir: gl.getUniformLocation(pageProg, 'u_dir'),
      spineX: gl.getUniformLocation(pageProg, 'u_spineX'),
      outerX: gl.getUniformLocation(pageProg, 'u_outerX'),
      foldC: gl.getUniformLocation(pageProg, 'u_foldC'),
      foldN: gl.getUniformLocation(pageProg, 'u_foldN'),
      radius: gl.getUniformLocation(pageProg, 'u_radius'),
      tex: gl.getUniformLocation(pageProg, 'u_tex'),
      backTex: gl.getUniformLocation(pageProg, 'u_backTex'),
      hasBackTex: gl.getUniformLocation(pageProg, 'u_hasBackTex'),
      progress: gl.getUniformLocation(pageProg, 'u_progress'),
      backColor: gl.getUniformLocation(pageProg, 'u_backColor'),
      shadowColor: gl.getUniformLocation(pageProg, 'u_shadowColor'),
      bleed: gl.getUniformLocation(pageProg, 'u_bleed'),
      isDark: gl.getUniformLocation(pageProg, 'u_isDark')
    }
  }
}

/**
 * 单次仿真翻页（点击动画 / 跟手拖拽共用）的画布控制器。
 */
export class PageCurlSurface {
  readonly canvas: HTMLCanvasElement
  readonly width: number
  readonly height: number
  readonly dir: 1 | -1
  readonly columns: 1 | 2
  readonly bookLeft: number
  readonly bookRight: number
  readonly canonLeft: number
  readonly canonRight: number
  readonly spineX: number
  readonly theme: ReaderTheme

  #glState: GlRendererState | null = null
  #ownsGl = false
  #fallbackCtx: CanvasRenderingContext2D | null = null
  #sourceCanvas: HTMLCanvasElement | null = null
  #backCanvas: HTMLCanvasElement | null = null
  #pose: CurlPose
  #rafId = 0
  #dragRafId = 0
  #animResolve: (() => void) | null = null
  #disposed = false
  #drawBaseHalf = true
  #tiltHint: number

  constructor(options: {
    bitmap: ImageBitmap | HTMLCanvasElement
    width: number
    height: number
    dir: 1 | -1
    columns?: 1 | 2
    bookLeft?: number
    bookRight?: number
    theme: ReaderTheme
    grabY?: number
  }) {
    const { bitmap, width, height, dir, columns = 2, theme, grabY } = options
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.dir = dir
    this.columns = columns
    const minBookW = Math.min(4, this.width)
    const rawLeft = Number.isFinite(options.bookLeft) ? (options.bookLeft as number) : 0
    const rawRight = Number.isFinite(options.bookRight) ? (options.bookRight as number) : this.width
    this.bookLeft = clamp(rawLeft, 0, this.width - minBookW)
    this.bookRight = clamp(rawRight, this.bookLeft + minBookW, this.width)
    this.canonLeft = dir === 1 ? this.bookLeft : this.width - this.bookRight
    this.canonRight = dir === 1 ? this.bookRight : this.width - this.bookLeft
    this.spineX = columns === 2 ? (this.canonLeft + this.canonRight) * 0.5 : this.canonLeft
    this.theme = theme

    const yHint = grabY ?? this.height * 0.66
    this.#tiltHint = clamp((yHint / this.height - 0.5) * 0.44, -0.30, 0.30)

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
    const pixelW = Math.max(1, Math.round(this.width * dpr))
    const pixelH = Math.max(1, Math.round(this.height * dpr))

    let canvas: HTMLCanvasElement | null = null
    if (pooledCurlGl && !pooledCurlGl.inUse && !pooledCurlGl.state.gl.isContextLost()) {
      pooledCurlGl.inUse = true
      canvas = pooledCurlGl.canvas
      this.#glState = pooledCurlGl.state
      this.#ownsGl = false
    } else {
      canvas = document.createElement('canvas')
    }

    canvas.className = 'turn__curl-canvas'
    if (canvas.width !== pixelW) canvas.width = pixelW
    if (canvas.height !== pixelH) canvas.height = pixelH
    canvas.style.width = `${this.width}px`
    canvas.style.height = `${this.height}px`
    canvas.style.opacity = '1'
    canvas.style.transition = ''
    canvas.getAnimations?.().forEach((a) => a.cancel())
    this.canvas = canvas

    this.#pose = poseFromProgress(
      0,
      this.height,
      this.spineX,
      this.canonRight,
      this.columns === 2,
      this.#tiltHint
    )

    if (!this.#initWebGL(bitmap)) {
      if (pooledCurlGl?.canvas === canvas) pooledCurlGl.inUse = false
      this.#initFallback2D(bitmap)
    }
    // 只有真正的截图（ImageBitmap）需要显式释放；活 DOM 光栅出来的 canvas 交给调用方回收
    if (typeof ImageBitmap !== 'undefined' && bitmap instanceof ImageBitmap) bitmap.close()
    this.#renderCurrentPose()
  }

  get progress(): number {
    return this.#pose.progress
  }

  /** 上传背面半页真实文字画布（仅双栏中心书脊模式下使用） */
  setBackTexture(source: HTMLCanvasElement | ImageBitmap): void {
    if (this.#disposed || this.columns !== 2) return
    const state = this.#glState
    if (state) {
      const { gl } = state
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, state.backTex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
      state.hasBackTex = true
      this.#renderCurrentPose()
      return
    }
    if (source instanceof HTMLCanvasElement) {
      this.#backCanvas = source
      this.#renderCurrentPose()
    }
  }

  /** 根据光标坐标更新弯曲姿态（rAF 合并同一显示帧内的多次移动） */
  setDragPose(pointerX: number, pointerY: number, grabY: number): number {
    if (this.#disposed) return this.#pose.progress
    this.#cancelAnimation(false)
    this.#pose = poseFromPointer(
      pointerX,
      pointerY,
      grabY,
      this.width,
      this.height,
      this.spineX,
      this.canonRight,
      this.columns === 2,
      this.dir
    )
    this.#tiltHint = this.#pose.angle
    if (!this.#dragRafId) {
      this.#dragRafId = requestAnimationFrame(() => {
        this.#dragRafId = 0
        if (!this.#disposed) this.#renderCurrentPose()
      })
    }
    return this.#pose.progress
  }

  /** 点击触发的一键自然翻页 */
  playClick(durationMs = 460): Promise<void> {
    if (this.#disposed) return Promise.resolve()
    this.#cancelAnimation(true)
    const startTilt = this.#tiltHint
    const startTime = performance.now()
    const centerMode = this.columns === 2

    return new Promise((resolve) => {
      this.#animResolve = resolve
      const step = (now: number): void => {
        if (this.#disposed) {
          this.#finishAnimPromise()
          return
        }
        const t = clamp((now - startTime) / durationMs, 0, 1)
        const eased = easeInOutCubic(t)
        this.#pose = poseFromProgress(
          eased,
          this.height,
          this.spineX,
          this.canonRight,
          centerMode,
          startTilt
        )
        this.#renderCurrentPose()
        if (t >= 1) {
          this.#rafId = 0
          this.#finishAnimPromise()
          return
        }
        this.#rafId = requestAnimationFrame(step)
      }
      this.#rafId = requestAnimationFrame(step)
    })
  }

  /** 松手后从当前姿态顺滑动画到 target (0 弹回原页 / 1 翻过去) */
  animateTo(target: 0 | 1, options: CurlFinishOptions = {}): Promise<void> {
    if (this.#disposed) return Promise.resolve()
    this.#cancelAnimation(true)

    const centerMode = this.columns === 2
    const startPose = { ...this.#pose }
    const endPose =
      target === 1
        ? poseFromProgress(1, this.height, this.spineX, this.canonRight, centerMode, 0)
        : poseFromProgress(
            0,
            this.height,
            this.spineX,
            this.canonRight,
            centerMode,
            startPose.angle
          )

    const distance = Math.abs(target - startPose.progress)
    const speedBoost = clamp(Math.abs(options.velocityPxMs ?? 0) * 140, 0, 120)
    const baseMs = target === 1 ? 340 : 250
    const durationMs = clamp(
      (options.minMs ?? 150) + distance * baseMs - speedBoost,
      options.minMs ?? 140,
      options.maxMs ?? 380
    )

    if (distance < 0.004) {
      this.#pose = endPose
      this.#renderCurrentPose()
      return Promise.resolve()
    }

    const startTime = performance.now()
    return new Promise((resolve) => {
      this.#animResolve = resolve
      const step = (now: number): void => {
        if (this.#disposed) {
          this.#finishAnimPromise()
          return
        }
        const t = clamp((now - startTime) / durationMs, 0, 1)
        const k = easeOutCubic(t)

        const angle = startPose.angle + (endPose.angle - startPose.angle) * k
        const nx = Math.cos(angle)
        const ny = Math.sin(angle)
        const radius = startPose.radius + (endPose.radius - startPose.radius) * k
        const rawFoldC = startPose.foldC + (endPose.foldC - startPose.foldC) * k
        const foldC = centerMode
          ? Math.max(rawFoldC, spineMaxDot(this.spineX, this.height, nx, ny))
          : rawFoldC
        const progress = startPose.progress + (target - startPose.progress) * k
        const maxEdgeDot = Math.max(
          this.canonRight * nx,
          this.canonRight * nx + this.height * ny
        )

        this.#pose = { progress, angle, radius, foldC, nx, ny, maxEdgeDot }
        this.#renderCurrentPose()

        if (t >= 1) {
          this.#rafId = 0
          this.#finishAnimPromise()
          return
        }
        this.#rafId = requestAnimationFrame(step)
      }
      this.#rafId = requestAnimationFrame(step)
    })
  }

  /** 将画布平稳淡出交还给底层实时书页，消除退场瞬间闪烁 */
  dissolveToDom(ms = 40): Promise<void> {
    if (this.#disposed || ms <= 0) return Promise.resolve()
    this.#drawBaseHalf = false
    this.#renderCurrentPose()
    if (typeof this.canvas.animate === 'function') {
      const anim = this.canvas.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: ms,
        easing: 'ease-out',
        fill: 'forwards'
      })
      return new Promise((resolve) => {
        const done = (): void => resolve()
        anim.addEventListener('finish', done, { once: true })
        anim.addEventListener('cancel', done, { once: true })
        window.setTimeout(done, ms + 16)
      })
    }
    this.canvas.style.opacity = '0'
    return Promise.resolve()
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#cancelAnimation(true)
    this.canvas.getAnimations?.().forEach((a) => {
      try {
        a.cancel()
      } catch {
        // ignore
      }
    })

    const glState = this.#glState
    if (glState) {
      if (pooledCurlGl?.state === glState) {
        pooledCurlGl.inUse = false
      } else if (this.#ownsGl) {
        const { gl } = glState
        gl.deleteTexture(glState.frontTex)
        gl.deleteTexture(glState.backTex)
        gl.deleteBuffer(glState.quadVbo)
        gl.deleteBuffer(glState.meshVbo)
        gl.deleteBuffer(glState.meshIbo)
        gl.deleteProgram(glState.baseProg)
        gl.deleteProgram(glState.shadowProg)
        gl.deleteProgram(glState.pageProg)
      }
      this.#glState = null
    }
    this.#sourceCanvas = null
    this.#backCanvas = null
    this.#fallbackCtx = null
    this.canvas.remove()
  }

  #cancelAnimation(resolveExisting: boolean): void {
    if (this.#dragRafId) {
      cancelAnimationFrame(this.#dragRafId)
      this.#dragRafId = 0
    }
    if (this.#rafId) {
      cancelAnimationFrame(this.#rafId)
      this.#rafId = 0
    }
    if (resolveExisting) this.#finishAnimPromise()
  }

  #finishAnimPromise(): void {
    const fn = this.#animResolve
    this.#animResolve = null
    fn?.()
  }

  #initWebGL(bitmap: ImageBitmap | HTMLCanvasElement): boolean {
    let state = this.#glState
    if (!state) {
      state = createGlRendererState(this.canvas)
      if (!state) return false
      this.#glState = state
      if (!pooledCurlGl || pooledCurlGl.state.gl.isContextLost()) {
        pooledCurlGl = { canvas: this.canvas, state, inUse: true }
        this.#ownsGl = false
      } else {
        this.#ownsGl = true
      }
    }

    const { gl } = state
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, state.frontTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, state.backTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([250, 246, 238, 255])
    )
    state.hasBackTex = false
    return true
  }

  #initFallback2D(bitmap: ImageBitmap | HTMLCanvasElement): void {
    const src = document.createElement('canvas')
    src.width = Math.max(1, Math.round(bitmap.width))
    src.height = Math.max(1, Math.round(bitmap.height))
    const sCtx = src.getContext('2d')
    if (sCtx) sCtx.drawImage(bitmap, 0, 0)
    this.#sourceCanvas = src
    this.#fallbackCtx = this.canvas.getContext('2d')
  }

  #renderCurrentPose(): void {
    if (this.#glState) {
      this.#renderWebGL(this.#glState, this.#pose)
    } else if (this.#fallbackCtx && this.#sourceCanvas) {
      this.#render2DFallback(this.#fallbackCtx, this.#sourceCanvas, this.#pose)
    }
  }

  #renderWebGL(state: GlRendererState, pose: CurlPose): void {
    const { gl } = state
    const palette = THEME_PALETTES[this.theme] ?? THEME_PALETTES.light
    const W = this.width
    const H = this.height
    const S = this.spineX
    const outerX = this.canonRight
    const screenSpine = (this.bookLeft + this.bookRight) * 0.5

    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clearDepth(1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.disable(gl.CULL_FACE)

    // Pass 0：双栏模式下对向静止旧半页 + 跨中线纸舌阴影
    if (this.columns === 2 && this.#drawBaseHalf) {
      gl.disable(gl.DEPTH_TEST)
      gl.depthMask(false)
      gl.disable(gl.BLEND)

      gl.useProgram(state.baseProg)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, state.frontTex)
      gl.bindBuffer(gl.ARRAY_BUFFER, state.quadVbo)
      const bAttr = state.baseAttr
      if (bAttr >= 0) {
        gl.enableVertexAttribArray(bAttr)
        gl.vertexAttribPointer(bAttr, 2, gl.FLOAT, false, 0, 0)
      }
      const bl = state.baseLocs
      gl.uniform2f(bl.size, W, H)
      if (this.dir > 0) gl.uniform4f(bl.bounds, this.bookLeft, 0, screenSpine, H)
      else gl.uniform4f(bl.bounds, screenSpine, 0, this.bookRight, H)
      gl.uniform1i(bl.frontTex, 0)
      gl.uniform1f(bl.dir, this.dir)
      gl.uniform1f(bl.foldC, pose.foldC)
      gl.uniform2f(bl.foldN, pose.nx, pose.ny)
      gl.uniform1f(bl.radius, pose.radius)
      gl.uniform1f(bl.spineX, S)
      gl.uniform1f(bl.outerX, outerX)
      gl.uniform1f(bl.progress, pose.progress)
      gl.uniform3f(bl.shadowColor, palette.shadowColor[0], palette.shadowColor[1], palette.shadowColor[2])
      gl.uniform1f(bl.isDark, palette.isDark)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
      if (bAttr >= 0) gl.disableVertexAttribArray(bAttr)
    }

    // Pass 1：翻动半侧底层新露出页面的接触影与柔和半影（严格限制在书页版面内，不溢出到外侧背景）
    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    gl.useProgram(state.shadowProg)
    gl.bindBuffer(gl.ARRAY_BUFFER, state.quadVbo)
    const sAttr = state.shadowAttr
    if (sAttr >= 0) {
      gl.enableVertexAttribArray(sAttr)
      gl.vertexAttribPointer(sAttr, 2, gl.FLOAT, false, 0, 0)
    }
    const sl = state.shadowLocs
    gl.uniform2f(sl.size, W, H)
    if (this.columns === 1) gl.uniform4f(sl.bounds, this.bookLeft, 0, this.bookRight, H)
    else if (this.dir > 0) gl.uniform4f(sl.bounds, screenSpine, 0, this.bookRight, H)
    else gl.uniform4f(sl.bounds, this.bookLeft, 0, screenSpine, H)
    gl.uniform1f(sl.dir, this.dir)
    gl.uniform1f(sl.foldC, pose.foldC)
    gl.uniform2f(sl.foldN, pose.nx, pose.ny)
    gl.uniform1f(sl.radius, pose.radius)
    gl.uniform1f(sl.outerX, outerX)
    gl.uniform1f(sl.progress, pose.progress)
    gl.uniform3f(sl.shadowColor, palette.shadowColor[0], palette.shadowColor[1], palette.shadowColor[2])
    gl.uniform1f(sl.shadowAlpha, palette.shadowAlpha)
    gl.drawArrays(gl.TRIANGLES, 0, 6)
    if (sAttr >= 0) gl.disableVertexAttribArray(sAttr)

    // Pass 2：3D 圆柱弯曲翻页正背面（正面旧页，背面真实正向文字 + 光影）
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(true)
    gl.disable(gl.BLEND)

    gl.useProgram(state.pageProg)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, state.frontTex)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, state.backTex)

    gl.bindBuffer(gl.ARRAY_BUFFER, state.meshVbo)
    const pAttr = state.pageAttr
    if (pAttr >= 0) {
      gl.enableVertexAttribArray(pAttr)
      gl.vertexAttribPointer(pAttr, 2, gl.FLOAT, false, 0, 0)
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, state.meshIbo)

    const pl = state.pageLocs
    gl.uniform2f(pl.size, W, H)
    gl.uniform1f(pl.dir, this.dir)
    gl.uniform1f(pl.spineX, S)
    gl.uniform1f(pl.outerX, outerX)
    gl.uniform1f(pl.foldC, pose.foldC)
    gl.uniform2f(pl.foldN, pose.nx, pose.ny)
    gl.uniform1f(pl.radius, pose.radius)
    gl.uniform1i(pl.tex, 0)
    gl.uniform1i(pl.backTex, 1)
    gl.uniform1f(pl.hasBackTex, state.hasBackTex ? 1 : 0)
    gl.uniform1f(pl.progress, pose.progress)
    gl.uniform3f(pl.backColor, palette.backColor[0], palette.backColor[1], palette.backColor[2])
    gl.uniform3f(pl.shadowColor, palette.shadowColor[0], palette.shadowColor[1], palette.shadowColor[2])
    gl.uniform1f(pl.bleed, palette.bleed)
    gl.uniform1f(pl.isDark, palette.isDark)
    gl.drawElements(gl.TRIANGLES, state.meshIndexCount, gl.UNSIGNED_SHORT, 0)
    if (pAttr >= 0) gl.disableVertexAttribArray(pAttr)
  }

  /** 软件渲染 / 无 WebGL 环境的 2D Canvas 保底（同样以 spineX 为中轴并支持背面画布） */
  #render2DFallback(
    ctx: CanvasRenderingContext2D,
    src: HTMLCanvasElement,
    pose: CurlPose
  ): void {
    const cw = this.canvas.width
    const ch = this.canvas.height
    ctx.clearRect(0, 0, cw, ch)
    ctx.save()
    ctx.scale(cw / this.width, ch / this.height)

    const w = this.width
    const h = this.height
    const s = this.spineX
    const outer = this.canonRight
    const leafW = Math.max(1, outer - s)
    const screenSpine = (this.bookLeft + this.bookRight) * 0.5
    const r = Math.max(0.05, pose.radius)
    const piR = PI * r
    const palette = THEME_PALETTES[this.theme] ?? THEME_PALETTES.light
    const foldX = clamp(pose.foldC, s, outer)
    const scaleX = src.width / w

    if (this.columns === 2 && this.#drawBaseHalf) {
      const dx = this.dir === 1 ? this.bookLeft : screenSpine
      const sx = dx * scaleX
      ctx.drawImage(src, sx, 0, leafW * scaleX, src.height, dx, 0, leafW, h)
    }

    const dEdge = Math.max(0, outer - foldX)
    if (dEdge > 0.5 && pose.progress > 0.01 && pose.progress < 0.99) {
      const phiEdge = Math.min(dEdge, piR * 0.5) / r
      const silX = foldX + r * Math.sin(phiEdge)
      const sX = this.dir === 1 ? silX : w - silX
      const span = r * 1.35
      const fadeEnv =
        smoothstep(0, 0.08, pose.progress) * (1 - smoothstep(0.84, 0.99, pose.progress))
      const grad =
        this.dir === 1
          ? ctx.createLinearGradient(sX, 0, sX + span, 0)
          : ctx.createLinearGradient(sX, 0, sX - span, 0)
      const [sr, sg, sb] = palette.shadowColor.map((v) => Math.round(v * 255))
      const a0 = palette.shadowAlpha * fadeEnv
      grad.addColorStop(0, `rgba(${sr}, ${sg}, ${sb}, ${a0})`)
      grad.addColorStop(0.32, `rgba(${sr}, ${sg}, ${sb}, ${a0 * 0.42})`)
      grad.addColorStop(1, `rgba(${sr}, ${sg}, ${sb}, 0)`)
      ctx.save()
      ctx.beginPath()
      const shadowLeft = this.columns === 1 ? this.bookLeft : this.dir === 1 ? screenSpine : this.bookLeft
      const shadowWidth = this.columns === 1 ? this.bookRight - this.bookLeft : leafW
      ctx.rect(shadowLeft, 0, shadowWidth, h)
      ctx.clip()
      ctx.fillStyle = grad
      if (this.dir === 1) ctx.fillRect(sX, 0, span, h)
      else ctx.fillRect(sX - span, 0, span, h)
      ctx.restore()
    }

    const strips = 40
    const stripW = leafW / strips

    for (let i = 0; i < strips; i++) {
      const cx0 = s + i * stripW
      const cx1 = cx0 + stripW
      const mid = 0.5 * (cx0 + cx1)
      const d = mid - foldX
      const srcX = (this.dir === 1 ? cx0 : w - cx1) * scaleX
      const srcW = stripW * scaleX

      if (d <= 0) {
        const dx = this.dir === 1 ? cx0 : w - cx1
        ctx.drawImage(src, srcX, 0, srcW, src.height, dx, 0, stripW + 0.5, h)
      } else if (d <= piR * 0.5) {
        const phi = d / r
        const compress = Math.max(0.08, Math.cos(phi))
        const px = foldX + r * Math.sin(phi)
        const dw = Math.max(1, stripW * compress)
        const sx = this.dir === 1 ? px - dw * 0.5 : w - px - dw * 0.5
        ctx.drawImage(src, srcX, 0, srcW, src.height, sx, 0, dw + 0.5, h)
        ctx.fillStyle = `rgba(0,0,0,${(phi / PI) * 0.08})`
        ctx.fillRect(sx, 0, dw + 0.5, h)
      } else {
        const sPos = d <= piR ? r * Math.sin(d / r) : piR - d
        const px = foldX + sPos
        const bw = stripW + 0.8
        const sx = this.dir === 1 ? px - bw * 0.5 : w - px - bw * 0.5
        const back = this.#backCanvas
        if (back && leafW > 0) {
          const frac = i / strips
          const bu = this.dir === 1 ? 1 - frac - 1 / strips : frac
          const bSx = clamp(bu, 0, 1 - 1 / strips) * back.width
          ctx.drawImage(back, bSx, 0, back.width / strips, back.height, sx, 0, bw, h)
        } else {
          const [br, bg, bb] = palette.backColor.map((v) => Math.round(v * 255))
          ctx.fillStyle = `rgb(${br}, ${bg}, ${bb})`
          ctx.fillRect(sx, 0, bw, h)
        }
        if (d <= piR) {
          const phi = d / r
          const shade = (1 - smoothstep(PI * 0.5, PI * 0.85, phi)) * 0.1
          if (shade > 0.002) {
            ctx.fillStyle = `rgba(0,0,0,${shade})`
            ctx.fillRect(sx, 0, bw, h)
          }
        }
      }
    }
    ctx.restore()
  }
}
