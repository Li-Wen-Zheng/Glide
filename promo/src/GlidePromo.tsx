import React from "react";
import { AbsoluteFill, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import "./fonts";
import { AudioTrack } from "./AudioTrack";
import { BeatProgressBar } from "./components/Primitives";
import { Scene01ColdOpen } from "./scenes/Scene01ColdOpen";
import { Scene02HeroReveal } from "./scenes/Scene02HeroReveal";
import { Scene03LibraryThemes } from "./scenes/Scene03LibraryThemes";
import { Scene04ImmersiveReader } from "./scenes/Scene04ImmersiveReader";
import { Scene05OfflineDict } from "./scenes/Scene05OfflineDict";
import { Scene06AiCompanion } from "./scenes/Scene06AiCompanion";
import { Scene07VoiceTTS } from "./scenes/Scene07VoiceTTS";
import { Scene08FsrsReview } from "./scenes/Scene08FsrsReview";
import { Scene09LocalHeatmap } from "./scenes/Scene09LocalHeatmap";
import { Scene10RapidMontage } from "./scenes/Scene10RapidMontage";
import { Scene11Outro } from "./scenes/Scene11Outro";
import { COLORS, SCENES } from "./theme";

const ProgressOverlay: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  return <BeatProgressBar frame={frame} totalFrames={durationInFrames} />;
};

export const GlidePromo: React.FC = () => {
  return (
    <AbsoluteFill style={{ backgroundColor: COLORS.nightBg }}>
      {/* Master genny soundtrack + 41 beat-locked SFX cues */}
      <AudioTrack />

      {/* 11 beat-locked scenes (120 BPM @ 30fps, 1620 frames = 54.0s) */}
      <Sequence
        name={SCENES.coldOpen.name}
        from={SCENES.coldOpen.from}
        durationInFrames={SCENES.coldOpen.duration}
      >
        <Scene01ColdOpen />
      </Sequence>

      <Sequence
        name={SCENES.heroReveal.name}
        from={SCENES.heroReveal.from}
        durationInFrames={SCENES.heroReveal.duration}
      >
        <Scene02HeroReveal />
      </Sequence>

      <Sequence
        name={SCENES.libraryThemes.name}
        from={SCENES.libraryThemes.from}
        durationInFrames={SCENES.libraryThemes.duration}
      >
        <Scene03LibraryThemes />
      </Sequence>

      <Sequence
        name={SCENES.immersiveReader.name}
        from={SCENES.immersiveReader.from}
        durationInFrames={SCENES.immersiveReader.duration}
      >
        <Scene04ImmersiveReader />
      </Sequence>

      <Sequence
        name={SCENES.offlineDict.name}
        from={SCENES.offlineDict.from}
        durationInFrames={SCENES.offlineDict.duration}
      >
        <Scene05OfflineDict />
      </Sequence>

      <Sequence
        name={SCENES.aiCompanion.name}
        from={SCENES.aiCompanion.from}
        durationInFrames={SCENES.aiCompanion.duration}
      >
        <Scene06AiCompanion />
      </Sequence>

      <Sequence
        name={SCENES.voiceTts.name}
        from={SCENES.voiceTts.from}
        durationInFrames={SCENES.voiceTts.duration}
      >
        <Scene07VoiceTTS />
      </Sequence>

      <Sequence
        name={SCENES.fsrsReview.name}
        from={SCENES.fsrsReview.from}
        durationInFrames={SCENES.fsrsReview.duration}
      >
        <Scene08FsrsReview />
      </Sequence>

      <Sequence
        name={SCENES.localHeatmap.name}
        from={SCENES.localHeatmap.from}
        durationInFrames={SCENES.localHeatmap.duration}
      >
        <Scene09LocalHeatmap />
      </Sequence>

      <Sequence
        name={SCENES.rapidMontage.name}
        from={SCENES.rapidMontage.from}
        durationInFrames={SCENES.rapidMontage.duration}
      >
        <Scene10RapidMontage />
      </Sequence>

      <Sequence
        name={SCENES.outro.name}
        from={SCENES.outro.from}
        durationInFrames={SCENES.outro.duration}
      >
        <Scene11Outro />
      </Sequence>

      <ProgressOverlay />
    </AbsoluteFill>
  );
};
