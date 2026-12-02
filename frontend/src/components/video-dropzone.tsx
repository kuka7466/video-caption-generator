"use client";

import { useCallback, useRef, useState } from "react";
import { Upload, X, FileVideo, Plus } from "lucide-react";
import { cn, formatBytes, formatDuration } from "~/lib/utils";

const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500 MB
const ACCEPTED_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const ACCEPTED_EXTENSIONS = /\.(mp4|mov|webm)$/i;
const ACCEPT_ATTR = ".mp4,.mov,.webm";

export interface SelectedVideoItem {
  id: string;
  file: File;
  duration: number;
}

interface VideoDropzoneProps {
  items: SelectedVideoItem[];
  onAddFiles: (newItems: SelectedVideoItem[]) => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  uploadProgress: number | null;
  disabled?: boolean;
}

function getVideoDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";

    const url = URL.createObjectURL(file);
    video.src = url;

    video.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(video.duration) ? video.duration : 0);
    };

    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to load video metadata"));
    };
  });
}

export function VideoDropzone({
  items,
  onAddFiles,
  onRemoveItem,
  onClearAll,
  uploadProgress,
  disabled,
}: VideoDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const validateAndAdd = useCallback(
    async (fileList: FileList | File[]) => {
      setError(null);
      const candidates = Array.from(fileList);
      if (candidates.length === 0) return;

      const validItems: SelectedVideoItem[] = [];
      const errors: string[] = [];

      for (const selected of candidates) {
        const hasValidMime = selected.type ? ACCEPTED_TYPES.has(selected.type) : false;
        const hasValidExt = ACCEPTED_EXTENSIONS.test(selected.name);
        if (!hasValidMime && !hasValidExt) {
          errors.push(`${selected.name}: unsupported format (use MP4, MOV, or WebM)`);
          continue;
        }
        if (selected.size === 0) {
          errors.push(`${selected.name}: file is empty`);
          continue;
        }
        if (selected.size > MAX_FILE_SIZE) {
          errors.push(`${selected.name}: exceeds 500 MB limit`);
          continue;
        }
        try {
          const dur = await getVideoDuration(selected);
          validItems.push({
            id: `${selected.name}-${selected.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            file: selected,
            duration: dur,
          });
        } catch {
          errors.push(`${selected.name}: could not read video metadata`);
        }
      }

      if (errors.length > 0) {
        setError(errors[0]);
      }
      if (validItems.length > 0) {
        onAddFiles(validItems);
      }
    },
    [onAddFiles],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragOver(false);
      if (e.dataTransfer.files.length > 0) {
        void validateAndAdd(e.dataTransfer.files);
      }
    },
    [validateAndAdd],
  );

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
  }, []);

  const handleClick = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files.length > 0) {
        void validateAndAdd(e.target.files);
      }
      e.target.value = "";
    },
    [validateAndAdd],
  );

  const isUploading = uploadProgress !== null;
  const hasItems = items.length > 0;

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        onChange={handleInputChange}
        className="hidden"
        disabled={disabled}
      />

      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        onClick={!hasItems && !disabled ? handleClick : undefined}
        onKeyDown={(e) => {
          if (!hasItems && !disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            handleClick();
          }
        }}
        onDrop={!disabled ? handleDrop : undefined}
        onDragOver={!disabled ? handleDragOver : undefined}
        onDragLeave={!disabled ? handleDragLeave : undefined}
        className={cn(
          "rounded-xl border-2 border-dashed p-5 transition-colors duration-200 sm:p-6",
          disabled && "pointer-events-none opacity-60",
          !hasItems && !disabled && "cursor-pointer",
          isDragOver
            ? "border-[#459F94] bg-[#459F94]/10"
            : "border-border hover:border-[#459F94]/50",
          hasItems && "border-solid bg-muted/20",
        )}
      >
        {!hasItems && (
          <div className="flex flex-col items-center gap-3 py-2 text-center">
            <div className="rounded-full bg-[#459F94]/10 p-3.5 text-[#459F94]">
              <Upload className="h-6 w-6" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">
                Drop one or multiple videos here, or click to browse
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                MP4, MOV, or WebM up to 500 MB each · Batch queue supported
              </p>
            </div>
          </div>
        )}

        {hasItems && !isUploading && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {items.length === 1 ? "Selected Video" : `Batch Queue (${items.length} videos)`}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleClick}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs font-medium text-foreground transition-colors hover:border-[#459F94] hover:text-[#459F94]"
                >
                  <Plus className="h-3 w-3" />
                  Add more
                </button>
                {items.length > 1 && (
                  <button
                    type="button"
                    onClick={onClearAll}
                    className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-destructive"
                  >
                    Clear all
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-44 space-y-2 overflow-y-auto pr-1">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-3 rounded-lg border border-border/70 bg-background px-3 py-2"
                >
                  <div className="rounded-md bg-[#459F94]/10 p-2 text-[#459F94]">
                    <FileVideo className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {item.file.name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatBytes(item.file.size)}
                      {item.duration > 0 ? ` · ${formatDuration(item.duration)}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${item.file.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(item.id);
                    }}
                    className="cursor-pointer rounded-full p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    disabled={disabled}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {hasItems && isUploading && (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-[#459F94]/10 p-2.5 text-[#459F94]">
                <FileVideo className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">
                  {items[0]?.file.name}
                </p>
                <p className="text-xs text-muted-foreground">
                  Uploading {formatBytes(items[0]?.file.size ?? 0)}
                </p>
              </div>
              <span className="text-sm font-semibold tabular-nums text-[#459F94]">
                {Math.round(uploadProgress)}%
              </span>
            </div>
            <progress
              value={Math.round(uploadProgress)}
              max={100}
              className="studio-progress"
              aria-label="Video upload progress"
            />
          </div>
        )}
      </div>

      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}
