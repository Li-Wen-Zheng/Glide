import React from "react";
import { Composition } from "remotion";
import { GlidePromo } from "./GlidePromo";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="GlidePromo"
        component={GlidePromo}
        durationInFrames={1620}
        fps={30}
        width={1920}
        height={1080}
      />
    </>
  );
};
