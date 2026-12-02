"use server";

import { db } from "~/lib/db";
import { revalidatePath } from "next/cache";
import { env } from "~/lib/env";
import type {
  CaptionJob,
  CaptionJobStatus,
  CaptionPhase,
  CaptionStyle,
  BackendStatusResponse,
  StyleSettingsPayload,
  SystemCapabilities,
} from "~/types/caption";

function mapPrismaJobToType(job: {
  id: string;
  displayName: string | null;
  originalFileName: string;
  fileSize: number;
  durationSeconds: number | null;
  captionStyle: string;
  captionPosition: number;
  status: string;
  progress: number;
  currentPhase: string | null;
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
  createdAt: Date;
  updatedAt: Date;
}): CaptionJob {
  return {
    id: job.id,
    displayName: job.displayName,
    originalFileName: job.originalFileName,
    fileSize: job.fileSize,
    durationSeconds: job.durationSeconds,
    captionStyle: job.captionStyle as CaptionStyle,
    captionPosition: job.captionPosition,
    status: job.status as CaptionJobStatus,
    progress: job.progress,
    currentPhase: job.currentPhase as CaptionPhase | null,
    language: job.language,
    modelSize: job.modelSize,
    aspectRatio: job.aspectRatio,
    fontFamily: job.fontFamily,
    animationType: job.animationType,
    alignment: job.alignment,
    backgroundMode: job.backgroundMode,
    exportQuality: job.exportQuality,
    errorMessage: job.errorMessage,
    backendJobId: job.backendJobId,
    processingTimeMs: job.processingTimeMs,
    outputFileSize: job.outputFileSize,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

const TERMINAL_STATUSES: CaptionJobStatus[] = ["completed", "failed", "cancelled"];

export interface RegisterCaptionJobInput {
  backendJobId: string;
  originalFileName: string;
  fileSize: number;
  durationSeconds: number | null;
  captionStyle: string;
  captionPosition: number;
  language: string | null;
  modelSize: string | null;
  aspectRatio: string | null;
  fontFamily: string | null;
  animationType: string | null;
  alignment: string | null;
  backgroundMode: string | null;
  exportQuality: string | null;
}

export async function registerCaptionJob(
  input: RegisterCaptionJobInput
): Promise<{ jobId: string } | { error: string }> {
  try {
    const prismaRecord = await db.captionJob.create({
      data: {
        originalFileName: input.originalFileName,
        fileSize: input.fileSize,
        durationSeconds: input.durationSeconds,
        captionStyle: input.captionStyle,
        captionPosition: input.captionPosition,
        status: "processing",
        backendJobId: input.backendJobId,
        language: input.language && input.language !== "auto" ? input.language : null,
        modelSize: input.modelSize,
        aspectRatio: input.aspectRatio,
        fontFamily: input.fontFamily && input.fontFamily !== "default" ? input.fontFamily : null,
        animationType: input.animationType && input.animationType !== "default" ? input.animationType : null,
        alignment: input.alignment || "center",
        backgroundMode: input.backgroundMode || "none",
        exportQuality: input.exportQuality || "studio",
      },
    });

    revalidatePath("/history");
    return { jobId: prismaRecord.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save job record";
    return { error: message };
  }
}

export async function getSystemCapabilities(): Promise<SystemCapabilities | null> {
  try {
    const response = await fetch(`${env.BACKEND_URL}/api/system`, { cache: "no-store" });
    if (response.ok) {
      return (await response.json()) as SystemCapabilities;
    }
  } catch {
    // Backend offline
  }
  return null;
}

export async function getCaptionJobStatus(
  jobId: string
): Promise<(CaptionJob & { pollError?: string }) | null> {
  const job = await db.captionJob.findUnique({ where: { id: jobId } });
  if (!job) return null;

  if (TERMINAL_STATUSES.includes(job.status as CaptionJobStatus)) {
    return mapPrismaJobToType(job);
  }

  if (!job.backendJobId) {
    return mapPrismaJobToType(job);
  }

  try {
    const response = await fetch(
      `${env.BACKEND_URL}/api/status/${job.backendJobId}`,
      { cache: "no-store" }
    );

    if (response.status === 404) {
      const updated = await db.captionJob.update({
        where: { id: jobId },
        data: {
          status: "failed",
          errorMessage: "Backend job was not found (the server may have restarted).",
        },
      });
      return mapPrismaJobToType(updated);
    }

    if (!response.ok) {
      return {
        ...mapPrismaJobToType(job),
        pollError: `Backend returned status ${response.status}`,
      };
    }

    const backendData = (await response.json()) as BackendStatusResponse;

    const updated = await db.captionJob.update({
      where: { id: jobId },
      data: {
        status: backendData.status as CaptionJobStatus,
        progress: backendData.progress,
        currentPhase: backendData.currentPhase,
        language: backendData.language,
        durationSeconds: backendData.durationSeconds ?? job.durationSeconds,
        errorMessage: backendData.errorMessage,
        processingTimeMs: backendData.processingTimeMs,
      },
    });

    if (TERMINAL_STATUSES.includes(backendData.status as CaptionJobStatus)) {
      revalidatePath("/history");
    }

    return mapPrismaJobToType(updated);
  } catch {
    return {
      ...mapPrismaJobToType(job),
      pollError: "Unable to reach caption processing backend.",
    };
  }
}

export async function cancelCaptionJob(jobId: string): Promise<{ ok: boolean }> {
  const job = await db.captionJob.findUnique({ where: { id: jobId } });
  if (!job) return { ok: false };

  if (job.backendJobId) {
    try {
      await fetch(`${env.BACKEND_URL}/api/jobs/${job.backendJobId}/cancel`, {
        method: "POST",
      });
    } catch {
      // Best-effort cancel
    }
  }

  await db.captionJob.update({
    where: { id: jobId },
    data: {
      status: "cancelled",
      errorMessage: "Cancelled by user",
    },
  });
  revalidatePath("/history");
  return { ok: true };
}

export async function getCaptionJobs(): Promise<CaptionJob[]> {
  const jobs = await db.captionJob.findMany({
    orderBy: { createdAt: "desc" },
  });
  return jobs.map(mapPrismaJobToType);
}

export async function getCaptionJobById(
  jobId: string
): Promise<CaptionJob | null> {
  const job = await db.captionJob.findUnique({ where: { id: jobId } });
  if (!job) return null;
  return mapPrismaJobToType(job);
}

export async function deleteCaptionJob(jobId: string): Promise<void> {
  const job = await db.captionJob.findUnique({ where: { id: jobId } });
  if (!job) return;

  if (job.backendJobId) {
    try {
      await fetch(`${env.BACKEND_URL}/api/jobs/${job.backendJobId}`, {
        method: "DELETE",
      });
    } catch {
      // Best-effort delete from backend
    }
  }

  await db.captionJob.delete({ where: { id: jobId } });
  revalidatePath("/history");
}

export async function clearCacheAndTempFiles(): Promise<{
  ok: boolean;
  freedMB: number;
  message: string;
}> {
  try {
    const response = await fetch(`${env.BACKEND_URL}/api/cleanup`, {
      method: "POST",
    });

    if (response.ok) {
      const data = await response.json();
      return {
        ok: true,
        freedMB: data.freedMB ?? 0,
        message: data.message ?? "Cache cleared successfully.",
      };
    }
    const errText = await response.text().catch(() => "");
    return {
      ok: false,
      freedMB: 0,
      message: errText || `Cleanup failed with status ${response.status}.`,
    };
  } catch {
    return {
      ok: false,
      freedMB: 0,
      message: "Backend is unreachable. Start the backend server before clearing cache.",
    };
  }
}

export async function getJobTranscript(backendJobId: string): Promise<{
  transcript: unknown;
  language: string | null;
  styleSettings?: Partial<StyleSettingsPayload>;
} | null> {
  try {
    const response = await fetch(`${env.BACKEND_URL}/api/transcript/${backendJobId}`, {
      cache: "no-store",
    });
    if (response.ok) {
      return await response.json();
    }
  } catch {
    // Backend offline or error
  }
  return null;
}

export async function rerenderCaptionJob(
  backendJobId: string,
  updatedTranscript: unknown,
  styleSettings?: Partial<StyleSettingsPayload>,
  prismaJobId?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await fetch(`${env.BACKEND_URL}/api/rerender/${backendJobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transcript: updatedTranscript,
        ...(styleSettings ? { styleSettings } : {}),
      }),
    });

    if (response.ok) {
      if (prismaJobId && styleSettings) {
        await db.captionJob.update({
          where: { id: prismaJobId },
          data: {
            captionStyle: styleSettings.captionStyle,
            captionPosition: styleSettings.captionPosition,
            alignment: styleSettings.alignment,
            backgroundMode: styleSettings.backgroundMode,
            exportQuality: styleSettings.exportQuality,
            aspectRatio: styleSettings.aspectRatio,
            fontFamily:
              styleSettings.fontFamily && styleSettings.fontFamily !== "default"
                ? styleSettings.fontFamily
                : null,
            animationType:
              styleSettings.animationType && styleSettings.animationType !== "default"
                ? styleSettings.animationType
                : null,
          },
        }).catch(() => {});
        revalidatePath(`/captions/${prismaJobId}`);
        revalidatePath("/history");
      }
      return { success: true };
    }
    const data = await response.json().catch(() => ({}));
    return { success: false, error: data.error || "Failed to re-render captions" };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Network error";
    return { success: false, error: message };
  }
}

export async function deleteCaptionJobs(jobIds: string[]): Promise<void> {
  await Promise.all(jobIds.map((id) => deleteCaptionJob(id)));
  revalidatePath("/history");
}
