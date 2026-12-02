export type CaptionStyle =
  | "hormozi"
  | "mrbeast"
  | "karaoke"
  | "minimal"
  | "bounce"
  | "classic"
  | "cyberpunk"
  | "aliabdaal"
  | "cinematic"
  | "spotlight"
  | "retrowave";

export type AnimationType =
  | "highlight"
  | "karaoke"
  | "scale"
  | "bounce"
  | "stretch"
  | "glitch"
  | "slide"
  | "blur";

export type AspectRatio = "auto" | "landscape" | "vertical" | "square" | "portrait";
export type TextAlignment = "left" | "center" | "right";
export type BackgroundMode = "none" | "box" | "pill";
export type ExportQuality = "studio" | "balanced" | "compact";

export type CaptionJobStatus =
  | "pending"
  | "uploading"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled";

export type CaptionPhase = "uploading" | "transcribing" | "burning" | "finalizing";

export interface CaptionStyleConfig {
  id: CaptionStyle;
  name: string;
  description: string;
  fontName: string;
  fontNameFallback: string;
  fontSize: number;
  primaryColor: string;
  highlightColor: string;
  outlineColor: string;
  shadowColor: string;
  shadowAlpha: number;
  outlineSize: number;
  shadowDepth: number;
  bold: boolean;
  italic: boolean;
  letterSpacing: number;
  wordSpacing: number;
  animationType: AnimationType;
  previewText: string;
  bestFor: string;
  previewFontSize: number;
  previewOutlineSize: number;
  previewShadowDepth: number;
  previewLetterSpacing: number;
}

export interface StyleSettingsPayload {
  captionStyle: CaptionStyle;
  captionPosition: number;
  alignment: TextAlignment;
  wordsPerSegment: number | null;
  maxLines: number;
  fontFamily: string;
  fontSizeScale: number;
  textTransform: string;
  primaryColor: string;
  highlightColor: string;
  outlineEnabled: boolean;
  outlineColor: string;
  outlineSize: number | null;
  animationType: string;
  aspectRatio: AspectRatio;
  backgroundMode: BackgroundMode;
  backgroundColor: string;
  backgroundOpacity: number;
  hookText: string;
  hookDuration: number;
  exportQuality: ExportQuality;
}

export interface SavedBrandPreset {
  id: string;
  name: string;
  settings: Partial<StyleSettingsPayload>;
}

export interface SystemCapabilities {
  ffmpegAvailable: boolean;
  cudaAvailable: boolean;
  cudaDeviceCount: number;
  activeDevice: string;
  cachedModels: string[];
}

export interface CaptionJob {
  id: string;
  displayName: string | null;
  originalFileName: string;
  fileSize: number;
  durationSeconds: number | null;
  captionStyle: CaptionStyle;
  captionPosition: number;
  status: CaptionJobStatus;
  progress: number;
  currentPhase: CaptionPhase | null;
  language: string | null;
  modelSize: string | null;
  aspectRatio: string | null;
  fontFamily: string | null;
  animationType: string | null;
  alignment: string | null;
  backgroundMode: string | null;
  exportQuality: string | null;
  errorMessage: string | null;
  backendJobId: string | null;
  processingTimeMs: number | null;
  outputFileSize: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackendStatusResponse {
  jobId: string;
  status: string;
  progress: number;
  currentPhase: string | null;
  language: string | null;
  durationSeconds: number | null;
  errorMessage: string | null;
  processingTimeMs: number | null;
}
