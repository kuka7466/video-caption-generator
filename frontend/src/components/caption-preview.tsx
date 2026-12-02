"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Monitor,
  Smartphone,
  Square,
  Smartphone as PhonePortrait,
  Sparkles,
  ShieldCheck,
} from "lucide-react";
import { cn } from "~/lib/utils";
import {
  CAPTION_POSITION_MIN,
  CAPTION_POSITION_MAX,
  PREVIEW_STAGE_WIDTHS,
} from "~/lib/caption-styles";
import type {
  CaptionStyleConfig,
  AspectRatio,
  TextAlignment,
  BackgroundMode,
} from "~/types/caption";

interface CaptionPreviewProps {
  style: CaptionStyleConfig;
  position: number;
  onPositionChange: (position: number) => void;
  aspectRatio: AspectRatio;
  detectedRatio?: Exclude<AspectRatio, "auto">;
  onAspectRatioChange: (ratio: AspectRatio) => void;
  wordsPerSegment?: number | null;
  maxLines?: number;
  fontFamily?: string | null;
  fontSizeScale?: number;
  textTransform?: string;
  primaryColorOverride?: string | null;
  highlightColorOverride?: string | null;
  outlineEnabled?: boolean;
  outlineColorOverride?: string | null;
  outlineSizeOverride?: number | null;
  animationTypeOverride?: string | null;
  alignment?: TextAlignment;
  backgroundMode?: BackgroundMode;
  backgroundColor?: string | null;
  backgroundOpacity?: number;
  hookText?: string | null;
  videoFile?: File | null;
}

const POSITION_PRESETS = [
  { label: "Top", value: 80 },
  { label: "Middle", value: 48 },
  { label: "Bottom", value: 12 },
] as const;

const RATIO_OPTIONS: { id: AspectRatio; label: string; icon: React.ReactNode }[] = [
  { id: "auto", label: "Original", icon: <Sparkles className="h-3.5 w-3.5" /> },
  { id: "landscape", label: "16:9", icon: <Monitor className="h-3.5 w-3.5" /> },
  { id: "vertical", label: "9:16", icon: <Smartphone className="h-3.5 w-3.5" /> },
  { id: "square", label: "1:1", icon: <Square className="h-3.5 w-3.5" /> },
  { id: "portrait", label: "4:5", icon: <PhonePortrait className="h-3.5 w-3.5" /> },
];

const SAFE_ZONES = [
  { id: "none", label: "Clean" },
  { id: "tiktok", label: "TikTok" },
  { id: "reels", label: "Reels" },
  { id: "shorts", label: "Shorts" },
] as const;

const ALL_SAMPLE_WORDS = [
  "SAMPLE",
  "TEXT",
  "CAPTIONS",
  "FOR",
  "YOUR",
  "PREVIEW",
  "VIDEO",
  "DEMO",
];

const SAFE_HEX_RE = /^#[0-9a-fA-F]{6}$/;

function sanitizeCssHex(val: string | null | undefined, fallback: string): string {
  if (val && SAFE_HEX_RE.test(val.trim())) return val.trim();
  return fallback;
}

function hexToRgba(hex: string, opacityPct: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const alpha = Math.max(0, Math.min(1, opacityPct / 100));
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}

function sanitizeCssFont(val: string): string {
  return val.replace(/["'\\;{}<>]/g, "").trim() || "Montserrat";
}

function getAnimationClass(animationType: string): string {
  switch (animationType) {
    case "stretch":
      return "animate-caption-stretch";
    case "glitch":
      return "animate-caption-glitch";
    case "slide":
      return "animate-caption-slide";
    case "blur":
      return "animate-caption-blur";
    case "karaoke":
      return "animate-caption-karaoke";
    case "scale":
      return "animate-caption-scale";
    case "bounce":
      return "animate-caption-bounce";
    case "highlight":
    default:
      return "animate-caption-highlight";
  }
}

function buildTextShadow(
  outlineEnabled: boolean,
  outlineColor: string,
  outlineSize: number,
  shadowDepth: number,
): string {
  if (!outlineEnabled || outlineSize <= 0) {
    return `0 ${shadowDepth}px ${shadowDepth * 2}px rgba(0, 0, 0, 0.65)`;
  }
  return [
    `${outlineSize}px ${outlineSize}px 0 ${outlineColor}`,
    `-${outlineSize}px -${outlineSize}px 0 ${outlineColor}`,
    `${outlineSize}px -${outlineSize}px 0 ${outlineColor}`,
    `-${outlineSize}px ${outlineSize}px 0 ${outlineColor}`,
    `0 ${shadowDepth}px ${shadowDepth * 2}px rgba(0, 0, 0, 0.65)`,
  ].join(", ");
}

function transformText(text: string, transform: string): string {
  if (transform === "titlecase") {
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  }
  if (transform === "lowercase") {
    return text.toLowerCase();
  }
  if (transform === "original") {
    return text;
  }
  return text.toUpperCase();
}

export function CaptionPreview({
  style,
  position,
  onPositionChange,
  aspectRatio,
  detectedRatio = "landscape",
  onAspectRatioChange,
  wordsPerSegment = 2,
  maxLines = 2,
  fontFamily,
  fontSizeScale = 1.0,
  textTransform = "uppercase",
  primaryColorOverride,
  highlightColorOverride,
  outlineEnabled = true,
  outlineColorOverride,
  outlineSizeOverride,
  animationTypeOverride,
  alignment = "center",
  backgroundMode = "none",
  backgroundColor = "#000000",
  backgroundOpacity = 75,
  hookText = "",
  videoFile,
}: CaptionPreviewProps) {
  const screenRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const isDraggingRef = useRef(false);
  const [safeZone, setSafeZone] = useState<"none" | "tiktok" | "reels" | "shorts">("none");

  const videoUrl = useMemo(() => {
    if (!videoFile) return null;
    return URL.createObjectURL(videoFile);
  }, [videoFile]);

  useEffect(() => {
    return () => {
      if (videoUrl) {
        URL.revokeObjectURL(videoUrl);
      }
    };
  }, [videoUrl]);

  const activeRatio: Exclude<AspectRatio, "auto"> =
    aspectRatio === "auto" ? detectedRatio : aspectRatio;
  const isLandscape = activeRatio === "landscape";
  const isSquare = activeRatio === "square";
  const isPortrait = activeRatio === "portrait";

  const stageWidth = PREVIEW_STAGE_WIDTHS[activeRatio];
  const refVideoWidth = isLandscape ? 1920 : 1080;
  const ratioScale = stageWidth / refVideoWidth;

  const effectiveAnim =
    animationTypeOverride && animationTypeOverride !== "default"
      ? animationTypeOverride
      : style.animationType;
  const animationClass = getAnimationClass(effectiveAnim);

  const effectivePrimaryColor = sanitizeCssHex(primaryColorOverride, style.primaryColor);
  const effectiveHighlightColor = sanitizeCssHex(highlightColorOverride, style.highlightColor);
  const effectiveOutlineColor = sanitizeCssHex(outlineColorOverride, style.outlineColor);
  const effectiveBgHex = sanitizeCssHex(backgroundColor, "#000000");
  const bgRgba = hexToRgba(effectiveBgHex, backgroundOpacity);

  const rawOutline =
    outlineSizeOverride !== undefined && outlineSizeOverride !== null
      ? outlineSizeOverride
      : style.outlineSize;
  const scaledOutlineSize = Math.max(0.5, Math.round(rawOutline * ratioScale * 10) / 10);
  const scaledShadowDepth = Math.max(1, Math.round(style.shadowDepth * ratioScale * 10) / 10);
  const scaledLetterSpacing = Math.round(style.letterSpacing * ratioScale * 10) / 10;

  const effectiveFont = sanitizeCssFont(
    fontFamily && fontFamily !== "default" ? fontFamily : style.fontName,
  );

  const baseFontPx = style.fontSize * (isLandscape ? 1.15 : 1.0) * ratioScale * fontSizeScale;
  const computedFontSize = Math.max(11, Math.round(baseFontPx * 10) / 10);
  const hookFontPx = Math.max(9, Math.round((isLandscape ? 14 : 11) * 10) / 10);

  const textShadow =
    backgroundMode !== "none"
      ? "none"
      : buildTextShadow(
          outlineEnabled,
          effectiveOutlineColor,
          scaledOutlineSize,
          scaledShadowDepth,
        );

  const wordCount = wordsPerSegment ? Math.max(1, Math.min(8, wordsPerSegment)) : 2;
  const sampleWords = ALL_SAMPLE_WORDS.slice(0, wordCount);

  const lines: string[][] = useMemo(() => {
    if (maxLines === 1 || sampleWords.length <= 2) {
      return [sampleWords];
    }
    const mid = Math.ceil(sampleWords.length / 2);
    return [sampleWords.slice(0, mid), sampleWords.slice(mid)];
  }, [sampleWords, maxLines]);

  const clientYToPosition = useCallback(
    (clientY: number) => {
      if (!screenRef.current) return position;

      const rect = screenRef.current.getBoundingClientRect();
      const relativeY = rect.bottom - clientY;
      const percentage = (relativeY / rect.height) * 100;

      return Math.round(
        Math.max(CAPTION_POSITION_MIN, Math.min(CAPTION_POSITION_MAX, percentage)),
      );
    },
    [position],
  );

  const handleDragStart = useCallback(() => {
    setIsDragging(true);
    isDraggingRef.current = true;
  }, []);

  useEffect(() => {
    const handleDragMove = (e: MouseEvent | TouchEvent) => {
      if (!isDraggingRef.current) return;

      const clientY =
        "touches" in e ? (e.touches[0]?.clientY ?? 0) : e.clientY;

      onPositionChange(clientYToPosition(clientY));
    };

    const handleDragEnd = () => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      setIsDragging(false);
    };

    window.addEventListener("mousemove", handleDragMove);
    window.addEventListener("mouseup", handleDragEnd);
    window.addEventListener("touchmove", handleDragMove);
    window.addEventListener("touchend", handleDragEnd);

    return () => {
      window.removeEventListener("mousemove", handleDragMove);
      window.removeEventListener("mouseup", handleDragEnd);
      window.removeEventListener("touchmove", handleDragMove);
      window.removeEventListener("touchend", handleDragEnd);
    };
  }, [clientYToPosition, onPositionChange]);

  const clampedPos = Math.max(CAPTION_POSITION_MIN, Math.min(CAPTION_POSITION_MAX, position));
  const hintBottom =
    clampedPos > 75
      ? `calc(${clampedPos}% - 22px)`
      : clampedPos < 18
        ? `calc(${clampedPos}% + 26px)`
        : `calc(${clampedPos}% - 18px)`;
  const wordSpacingCss = style.wordSpacing !== 100 ? `${(style.wordSpacing - 100) * 0.04}em` : "normal";

  const dynamicCss = `
    #caption-preview-stage {
      --cp-bottom: ${clampedPos}%;
      --cp-hint-bottom: ${hintBottom};
      --cp-font-weight: ${style.bold ? 700 : 400};
      --cp-font-style: ${style.italic ? "italic" : "normal"};
      --cp-font-size: ${computedFontSize}px;
      --cp-hook-size: ${hookFontPx}px;
      --cp-font-family: "${effectiveFont}", -apple-system, sans-serif;
      --cp-letter-spacing: ${scaledLetterSpacing}px;
      --cp-word-spacing: ${wordSpacingCss};
      --cp-text-shadow: ${textShadow};
      --cp-bg-rgba: ${bgRgba};
      --caption-primary: ${effectivePrimaryColor};
      --caption-highlight: ${effectiveHighlightColor};
    }
  `;

  const stateKey = `${style.id}-${effectiveAnim}-${effectiveFont}-${fontSizeScale}-${textTransform}-${wordCount}-${maxLines}-${outlineEnabled}-${scaledOutlineSize}-${effectiveOutlineColor}-${effectivePrimaryColor}-${effectiveHighlightColor}-${activeRatio}-${alignment}-${backgroundMode}-${bgRgba}`;

  const alignTrackClass =
    alignment === "left"
      ? "items-start text-left"
      : alignment === "right"
        ? "items-end text-right"
        : "items-center text-center";

  const alignRowClass =
    alignment === "left"
      ? "justify-start"
      : alignment === "right"
        ? "justify-end"
        : "justify-center";

  return (
    <div id="caption-preview-stage" className="flex w-full flex-col items-center gap-3">
      <style>{dynamicCss}</style>

      <div className="flex flex-wrap items-center justify-center gap-1 rounded-xl border border-border bg-muted/40 p-1">
        {RATIO_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => onAspectRatioChange(opt.id)}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-all duration-150",
              aspectRatio === opt.id
                ? "bg-white text-gray-900 shadow-xs dark:bg-gray-800 dark:text-white"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        ))}
      </div>

      {!isLandscape && (
        <div className="flex items-center gap-1.5 text-[11px]">
          <ShieldCheck className="h-3.5 w-3.5 text-[#459F94]" />
          <span className="text-muted-foreground">Safe Zone:</span>
          {SAFE_ZONES.map((zone) => (
            <button
              key={zone.id}
              type="button"
              onClick={() => setSafeZone(zone.id)}
              className={cn(
                "cursor-pointer rounded-md px-2 py-0.5 font-medium transition-colors",
                safeZone === zone.id
                  ? "bg-[#459F94]/15 text-[#459F94]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {zone.label}
            </button>
          ))}
        </div>
      )}

      <div
        className={cn(
          "relative mx-auto rounded-[1.8rem] bg-gray-900 p-1.5 shadow-2xl ring-1 ring-gray-700 transition-all duration-300",
          isLandscape && "desktop-mockup-frame",
          !isLandscape && !isSquare && !isPortrait && "phone-mockup-frame",
          isSquare && "square-mockup-frame",
          isPortrait && "portrait-mockup-frame",
        )}
      >
        {!isLandscape && (
          <div className="absolute top-3 left-1/2 z-10 h-4 w-16 -translate-x-1/2 rounded-lg bg-black ring-1 ring-gray-800" />
        )}
        {isLandscape && (
          <div className="flex items-center gap-1.5 border-b border-gray-800 px-3 py-1.5">
            <div className="h-2 w-2 rounded-full bg-red-500/80" />
            <div className="h-2 w-2 rounded-full bg-yellow-500/80" />
            <div className="h-2 w-2 rounded-full bg-green-500/80" />
            <span className="ml-2 text-[10px] text-gray-400">
              {aspectRatio === "auto" ? "Original Video" : "16:9 Landscape Export"}
            </span>
          </div>
        )}

        <div
          className={cn(
            "relative overflow-hidden rounded-[1.4rem] bg-black transition-all duration-300",
            isLandscape && "desktop-mockup-screen",
            !isLandscape && !isSquare && !isPortrait && "phone-mockup-screen",
            isSquare && "square-mockup-screen",
            isPortrait && "portrait-mockup-screen",
          )}
        >
          <div ref={screenRef} className="relative h-full w-full overflow-hidden">
            {videoUrl ? (
              <video
                src={videoUrl}
                autoPlay
                loop
                muted
                playsInline
                className="absolute inset-0 h-full w-full object-cover"
              />
            ) : (
              <>
                <div className="absolute inset-0 overflow-hidden">
                  <div className="absolute -inset-4 scale-110 bg-gradient-to-br from-indigo-900/60 via-purple-950/80 to-slate-950 blur-sm" />
                  <div className="animate-pulse absolute top-1/4 left-1/3 h-28 w-28 rounded-lg bg-[#459F94]/30 blur-xl" />
                  <div className="absolute right-1/4 bottom-1/3 h-32 w-32 rounded-lg bg-[#EDB118]/25 blur-xl" />
                </div>
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/30" />
              </>
            )}

            {/* Opening Hook Banner Preview */}
            {hookText && hookText.trim() && (
              <div className="pointer-events-none absolute top-7 inset-x-3 z-10 flex justify-center">
                <div className="caption-hook-banner text-center">
                  {hookText.trim()}
                </div>
              </div>
            )}

            {/* Draggable Caption Overlay */}
            <div
              className={cn(
                "caption-overlay-track absolute inset-x-0 flex flex-col justify-center px-3 transition-[bottom] duration-75",
                alignTrackClass,
                "touch-none select-none",
                isDragging ? "cursor-grabbing" : "cursor-grab",
              )}
              onMouseDown={handleDragStart}
              onTouchStart={handleDragStart}
            >
              <div
                key={stateKey}
                className={cn(
                  "caption-text-stage pointer-events-none flex flex-col leading-tight",
                  alignTrackClass,
                  backgroundMode === "box" && "caption-box-backdrop",
                )}
              >
                {lines.map((lineWords, lineIdx) => {
                  const wordOffset = lineIdx > 0 && lines[0] ? lines[0].length : 0;
                  return (
                    <div key={lineIdx} className={cn("flex flex-wrap gap-x-1.5", alignRowClass)}>
                      {lineWords.map((word, i) => {
                        const globalIdx = Math.min(7, wordOffset + i);
                        const displayWord = transformText(word, textTransform);
                        return (
                          <span
                            key={`${word}-${globalIdx}`}
                            className={cn(
                              animationClass,
                              `caption-stagger-${globalIdx}`,
                              backgroundMode === "pill" && globalIdx === 0 && "caption-pill-active",
                            )}
                          >
                            {displayWord}
                          </span>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>

            {!isLandscape && safeZone !== "none" && (
              <div className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-between p-2.5">
                <div className="rounded border border-dashed border-red-500/50 bg-red-500/15 px-2 py-1 text-center text-[8px] font-bold tracking-wider text-red-200">
                  {safeZone === "tiktok"
                    ? "TIKTOK TOP BAR"
                    : safeZone === "reels"
                      ? "REELS HEADER"
                      : "SHORTS TOP BAR"}
                </div>
                <div className="flex flex-1 items-center justify-end pr-1">
                  <div className="rounded border border-dashed border-red-500/50 bg-red-500/15 p-1 text-right text-[7px] font-bold text-red-200">
                    ACTIONS
                  </div>
                </div>
                <div className="rounded border border-dashed border-red-500/50 bg-red-500/15 px-2 py-1 text-center text-[8px] font-bold tracking-wider text-red-200">
                  {safeZone === "tiktok"
                    ? "TIKTOK CAPTION & AUDIO"
                    : safeZone === "reels"
                      ? "REELS DESCRIPTION"
                      : "SHORTS TITLE"}
                </div>
              </div>
            )}

            {!isDragging && (
              <div className="caption-drag-hint pointer-events-none absolute inset-x-0 text-center text-[9px] font-medium text-white/75 drop-shadow-md">
                Drag caption ({clampedPos}%)
              </div>
            )}

            {!isLandscape && (
              <div className="absolute bottom-1.5 left-1/2 h-1 w-20 -translate-x-1/2 rounded-lg bg-white/40" />
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        {POSITION_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => onPositionChange(preset.value)}
            className={cn(
              "cursor-pointer rounded-lg border px-3 py-1 text-xs font-medium transition-all duration-150",
              position === preset.value
                ? "border-[#459F94] bg-[#459F94]/10 text-[#459F94]"
                : "border-border text-muted-foreground hover:border-[#459F94]/50",
            )}
          >
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
}
