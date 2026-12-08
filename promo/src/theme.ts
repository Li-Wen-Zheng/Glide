import { Easing, interpolate } from "remotion";

export const VIDEO = {
  width: 1920,
  height: 1080,
  fps: 30,
  bpm: 120,
  beat: 15, // 0.5s per beat at 30fps
  bar: 60, // 2.0s per bar at 30fps
  totalBars: 27,
  totalFrames: 1620, // 54.0s exact match to music.wav
} as const;

export const COLORS = {
  // Warm editorial paper (signature Glide theme)
  paperBg: "#f6efe2",
  paper: "#fbf7ef",
  paperRaised: "#fffdf8",
  paperSunken: "#efe6d5",
  sepiaBg: "#efe5d2",
  line: "#e2d4bc",
  lineStrong: "#ceb999",

  // Ink
  ink: "#1c1f26",
  inkSoft: "#5c564d",
  inkFaint: "#8f8679",

  // Obsidian night reading
  nightBg: "#12110f",
  nightSurface: "#1b1916",
  nightCard: "#23201c",
  nightLine: "rgba(247, 241, 228, 0.12)",
  nightInk: "#f7f1e4",
  nightSoft: "#b9b0a1",

  // Signature Glide accents
  terracotta: "#a94f2b",
  terracottaBright: "#c86036",
  terracottaSoft: "#f8e4d8",
  gold: "#d9a441",
  goldBright: "#f1c25e",
  goldSoft: "#fbefd5",
  goldGlow: "rgba(217, 164, 65, 0.38)",
  jade: "#3f7a5f",
  jadeBright: "#5aa682",
  jadeSoft: "#e2efe8",
} as const;

export const SCENES = {
  coldOpen: { from: 0, duration: 120, name: "01 Cold Open" },
  heroReveal: { from: 120, duration: 120, name: "02 Hero Reveal" },
  libraryThemes: { from: 240, duration: 120, name: "03 Library & Themes" },
  immersiveReader: { from: 360, duration: 120, name: "04 Immersive Reader" },
  offlineDict: { from: 480, duration: 120, name: "05 Offline Dictionary" },
  aiCompanion: { from: 600, duration: 240, name: "06 AI & Companion Window" },
  voiceTts: { from: 840, duration: 120, name: "07 Voice & Word-by-Word TTS" },
  fsrsReview: { from: 960, duration: 120, name: "08 FSRS Review & Trace Back" },
  localHeatmap: { from: 1080, duration: 120, name: "09 Local-First & Heatmap" },
  rapidMontage: { from: 1200, duration: 240, name: "10 Rapid Feature Montage" },
  outro: { from: 1440, duration: 180, name: "11 Outro Brand Lockup" },
} as const;

export const EASE = {
  outExpo: Easing.bezier(0.16, 1, 0.3, 1),
  outQuint: Easing.bezier(0.22, 1, 0.36, 1),
  inOutCubic: Easing.bezier(0.65, 0, 0.35, 1),
  overshoot: Easing.bezier(0.34, 1.38, 0.64, 1),
  snappy: Easing.bezier(0.2, 0.9, 0.25, 1),
};

export const clamp = {
  extrapolateLeft: "clamp" as const,
  extrapolateRight: "clamp" as const,
};

/**
 * Beat-locked energy pulse (1.0 right on each quarter-note beat, decaying smoothly).
 */
export function beatEnergy(frame: number, beatFrames = VIDEO.beat): number {
  const pos = ((frame % beatFrames) + beatFrames) % beatFrames;
  return interpolate(pos, [0, 3, beatFrames], [1, 0.45, 0], clamp);
}

/**
 * Crisp ease-out progress from 0 to 1 over [start, start + dur].
 */
export function enter(
  frame: number,
  start: number,
  dur = 18,
  easing = EASE.outExpo
): number {
  return interpolate(frame, [start, start + dur], [0, 1], {
    ...clamp,
    easing,
  });
}

/**
 * Clean exit fade near the end of a scene.
 */
export function sceneEnvelope(
  frame: number,
  duration: number,
  fadeIn = 6,
  fadeOut = 8
): number {
  const inOpacity =
    fadeIn <= 0 ? 1 : interpolate(frame, [0, fadeIn], [0, 1], clamp);
  const outOpacity =
    fadeOut <= 0
      ? 1
      : interpolate(frame, [duration - fadeOut, duration], [1, 0], clamp);
  return Math.min(inOpacity, outOpacity);
}
