"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle,
  Loader2,
  Upload,
  Mic,
  Film,
  Download,
  AlertTriangle,
  XCircle,
} from "lucide-react";
import { cancelCaptionJob, getCaptionJobStatus } from "~/actions/captions";
import type { CaptionJob, CaptionPhase } from "~/types/caption";

interface ProcessingViewProps {
  jobId: string;
  batchLabel?: string | null;
  onComplete: (jobId: string) => void;
  onError: (error: string) => void;
  onCancelled?: () => void;
}

const PHASES: { id: CaptionPhase; label: string; icon: React.ReactNode }[] = [
  { id: "uploading", label: "Uploading", icon: <Upload className="h-4 w-4" /> },
  { id: "transcribing", label: "Transcribing", icon: <Mic className="h-4 w-4" /> },
  { id: "burning", label: "Burning", icon: <Film className="h-4 w-4" /> },
  { id: "finalizing", label: "Finalizing", icon: <Download className="h-4 w-4" /> },
];

const PHASE_ORDER: CaptionPhase[] = ["uploading", "transcribing", "burning", "finalizing"];
const MAX_CONSECUTIVE_POLL_ERRORS = 8;

function getPhaseLabel(phase: CaptionPhase | null): string {
  switch (phase) {
    case "uploading":
      return "Uploading Video...";
    case "transcribing":
      return "Transcribing Audio (AI)...";
    case "burning":
      return "Burning Captions (FFmpeg)...";
    case "finalizing":
      return "Finalizing Video...";
    default:
      return "Processing...";
  }
}

function getPhaseIndex(phase: CaptionPhase | null): number {
  if (!phase) return -1;
  return PHASE_ORDER.indexOf(phase);
}

export function ProcessingView({
  jobId,
  batchLabel,
  onComplete,
  onError,
  onCancelled,
}: ProcessingViewProps) {
  const [job, setJob] = useState<CaptionJob | null>(null);
  const [pollWarning, setPollWarning] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onCompleteRef = useRef(onComplete);
  const onErrorRef = useRef(onError);
  const onCancelledRef = useRef(onCancelled);
  const consecutiveErrorsRef = useRef(0);

  useEffect(() => {
    onCompleteRef.current = onComplete;
    onErrorRef.current = onError;
    onCancelledRef.current = onCancelled;
  }, [onComplete, onError, onCancelled]);

  useEffect(() => {
    let cancelled = false;
    consecutiveErrorsRef.current = 0;

    async function poll() {
      const result = await getCaptionJobStatus(jobId);
      if (cancelled) return;

      if (!result) {
        consecutiveErrorsRef.current += 1;
        if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_POLL_ERRORS) {
          if (intervalRef.current) clearInterval(intervalRef.current);
          onErrorRef.current("Job record not found.");
        }
        return;
      }

      if (result.pollError) {
        consecutiveErrorsRef.current += 1;
        setPollWarning(result.pollError);
        if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_POLL_ERRORS) {
          if (intervalRef.current) clearInterval(intervalRef.current);
          onErrorRef.current("Lost connection to caption backend while processing.");
        }
        return;
      }

      consecutiveErrorsRef.current = 0;
      setPollWarning(null);
      setJob(result);

      if (result.status === "completed") {
        if (intervalRef.current) clearInterval(intervalRef.current);
        onCompleteRef.current(jobId);
      } else if (result.status === "cancelled") {
        if (intervalRef.current) clearInterval(intervalRef.current);
        if (onCancelledRef.current) {
          onCancelledRef.current();
        } else {
          onErrorRef.current("Job cancelled by user.");
        }
      } else if (result.status === "failed") {
        if (intervalRef.current) clearInterval(intervalRef.current);
        onErrorRef.current(result.errorMessage ?? "Processing failed. Please try again.");
      }
    }

    void poll();
    intervalRef.current = setInterval(() => void poll(), 2000);

    return () => {
      cancelled = true;
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [jobId]);

  const handleCancel = async () => {
    setIsCancelling(true);
    await cancelCaptionJob(jobId);
    if (intervalRef.current) clearInterval(intervalRef.current);
    if (onCancelledRef.current) {
      onCancelledRef.current();
    } else {
      onErrorRef.current("Job cancelled by user.");
    }
  };

  const currentPhase = job?.currentPhase ?? null;
  const progress = job?.progress ?? 0;
  const currentPhaseIndex = getPhaseIndex(currentPhase);

  return (
    <div className="flex flex-col gap-6">
      <div className="relative aspect-video overflow-hidden rounded-xl bg-[#0a0a0a]">
        <div className="bg-grid-scanner absolute inset-0 opacity-20" />
        <div className="animate-scan-line absolute inset-y-0 w-0.5 bg-gradient-to-b from-transparent via-[#459F94] to-transparent opacity-80" />

        <div className="absolute top-3 left-3 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 backdrop-blur-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#459F94]" />
          <span className="text-xs font-medium text-white">
            {getPhaseLabel(currentPhase)}
          </span>
        </div>

        {batchLabel && (
          <div className="absolute top-3 right-3 rounded-full bg-[#459F94]/90 px-3 py-1 text-xs font-semibold text-white">
            {batchLabel}
          </div>
        )}

        {pollWarning && (
          <div className="absolute right-3 bottom-3 left-3 flex items-center gap-2 rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs text-amber-200 backdrop-blur-sm">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{pollWarning} Retrying...</span>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        {PHASES.map((phase, index) => {
          const isCompleted = currentPhaseIndex > index;
          const isActive = currentPhaseIndex === index;

          return (
            <div key={phase.id} className="flex flex-1 flex-col items-center gap-1.5">
              <div
                className={[
                  "flex items-center justify-center rounded-full p-2 transition-colors",
                  isCompleted
                    ? "bg-green-500/20 text-green-500"
                    : isActive
                      ? "animate-pulse bg-[#459F94]/20 text-[#459F94]"
                      : "bg-muted text-muted-foreground",
                ].join(" ")}
              >
                {isCompleted ? <CheckCircle className="h-4 w-4" /> : phase.icon}
              </div>
              <span
                className={[
                  "text-xs font-medium",
                  isCompleted
                    ? "text-green-500"
                    : isActive
                      ? "text-[#459F94]"
                      : "text-muted-foreground",
                ].join(" ")}
              >
                {phase.label}
              </span>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-3">
        <progress
          value={progress}
          max={100}
          className="studio-progress"
          aria-label="Caption generation progress"
        />
        <span className="min-w-[3rem] text-right text-sm font-medium tabular-nums text-muted-foreground">
          {progress}%
        </span>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void handleCancel()}
          disabled={isCancelling}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-500 transition-colors hover:bg-red-500/20 disabled:opacity-50"
        >
          <XCircle className="h-3.5 w-3.5" />
          <span>{isCancelling ? "Cancelling..." : "Cancel Job"}</span>
        </button>
      </div>
    </div>
  );
}
