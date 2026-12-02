"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Download,
  Trash2,
  Loader2,
  FileText,
  Subtitles,
  Video,
  Edit3,
  RefreshCw,
  Clock,
  AlertCircle,
  Sparkles,
  Palette,
  Split,
  Merge,
  Plus,
  X,
  Eye,
  Film,
  FileCode2,
} from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import {
  deleteCaptionJob,
  getJobTranscript,
  rerenderCaptionJob,
} from "~/actions/captions";
import { CAPTION_STYLES, CAPTION_STYLE_CONFIGS } from "~/lib/caption-styles";
import { clientEnv } from "~/lib/env";
import { formatDuration, formatBytes, cn } from "~/lib/utils";
import type {
  BackgroundMode,
  CaptionJob,
  CaptionStyle,
  ExportQuality,
  StyleSettingsPayload,
  TextAlignment,
} from "~/types/caption";

interface CaptionResultViewerProps {
  job: CaptionJob;
}

interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}

interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  words: TranscriptWord[];
}

interface TranscriptData {
  language: string;
  segments: TranscriptSegment[];
}

type TranscriptLoadState = "loading" | "loaded" | "unavailable";

const EMPHASIS_TAGS = ["gold", "cyan", "pink", "green", "red"] as const;
const EMPHASIS_TAG_RE = /^<(gold|cyan|pink|green|red)>(.*)<\/\1>$/i;
const ANY_EMPHASIS_RE = /<\/?(gold|cyan|pink|green|red)>/gi;
const SAFE_HEX_RE = /^#[0-9a-fA-F]{6}$/;

const POWER_STOPWORDS = new Set([
  "the", "and", "that", "this", "with", "from", "your", "have", "what",
  "when", "where", "they", "them", "will", "would", "there", "their",
  "about", "which", "into", "just", "like", "then", "than", "also",
]);

const FONT_OPTIONS = [
  { id: "default", label: "Style Default" },
  { id: "Montserrat", label: "Montserrat" },
  { id: "Bebas Neue", label: "Bebas Neue" },
  { id: "Anton", label: "Anton" },
  { id: "Outfit", label: "Outfit" },
  { id: "Inter", label: "Inter" },
  { id: "Poppins", label: "Poppins" },
  { id: "Cinzel", label: "Cinzel" },
  { id: "Bangers", label: "Bangers" },
];

const ANIMATION_OPTIONS = [
  { value: "default", label: "Style Default" },
  { value: "stretch", label: "Kinetic Stretch & Snap" },
  { value: "glitch", label: "Glitch RGB Aberration" },
  { value: "slide", label: "Smooth Slide Reveal" },
  { value: "blur", label: "Motion Blur Focus" },
  { value: "bounce", label: "Spring Bounce" },
  { value: "scale", label: "Scale Pop" },
  { value: "highlight", label: "Word Highlight" },
  { value: "karaoke", label: "Karaoke Color Fill" },
];

function extractTag(word: string): { tag: string | null; plain: string } {
  const match = word.match(EMPHASIS_TAG_RE);
  if (match) {
    return {
      tag: match[1].toLowerCase(),
      plain: match[2].replace(ANY_EMPHASIS_RE, ""),
    };
  }
  return { tag: null, plain: word.replace(ANY_EMPHASIS_RE, "") };
}

function hexToRgba(hex: string, opacityPct: number): string {
  const clean = SAFE_HEX_RE.test(hex) ? hex.replace("#", "") : "000000";
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const alpha = Math.max(0, Math.min(1, opacityPct / 100));
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}

function formatProcessingTime(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatDate(dateString: string): string {
  return new Date(dateString).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSeconds(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(2);
  return `${mins.toString().padStart(2, "0")}:${secs.padStart(5, "0")}`;
}

function buildDefaultSettings(job: CaptionJob): StyleSettingsPayload {
  return {
    captionStyle: job.captionStyle || "hormozi",
    captionPosition: job.captionPosition ?? 10,
    alignment: (job.alignment as TextAlignment) || "center",
    wordsPerSegment: 2,
    maxLines: 2,
    fontFamily: job.fontFamily || "default",
    fontSizeScale: 1.0,
    textTransform: "uppercase",
    primaryColor: "",
    highlightColor: "",
    outlineEnabled: true,
    outlineColor: "",
    outlineSize: null,
    animationType: job.animationType || "default",
    aspectRatio: (job.aspectRatio as StyleSettingsPayload["aspectRatio"]) || "auto",
    backgroundMode: (job.backgroundMode as BackgroundMode) || "none",
    backgroundColor: "#000000",
    backgroundOpacity: 75,
    hookText: "",
    hookDuration: 3.0,
    exportQuality: (job.exportQuality as ExportQuality) || "studio",
  };
}

export function CaptionResultViewer({ job }: CaptionResultViewerProps) {
  const router = useRouter();
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRerendering, setIsRerendering] = useState(false);
  const [transcript, setTranscript] = useState<TranscriptData | null>(null);
  const [transcriptState, setTranscriptState] =
    useState<TranscriptLoadState>("loading");
  const [styleSettings, setStyleSettings] = useState<StyleSettingsPayload>(() =>
    buildDefaultSettings(job),
  );
  const [activeEditorTab, setActiveEditorTab] = useState<"transcript" | "restyle">("transcript");
  const [showLiveOverlay, setShowLiveOverlay] = useState<boolean>(false);
  const [videoTimestamp, setVideoTimestamp] = useState<number>(() => Date.now());
  const [videoLoadError, setVideoLoadError] = useState(false);
  const [currentPlaybackTime, setCurrentPlaybackTime] = useState<number>(0);
  const [activeSegIndex, setActiveSegIndex] = useState<number>(-1);

  const activeStyleConfig = CAPTION_STYLE_CONFIGS[styleSettings.captionStyle] || {
    name: styleSettings.captionStyle || "Custom Style",
    fontName: "Montserrat",
    primaryColor: "#FFFFFF",
    highlightColor: "#00FFFF",
  };
  const baseFileName = job.originalFileName.replace(/\.[^/.]+$/, "") || "video";
  const backendBaseUrl = clientEnv.NEXT_PUBLIC_BACKEND_URL;
  const baseDownloadUrl = job.backendJobId
    ? `${backendBaseUrl}/api/download/${job.backendJobId}`
    : null;

  const downloadUrl = baseDownloadUrl ? `${baseDownloadUrl}?v=${videoTimestamp}` : null;
  const srtUrl = baseDownloadUrl ? `${baseDownloadUrl}?format=srt&v=${videoTimestamp}` : null;
  const vttUrl = baseDownloadUrl ? `${baseDownloadUrl}?format=vtt&v=${videoTimestamp}` : null;
  const assUrl = baseDownloadUrl ? `${baseDownloadUrl}?format=ass&v=${videoTimestamp}` : null;
  const txtUrl = baseDownloadUrl ? `${baseDownloadUrl}?format=txt&v=${videoTimestamp}` : null;
  const greenscreenUrl = baseDownloadUrl
    ? `${baseDownloadUrl}?format=greenscreen&v=${videoTimestamp}`
    : null;
  const webmAlphaUrl = baseDownloadUrl
    ? `${baseDownloadUrl}?format=webm_alpha&v=${videoTimestamp}`
    : null;

  useEffect(() => {
    let cancelled = false;
    if (!job.backendJobId) {
      setTranscriptState("unavailable");
      return;
    }

    setTranscriptState("loading");
    void getJobTranscript(job.backendJobId).then((data) => {
      if (cancelled) return;
      if (data?.transcript) {
        setTranscript(data.transcript as TranscriptData);
        if (data.styleSettings) {
          setStyleSettings((prev) => ({
            ...prev,
            ...data.styleSettings,
            captionStyle: (data.styleSettings?.captionStyle as CaptionStyle) || prev.captionStyle,
            fontFamily: data.styleSettings?.fontFamily || "default",
            animationType: data.styleSettings?.animationType || "default",
            primaryColor: data.styleSettings?.primaryColor || "",
            highlightColor: data.styleSettings?.highlightColor || "",
            outlineColor: data.styleSettings?.outlineColor || "",
            backgroundColor: data.styleSettings?.backgroundColor || "#000000",
            hookText: data.styleSettings?.hookText || "",
          }));
        }
        setTranscriptState("loaded");
      } else {
        setTranscriptState("unavailable");
      }
    });

    return () => {
      cancelled = true;
    };
  }, [job.backendJobId]);

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await deleteCaptionJob(job.id);
      router.push("/history");
    } catch {
      toast.error("Failed to delete job");
      setIsDeleting(false);
    }
  };

  const handleDownload = (url: string | null, filename?: string) => {
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    if (filename) a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const seekToTime = (seconds: number) => {
    const videoEl = document.getElementById("caption-result-video") as HTMLVideoElement | null;
    if (videoEl) {
      videoEl.currentTime = Math.max(0, seconds);
      videoEl.play().catch(() => {});
    }
  };

  const handleTimeUpdate = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const time = e.currentTarget.currentTime;
    setCurrentPlaybackTime(time);
    if (transcript?.segments) {
      const idx = transcript.segments.findIndex((s) => time >= s.start && time <= s.end);
      setActiveSegIndex(idx);
    }
  };

  const handleSaveAndRerender = useCallback(async () => {
    if (!job.backendJobId || !transcript || isRerendering) return;
    setIsRerendering(true);
    try {
      const res = await rerenderCaptionJob(
        job.backendJobId,
        transcript,
        styleSettings,
        job.id,
      );
      if (res.success) {
        toast.success("Captions and style updated and re-burned!");
        setVideoLoadError(false);
        setShowLiveOverlay(false);
        setVideoTimestamp(Date.now());
      } else {
        toast.error(res.error || "Failed to update video captions");
      }
    } catch {
      toast.error("Failed to re-render captions");
    } finally {
      setIsRerendering(false);
    }
  }, [job.backendJobId, job.id, transcript, styleSettings, isRerendering]);

  const rerenderRef = useRef(handleSaveAndRerender);
  useEffect(() => {
    rerenderRef.current = handleSaveAndRerender;
  }, [handleSaveAndRerender]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void rerenderRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const cycleWordEmphasis = (segIdx: number, wordIdx: number) => {
    if (!transcript) return;
    const newSegments = [...transcript.segments];
    const targetSeg = { ...newSegments[segIdx] };
    const targetWords = [...targetSeg.words];
    const { tag: currentTag, plain } = extractTag(targetWords[wordIdx].word);

    const currentIdx = currentTag
      ? EMPHASIS_TAGS.indexOf(currentTag as (typeof EMPHASIS_TAGS)[number])
      : -1;
    const nextTag =
      currentIdx === -1
        ? EMPHASIS_TAGS[0]
        : currentIdx + 1 < EMPHASIS_TAGS.length
          ? EMPHASIS_TAGS[currentIdx + 1]
          : null;

    targetWords[wordIdx] = {
      ...targetWords[wordIdx],
      word: nextTag ? `<${nextTag}>${plain}</${nextTag}>` : plain,
    };
    targetSeg.words = targetWords;
    targetSeg.text = targetWords.map((w) => w.word).join(" ");
    newSegments[segIdx] = targetSeg;
    setTranscript({ ...transcript, segments: newSegments });
  };

  const handleWordChange = (segIdx: number, wordIdx: number, newPlainValue: string) => {
    if (!transcript) return;
    const newSegments = [...transcript.segments];
    const targetSeg = { ...newSegments[segIdx] };
    const targetWords = [...targetSeg.words];
    const { tag } = extractTag(targetWords[wordIdx].word);
    const cleaned = newPlainValue.replace(ANY_EMPHASIS_RE, "");

    targetWords[wordIdx] = {
      ...targetWords[wordIdx],
      word: tag ? `<${tag}>${cleaned}</${tag}>` : cleaned,
    };
    targetSeg.words = targetWords;
    targetSeg.text = targetWords.map((w) => w.word).join(" ");
    newSegments[segIdx] = targetSeg;
    setTranscript({ ...transcript, segments: newSegments });
  };

  const handleSegmentTextChange = (segIdx: number, newText: string) => {
    if (!transcript) return;
    const newSegments = [...transcript.segments];
    const targetSeg = { ...newSegments[segIdx] };
    targetSeg.text = newText;

    const wordsList = newText.trim() ? newText.trim().split(/\s+/) : [];
    const existingWords = targetSeg.words || [];
    const segStart = targetSeg.start;
    const segEnd = Math.max(segStart + 0.1, targetSeg.end);
    const wordDur = wordsList.length > 0 ? (segEnd - segStart) / wordsList.length : 0;

    targetSeg.words = wordsList.map((w, i) => {
      if (wordsList.length === existingWords.length && i < existingWords.length) {
        return { ...existingWords[i], word: w };
      }
      return {
        word: w,
        start: segStart + i * wordDur,
        end: segStart + (i + 1) * wordDur,
      };
    });

    newSegments[segIdx] = targetSeg;
    setTranscript({ ...transcript, segments: newSegments });
  };

  // Transcript Power Tools
  const handleAutoHighlightKeywords = () => {
    if (!transcript) return;
    let taggedCount = 0;
    const newSegments = transcript.segments.map((seg) => {
      const updatedWords = seg.words.map((w, idx) => {
        const { tag, plain } = extractTag(w.word);
        if (tag) return w;
        const alphaOnly = plain.replace(/[^a-zA-Z0-9%$]/g, "");
        const hasNumber = /\d/.test(alphaOnly);
        const isPower =
          hasNumber ||
          (alphaOnly.length >= 6 && !POWER_STOPWORDS.has(alphaOnly.toLowerCase()));
        if (isPower) {
          taggedCount += 1;
          const chosen = hasNumber ? "gold" : idx % 2 === 0 ? "cyan" : "gold";
          return { ...w, word: `<${chosen}>${plain}</${chosen}>` };
        }
        return w;
      });
      return {
        ...seg,
        words: updatedWords,
        text: updatedWords.map((w) => w.word).join(" "),
      };
    });
    setTranscript({ ...transcript, segments: newSegments });
    toast.success(`Auto-highlighted ${taggedCount} power keywords! Turn on Live Preview or Re-render.`);
  };

  const handleGlobalOffset = (deltaSec: number) => {
    if (!transcript) return;
    const newSegments = transcript.segments.map((seg) => ({
      ...seg,
      start: Math.max(0, +(seg.start + deltaSec).toFixed(2)),
      end: Math.max(0.05, +(seg.end + deltaSec).toFixed(2)),
      words: seg.words.map((w) => ({
        ...w,
        start: Math.max(0, +(w.start + deltaSec).toFixed(2)),
        end: Math.max(0.05, +(w.end + deltaSec).toFixed(2)),
      })),
    }));
    setTranscript({ ...transcript, segments: newSegments });
    toast.success(`Shifted all captions by ${deltaSec > 0 ? "+" : ""}${deltaSec.toFixed(1)}s`);
  };

  const handleNudgeWord = (segIdx: number, wordIdx: number, deltaSec: number) => {
    if (!transcript) return;
    const newSegments = [...transcript.segments];
    const targetSeg = { ...newSegments[segIdx] };
    const words = [...targetSeg.words];
    const target = words[wordIdx];
    const nextStart = Math.max(0, +(target.start + deltaSec).toFixed(2));
    const nextEnd = Math.max(nextStart + 0.05, +(target.end + deltaSec).toFixed(2));
    words[wordIdx] = { ...target, start: nextStart, end: nextEnd };
    targetSeg.words = words;
    targetSeg.start = Math.min(targetSeg.start, nextStart);
    targetSeg.end = Math.max(targetSeg.end, nextEnd);
    newSegments[segIdx] = targetSeg;
    setTranscript({ ...transcript, segments: newSegments });
  };

  const handleDeleteWord = (segIdx: number, wordIdx: number) => {
    if (!transcript) return;
    const newSegments = [...transcript.segments];
    const targetSeg = { ...newSegments[segIdx] };
    const remaining = targetSeg.words.filter((_, i) => i !== wordIdx);
    targetSeg.words = remaining;
    targetSeg.text = remaining.map((w) => w.word).join(" ");
    newSegments[segIdx] = targetSeg;
    setTranscript({ ...transcript, segments: newSegments });
  };

  const handleAddWord = (segIdx: number) => {
    if (!transcript) return;
    const newSegments = [...transcript.segments];
    const targetSeg = { ...newSegments[segIdx] };
    const lastWord = targetSeg.words[targetSeg.words.length - 1];
    const start = lastWord ? lastWord.end : targetSeg.start;
    const end = +(start + 0.35).toFixed(2);
    const updatedWords = [...targetSeg.words, { word: "word", start, end }];
    targetSeg.words = updatedWords;
    targetSeg.end = Math.max(targetSeg.end, end);
    targetSeg.text = updatedWords.map((w) => w.word).join(" ");
    newSegments[segIdx] = targetSeg;
    setTranscript({ ...transcript, segments: newSegments });
  };

  const handleSplitSegment = (segIdx: number) => {
    if (!transcript) return;
    const seg = transcript.segments[segIdx];
    if (!seg || seg.words.length < 2) {
      toast.error("Need at least 2 words in a segment to split.");
      return;
    }
    const mid = Math.ceil(seg.words.length / 2);
    const leftWords = seg.words.slice(0, mid);
    const rightWords = seg.words.slice(mid);

    const leftSeg: TranscriptSegment = {
      start: leftWords[0].start,
      end: leftWords[leftWords.length - 1].end,
      text: leftWords.map((w) => w.word).join(" "),
      words: leftWords,
    };
    const rightSeg: TranscriptSegment = {
      start: rightWords[0].start,
      end: rightWords[rightWords.length - 1].end,
      text: rightWords.map((w) => w.word).join(" "),
      words: rightWords,
    };

    const nextSegments = [
      ...transcript.segments.slice(0, segIdx),
      leftSeg,
      rightSeg,
      ...transcript.segments.slice(segIdx + 1),
    ];
    setTranscript({ ...transcript, segments: nextSegments });
    toast.success("Split segment in two.");
  };

  const handleMergeWithNext = (segIdx: number) => {
    if (!transcript || segIdx >= transcript.segments.length - 1) return;
    const cur = transcript.segments[segIdx];
    const nxt = transcript.segments[segIdx + 1];
    const mergedWords = [...cur.words, ...nxt.words];
    const mergedSeg: TranscriptSegment = {
      start: Math.min(cur.start, nxt.start),
      end: Math.max(cur.end, nxt.end),
      text: mergedWords.map((w) => w.word).join(" "),
      words: mergedWords,
    };
    const nextSegments = [
      ...transcript.segments.slice(0, segIdx),
      mergedSeg,
      ...transcript.segments.slice(segIdx + 2),
    ];
    setTranscript({ ...transcript, segments: nextSegments });
    toast.success("Merged segment with next.");
  };

  // Compute active live overlay words synced to playback time
  const liveOverlayWords = useMemo(() => {
    if (!showLiveOverlay || !transcript?.segments) return [];
    const seg = transcript.segments.find(
      (s) => currentPlaybackTime >= s.start && currentPlaybackTime <= s.end,
    );
    if (!seg) return [];
    const maxWords = styleSettings.wordsPerSegment ?? 4;
    const activeWordIdx = seg.words.findIndex(
      (w) => currentPlaybackTime >= w.start && currentPlaybackTime <= w.end,
    );
    const center = activeWordIdx >= 0 ? activeWordIdx : 0;
    const chunkStart = Math.floor(center / maxWords) * maxWords;
    return seg.words.slice(chunkStart, chunkStart + maxWords).map((w) => ({
      ...w,
      isActive: currentPlaybackTime >= w.start && currentPlaybackTime <= w.end,
    }));
  }, [showLiveOverlay, transcript, currentPlaybackTime, styleSettings.wordsPerSegment]);

  if (job.status === "processing" || job.status === "uploading") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-gray-50 p-6 dark:bg-gray-950">
        <Loader2 className="h-8 w-8 animate-spin text-[#459F94]" />
        <p className="text-base font-medium text-gray-700 dark:text-gray-300">
          Generating animated captions...
        </p>
        <Link href="/" className="text-sm text-[#459F94] underline-offset-4 hover:underline">
          Go back home
        </Link>
      </div>
    );
  }

  if (job.status === "failed" || job.status === "cancelled") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-gray-50 p-6 dark:bg-gray-950">
        <div className="max-w-md rounded-xl border border-red-500/30 bg-red-500/10 px-6 py-8 text-center">
          <p className="mb-2 text-base font-semibold text-red-600 dark:text-red-400">
            {job.status === "cancelled" ? "Job cancelled" : "Processing failed"}
          </p>
          <p className="text-sm text-red-500 dark:text-red-300">
            {job.errorMessage ?? "An unknown error occurred."}
          </p>
        </div>
        <Link href="/history" className="text-sm text-[#459F94] underline-offset-4 hover:underline">
          Back to history
        </Link>
      </div>
    );
  }

  const effectiveFont =
    styleSettings.fontFamily && styleSettings.fontFamily !== "default"
      ? styleSettings.fontFamily
      : activeStyleConfig.fontName;
  const effectivePrimary =
    SAFE_HEX_RE.test(styleSettings.primaryColor)
      ? styleSettings.primaryColor
      : activeStyleConfig.primaryColor;
  const effectiveHighlight =
    SAFE_HEX_RE.test(styleSettings.highlightColor)
      ? styleSettings.highlightColor
      : activeStyleConfig.highlightColor;
  const bgRgba = hexToRgba(styleSettings.backgroundColor, styleSettings.backgroundOpacity);
  const overlayFontPx = Math.round(22 * styleSettings.fontSizeScale);

  const resultOverlayCss = `
    #result-video-stage {
      --rv-bottom: ${styleSettings.captionPosition}%;
      --rv-primary: ${effectivePrimary};
      --rv-highlight: ${effectiveHighlight};
      --rv-font-family: "${effectiveFont}", sans-serif;
      --rv-font-size: ${overlayFontPx}px;
      --rv-bg-rgba: ${bgRgba};
    }
  `;

  const dotClass = `style-dot-${styleSettings.captionStyle}`;

  return (
    <div className="min-h-screen bg-gray-50 pt-20 pb-16 dark:bg-gray-950">
      <div className="mx-auto max-w-6xl px-6">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <Link
            href="/history"
            className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:border-[#459F94]/50 hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4 text-[#459F94]" />
            Back to History
          </Link>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShowLiveOverlay(!showLiveOverlay)}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                showLiveOverlay
                  ? "border-[#459F94] bg-[#459F94]/15 text-[#459F94]"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <Eye className="h-3.5 w-3.5" />
              <span>{showLiveOverlay ? "Live Edit Overlay: ON" : "Preview Unburned Edits"}</span>
            </button>

            <AlertDialog>
              <AlertDialogTrigger
                disabled={isDeleting}
                className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/20 disabled:opacity-50 dark:text-red-400"
              >
                {isDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                Delete Job
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete this caption job?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This will permanently delete the job and the processed video from local storage.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => void handleDelete()}
                    className="bg-red-500 text-white hover:bg-red-600"
                  >
                    Delete
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>

        <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
          <div className="min-w-0 flex-1 space-y-6">
            {/* Video Player + Optional Live Unburned Overlay */}
            <div
              id="result-video-stage"
              className="relative overflow-hidden rounded-xl border border-gray-200 bg-black shadow-xl dark:border-gray-800"
            >
              <style>{resultOverlayCss}</style>

              {downloadUrl && !videoLoadError ? (
                <video
                  id="caption-result-video"
                  key={videoTimestamp}
                  controls
                  autoPlay
                  onTimeUpdate={handleTimeUpdate}
                  onError={() => setVideoLoadError(true)}
                  className="max-h-[520px] w-full object-contain"
                >
                  <source src={downloadUrl} type="video/mp4" />
                  Your browser does not support the video tag.
                </video>
              ) : (
                <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-gray-400">
                  <AlertCircle className="h-6 w-6 text-amber-400" />
                  <span>
                    {videoLoadError
                      ? "Video stream could not be loaded. Make sure the backend server is running."
                      : "Video not available"}
                  </span>
                </div>
              )}

              {showLiveOverlay && styleSettings.hookText.trim() && currentPlaybackTime <= styleSettings.hookDuration && (
                <div className="pointer-events-none absolute top-4 inset-x-4 flex justify-center">
                  <div className="caption-hook-banner text-sm">
                    {styleSettings.hookText.trim()}
                  </div>
                </div>
              )}

              {showLiveOverlay && liveOverlayWords.length > 0 && (
                <div
                  className={cn(
                    "result-overlay-track pointer-events-none absolute inset-x-6 flex",
                    styleSettings.alignment === "left"
                      ? "justify-start"
                      : styleSettings.alignment === "right"
                        ? "justify-end"
                        : "justify-center",
                  )}
                >
                  <div
                    className={cn(
                      "result-overlay-text flex flex-wrap gap-x-2 text-center",
                      styleSettings.backgroundMode === "box" && "result-overlay-box",
                    )}
                  >
                    {liveOverlayWords.map((w, idx) => {
                      const { plain } = extractTag(w.word);
                      const display =
                        styleSettings.textTransform === "lowercase"
                          ? plain.toLowerCase()
                          : styleSettings.textTransform === "titlecase"
                            ? plain.charAt(0).toUpperCase() + plain.slice(1).toLowerCase()
                            : styleSettings.textTransform === "original"
                              ? plain
                              : plain.toUpperCase();
                      return (
                        <span
                          key={idx}
                          className={cn(
                            w.isActive && "result-overlay-active-word",
                            w.isActive && styleSettings.backgroundMode === "pill" && "result-overlay-pill-word",
                          )}
                        >
                          {display}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Primary & Subtitle Export Buttons */}
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {downloadUrl && (
                  <button
                    type="button"
                    onClick={() => handleDownload(downloadUrl, `captioned_${baseFileName}.mp4`)}
                    className="flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#459F94] to-[#367d74] px-4 py-3 text-sm font-semibold text-white shadow-md shadow-[#459F94]/20 transition-all hover:scale-[1.01]"
                  >
                    <Video className="h-4 w-4" />
                    <span>Download MP4</span>
                  </button>
                )}
                {srtUrl && (
                  <button
                    type="button"
                    onClick={() => handleDownload(srtUrl, `${baseFileName}.srt`)}
                    className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 py-3 text-sm font-semibold text-foreground transition-all hover:border-[#459F94] hover:text-[#459F94]"
                  >
                    <FileText className="h-4 w-4 text-[#459F94]" />
                    <span>SRT Subtitles</span>
                  </button>
                )}
                {assUrl && (
                  <button
                    type="button"
                    onClick={() => handleDownload(assUrl, `${baseFileName}.ass`)}
                    className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 py-3 text-sm font-semibold text-foreground transition-all hover:border-[#EDB118] hover:text-[#EDB118]"
                  >
                    <Subtitles className="h-4 w-4 text-[#EDB118]" />
                    <span>Styled ASS</span>
                  </button>
                )}
              </div>

              {/* Pro Exports Row: VTT, TXT, Green-Screen, Transparent WebM */}
              <div className="flex flex-wrap items-center gap-2">
                {vttUrl && (
                  <button
                    type="button"
                    onClick={() => handleDownload(vttUrl, `${baseFileName}.vtt`)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-[#459F94] hover:text-foreground"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-[#459F94]" />
                    WebVTT (.vtt)
                  </button>
                )}
                {txtUrl && (
                  <button
                    type="button"
                    onClick={() => handleDownload(txtUrl, `${baseFileName}.txt`)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-[#459F94] hover:text-foreground"
                  >
                    <FileText className="h-3.5 w-3.5 text-[#459F94]" />
                    Plain Text (.txt)
                  </button>
                )}
                {greenscreenUrl && (
                  <button
                    type="button"
                    onClick={() => handleDownload(greenscreenUrl, `greenscreen_${baseFileName}.mp4`)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-green-500 hover:text-green-600 dark:hover:text-green-400"
                  >
                    <Film className="h-3.5 w-3.5 text-green-500" />
                    Green-Screen Overlay (.mp4)
                  </button>
                )}
                {webmAlphaUrl && (
                  <button
                    type="button"
                    onClick={() => handleDownload(webmAlphaUrl, `overlay_${baseFileName}.webm`)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-purple-500 hover:text-purple-600 dark:hover:text-purple-400"
                  >
                    <Film className="h-3.5 w-3.5 text-purple-500" />
                    Transparent Alpha (.webm)
                  </button>
                )}
              </div>
            </div>

            {/* Editor & Re-Style Card */}
            <div className="rounded-xl border border-border bg-white p-6 shadow-sm dark:bg-gray-900">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveEditorTab("transcript")}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                      activeEditorTab === "transcript"
                        ? "bg-[#459F94]/15 text-[#459F94]"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Transcript &amp; Timing
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEditorTab("restyle")}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                      activeEditorTab === "restyle"
                        ? "bg-[#459F94]/15 text-[#459F94]"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Palette className="h-3.5 w-3.5" />
                    Re-Style &amp; Layout (No Re-Transcribe)
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleSaveAndRerender()}
                  disabled={isRerendering || !transcript}
                  className="flex cursor-pointer items-center gap-2 rounded-xl bg-[#459F94] px-4 py-2 text-xs font-semibold text-white shadow-sm transition-all hover:bg-[#367d74] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", isRerendering && "animate-spin")} />
                  <span>
                    {isRerendering ? "Re-rendering..." : "Apply & Re-render (Ctrl+Enter)"}
                  </span>
                </button>
              </div>

              {/* TAB 1: Transcript Power Editor */}
              {activeEditorTab === "transcript" && (
                <>
                  {transcriptState === "loaded" && transcript && transcript.segments.length > 0 && (
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
                      <button
                        type="button"
                        onClick={handleAutoHighlightKeywords}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-700 transition-colors hover:bg-amber-500/25 dark:text-amber-300"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        Auto-Highlight Power Words
                      </button>

                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="text-muted-foreground">Global Sync:</span>
                        <button
                          type="button"
                          onClick={() => handleGlobalOffset(-0.1)}
                          className="cursor-pointer rounded border border-border bg-background px-2 py-0.5 font-medium hover:border-[#459F94]"
                        >
                          -0.1s
                        </button>
                        <button
                          type="button"
                          onClick={() => handleGlobalOffset(0.1)}
                          className="cursor-pointer rounded border border-border bg-background px-2 py-0.5 font-medium hover:border-[#459F94]"
                        >
                          +0.1s
                        </button>
                      </div>
                    </div>
                  )}

                  {transcriptState === "loading" && (
                    <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin text-[#459F94]" />
                      <span>Loading detected script timeline...</span>
                    </div>
                  )}

                  {transcriptState === "unavailable" && (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      Transcript is unavailable (backend may be offline or job files were removed).
                    </div>
                  )}

                  {transcriptState === "loaded" && transcript && transcript.segments.length === 0 && (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      No speech was detected in this video.
                    </div>
                  )}

                  {transcriptState === "loaded" && transcript && transcript.segments.length > 0 && (
                    <div className="max-h-[480px] space-y-4 overflow-y-auto pr-2">
                      {transcript.segments.map((seg, segIdx) => (
                        <div
                          key={segIdx}
                          className={cn(
                            "rounded-xl border p-4 transition-all",
                            activeSegIndex === segIdx
                              ? "border-[#459F94] bg-[#459F94]/5 shadow-xs ring-1 ring-[#459F94]/30"
                              : "border-border/80 bg-muted/20 hover:border-[#459F94]/40",
                          )}
                        >
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => seekToTime(seg.start)}
                              className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-background px-2 py-0.5 text-xs font-semibold text-[#459F94] shadow-2xs transition-colors hover:bg-[#459F94] hover:text-white"
                            >
                              <Clock className="h-3 w-3" />
                              <span>
                                {formatSeconds(seg.start)} &rarr; {formatSeconds(seg.end)}
                              </span>
                            </button>

                            <div className="flex items-center gap-1.5">
                              {seg.words.length >= 2 && (
                                <button
                                  type="button"
                                  onClick={() => handleSplitSegment(segIdx)}
                                  title="Split segment in half"
                                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:text-foreground"
                                >
                                  <Split className="h-3 w-3" />
                                  Split
                                </button>
                              )}
                              {segIdx < transcript.segments.length - 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleMergeWithNext(segIdx)}
                                  title="Merge with next segment"
                                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:text-foreground"
                                >
                                  <Merge className="h-3 w-3" />
                                  Merge
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleAddWord(segIdx)}
                                title="Add word to segment"
                                className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:text-[#459F94]"
                              >
                                <Plus className="h-3 w-3" />
                                Word
                              </button>
                            </div>
                          </div>

                          <input
                            type="text"
                            value={seg.text.replace(ANY_EMPHASIS_RE, "")}
                            onChange={(e) => handleSegmentTextChange(segIdx, e.target.value)}
                            className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground transition-colors focus:border-[#459F94] focus:outline-none"
                            placeholder="Edit caption line..."
                          />

                          {seg.words && seg.words.length > 0 && (
                            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/40 pt-2">
                              {seg.words.map((w, wIdx) => {
                                const { tag, plain } = extractTag(w.word);
                                return (
                                  <div
                                    key={wIdx}
                                    className={cn(
                                      "group/pill flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-xs shadow-2xs transition-colors hover:border-[#459F94]",
                                      tag === "gold" && "border-amber-500/80 bg-amber-500/15 text-amber-800 dark:text-amber-300",
                                      tag === "cyan" && "border-cyan-500/80 bg-cyan-500/15 text-cyan-800 dark:text-cyan-300",
                                      tag === "pink" && "border-pink-500/80 bg-pink-500/15 text-pink-800 dark:text-pink-300",
                                      tag === "green" && "border-emerald-500/80 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
                                      tag === "red" && "border-red-500/80 bg-red-500/15 text-red-800 dark:text-red-300",
                                      !tag && "border-border",
                                    )}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => cycleWordEmphasis(segIdx, wIdx)}
                                      title="Cycle highlight color"
                                      className="h-2.5 w-2.5 flex-shrink-0 cursor-pointer rounded-full bg-current opacity-75 ring-1 ring-black/20 hover:opacity-100"
                                    />
                                    <input
                                      type="text"
                                      size={Math.max(3, plain.length + 1)}
                                      value={plain}
                                      onChange={(e) => handleWordChange(segIdx, wIdx, e.target.value)}
                                      className="bg-transparent text-xs font-medium focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleNudgeWord(segIdx, wIdx, -0.1)}
                                      title="Nudge -0.1s"
                                      className="hidden cursor-pointer text-[9px] font-bold opacity-60 group-hover/pill:inline hover:opacity-100"
                                    >
                                      -
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => seekToTime(w.start)}
                                      title="Play word"
                                      className="cursor-pointer text-[9px] font-semibold opacity-60 hover:opacity-100"
                                    >
                                      {w.start.toFixed(1)}s
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleNudgeWord(segIdx, wIdx, 0.1)}
                                      title="Nudge +0.1s"
                                      className="hidden cursor-pointer text-[9px] font-bold opacity-60 group-hover/pill:inline hover:opacity-100"
                                    >
                                      +
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteWord(segIdx, wIdx)}
                                      title="Delete word"
                                      className="hidden cursor-pointer text-red-500 opacity-70 group-hover/pill:inline hover:opacity-100"
                                    >
                                      <X className="h-2.5 w-2.5" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* TAB 2: Post-Transcription Re-Style & Layout Panel */}
              {activeEditorTab === "restyle" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Caption Style Preset
                      </label>
                      <select
                        value={styleSettings.captionStyle}
                        onChange={(e) =>
                          setStyleSettings((s) => ({
                            ...s,
                            captionStyle: e.target.value as CaptionStyle,
                          }))
                        }
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      >
                        {CAPTION_STYLES.map((st) => (
                          <option key={st} value={st}>
                            {CAPTION_STYLE_CONFIGS[st].name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Font Family
                      </label>
                      <select
                        value={styleSettings.fontFamily}
                        onChange={(e) =>
                          setStyleSettings((s) => ({ ...s, fontFamily: e.target.value }))
                        }
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      >
                        {FONT_OPTIONS.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Position ({styleSettings.captionPosition}%)
                      </label>
                      <input
                        type="range"
                        min={5}
                        max={88}
                        value={styleSettings.captionPosition}
                        onChange={(e) =>
                          setStyleSettings((s) => ({
                            ...s,
                            captionPosition: parseInt(e.target.value, 10),
                          }))
                        }
                        className="mt-2 w-full accent-[#459F94]"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Alignment
                      </label>
                      <select
                        value={styleSettings.alignment}
                        onChange={(e) =>
                          setStyleSettings((s) => ({
                            ...s,
                            alignment: e.target.value as TextAlignment,
                          }))
                        }
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      >
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Animation
                      </label>
                      <select
                        value={styleSettings.animationType}
                        onChange={(e) =>
                          setStyleSettings((s) => ({ ...s, animationType: e.target.value }))
                        }
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      >
                        {ANIMATION_OPTIONS.map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Backdrop Mode
                      </label>
                      <select
                        value={styleSettings.backgroundMode}
                        onChange={(e) =>
                          setStyleSettings((s) => ({
                            ...s,
                            backgroundMode: e.target.value as BackgroundMode,
                          }))
                        }
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      >
                        <option value="none">None (Outline)</option>
                        <option value="box">Full Caption Box</option>
                        <option value="pill">Active Word Pill</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Backdrop Color
                      </label>
                      <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5">
                        <input
                          type="color"
                          value={styleSettings.backgroundColor}
                          onChange={(e) =>
                            setStyleSettings((s) => ({ ...s, backgroundColor: e.target.value }))
                          }
                          className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent"
                        />
                        <span className="text-xs text-muted-foreground">
                          {styleSettings.backgroundColor}
                        </span>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Backdrop Opacity ({styleSettings.backgroundOpacity}%)
                      </label>
                      <input
                        type="range"
                        min={15}
                        max={100}
                        value={styleSettings.backgroundOpacity}
                        onChange={(e) =>
                          setStyleSettings((s) => ({
                            ...s,
                            backgroundOpacity: parseInt(e.target.value, 10),
                          }))
                        }
                        className="mt-2 w-full accent-[#459F94]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
                      <input
                        type="color"
                        value={styleSettings.primaryColor || activeStyleConfig.primaryColor}
                        onChange={(e) =>
                          setStyleSettings((s) => ({ ...s, primaryColor: e.target.value }))
                        }
                        className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent"
                      />
                      <span className="text-xs text-muted-foreground">Main Color</span>
                    </div>
                    <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
                      <input
                        type="color"
                        value={styleSettings.highlightColor || activeStyleConfig.highlightColor}
                        onChange={(e) =>
                          setStyleSettings((s) => ({ ...s, highlightColor: e.target.value }))
                        }
                        className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent"
                      />
                      <span className="text-xs text-muted-foreground">Highlight Color</span>
                    </div>
                    <div>
                      <select
                        value={styleSettings.exportQuality}
                        onChange={(e) =>
                          setStyleSettings((s) => ({
                            ...s,
                            exportQuality: e.target.value as ExportQuality,
                          }))
                        }
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      >
                        <option value="studio">Studio (CRF 18)</option>
                        <option value="balanced">Balanced (CRF 23)</option>
                        <option value="compact">Compact (720p)</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                      Opening Hook Title Banner
                    </label>
                    <input
                      type="text"
                      value={styleSettings.hookText}
                      onChange={(e) =>
                        setStyleSettings((s) => ({ ...s, hookText: e.target.value }))
                      }
                      placeholder="Optional top banner for first few seconds..."
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Sidebar */}
          <div className="w-full rounded-xl border border-gray-200 bg-white p-6 shadow-sm lg:w-80 lg:flex-shrink-0 dark:border-gray-800 dark:bg-gray-900">
            <h2 className="mb-5 text-sm font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
              Details
            </h2>

            <dl className="space-y-4">
              {job.durationSeconds !== null && (
                <div>
                  <dt className="text-xs text-gray-500 dark:text-gray-400">Duration</dt>
                  <dd className="mt-0.5 text-sm font-medium text-gray-900 dark:text-white">
                    {formatDuration(job.durationSeconds)}
                  </dd>
                </div>
              )}

              {job.language && (
                <div>
                  <dt className="text-xs text-gray-500 dark:text-gray-400">Language</dt>
                  <dd className="mt-0.5 flex items-center gap-1.5">
                    <span className="rounded-md bg-[#459F94]/10 px-2 py-0.5 text-xs font-semibold text-[#459F94]">
                      {job.language.toUpperCase()}
                    </span>
                  </dd>
                </div>
              )}

              <div>
                <dt className="text-xs text-gray-500 dark:text-gray-400">Caption style</dt>
                <dd className="mt-0.5 flex items-center gap-1.5">
                  <span className={cn("h-3.5 w-3.5 flex-shrink-0 rounded-full ring-1 ring-black/20", dotClass)} />
                  <span className="text-sm font-medium text-gray-900 dark:text-white">
                    {activeStyleConfig.name}
                  </span>
                </dd>
              </div>

              <div>
                <dt className="text-xs text-gray-500 dark:text-gray-400">Position &amp; Alignment</dt>
                <dd className="mt-0.5 text-sm font-medium capitalize text-gray-900 dark:text-white">
                  {styleSettings.captionPosition}% · {styleSettings.alignment}
                </dd>
              </div>

              {styleSettings.backgroundMode !== "none" && (
                <div>
                  <dt className="text-xs text-gray-500 dark:text-gray-400">Backdrop</dt>
                  <dd className="mt-0.5 text-sm font-medium capitalize text-gray-900 dark:text-white">
                    {styleSettings.backgroundMode} ({styleSettings.backgroundOpacity}%)
                  </dd>
                </div>
              )}

              {job.modelSize && (
                <div>
                  <dt className="text-xs text-gray-500 dark:text-gray-400">Whisper model</dt>
                  <dd className="mt-0.5 text-sm font-medium text-gray-900 dark:text-white">
                    {job.modelSize}
                  </dd>
                </div>
              )}

              {job.processingTimeMs !== null && (
                <div>
                  <dt className="text-xs text-gray-500 dark:text-gray-400">Processing time</dt>
                  <dd className="mt-0.5 text-sm font-medium text-gray-900 dark:text-white">
                    {formatProcessingTime(job.processingTimeMs)}
                  </dd>
                </div>
              )}

              <div>
                <dt className="text-xs text-gray-500 dark:text-gray-400">Source file size</dt>
                <dd className="mt-0.5 text-sm font-medium text-gray-900 dark:text-white">
                  {formatBytes(job.fileSize)}
                </dd>
              </div>

              <div>
                <dt className="text-xs text-gray-500 dark:text-gray-400">Created</dt>
                <dd className="mt-0.5 text-sm font-medium text-gray-900 dark:text-white">
                  {formatDate(job.createdAt)}
                </dd>
              </div>
            </dl>

            {downloadUrl && (
              <div className="mt-6 border-t border-border pt-5">
                <button
                  type="button"
                  onClick={() => handleDownload(downloadUrl, `captioned_${baseFileName}.mp4`)}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#459F94] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#367d74]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download Video (.MP4)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
