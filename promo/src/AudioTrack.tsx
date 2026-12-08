import React from "react";
import { Audio } from "@remotion/media";
import { staticFile } from "remotion";

type SfxCue = {
  readonly id: string;
  readonly from: number;
  readonly file: string;
  readonly volume: number;
};

/**
 * Precision beat-synced sound effects (all synthesized offline via genny).
 * Master grid: 120 BPM @ 30fps -> 15 frames/beat, 60 frames/bar.
 */
const SFX_CUES: readonly SfxCue[] = [
  // Scene 01 (Cold open: bar 2 beat flashes building into bar 3 drop)
  { id: "s01-tick-1", from: 60, file: "audio/sfx/tick.wav", volume: 0.42 },
  { id: "s01-tick-2", from: 75, file: "audio/sfx/tick.wav", volume: 0.46 },
  { id: "s01-tick-3", from: 90, file: "audio/sfx/click.wav", volume: 0.50 },
  { id: "s01-tick-4", from: 105, file: "audio/sfx/pop.wav", volume: 0.48 },

  // Scene 02 (Hero drop + book spread reveal)
  { id: "s02-drop", from: 120, file: "audio/sfx/impact.wav", volume: 0.54 },
  { id: "s02-spread", from: 174, file: "audio/sfx/page.wav", volume: 0.46 },

  // Scene 03 (Library format pills + 3-theme diagonal wipes)
  { id: "s03-in", from: 240, file: "audio/sfx/whoosh.wav", volume: 0.34 },
  { id: "s03-sepia", from: 280, file: "audio/sfx/swoosh.wav", volume: 0.38 },
  { id: "s03-dark", from: 312, file: "audio/sfx/swoosh.wav", volume: 0.38 },

  // Scene 04 (Immersive reader page turn + notes panel pop)
  { id: "s04-turn-1", from: 362, file: "audio/sfx/page.wav", volume: 0.52 },
  { id: "s04-turn-2", from: 404, file: "audio/sfx/page.wav", volume: 0.52 },
  { id: "s04-notes", from: 432, file: "audio/sfx/pop.wav", volume: 0.44 },

  // Scene 05 (91,429 offline dictionary lookup + occurrences expand)
  { id: "s05-in", from: 480, file: "audio/sfx/whoosh.wav", volume: 0.32 },
  { id: "s05-popup", from: 502, file: "audio/sfx/pop.wav", volume: 0.46 },
  { id: "s05-occ", from: 538, file: "audio/sfx/click.wav", volume: 0.48 },
  { id: "s05-chime", from: 552, file: "audio/sfx/chime.wav", volume: 0.34 },

  // Scene 06A (Free zero-key translation + AI deep reading)
  { id: "s06a-in", from: 600, file: "audio/sfx/impact.wav", volume: 0.40 },
  { id: "s06a-type", from: 620, file: "audio/sfx/typing.wav", volume: 0.42 },
  { id: "s06a-sparkle", from: 686, file: "audio/sfx/sparkle.wav", volume: 0.28 },

  // Scene 06B (Magnetic companion window snap)
  { id: "s06b-in", from: 720, file: "audio/sfx/whoosh.wav", volume: 0.32 },
  { id: "s06b-snap", from: 766, file: "audio/sfx/click.wav", volume: 0.56 },
  { id: "s06b-lock", from: 772, file: "audio/sfx/chime.wav", volume: 0.36 },

  // Scene 07 (44,226 offline voice + word-by-word TTS)
  { id: "s07-in", from: 840, file: "audio/sfx/whoosh_down.wav", volume: 0.34 },
  { id: "s07-chime", from: 892, file: "audio/sfx/chime.wav", volume: 0.28 },

  // Scene 08 (FSRS 3D flip card + trace back)
  { id: "s08-in", from: 960, file: "audio/sfx/whoosh.wav", volume: 0.30 },
  { id: "s08-flip", from: 1002, file: "audio/sfx/flip.wav", volume: 0.65 },
  { id: "s08-trace", from: 1034, file: "audio/sfx/chime.wav", volume: 0.36 },

  // Scene 09 (Local-first heatmap breakdown)
  { id: "s09-in", from: 1080, file: "audio/sfx/whoosh_down.wav", volume: 0.36 },
  { id: "s09-sparkle", from: 1094, file: "audio/sfx/sparkle.wav", volume: 0.34 },

  // Scene 10A (Rapid-fire 1-second stat slams)
  { id: "s10-slam-1", from: 1200, file: "audio/sfx/impact.wav", volume: 0.44 },
  { id: "s10-slam-2", from: 1230, file: "audio/sfx/swoosh.wav", volume: 0.42 },
  { id: "s10-slam-3", from: 1260, file: "audio/sfx/swoosh.wav", volume: 0.42 },
  { id: "s10-slam-4", from: 1290, file: "audio/sfx/swoosh.wav", volume: 0.42 },

  // Scene 10B (Explosive 6-card feature bento assembly on every beat)
  { id: "s10-bento-1", from: 1320, file: "audio/sfx/pop.wav", volume: 0.36 },
  { id: "s10-bento-2", from: 1335, file: "audio/sfx/pop.wav", volume: 0.36 },
  { id: "s10-bento-3", from: 1350, file: "audio/sfx/pop.wav", volume: 0.36 },
  { id: "s10-bento-4", from: 1365, file: "audio/sfx/click.wav", volume: 0.38 },
  { id: "s10-bento-5", from: 1380, file: "audio/sfx/click.wav", volume: 0.38 },
  { id: "s10-bento-6", from: 1395, file: "audio/sfx/chime.wav", volume: 0.36 },

  // Scene 11 (Grand brand outro lockup)
  { id: "s11-drop", from: 1440, file: "audio/sfx/impact.wav", volume: 0.56 },
  { id: "s11-shimmer", from: 1468, file: "audio/sfx/sparkle.wav", volume: 0.36 },
];

export const AudioTrack: React.FC = () => {
  return (
    <>
      <Audio
        name="Master Soundtrack (genny)"
        src={staticFile("audio/music.wav")}
        volume={0.86}
      />
      {SFX_CUES.map((cue) => (
        <Audio
          key={cue.id}
          name={cue.id}
          from={cue.from}
          src={staticFile(cue.file)}
          volume={cue.volume}
        />
      ))}
    </>
  );
};
