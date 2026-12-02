"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Palette,
  Sparkles,
  Globe,
  Cpu,
  Languages,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Type,
  Maximize2,
  WrapText,
  CaseSensitive,
  Pipette,
  Layers,
  RotateCcw,
  Scissors,
  Volume2,
  Bookmark,
  Trash2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  CheckCircle2,
  XCircle,
  Loader2,
  Wand2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { VideoDropzone, type SelectedVideoItem } from "~/components/video-dropzone";
import { CaptionStylePicker } from "~/components/caption-style-picker";
import { CaptionPreview } from "~/components/caption-preview";
import { ProcessingView } from "~/components/processing-view";
import { getSystemCapabilities, registerCaptionJob } from "~/actions/captions";
import {
  CAPTION_STYLE_CONFIGS,
  DEFAULT_CAPTION_STYLE,
  DEFAULT_CAPTION_POSITION,
} from "~/lib/caption-styles";
import { clientEnv } from "~/lib/env";
import type {
  CaptionStyle,
  AspectRatio,
  TextAlignment,
  BackgroundMode,
  ExportQuality,
  SavedBrandPreset,
  SystemCapabilities,
} from "~/types/caption";

type ViewState = "idle" | "uploading" | "processing" | "complete";

interface BatchResultItem {
  name: string;
  prismaJobId?: string;
  status: "pending" | "uploading" | "processing" | "completed" | "failed" | "cancelled";
  error?: string;
}

const PRESETS_STORAGE_KEY = "ai_captions_brand_presets_v1";

const trustIndicators = [
  { icon: Palette, text: "11 Creator Styles" },
  { icon: Sparkles, text: "Word-Level Sync" },
  { icon: Globe, text: "100+ Languages & Translate" },
  { icon: Maximize2, text: "Auto Reframe & Overlays" },
];

const POPULAR_LANGUAGES = [
  { code: "auto", label: "Auto Detect" },
  { code: "hinglish", label: "Hinglish (Hindi/Urdu in English Script)" },
  { code: "hi", label: "Hindi (हिन्दी)" },
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "pt", label: "Portuguese" },
  { code: "it", label: "Italian" },
  { code: "ja", label: "Japanese" },
  { code: "zh", label: "Chinese" },
  { code: "ko", label: "Korean" },
  { code: "ar", label: "Arabic" },
  { code: "ru", label: "Russian" },
];

const MODEL_OPTIONS = [
  { size: "large-v3-turbo", label: "Large v3 Turbo (Fastest Studio Accuracy)", sizeHint: "~1.6 GB" },
  { size: "large-v3", label: "Large v3 (Maximum Precision)", sizeHint: "~3.0 GB" },
  { size: "medium", label: "Medium (Balanced Quality)", sizeHint: "~1.5 GB" },
  { size: "small", label: "Small (Fast & Accurate)", sizeHint: "~480 MB" },
  { size: "base", label: "Base (Lightweight Default)", sizeHint: "~145 MB" },
  { size: "tiny", label: "Tiny (Ultra Fast - Low CPU)", sizeHint: "~75 MB" },
];

const FONT_OPTIONS = [
  { id: "default", label: "Style Default" },
  { id: "Montserrat", label: "Montserrat (Clean & Bold)" },
  { id: "Bebas Neue", label: "Bebas Neue (Tall Condensed)" },
  { id: "Anton", label: "Anton (Heavy Impact)" },
  { id: "Outfit", label: "Outfit (Modern Geometric)" },
  { id: "Inter", label: "Inter (Neutral Pro)" },
  { id: "Poppins", label: "Poppins (Rounded Sans)" },
  { id: "Cinzel", label: "Cinzel (Cinematic Serif)" },
  { id: "Bangers", label: "Bangers (Comic Energy)" },
];

const WORDS_PER_BLOCK_OPTIONS = [
  { value: "auto", label: "Auto (Line Width Wrap)" },
  { value: "1", label: "1 Word (Punchy Hook)" },
  { value: "2", label: "2 Words (TikTok / Reels Standard)" },
  { value: "3", label: "3 Words (Balanced Rhythm)" },
  { value: "5", label: "5 Words (YouTube / Desktop)" },
  { value: "8", label: "8 Words (Extended Sentence)" },
];

const FONT_SIZE_OPTIONS = [
  { value: 0.75, label: "Small (75%)" },
  { value: 1.0, label: "Medium (100%)" },
  { value: 1.25, label: "Large (125%)" },
  { value: 1.5, label: "Extra Large (150%)" },
];

const OUTLINE_SIZE_OPTIONS = [
  { value: "default", label: "Style Default" },
  { value: "2", label: "Thin (2px)" },
  { value: "5", label: "Medium (5px)" },
  { value: "8", label: "Thick (8px)" },
  { value: "12", label: "Heavy (12px)" },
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

const TEXT_CASE_OPTIONS = [
  { value: "uppercase", label: "UPPERCASE (ALL CAPS)" },
  { value: "titlecase", label: "Title Case" },
  { value: "lowercase", label: "lowercase" },
  { value: "original", label: "Original Transcription" },
];

const QUALITY_OPTIONS: { value: ExportQuality; label: string }[] = [
  { value: "studio", label: "Studio (CRF 18 · Native)" },
  { value: "balanced", label: "Balanced (CRF 23 · Smaller)" },
  { value: "compact", label: "Compact (720p · Fast Share)" },
];

function uploadVideoDirect(
  url: string,
  formData: FormData,
  onProgress: (pct: number) => void,
): Promise<{ jobId: string; status: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
      }
    };

    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText || "{}");
        if (xhr.status >= 200 && xhr.status < 300 && parsed.jobId) {
          onProgress(100);
          resolve(parsed);
        } else {
          reject(new Error(parsed.error || `Backend error (${xhr.status})`));
        }
      } catch {
        reject(new Error(`Unexpected response from server (${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      reject(
        new Error(
          `Could not connect to caption backend at ${clientEnv.NEXT_PUBLIC_BACKEND_URL}. Ensure the backend server is running.`,
        ),
      );
    };

    xhr.send(formData);
  });
}

export function HeroSection() {
  const router = useRouter();

  const [viewState, setViewState] = useState<ViewState>("idle");
  const [queueItems, setQueueItems] = useState<SelectedVideoItem[]>([]);
  const [batchResults, setBatchResults] = useState<BatchResultItem[]>([]);
  const [activeBatchIdx, setActiveBatchIdx] = useState<number>(0);

  const [selectedStyle, setSelectedStyle] =
    useState<CaptionStyle>(DEFAULT_CAPTION_STYLE);
  const [captionPosition, setCaptionPosition] = useState(
    DEFAULT_CAPTION_POSITION,
  );
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("auto");
  const [detectedRatio, setDetectedRatio] =
    useState<Exclude<AspectRatio, "auto">>("landscape");
  const [selectedLanguage, setSelectedLanguage] = useState<string>("auto");
  const [selectedModel, setSelectedModel] = useState<string>("base");

  // System hardware + model cache info
  const [systemCaps, setSystemCaps] = useState<SystemCapabilities | null>(null);

  // Saved brand presets
  const [presets, setPresets] = useState<SavedBrandPreset[]>([]);
  const [newPresetName, setNewPresetName] = useState<string>("");

  // Typography, Background & Motion
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [wordsPerSegment, setWordsPerSegment] = useState<string>("2");
  const [maxLines, setMaxLines] = useState<string>("2");
  const [selectedFont, setSelectedFont] = useState<string>("default");
  const [fontSizeScale, setFontSizeScale] = useState<number>(1.0);
  const [textTransform, setTextTransform] = useState<string>("uppercase");
  const [alignment, setAlignment] = useState<TextAlignment>("center");
  const [customPrimaryColor, setCustomPrimaryColor] = useState<string>("");
  const [customHighlightColor, setCustomHighlightColor] = useState<string>("");
  const [outlineEnabled, setOutlineEnabled] = useState<boolean>(true);
  const [customOutlineColor, setCustomOutlineColor] = useState<string>("");
  const [outlineSize, setOutlineSize] = useState<string>("default");
  const [selectedAnimation, setSelectedAnimation] = useState<string>("default");
  const [backgroundMode, setBackgroundMode] = useState<BackgroundMode>("none");
  const [backgroundColor, setBackgroundColor] = useState<string>("#000000");
  const [backgroundOpacity, setBackgroundOpacity] = useState<number>(75);

  // Audio, Trim, Translation & Speech Tools
  const [showAudioTools, setShowAudioTools] = useState(false);
  const [translateToEnglish, setTranslateToEnglish] = useState<boolean>(false);
  const [removeFillers, setRemoveFillers] = useState<boolean>(false);
  const [censorProfanity, setCensorProfanity] = useState<boolean>(false);
  const [customPrompt, setCustomPrompt] = useState<string>("");
  const [hookText, setHookText] = useState<string>("");
  const [hookDuration, setHookDuration] = useState<number>(3.0);
  const [trimStart, setTrimStart] = useState<string>("");
  const [trimEnd, setTrimEnd] = useState<string>("");
  const [loudnorm, setLoudnorm] = useState<boolean>(false);
  const [removeSilence, setRemoveSilence] = useState<boolean>(false);
  const [exportQuality, setExportQuality] = useState<ExportQuality>("studio");

  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getSystemCapabilities().then((caps) => {
      if (caps) setSystemCaps(caps);
    });
    try {
      const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setPresets(parsed);
      }
    } catch {
      // Ignore storage error
    }
  }, []);

  const primaryItem = queueItems[0] ?? null;

  const detectVideoRatio = (selectedFile: File) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    const objectUrl = URL.createObjectURL(selectedFile);
    video.src = objectUrl;
    video.onloadedmetadata = () => {
      URL.revokeObjectURL(objectUrl);
      if (video.videoWidth > video.videoHeight) {
        setDetectedRatio("landscape");
      } else if (Math.abs(video.videoWidth - video.videoHeight) < 50) {
        setDetectedRatio("square");
      } else {
        setDetectedRatio("vertical");
      }
    };
    video.onerror = () => URL.revokeObjectURL(objectUrl);
  };

  const handleAddFiles = (newItems: SelectedVideoItem[]) => {
    setError(null);
    setBatchResults([]);
    setQueueItems((prev) => {
      const combined = [...prev, ...newItems];
      if (prev.length === 0 && newItems[0]) {
        detectVideoRatio(newItems[0].file);
      }
      return combined;
    });
  };

  const handleRemoveItem = (id: string) => {
    setQueueItems((prev) => prev.filter((item) => item.id !== id));
    setError(null);
  };

  const handleClearAll = () => {
    setQueueItems([]);
    setBatchResults([]);
    setError(null);
  };

  const handleSavePreset = () => {
    const trimmed = newPresetName.trim();
    if (!trimmed) {
      toast.error("Enter a preset name first.");
      return;
    }
    const preset: SavedBrandPreset = {
      id: `${Date.now()}`,
      name: trimmed,
      settings: {
        captionStyle: selectedStyle,
        captionPosition,
        alignment,
        wordsPerSegment: wordsPerSegment === "auto" ? null : parseInt(wordsPerSegment, 10),
        maxLines: parseInt(maxLines, 10) || 2,
        fontFamily: selectedFont,
        fontSizeScale,
        textTransform,
        primaryColor: customPrimaryColor,
        highlightColor: customHighlightColor,
        outlineEnabled,
        outlineColor: customOutlineColor,
        outlineSize: outlineSize === "default" ? null : parseFloat(outlineSize),
        animationType: selectedAnimation,
        backgroundMode,
        backgroundColor,
        backgroundOpacity,
        exportQuality,
      },
    };
    const next = [...presets, preset];
    setPresets(next);
    setNewPresetName("");
    try {
      localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota
    }
    toast.success(`Saved preset "${trimmed}"`);
  };

  const handleApplyPreset = (preset: SavedBrandPreset) => {
    const s = preset.settings;
    if (s.captionStyle) setSelectedStyle(s.captionStyle);
    if (typeof s.captionPosition === "number") setCaptionPosition(s.captionPosition);
    if (s.alignment) setAlignment(s.alignment);
    if (s.wordsPerSegment !== undefined) {
      setWordsPerSegment(s.wordsPerSegment === null ? "auto" : String(s.wordsPerSegment));
    }
    if (s.maxLines) setMaxLines(String(s.maxLines));
    if (s.fontFamily) setSelectedFont(s.fontFamily);
    if (typeof s.fontSizeScale === "number") setFontSizeScale(s.fontSizeScale);
    if (s.textTransform) setTextTransform(s.textTransform);
    if (s.primaryColor !== undefined) setCustomPrimaryColor(s.primaryColor);
    if (s.highlightColor !== undefined) setCustomHighlightColor(s.highlightColor);
    if (typeof s.outlineEnabled === "boolean") setOutlineEnabled(s.outlineEnabled);
    if (s.outlineColor !== undefined) setCustomOutlineColor(s.outlineColor);
    if (s.outlineSize !== undefined) {
      setOutlineSize(s.outlineSize === null ? "default" : String(s.outlineSize));
    }
    if (s.animationType) setSelectedAnimation(s.animationType);
    if (s.backgroundMode) setBackgroundMode(s.backgroundMode);
    if (s.backgroundColor) setBackgroundColor(s.backgroundColor);
    if (typeof s.backgroundOpacity === "number") setBackgroundOpacity(s.backgroundOpacity);
    if (s.exportQuality) setExportQuality(s.exportQuality);
    toast.success(`Applied preset "${preset.name}"`);
  };

  const handleDeletePreset = (id: string) => {
    const next = presets.filter((p) => p.id !== id);
    setPresets(next);
    try {
      localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  };

  const handleResetAdvanced = () => {
    setWordsPerSegment("2");
    setMaxLines("2");
    setSelectedFont("default");
    setFontSizeScale(1.0);
    setTextTransform("uppercase");
    setAlignment("center");
    setCustomPrimaryColor("");
    setCustomHighlightColor("");
    setOutlineEnabled(true);
    setCustomOutlineColor("");
    setOutlineSize("default");
    setSelectedAnimation("default");
    setBackgroundMode("none");
    setBackgroundColor("#000000");
    setBackgroundOpacity(75);
  };

  const submitSingleQueueIndex = async (idx: number, itemsSnapshot: SelectedVideoItem[]) => {
    const item = itemsSnapshot[idx];
    if (!item) return;

    setActiveBatchIdx(idx);
    setViewState("uploading");
    setUploadProgress(0);
    setError(null);

    if (itemsSnapshot.length > 1) {
      setBatchResults((prev) =>
        prev.map((r, i) => (i === idx ? { ...r, status: "uploading" } : r)),
      );
    }

    const formData = new FormData();
    formData.append("file", item.file);
    formData.append("captionStyle", selectedStyle);
    formData.append("captionPosition", String(captionPosition));
    formData.append("aspectRatio", aspectRatio);
    formData.append("alignment", alignment);
    formData.append("backgroundMode", backgroundMode);
    formData.append("backgroundColor", backgroundColor);
    formData.append("backgroundOpacity", String(backgroundOpacity));
    formData.append("exportQuality", exportQuality);
    if (selectedLanguage !== "auto") {
      formData.append("language", selectedLanguage);
    }
    formData.append("modelSize", selectedModel);
    if (wordsPerSegment !== "auto") {
      formData.append("wordsPerSegment", wordsPerSegment);
    }
    formData.append("maxLines", maxLines);
    if (selectedFont !== "default") {
      formData.append("fontFamily", selectedFont);
    }
    formData.append("fontSizeScale", String(fontSizeScale));
    formData.append("textTransform", textTransform);
    if (customPrimaryColor) formData.append("primaryColor", customPrimaryColor);
    if (customHighlightColor) formData.append("highlightColor", customHighlightColor);
    formData.append("outlineEnabled", String(outlineEnabled));
    if (customOutlineColor) formData.append("outlineColor", customOutlineColor);
    if (outlineSize !== "default") formData.append("outlineSize", outlineSize);
    if (selectedAnimation !== "default") formData.append("animationType", selectedAnimation);

    if (hookText.trim()) {
      formData.append("hookText", hookText.trim());
      formData.append("hookDuration", String(hookDuration));
    }
    if (translateToEnglish) formData.append("translateToEnglish", "true");
    if (removeFillers) formData.append("removeFillers", "true");
    if (censorProfanity) formData.append("censorProfanity", "true");
    if (customPrompt.trim()) formData.append("customPrompt", customPrompt.trim());
    if (trimStart.trim()) formData.append("trimStart", trimStart.trim());
    if (trimEnd.trim()) formData.append("trimEnd", trimEnd.trim());
    if (loudnorm) formData.append("loudnorm", "true");
    if (removeSilence) formData.append("removeSilence", "true");

    try {
      const backendResult = await uploadVideoDirect(
        `${clientEnv.NEXT_PUBLIC_BACKEND_URL}/api/process`,
        formData,
        (pct) => setUploadProgress(pct),
      );

      const saved = await registerCaptionJob({
        backendJobId: backendResult.jobId,
        originalFileName: item.file.name,
        fileSize: item.file.size,
        durationSeconds: item.duration > 0 ? item.duration : null,
        captionStyle: selectedStyle,
        captionPosition,
        language: translateToEnglish ? "en" : selectedLanguage,
        modelSize: selectedModel,
        aspectRatio,
        fontFamily: selectedFont,
        animationType: selectedAnimation,
        alignment,
        backgroundMode,
        exportQuality,
      });

      if ("error" in saved) {
        throw new Error(saved.error);
      }

      if (itemsSnapshot.length > 1) {
        setBatchResults((prev) =>
          prev.map((r, i) =>
            i === idx ? { ...r, status: "processing", prismaJobId: saved.jobId } : r,
          ),
        );
      }

      setJobId(saved.jobId);
      setViewState("processing");
      setUploadProgress(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to upload video.";
      if (itemsSnapshot.length > 1) {
        setBatchResults((prev) =>
          prev.map((r, i) => (i === idx ? { ...r, status: "failed", error: msg } : r)),
        );
        const nextIdx = idx + 1;
        if (nextIdx < itemsSnapshot.length) {
          void submitSingleQueueIndex(nextIdx, itemsSnapshot);
        } else {
          setViewState("idle");
          setUploadProgress(null);
          setJobId(null);
        }
      } else {
        setError(msg);
        setViewState("idle");
        setUploadProgress(null);
      }
    }
  };

  const handleSubmit = async () => {
    if (queueItems.length === 0) return;
    if (queueItems.length > 1) {
      setBatchResults(
        queueItems.map((item) => ({ name: item.file.name, status: "pending" })),
      );
    } else {
      setBatchResults([]);
    }
    await submitSingleQueueIndex(0, queueItems);
  };

  const advanceBatchOrFinish = (
    status: "completed" | "failed" | "cancelled",
    completedJobId: string,
    errMsg?: string,
  ) => {
    if (queueItems.length <= 1) {
      if (status === "completed") {
        setViewState("complete");
        router.push(`/captions/${completedJobId}`);
      } else {
        setError(errMsg || (status === "cancelled" ? "Job cancelled by user." : "Processing failed."));
        setViewState("idle");
        setUploadProgress(null);
        setJobId(null);
      }
      return;
    }

    setBatchResults((prev) =>
      prev.map((r, i) =>
        i === activeBatchIdx
          ? { ...r, status, prismaJobId: completedJobId, error: errMsg }
          : r,
      ),
    );

    const nextIdx = activeBatchIdx + 1;
    if (nextIdx < queueItems.length) {
      void submitSingleQueueIndex(nextIdx, queueItems);
    } else {
      setViewState("idle");
      setUploadProgress(null);
      setJobId(null);
      toast.success("Batch queue finished! View all results below or in History.");
    }
  };

  const isUploading = viewState === "uploading";
  const isProcessing = viewState === "processing";
  const styleConfig = CAPTION_STYLE_CONFIGS[selectedStyle];

  const parsedWordsPerSegment =
    wordsPerSegment === "auto" ? 2 : parseInt(wordsPerSegment, 10);
  const parsedOutlineSize =
    outlineSize === "default" ? null : parseFloat(outlineSize);

  const cachedModels = new Set(systemCaps?.cachedModels ?? []);
  const isModelCached = cachedModels.has(selectedModel);

  return (
    <section className="relative min-h-[85vh] overflow-hidden bg-white pt-24 dark:bg-black">
      <div className="absolute inset-0 bg-gradient-to-b from-[#459F94]/5 via-white to-white dark:from-[#459F94]/10 dark:via-black dark:to-black" />
      <div className="bg-grid-dots absolute inset-0 opacity-[0.03] dark:opacity-[0.05]" />

      <div className="container relative mx-auto px-6 py-10">
        <div className="mb-8 max-w-3xl">
          <div className="animate-fade-up stagger-1 mb-4 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 rounded-lg border border-[#459F94]/30 bg-[#459F94]/10 px-3.5 py-1.5 text-xs font-semibold text-[#459F94] dark:bg-[#459F94]/20">
              <Sparkles className="h-3.5 w-3.5" />
              100% Free, Local &amp; Open Source Studio
            </span>

            {systemCaps && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/80 px-3 py-1.5 text-xs font-medium text-muted-foreground">
                <Cpu className="h-3.5 w-3.5 text-[#459F94]" />
                {systemCaps.cudaAvailable ? "GPU CUDA Ready" : "CPU Mode"} ·{" "}
                {systemCaps.ffmpegAvailable ? "FFmpeg Ready" : "FFmpeg Missing"}
              </span>
            )}
          </div>

          <h1 className="animate-fade-up stagger-2 mb-4 text-4xl font-bold tracking-tight text-gray-900 sm:text-5xl lg:text-6xl dark:text-white">
            AI-Powered{" "}
            <span className="bg-gradient-to-r from-[#459F94] to-[#EDB118] bg-clip-text text-transparent">
              Animated Captions
            </span>{" "}
            for Desktop &amp; Mobile
          </h1>

          <p className="animate-fade-up stagger-3 text-lg text-gray-600 sm:text-xl dark:text-gray-400">
            Word-level animated subtitles in 11 creator styles with pill backdrops,
            batch queue, translation, clip trimming, and transparent overlay exports.
          </p>
        </div>

        <div className="flex flex-col gap-8 lg:flex-row lg:items-start lg:gap-10">
          {/* Left Column - Studio Controls */}
          <div className="min-w-0 flex-1">
            <div className="animate-fade-up stagger-4 rounded-xl border border-gray-200 bg-white/85 p-6 shadow-xl backdrop-blur-sm sm:p-8 dark:border-gray-800 dark:bg-gray-900/85">
              {isProcessing && jobId && (
                <ProcessingView
                  jobId={jobId}
                  batchLabel={
                    queueItems.length > 1
                      ? `Clip ${activeBatchIdx + 1} of ${queueItems.length}`
                      : null
                  }
                  onComplete={(jid) => advanceBatchOrFinish("completed", jid)}
                  onError={(msg) => advanceBatchOrFinish("failed", jobId, msg)}
                  onCancelled={() => advanceBatchOrFinish("cancelled", jobId)}
                />
              )}

              {!isProcessing && (
                <div className="space-y-6">
                  <VideoDropzone
                    items={queueItems}
                    onAddFiles={handleAddFiles}
                    onRemoveItem={handleRemoveItem}
                    onClearAll={handleClearAll}
                    uploadProgress={uploadProgress}
                    disabled={isUploading}
                  />

                  {/* Batch Queue Results Summary */}
                  {batchResults.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-4">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                          Batch Results
                        </span>
                        <Link
                          href="/history"
                          className="text-xs font-semibold text-[#459F94] hover:underline"
                        >
                          Open History &rarr;
                        </Link>
                      </div>
                      <div className="space-y-1.5">
                        {batchResults.map((res, idx) => (
                          <div
                            key={`${res.name}-${idx}`}
                            className="flex items-center justify-between rounded-lg bg-background px-3 py-2 text-xs"
                          >
                            <span className="truncate font-medium text-foreground">
                              {res.name}
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              {res.status === "completed" && res.prismaJobId ? (
                                <Link
                                  href={`/captions/${res.prismaJobId}`}
                                  className="inline-flex items-center gap-1 font-semibold text-green-600 hover:underline dark:text-green-400"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  View Result
                                </Link>
                              ) : res.status === "failed" ? (
                                <span className="inline-flex items-center gap-1 text-red-500" title={res.error}>
                                  <XCircle className="h-3.5 w-3.5" />
                                  Failed
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-muted-foreground capitalize">
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  {res.status}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Style Picker + Saved Brand Presets */}
                  <div>
                    <label className="mb-2 block text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                      Choose Caption Style (11 Creator Presets)
                    </label>
                    <CaptionStylePicker
                      selectedStyle={selectedStyle}
                      onStyleChange={setSelectedStyle}
                    />

                    {/* Brand Presets Bar */}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {presets.map((p) => (
                        <div
                          key={p.id}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#459F94]/40 bg-[#459F94]/10 px-2.5 py-1 text-xs font-medium text-[#459F94]"
                        >
                          <button
                            type="button"
                            onClick={() => handleApplyPreset(p)}
                            className="cursor-pointer hover:underline"
                          >
                            {p.name}
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete preset ${p.name}`}
                            onClick={() => handleDeletePreset(p.id)}
                            className="cursor-pointer opacity-60 hover:opacity-100"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}

                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={newPresetName}
                          onChange={(e) => setNewPresetName(e.target.value)}
                          placeholder="Save custom preset..."
                          className="w-36 rounded-lg border border-border bg-background px-2.5 py-1 text-xs focus:border-[#459F94] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleSavePreset}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-[#459F94] hover:text-[#459F94]"
                        >
                          <Bookmark className="h-3 w-3" />
                          Save
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Primary Options: Language & Whisper Model */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        <Languages className="h-3.5 w-3.5 text-[#459F94]" />
                        Language
                      </label>
                      <select
                        value={selectedLanguage}
                        onChange={(e) => setSelectedLanguage(e.target.value)}
                        disabled={isUploading}
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                      >
                        {POPULAR_LANGUAGES.map((lang) => (
                          <option key={lang.code} value={lang.code}>
                            {lang.label}
                          </option>
                        ))}
                      </select>
                      <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={translateToEnglish}
                          onChange={(e) => setTranslateToEnglish(e.target.checked)}
                          className="rounded border-border accent-[#459F94]"
                        />
                        <span>Translate spoken audio to English captions</span>
                      </label>
                    </div>

                    <div>
                      <label className="mb-2 flex items-center justify-between text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        <span className="flex items-center gap-1.5">
                          <Cpu className="h-3.5 w-3.5 text-[#459F94]" />
                          Whisper Model
                        </span>
                        {systemCaps && (
                          <span
                            className={
                              isModelCached
                                ? "text-[10px] font-semibold text-green-600 dark:text-green-400"
                                : "text-[10px] font-medium text-amber-600 dark:text-amber-400"
                            }
                          >
                            {isModelCached ? "Cached locally" : "Downloads on 1st run"}
                          </span>
                        )}
                      </label>
                      <select
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        disabled={isUploading}
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                      >
                        {MODEL_OPTIONS.map((opt) => {
                          const cached = cachedModels.has(opt.size);
                          return (
                            <option key={opt.size} value={opt.size}>
                              {opt.label} ({cached ? "Cached" : opt.sizeHint})
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  </div>

                  {/* Accordion 1: Typography, Backdrop & Motion */}
                  <div className="overflow-hidden rounded-xl border border-border/70 bg-muted/20">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced(!showAdvanced)}
                      className="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted/40"
                    >
                      <div className="flex items-center gap-2">
                        <SlidersHorizontal className="h-4 w-4 text-[#459F94]" />
                        <span>Typography, Backdrop Pill &amp; Motion Controls</span>
                      </div>
                      {showAdvanced ? (
                        <ChevronUp className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      )}
                    </button>

                    {showAdvanced && (
                      <div className="space-y-4 border-t border-border/70 p-4">
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={handleResetAdvanced}
                            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-[#459F94]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Reset typography
                          </button>
                        </div>

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <WrapText className="h-3.5 w-3.5 text-[#459F94]" />
                              Words / Block
                            </label>
                            <select
                              value={wordsPerSegment}
                              onChange={(e) => setWordsPerSegment(e.target.value)}
                              disabled={isUploading}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                            >
                              {WORDS_PER_BLOCK_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <WrapText className="h-3.5 w-3.5 text-[#459F94]" />
                              Max Lines
                            </label>
                            <div className="flex gap-1.5">
                              {(["1", "2"] as const).map((val) => (
                                <button
                                  key={val}
                                  type="button"
                                  onClick={() => setMaxLines(val)}
                                  className={`flex-1 cursor-pointer rounded-lg border py-2 text-xs font-medium transition-colors ${
                                    maxLines === val
                                      ? "border-[#459F94] bg-[#459F94]/10 text-[#459F94]"
                                      : "border-border text-muted-foreground hover:border-[#459F94]/50"
                                  }`}
                                >
                                  {val} Line{val === "2" ? "s" : ""}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <AlignCenter className="h-3.5 w-3.5 text-[#459F94]" />
                              Alignment
                            </label>
                            <div className="flex gap-1.5">
                              {(
                                [
                                  { id: "left", Icon: AlignLeft },
                                  { id: "center", Icon: AlignCenter },
                                  { id: "right", Icon: AlignRight },
                                ] as const
                              ).map(({ id, Icon }) => (
                                <button
                                  key={id}
                                  type="button"
                                  aria-label={`Align ${id}`}
                                  onClick={() => setAlignment(id)}
                                  className={`flex flex-1 cursor-pointer items-center justify-center rounded-lg border py-2 transition-colors ${
                                    alignment === id
                                      ? "border-[#459F94] bg-[#459F94]/10 text-[#459F94]"
                                      : "border-border text-muted-foreground hover:border-[#459F94]/50"
                                  }`}
                                >
                                  <Icon className="h-4 w-4" />
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Type className="h-3.5 w-3.5 text-[#459F94]" />
                              Font Family
                            </label>
                            <select
                              value={selectedFont}
                              onChange={(e) => setSelectedFont(e.target.value)}
                              disabled={isUploading}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                            >
                              {FONT_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Type className="h-3.5 w-3.5 text-[#459F94]" />
                              Font Size Scaling
                            </label>
                            <select
                              value={fontSizeScale}
                              onChange={(e) => setFontSizeScale(parseFloat(e.target.value))}
                              disabled={isUploading}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                            >
                              {FONT_SIZE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Background Box / Pill Mode */}
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Layers className="h-3.5 w-3.5 text-[#459F94]" />
                              Backdrop Mode
                            </label>
                            <select
                              value={backgroundMode}
                              onChange={(e) => setBackgroundMode(e.target.value as BackgroundMode)}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                            >
                              <option value="none">None (Outline Only)</option>
                              <option value="box">Full Caption Box</option>
                              <option value="pill">Active Word Pill</option>
                            </select>
                          </div>

                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Pipette className="h-3.5 w-3.5 text-[#459F94]" />
                              Backdrop Color
                            </label>
                            <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5">
                              <input
                                type="color"
                                value={backgroundColor}
                                onChange={(e) => setBackgroundColor(e.target.value)}
                                disabled={backgroundMode === "none"}
                                className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent disabled:opacity-40"
                              />
                              <span className="text-xs text-muted-foreground">
                                {backgroundMode === "none" ? "Disabled" : backgroundColor}
                              </span>
                            </div>
                          </div>

                          <div>
                            <label className="mb-2 block text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              Backdrop Opacity ({backgroundOpacity}%)
                            </label>
                            <input
                              type="range"
                              min={15}
                              max={100}
                              value={backgroundOpacity}
                              disabled={backgroundMode === "none"}
                              onChange={(e) => setBackgroundOpacity(parseInt(e.target.value, 10))}
                              className="mt-2 w-full accent-[#459F94] disabled:opacity-40"
                            />
                          </div>
                        </div>

                        {/* Outline Controls */}
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Layers className="h-3.5 w-3.5 text-[#459F94]" />
                              Text Outline
                            </label>
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => setOutlineEnabled(true)}
                                className={`flex-1 cursor-pointer rounded-lg border py-2 text-xs font-medium transition-colors ${
                                  outlineEnabled
                                    ? "border-[#459F94] bg-[#459F94]/10 text-[#459F94]"
                                    : "border-border text-muted-foreground hover:border-[#459F94]/50"
                                }`}
                              >
                                On
                              </button>
                              <button
                                type="button"
                                onClick={() => setOutlineEnabled(false)}
                                className={`flex-1 cursor-pointer rounded-lg border py-2 text-xs font-medium transition-colors ${
                                  !outlineEnabled
                                    ? "border-[#459F94] bg-[#459F94]/10 text-[#459F94]"
                                    : "border-border text-muted-foreground hover:border-[#459F94]/50"
                                }`}
                              >
                                Off
                              </button>
                            </div>
                          </div>

                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Pipette className="h-3.5 w-3.5 text-[#459F94]" />
                              Outline Color
                            </label>
                            <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5">
                              <input
                                type="color"
                                value={customOutlineColor || styleConfig.outlineColor}
                                onChange={(e) => setCustomOutlineColor(e.target.value)}
                                disabled={!outlineEnabled || backgroundMode !== "none"}
                                className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent disabled:opacity-40"
                              />
                              <span className="truncate text-xs text-muted-foreground">
                                {outlineEnabled ? customOutlineColor || "Default" : "Disabled"}
                              </span>
                            </div>
                          </div>

                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Layers className="h-3.5 w-3.5 text-[#459F94]" />
                              Outline Thickness
                            </label>
                            <select
                              value={outlineSize}
                              onChange={(e) => setOutlineSize(e.target.value)}
                              disabled={!outlineEnabled || backgroundMode !== "none" || isUploading}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none disabled:opacity-40"
                            >
                              {OUTLINE_SIZE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Sparkles className="h-3.5 w-3.5 text-[#459F94]" />
                              Motion Graphics Animation
                            </label>
                            <select
                              value={selectedAnimation}
                              onChange={(e) => setSelectedAnimation(e.target.value)}
                              disabled={isUploading}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                            >
                              {ANIMATION_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <CaseSensitive className="h-3.5 w-3.5 text-[#459F94]" />
                              Text Transform
                            </label>
                            <select
                              value={textTransform}
                              onChange={(e) => setTextTransform(e.target.value)}
                              disabled={isUploading}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-[#459F94] focus:outline-none"
                            >
                              {TEXT_CASE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
                            <input
                              type="color"
                              value={customPrimaryColor || styleConfig.primaryColor}
                              onChange={(e) => setCustomPrimaryColor(e.target.value)}
                              className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent"
                            />
                            <span className="text-xs text-muted-foreground">
                              Main Color: {customPrimaryColor || styleConfig.primaryColor}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
                            <input
                              type="color"
                              value={customHighlightColor || styleConfig.highlightColor}
                              onChange={(e) => setCustomHighlightColor(e.target.value)}
                              className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent"
                            />
                            <span className="text-xs text-muted-foreground">
                              Active Color: {customHighlightColor || styleConfig.highlightColor}
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Accordion 2: Clip Trim, Opening Hook, Speech & Audio Polish */}
                  <div className="overflow-hidden rounded-xl border border-border/70 bg-muted/20">
                    <button
                      type="button"
                      onClick={() => setShowAudioTools(!showAudioTools)}
                      className="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted/40"
                    >
                      <div className="flex items-center gap-2">
                        <Wand2 className="h-4 w-4 text-[#EDB118]" />
                        <span>Clip Trim, Opening Hook, Glossary &amp; Audio Polish</span>
                      </div>
                      {showAudioTools ? (
                        <ChevronUp className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      )}
                    </button>

                    {showAudioTools && (
                      <div className="space-y-4 border-t border-border/70 p-4">
                        {/* Opening Hook Banner */}
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div className="sm:col-span-2">
                            <label className="mb-1.5 block text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              Opening Hook Title Banner (Optional)
                            </label>
                            <input
                              type="text"
                              value={hookText}
                              onChange={(e) => setHookText(e.target.value)}
                              placeholder="e.g. 3 secrets nobody tells you..."
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-[#459F94] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1.5 block text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              Hook Duration (sec)
                            </label>
                            <input
                              type="number"
                              min={0.5}
                              max={15}
                              step={0.5}
                              value={hookDuration}
                              onChange={(e) => setHookDuration(parseFloat(e.target.value) || 3)}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-[#459F94] focus:outline-none"
                            />
                          </div>
                        </div>

                        {/* Clip Trim & Export Quality */}
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Scissors className="h-3 w-3 text-[#459F94]" />
                              Trim Start (sec)
                            </label>
                            <input
                              type="number"
                              min={0}
                              step={0.5}
                              value={trimStart}
                              onChange={(e) => setTrimStart(e.target.value)}
                              placeholder="0"
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-[#459F94] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1.5 flex items-center gap-1 text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              <Scissors className="h-3 w-3 text-[#459F94]" />
                              Trim End (sec)
                            </label>
                            <input
                              type="number"
                              min={0.5}
                              step={0.5}
                              value={trimEnd}
                              onChange={(e) => setTrimEnd(e.target.value)}
                              placeholder="Full length"
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-[#459F94] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1.5 block text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                              Export Quality
                            </label>
                            <select
                              value={exportQuality}
                              onChange={(e) => setExportQuality(e.target.value as ExportQuality)}
                              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-[#459F94] focus:outline-none"
                            >
                              {QUALITY_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Custom Glossary / Prompt */}
                        <div>
                          <label className="mb-1.5 block text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                            Custom Vocabulary / Speaker Names (Improves AI Spelling)
                          </label>
                          <input
                            type="text"
                            value={customPrompt}
                            onChange={(e) => setCustomPrompt(e.target.value)}
                            placeholder="e.g. Next.js, Kubernetes, Anthropic, SaaS, specific names..."
                            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-[#459F94] focus:outline-none"
                          />
                        </div>

                        {/* Speech & Audio Toggles */}
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs">
                            <input
                              type="checkbox"
                              checked={removeFillers}
                              onChange={(e) => setRemoveFillers(e.target.checked)}
                              className="accent-[#459F94]"
                            />
                            <span>Remove filler words (um, uh, erm)</span>
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs">
                            <input
                              type="checkbox"
                              checked={censorProfanity}
                              onChange={(e) => setCensorProfanity(e.target.checked)}
                              className="accent-[#459F94]"
                            />
                            <span>Censor profanity (f***)</span>
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs">
                            <input
                              type="checkbox"
                              checked={loudnorm}
                              onChange={(e) => setLoudnorm(e.target.checked)}
                              className="accent-[#459F94]"
                            />
                            <Volume2 className="h-3.5 w-3.5 text-[#459F94]" />
                            <span>Normalize audio (-14 LUFS)</span>
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs">
                            <input
                              type="checkbox"
                              checked={removeSilence}
                              onChange={(e) => setRemoveSilence(e.target.checked)}
                              className="accent-[#459F94]"
                            />
                            <Scissors className="h-3.5 w-3.5 text-[#459F94]" />
                            <span>Auto jump-cut long silences</span>
                          </label>
                        </div>
                      </div>
                    )}
                  </div>

                  {error && (
                    <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
                      {error}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleSubmit()}
                    disabled={queueItems.length === 0 || isUploading}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#459F94] to-[#367d74] px-6 py-3.5 text-base font-semibold text-white shadow-lg shadow-[#459F94]/25 transition-all hover:opacity-95 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {isUploading ? (
                      <>
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                        <span>Uploading ({uploadProgress ?? 0}%)...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-5 w-5" />
                        <span>
                          {queueItems.length > 1
                            ? `Generate Captions (${queueItems.length} Videos)`
                            : "Generate Captions"}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="animate-fade-up stagger-6 mt-6 flex flex-wrap items-center justify-center gap-6 sm:justify-start">
              {trustIndicators.map((item) => (
                <div
                  key={item.text}
                  className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400"
                >
                  <item.icon className="h-4 w-4 text-[#459F94]" />
                  <span>{item.text}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right Column - Live Preview */}
          <div className="w-full shrink-0 lg:sticky lg:top-28 lg:w-[460px]">
            <div className="w-full rounded-xl border border-gray-200 bg-white/85 p-6 shadow-xl backdrop-blur-sm dark:border-gray-800 dark:bg-gray-900/85">
              <div className="mb-4 text-center text-xs font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                Live Aspect Ratio &amp; Style Preview
              </div>
              <CaptionPreview
                style={styleConfig}
                position={captionPosition}
                onPositionChange={setCaptionPosition}
                aspectRatio={aspectRatio}
                detectedRatio={detectedRatio}
                onAspectRatioChange={setAspectRatio}
                wordsPerSegment={parsedWordsPerSegment}
                fontFamily={selectedFont}
                fontSizeScale={fontSizeScale}
                textTransform={textTransform}
                primaryColorOverride={customPrimaryColor || null}
                highlightColorOverride={customHighlightColor || null}
                maxLines={parseInt(maxLines, 10) || 2}
                outlineEnabled={outlineEnabled}
                outlineColorOverride={customOutlineColor || null}
                outlineSizeOverride={parsedOutlineSize}
                animationTypeOverride={selectedAnimation}
                alignment={alignment}
                backgroundMode={backgroundMode}
                backgroundColor={backgroundColor}
                backgroundOpacity={backgroundOpacity}
                hookText={hookText}
                videoFile={primaryItem?.file ?? null}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
