import configJson from "./caption-styles.config.json";
import type { AspectRatio, CaptionStyle, CaptionStyleConfig } from "~/types/caption";

const REFERENCE_VIDEO_WIDTH = 1080;

// Matches CSS frame inner widths in globals.css for accurate 1:1 preview scaling
export const PREVIEW_STAGE_WIDTHS: Record<Exclude<AspectRatio, "auto">, number> = {
  vertical: 208,
  portrait: 228,
  square: 268,
  landscape: 428,
};

function buildStyleConfigs(): Record<CaptionStyle, CaptionStyleConfig> {
  const styles = configJson.styles as Record<string, Record<string, unknown>>;
  const result: Record<string, CaptionStyleConfig> = {};
  const defaultScale = PREVIEW_STAGE_WIDTHS.vertical / REFERENCE_VIDEO_WIDTH;

  for (const [id, raw] of Object.entries(styles)) {
    const fontSize = raw.fontSize as number;
    const outlineSize = raw.outlineSize as number;
    const shadowDepth = raw.shadowDepth as number;
    const letterSpacing = raw.letterSpacing as number;

    result[id] = {
      ...(raw as unknown as CaptionStyleConfig),
      previewFontSize: Math.round(fontSize * defaultScale * 10) / 10,
      previewOutlineSize: Math.round(outlineSize * defaultScale * 10) / 10,
      previewShadowDepth: Math.round(shadowDepth * defaultScale * 10) / 10,
      previewLetterSpacing: Math.round(letterSpacing * defaultScale * 10) / 10,
    };
  }

  return result as Record<CaptionStyle, CaptionStyleConfig>;
}

export const CAPTION_STYLES: CaptionStyle[] = [
  "hormozi",
  "mrbeast",
  "karaoke",
  "minimal",
  "bounce",
  "classic",
  "cyberpunk",
  "aliabdaal",
  "cinematic",
  "spotlight",
  "retrowave",
];

export const CAPTION_STYLE_CONFIGS = buildStyleConfigs();

export const DEFAULT_CAPTION_STYLE: CaptionStyle = "hormozi";
export const DEFAULT_CAPTION_POSITION = 10;

export const CAPTION_POSITION_MIN = 5;
export const CAPTION_POSITION_MAX = 88;
