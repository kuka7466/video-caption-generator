"""Caption job processing pipeline with trim, audio polish, translation, cancellation, and overlay exports."""

import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time

logger = logging.getLogger(__name__)

_WHISPER_MODEL_SIZE = os.environ.get("WHISPER_MODEL_SIZE", "base")
_WHISPER_DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")
_WHISPER_COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")

_MODEL_CACHE: dict = {}
_CANCEL_EVENTS: dict[str, threading.Event] = {}
_ACTIVE_PROCS: dict[str, subprocess.Popen] = {}
_PROC_LOCK = threading.Lock()

_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_BUNDLED_FFMPEG_DIR = os.path.join(_PROJECT_ROOT, "tools", "ffmpeg", "bin")
if os.path.isdir(_BUNDLED_FFMPEG_DIR) and _BUNDLED_FFMPEG_DIR not in os.environ.get("PATH", ""):
    os.environ["PATH"] = _BUNDLED_FFMPEG_DIR + os.pathsep + os.environ.get("PATH", "")

_MP4_COMPATIBLE_AUDIO_CODECS = {"aac", "mp3", "ac3", "eac3", "alac"}

_TARGET_RATIOS: dict[str, tuple[int, int]] = {
    "landscape": (1920, 1080),
    "vertical": (1080, 1920),
    "square": (1080, 1080),
    "portrait": (1080, 1350),
}

_QUALITY_CRF = {
    "studio": "18",
    "balanced": "23",
    "compact": "26",
}


class JobCancelledError(RuntimeError):
    """Raised when a running job is cancelled by the user."""


def _register_cancel_event(job_id: str) -> threading.Event:
    with _PROC_LOCK:
        evt = threading.Event()
        _CANCEL_EVENTS[job_id] = evt
        return evt


def _cleanup_cancel_event(job_id: str) -> None:
    with _PROC_LOCK:
        _CANCEL_EVENTS.pop(job_id, None)
        _ACTIVE_PROCS.pop(job_id, None)


def _check_cancelled(job_id: str | None) -> None:
    if not job_id:
        return
    with _PROC_LOCK:
        evt = _CANCEL_EVENTS.get(job_id)
    if evt and evt.is_set():
        raise JobCancelledError("Cancelled by user")


def cancel_active_job(job_id: str) -> None:
    """Signal cancellation and terminate any active FFmpeg subprocess for *job_id*."""
    with _PROC_LOCK:
        evt = _CANCEL_EVENTS.get(job_id)
        if evt:
            evt.set()
        proc = _ACTIVE_PROCS.get(job_id)
    if proc and proc.poll() is None:
        try:
            proc.terminate()
        except OSError:
            pass


def _run_cancellable_subprocess(cmd: list[str], job_id: str | None = None) -> subprocess.CompletedProcess:
    """Run a command via Popen with a temp file for stderr (prevents OS pipe deadlock) and instant cancel."""
    _check_cancelled(job_id)
    with tempfile.TemporaryFile(mode="w+t", encoding="utf-8", errors="replace") as stderr_file:
        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=stderr_file, text=True)
        except FileNotFoundError as exc:
            raise RuntimeError("ffmpeg not found; please install FFmpeg or run tools/download-ffmpeg.bat") from exc

        if job_id:
            with _PROC_LOCK:
                _ACTIVE_PROCS[job_id] = proc

        try:
            while proc.poll() is None:
                _check_cancelled(job_id)
                time.sleep(0.2)
            proc.wait()
            stderr_file.seek(0)
            stderr = stderr_file.read()
            _check_cancelled(job_id)
            if proc.returncode != 0:
                raise subprocess.CalledProcessError(proc.returncode, cmd, output="", stderr=stderr)
            return subprocess.CompletedProcess(cmd, proc.returncode, "", stderr)
        except JobCancelledError:
            if proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()
            raise
        finally:
            if job_id:
                with _PROC_LOCK:
                    _ACTIVE_PROCS.pop(job_id, None)


def get_system_capabilities() -> dict:
    """Inspect CUDA/CPU hardware, FFmpeg presence, and locally cached Whisper models."""
    cuda_available = False
    cuda_device_count = 0
    try:
        import ctranslate2
        cuda_device_count = int(ctranslate2.get_cuda_device_count())
        cuda_available = cuda_device_count > 0
    except Exception:
        pass

    hf_home = os.environ.get("HF_HOME") or os.path.join(os.path.expanduser("~"), ".cache", "huggingface")
    hub_dir = os.path.join(hf_home, "hub")
    cached_models: list[str] = []
    if os.path.isdir(hub_dir):
        for entry in os.listdir(hub_dir):
            if entry.startswith("models--") and "faster-whisper-" in entry:
                model_part = entry.split("faster-whisper-", 1)[1]
                cached_models.append(model_part)

    return {
        "ffmpegAvailable": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
        "cudaAvailable": cuda_available,
        "cudaDeviceCount": cuda_device_count,
        "activeDevice": _WHISPER_DEVICE if (_WHISPER_DEVICE == "cpu" or cuda_available) else "cpu",
        "cachedModels": sorted(set(cached_models)),
    }


def get_whisper_model(model_size: str | None = None):
    """Retrieve or initialize a cached WhisperModel with automatic CUDA/CPU fallback."""
    from faster_whisper import WhisperModel  # type: ignore[import]

    size = model_size or _WHISPER_MODEL_SIZE
    device = _WHISPER_DEVICE
    compute_type = _WHISPER_COMPUTE_TYPE

    cache_key = f"{size}_{device}_{compute_type}"
    if cache_key in _MODEL_CACHE:
        return _MODEL_CACHE[cache_key]

    try:
        model = WhisperModel(size, device=device, compute_type=compute_type)
        _MODEL_CACHE[cache_key] = model
        return model
    except Exception as exc:
        if device != "cpu":
            logger.warning(
                "Failed to initialize Whisper with device=%r (%s). Falling back to CPU.",
                device,
                exc,
            )
            fallback_key = f"{size}_cpu_int8"
            if fallback_key in _MODEL_CACHE:
                return _MODEL_CACHE[fallback_key]
            model = WhisperModel(size, device="cpu", compute_type="int8")
            _MODEL_CACHE[fallback_key] = model
            return model
        raise


def _probe_media(video_path: str) -> tuple[int, int, float, str | None]:
    """Return (width, height, duration_seconds, audio_codec) for *video_path* via ffprobe."""
    cmd = [
        "ffprobe",
        "-v", "quiet",
        "-print_format", "json",
        "-show_streams",
        "-show_format",
        video_path,
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, check=True)
    except FileNotFoundError as exc:
        raise RuntimeError("ffprobe not found; please install FFmpeg or run tools/download-ffmpeg.bat") from exc
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(f"ffprobe failed: {exc.stderr.strip()}") from exc

    data = json.loads(result.stdout)
    streams = data.get("streams", [])
    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if video_stream is None:
        raise ValueError(f"No video stream found in {video_path!r}")

    width = int(video_stream["width"])
    height = int(video_stream["height"])

    duration_str = video_stream.get("duration") or data.get("format", {}).get("duration")
    if duration_str is None:
        raise ValueError(f"Could not determine duration of {video_path!r}")
    duration = float(duration_str)

    audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    audio_codec = audio_stream.get("codec_name") if audio_stream else None

    return width, height, duration, audio_codec


def probe_video(video_path: str) -> tuple[int, int, float]:
    """Return (width, height, duration_seconds) for *video_path* via ffprobe."""
    width, height, duration, _ = _probe_media(video_path)
    return width, height, duration


def _resolve_target_dimensions(
    src_width: int,
    src_height: int,
    aspect_ratio: str | None,
    export_quality: str = "studio",
) -> tuple[int, int, bool]:
    """Return (target_width, target_height, needs_scale_or_crop)."""
    if aspect_ratio and aspect_ratio != "auto" and aspect_ratio in _TARGET_RATIOS:
        ref_w, ref_h = _TARGET_RATIOS[aspect_ratio]
        target_ratio = ref_w / ref_h
        src_ratio = src_width / src_height if src_height else target_ratio
        needs_reframe = abs(src_ratio - target_ratio) / target_ratio >= 0.05
        out_w, out_h = ref_w, ref_h
    else:
        out_w, out_h = src_width, src_height
        needs_reframe = False

    if export_quality == "compact":
        max_dim = max(out_w, out_h)
        if max_dim > 1280:
            scale = 1280 / max_dim
            out_w = max(2, int(round(out_w * scale / 2) * 2))
            out_h = max(2, int(round(out_h * scale / 2) * 2))
            needs_reframe = True

    return out_w - (out_w % 2), out_h - (out_h % 2), needs_reframe


def _detect_speech_intervals(video_path: str, total_duration: float, job_id: str | None = None) -> list[tuple[float, float]]:
    """Detect non-silent segments via FFmpeg silencedetect so video & audio stay synced."""
    cmd = [
        "ffmpeg", "-i", video_path,
        "-af", "silencedetect=noise=-35dB:d=0.6",
        "-f", "null", "-",
    ]
    res = _run_cancellable_subprocess(cmd, job_id)
    stderr = res.stderr or ""
    starts = [float(m.group(1)) for m in re.finditer(r"silence_start:\s*([0-9.]+)", stderr)]
    ends = [float(m.group(1)) for m in re.finditer(r"silence_end:\s*([0-9.]+)", stderr)]

    if not starts:
        return []

    silences: list[tuple[float, float]] = []
    for idx, s in enumerate(starts):
        e = ends[idx] if idx < len(ends) else total_duration
        if e > s:
            silences.append((s, e))

    keep: list[tuple[float, float]] = []
    cursor = 0.0
    pad = 0.08
    for s, e in silences:
        seg_start = max(0.0, cursor - pad if cursor > 0 else 0.0)
        seg_end = min(total_duration, s + pad)
        if seg_end - seg_start >= 0.25:
            keep.append((seg_start, seg_end))
        cursor = e
    if total_duration - cursor >= 0.25:
        keep.append((max(0.0, cursor - pad), total_duration))

    return keep if 1 <= len(keep) <= 35 else []


def _preprocess_video(
    video_path: str,
    prepared_path: str,
    duration: float,
    *,
    trim_start: float | None = None,
    trim_end: float | None = None,
    remove_silence: bool = False,
    has_audio: bool = True,
    job_id: str | None = None,
) -> str:
    """Optionally trim clip range and/or jump-cut long silences with A/V sync."""
    needs_trim = trim_start is not None or trim_end is not None
    current_src = video_path

    if needs_trim:
        ts = max(0.0, trim_start or 0.0)
        te = min(duration, trim_end) if trim_end is not None else duration
        if te <= ts:
            raise ValueError("Trim end time must be after trim start time.")
        trimmed_tmp = prepared_path + ".trim.mp4"
        cmd = [
            "ffmpeg", "-y",
            "-ss", f"{ts:.3f}",
            "-to", f"{te:.3f}",
            "-i", current_src,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k",
            trimmed_tmp,
        ]
        _run_cancellable_subprocess(cmd, job_id)
        os.replace(trimmed_tmp, prepared_path)
        current_src = prepared_path
        duration = te - ts

    if remove_silence and has_audio:
        intervals = _detect_speech_intervals(current_src, duration, job_id)
        if intervals:
            filter_parts = []
            concat_inputs = []
            for i, (s, e) in enumerate(intervals):
                filter_parts.append(f"[0:v]trim=start={s:.3f}:end={e:.3f},setpts=PTS-STARTPTS[v{i}]")
                filter_parts.append(f"[0:a]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS[a{i}]")
                concat_inputs.append(f"[v{i}][a{i}]")
            n = len(intervals)
            filter_complex = ";".join(filter_parts) + f";{''.join(concat_inputs)}concat=n={n}:v=1:a=1[outv][outa]"
            sil_tmp = prepared_path + ".sil.mp4"
            cmd = [
                "ffmpeg", "-y",
                "-i", current_src,
                "-filter_complex", filter_complex,
                "-map", "[outv]", "-map", "[outa]",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k",
                sil_tmp,
            ]
            _run_cancellable_subprocess(cmd, job_id)
            os.replace(sil_tmp, prepared_path)
            current_src = prepared_path

    return current_src


def _extract_whisper_segments(segments_iter, is_hinglish: bool) -> list[dict]:
    from transliterate import devanagari_to_hinglish

    segments = []
    for seg in segments_iter:
        words = []
        for w in (seg.words or []):
            w_text = devanagari_to_hinglish(w.word) if is_hinglish else w.word
            words.append({"word": w_text, "start": w.start, "end": w.end})
        seg_text = devanagari_to_hinglish(seg.text.strip()) if is_hinglish else seg.text.strip()
        segments.append({
            "start": seg.start,
            "end": seg.end,
            "text": seg_text,
            "words": words,
        })
    return segments


def transcribe_audio(
    video_path: str,
    model_size: str | None = None,
    language: str | None = None,
    translate_to_english: bool = False,
    custom_prompt: str | None = None,
) -> dict:
    """Transcribe *video_path* using faster-whisper with word-level timestamps."""
    model = get_whisper_model(model_size)

    is_hinglish = bool(language and language.strip().lower() == "hinglish" and not translate_to_english)
    transcribe_kwargs: dict = {
        "word_timestamps": True,
        "beam_size": 5,
        "best_of": 5,
        "condition_on_previous_text": False,
        "vad_filter": True,
        "vad_parameters": dict(min_silence_duration_ms=500),
    }

    if translate_to_english:
        transcribe_kwargs["task"] = "translate"

    if custom_prompt and custom_prompt.strip():
        transcribe_kwargs["initial_prompt"] = custom_prompt.strip()
    elif is_hinglish:
        transcribe_kwargs["initial_prompt"] = (
            "Aaj hum baat karenge video captions aur content creation ke baare mein. "
            "Kya haal hai? Everything is working great."
        )

    if language and language.strip().lower() not in ("auto", "hinglish"):
        transcribe_kwargs["language"] = language.strip().lower()

    try:
        segments_iter, info = model.transcribe(video_path, **transcribe_kwargs)
        segments = _extract_whisper_segments(segments_iter, is_hinglish)
    except RuntimeError as exc:
        if "cublas" in str(exc).lower() or "cuda" in str(exc).lower():
            logger.warning("CUDA runtime error during transcription (%s). Retrying on CPU.", exc)
            from faster_whisper import WhisperModel
            cpu_model = WhisperModel(model_size or _WHISPER_MODEL_SIZE, device="cpu", compute_type="int8")
            segments_iter, info = cpu_model.transcribe(video_path, **transcribe_kwargs)
            segments = _extract_whisper_segments(segments_iter, is_hinglish)
        else:
            raise

    detected_lang = "en" if translate_to_english else info.language
    return {
        "language": detected_lang,
        "segments": segments,
    }


def generate_ass_from_transcript(
    transcript: dict,
    duration: float,
    output_path: str,
    caption_style: str,
    caption_position: int,
    language: str,
    video_width: int,
    video_height: int,
    words_per_segment: int | None = None,
    max_lines: int = 2,
    font_family: str | None = None,
    font_size_scale: float = 1.0,
    text_transform: str = "uppercase",
    primary_color: str | None = None,
    highlight_color: str | None = None,
    outline_enabled: bool = True,
    outline_color: str | None = None,
    outline_size: float | None = None,
    animation_type: str | None = None,
    alignment: str = "center",
    background_mode: str = "none",
    background_color: str | None = None,
    background_opacity: int = 75,
    hook_text: str | None = None,
    hook_duration: float = 3.0,
) -> bool:
    """Generate an ASS subtitle file from a transcript dict."""
    import subtitles

    return subtitles.generate_ass(
        transcript,
        0,
        duration,
        output_path,
        caption_style=caption_style,
        caption_position=caption_position,
        language=language,
        video_width=video_width,
        video_height=video_height,
        words_per_segment=words_per_segment,
        max_lines=max_lines,
        font_family=font_family,
        font_size_scale=font_size_scale,
        text_transform=text_transform,
        primary_color_override=primary_color,
        highlight_color_override=highlight_color,
        outline_enabled=outline_enabled,
        outline_color=outline_color,
        outline_size=outline_size,
        animation_type=animation_type,
        alignment=alignment,
        background_mode=background_mode,
        background_color=background_color,
        background_opacity=background_opacity,
        hook_text=hook_text,
        hook_duration=hook_duration,
    )


def generate_srt_from_transcript(
    transcript: dict,
    duration: float,
    output_path: str,
    language: str,
    video_width: int,
    video_height: int,
    words_per_segment: int | None = None,
    max_lines: int = 2,
    font_size_scale: float = 1.0,
    text_transform: str = "uppercase",
) -> bool:
    """Generate a clean, deduplicated SRT subtitle file from a transcript dict."""
    import subtitles

    return subtitles.generate_srt(
        transcript,
        0,
        duration,
        output_path,
        language=language,
        video_width=video_width,
        video_height=video_height,
        words_per_segment=words_per_segment,
        max_lines=max_lines,
        font_size_scale=font_size_scale,
        text_transform=text_transform,
    )


def _export_all_text_formats(
    transcript: dict,
    duration: float,
    output_dir: str,
    ass_path: str,
    language: str,
    target_w: int,
    target_h: int,
    words_per_segment: int | None,
    max_lines: int,
    font_size_scale: float,
    text_transform: str,
) -> None:
    import subtitles

    out_ass_path = os.path.join(output_dir, "subtitles.ass")
    out_srt_path = os.path.join(output_dir, "subtitles.srt")
    out_vtt_path = os.path.join(output_dir, "subtitles.vtt")
    out_txt_path = os.path.join(output_dir, "transcript.txt")

    shutil.copyfile(ass_path, out_ass_path)
    subtitles.generate_srt(
        transcript, 0, duration, out_srt_path,
        language=language, video_width=target_w, video_height=target_h,
        words_per_segment=words_per_segment, max_lines=max_lines,
        font_size_scale=font_size_scale, text_transform=text_transform,
    )
    subtitles.generate_vtt(
        transcript, 0, duration, out_vtt_path,
        language=language, video_width=target_w, video_height=target_h,
        words_per_segment=words_per_segment, max_lines=max_lines,
        font_size_scale=font_size_scale, text_transform=text_transform,
    )
    subtitles.generate_txt(transcript, out_txt_path)


def _escape_ffmpeg_filter_value(path: str) -> str:
    """Escape a filesystem path for use inside an FFmpeg filtergraph single-quoted value."""
    normalized = path.replace("\\", "/")
    return (
        normalized
        .replace(":", r"\:")
        .replace("'", r"\'")
        .replace("[", r"\[")
        .replace("]", r"\]")
        .replace(",", r"\,")
        .replace(";", r"\;")
    )


def burn_subtitles(
    video_path: str,
    ass_path: str,
    output_path: str,
    *,
    reframe_dims: tuple[int, int] | None = None,
    audio_codec: str | None = None,
    loudnorm: bool = False,
    export_quality: str = "studio",
    job_id: str | None = None,
) -> bool:
    """Burn ASS subtitles into *video_path* and atomically write to *output_path*."""
    escaped_ass = _escape_ffmpeg_filter_value(os.path.abspath(ass_path))
    fonts_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "fonts"))
    if os.path.exists(fonts_dir):
        escaped_fonts_dir = _escape_ffmpeg_filter_value(fonts_dir)
        ass_filter = f"ass='{escaped_ass}':fontsdir='{escaped_fonts_dir}'"
    else:
        ass_filter = f"ass='{escaped_ass}'"

    vf_parts = []
    if reframe_dims:
        tw, th = reframe_dims
        vf_parts.append(f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},setsar=1")
    vf_parts.append(ass_filter)
    vf_chain = ",".join(vf_parts)

    audio_args: list[str] = []
    if loudnorm and audio_codec is not None:
        audio_args = ["-af", "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000", "-ar", "48000", "-c:a", "aac", "-b:a", "192k"]
    elif audio_codec and audio_codec.lower() not in _MP4_COMPATIBLE_AUDIO_CODECS:
        audio_args = ["-c:a", "aac", "-b:a", "192k"]
    elif audio_codec is not None:
        audio_args = ["-c:a", "copy"]

    crf = _QUALITY_CRF.get(export_quality, "18")
    tmp_output = output_path + ".tmp.mp4"

    def _build_cmd(a_args: list[str]) -> list[str]:
        return [
            "ffmpeg", "-y",
            "-i", video_path,
            "-vf", vf_chain,
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", crf,
            "-pix_fmt", "yuv420p",
            *a_args,
            "-movflags", "+faststart",
            tmp_output,
        ]

    try:
        try:
            _run_cancellable_subprocess(_build_cmd(audio_args), job_id)
        except subprocess.CalledProcessError as exc:
            # loudnorm can emit NaN on pure digital silence; fall back to clean AAC encode
            if loudnorm and audio_codec is not None:
                logger.warning("loudnorm failed on audio stream, retrying without loudnorm: %s", (exc.stderr or "")[-200:])
                fallback_a = ["-c:a", "aac", "-b:a", "192k"]
                _run_cancellable_subprocess(_build_cmd(fallback_a), job_id)
            else:
                raise
        os.replace(tmp_output, output_path)
    except subprocess.CalledProcessError as exc:
        if os.path.exists(tmp_output):
            os.remove(tmp_output)
        raise RuntimeError(f"ffmpeg failed: {(exc.stderr or '')[-500:]}") from exc
    except Exception:
        if os.path.exists(tmp_output):
            os.remove(tmp_output)
        raise

    return True


def _reframe_or_copy_video(
    video_path: str,
    output_path: str,
    reframe_dims: tuple[int, int] | None,
    audio_codec: str | None,
    loudnorm: bool = False,
    export_quality: str = "studio",
    job_id: str | None = None,
) -> None:
    """Copy or reframe video to MP4 when no speech subtitles are generated."""
    if not reframe_dims and not loudnorm and export_quality == "studio" and video_path.lower().endswith(".mp4"):
        tmp_output = output_path + ".tmp.mp4"
        shutil.copyfile(video_path, tmp_output)
        os.replace(tmp_output, output_path)
        return

    vf_args = []
    if reframe_dims:
        tw, th = reframe_dims
        vf_args = ["-vf", f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},setsar=1"]

    audio_args: list[str] = []
    if loudnorm and audio_codec is not None:
        audio_args = ["-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "192k"]
    elif audio_codec and audio_codec.lower() not in _MP4_COMPATIBLE_AUDIO_CODECS:
        audio_args = ["-c:a", "aac", "-b:a", "192k"]
    elif audio_codec is not None:
        audio_args = ["-c:a", "copy"]

    crf = _QUALITY_CRF.get(export_quality, "18")
    tmp_output = output_path + ".tmp.mp4"
    cmd = [
        "ffmpeg", "-y", "-i", video_path,
        *vf_args,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p",
        *audio_args, "-movflags", "+faststart", tmp_output,
    ]
    try:
        _run_cancellable_subprocess(cmd, job_id)
        os.replace(tmp_output, output_path)
    except Exception:
        if os.path.exists(tmp_output):
            os.remove(tmp_output)
        raise


def render_overlay_export(storage, job_id: str, data_dir: str, fmt: str) -> str:
    """Generate or return a cached green-screen MP4 or transparent alpha WebM caption overlay."""
    job = storage.get_job(job_id)
    if not job:
        raise FileNotFoundError(f"Job not found: {job_id}")

    output_dir = os.path.join(data_dir, "output", job_id)
    ass_path = os.path.join(output_dir, "subtitles.ass")
    if not os.path.isfile(ass_path):
        raise FileNotFoundError("ASS subtitle file not found for overlay export")

    captioned_mp4 = job.get("output_path") or os.path.join(output_dir, "captioned.mp4")
    if not os.path.isfile(captioned_mp4):
        raise FileNotFoundError("Completed video not found on disk")

    if fmt == "webm_alpha":
        target_path = os.path.join(output_dir, "overlay.webm")
    else:
        target_path = os.path.join(output_dir, "greenscreen.mp4")

    if os.path.isfile(target_path):
        return target_path

    w, h, dur, _ = _probe_media(captioned_mp4)
    escaped_ass = _escape_ffmpeg_filter_value(os.path.abspath(ass_path))
    fonts_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "fonts"))
    ass_filter = (
        f"ass='{escaped_ass}':fontsdir='{_escape_ffmpeg_filter_value(fonts_dir)}'"
        if os.path.exists(fonts_dir)
        else f"ass='{escaped_ass}'"
    )

    tmp_path = target_path + (".tmp.webm" if fmt == "webm_alpha" else ".tmp.mp4")
    if fmt == "webm_alpha":
        cmd = [
            "ffmpeg", "-y",
            "-f", "lavfi", "-i", f"color=c=black@0.0:s={w}x{h}:d={dur:.3f}:r=30,format=yuva420p",
            "-vf", ass_filter,
            "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-b:v", "2M",
            tmp_path,
        ]
    else:
        cmd = [
            "ffmpeg", "-y",
            "-f", "lavfi", "-i", f"color=c=#00FF00:s={w}x{h}:d={dur:.3f}:r=30",
            "-vf", ass_filter,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            tmp_path,
        ]

    try:
        _run_cancellable_subprocess(cmd, None)
        os.replace(tmp_path, target_path)
        return target_path
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def _invalidate_cached_overlays(output_dir: str) -> None:
    for name in ("greenscreen.mp4", "overlay.webm"):
        p = os.path.join(output_dir, name)
        if os.path.isfile(p):
            try:
                os.remove(p)
            except OSError:
                pass


def process_caption_job(
    storage,
    job_id: str,
    video_path: str,
    caption_style: str,
    caption_position: int,
    data_dir: str,
    language_hint: str | None = None,
    model_size: str | None = None,
    words_per_segment: int | None = None,
    max_lines: int = 2,
    font_family: str | None = None,
    font_size_scale: float = 1.0,
    text_transform: str = "uppercase",
    primary_color: str | None = None,
    highlight_color: str | None = None,
    outline_enabled: bool = True,
    outline_color: str | None = None,
    outline_size: float | None = None,
    animation_type: str | None = None,
    aspect_ratio: str | None = None,
    alignment: str = "center",
    background_mode: str = "none",
    background_color: str | None = None,
    background_opacity: int = 75,
    hook_text: str | None = None,
    hook_duration: float = 3.0,
    translate_to_english: bool = False,
    remove_fillers: bool = False,
    censor_profanity: bool = False,
    custom_prompt: str | None = None,
    trim_start: float | None = None,
    trim_end: float | None = None,
    loudnorm: bool = False,
    remove_silence: bool = False,
    export_quality: str = "studio",
    max_duration_minutes: float | None = None,
) -> None:
    """Run the full captioning pipeline for a job."""
    from subtitles import filter_transcript_words

    temp_job_dir = os.path.join(data_dir, "temp", job_id)
    ass_path = os.path.join(temp_job_dir, "subtitles.ass")
    output_dir = os.path.join(data_dir, "output", job_id)
    output_path = os.path.join(output_dir, "captioned.mp4")
    prepared_path = os.path.join(output_dir, "source_prepared.mp4")

    _register_cancel_event(job_id)
    start_time = time.time()

    try:
        storage.update_status(job_id, status="processing", phase="transcribing", progress=5)

        probe_info = _probe_media(video_path)
        if len(probe_info) == 4:
            src_width, src_height, duration, audio_codec = probe_info
        else:
            src_width, src_height, duration = probe_info[:3]
            audio_codec = "aac"

        if max_duration_minutes and max_duration_minutes > 0 and duration > max_duration_minutes * 60:
            raise ValueError(
                f"Video duration ({duration / 60:.1f} min) exceeds maximum allowed ({max_duration_minutes:.0f} min)."
            )

        os.makedirs(temp_job_dir, exist_ok=True)
        os.makedirs(output_dir, exist_ok=True)

        source_for_pipeline = _preprocess_video(
            video_path,
            prepared_path,
            duration,
            trim_start=trim_start,
            trim_end=trim_end,
            remove_silence=remove_silence,
            has_audio=audio_codec is not None,
            job_id=job_id,
        )
        if source_for_pipeline != video_path:
            p2 = _probe_media(source_for_pipeline)
            src_width, src_height, duration = p2[:3]
            audio_codec = p2[3] if len(p2) == 4 else "aac"

        storage.update_status(job_id, duration=duration, progress=12)

        target_w, target_h, needs_reframe = _resolve_target_dimensions(
            src_width, src_height, aspect_ratio, export_quality
        )
        reframe_dims = (target_w, target_h) if needs_reframe else None

        _check_cancelled(job_id)
        transcript = transcribe_audio(
            source_for_pipeline,
            model_size=model_size,
            language=language_hint,
            translate_to_english=translate_to_english,
            custom_prompt=custom_prompt,
        )
        _check_cancelled(job_id)

        transcript = filter_transcript_words(
            transcript,
            remove_fillers=remove_fillers,
            censor_profanity=censor_profanity,
        )

        detected_language = transcript.get("language", "en")
        storage.update_status(job_id, language=detected_language, progress=48, transcript=transcript)
        storage.update_status(job_id, phase="burning", progress=58)

        has_subtitles = generate_ass_from_transcript(
            transcript=transcript,
            duration=duration,
            output_path=ass_path,
            caption_style=caption_style,
            caption_position=caption_position,
            language=detected_language,
            video_width=target_w,
            video_height=target_h,
            words_per_segment=words_per_segment,
            max_lines=max_lines,
            font_family=font_family,
            font_size_scale=font_size_scale,
            text_transform=text_transform,
            primary_color=primary_color,
            highlight_color=highlight_color,
            outline_enabled=outline_enabled,
            outline_color=outline_color,
            outline_size=outline_size,
            animation_type=animation_type,
            alignment=alignment,
            background_mode=background_mode,
            background_color=background_color,
            background_opacity=background_opacity,
            hook_text=hook_text,
            hook_duration=hook_duration,
        )

        if has_subtitles and os.path.isfile(ass_path):
            try:
                _export_all_text_formats(
                    transcript, duration, output_dir, ass_path,
                    detected_language, target_w, target_h,
                    words_per_segment, max_lines, font_size_scale, text_transform,
                )
            except Exception as e:
                logger.warning("Could not export auxiliary subtitle files: %s", e)

            storage.update_status(job_id, phase="finalizing", progress=85)
            burn_subtitles(
                source_for_pipeline,
                ass_path,
                output_path,
                reframe_dims=reframe_dims,
                audio_codec=audio_codec,
                loudnorm=loudnorm,
                export_quality=export_quality,
                job_id=job_id,
            )
        else:
            logger.info("No speech detected in video for job %s, preserving video.", job_id)
            storage.update_status(job_id, phase="finalizing", progress=85)
            _reframe_or_copy_video(
                source_for_pipeline, output_path, reframe_dims, audio_codec,
                loudnorm=loudnorm, export_quality=export_quality, job_id=job_id,
            )
            for fname, content in (
                ("subtitles.ass", "[Script Info]\nTitle: No Speech Detected\n"),
                ("subtitles.srt", ""),
                ("subtitles.vtt", "WEBVTT\n\n"),
                ("transcript.txt", ""),
            ):
                with open(os.path.join(output_dir, fname), "w", encoding="utf-8") as f:
                    f.write(content)

        storage.update_status(
            job_id,
            status="completed",
            progress=100,
            output_path=output_path,
            processing_time_ms=int((time.time() - start_time) * 1000),
        )

    except JobCancelledError:
        logger.info("Job %s cancelled cleanly.", job_id)
        storage.update_status(job_id, status="cancelled", error="Cancelled by user")
    except Exception as exc:  # noqa: BLE001
        logger.exception("Job %s failed: %s", job_id, exc)
        storage.update_status(job_id, status="failed", error=str(exc))
    finally:
        _cleanup_cancel_event(job_id)
        if os.path.isdir(temp_job_dir):
            shutil.rmtree(temp_job_dir, ignore_errors=True)


def rerender_caption_job(
    storage,
    job_id: str,
    updated_transcript: dict,
    data_dir: str,
) -> bool:
    """Non-destructively re-generate subtitles and re-burn from the preserved original/prepared video."""
    job = storage.get_job(job_id)
    if not job:
        raise ValueError(f"Job not found: {job_id}")

    output_dir = os.path.join(data_dir, "output", job_id)
    prepared_path = os.path.join(output_dir, "source_prepared.mp4")
    video_path = prepared_path if os.path.isfile(prepared_path) else job.get("video_path")

    if not video_path or not os.path.isfile(video_path):
        raise FileNotFoundError(
            "Original source video is no longer on disk; cannot re-render without double-burning existing captions."
        )

    temp_job_dir = os.path.join(data_dir, "temp", job_id)
    ass_path = os.path.join(temp_job_dir, "subtitles.ass")
    output_path = os.path.join(output_dir, "captioned.mp4")

    os.makedirs(temp_job_dir, exist_ok=True)
    os.makedirs(output_dir, exist_ok=True)
    _invalidate_cached_overlays(output_dir)

    try:
        src_width, src_height, duration, audio_codec = _probe_media(video_path)
        aspect_ratio = job.get("aspect_ratio")
        export_quality = job.get("export_quality", "studio")
        target_w, target_h, needs_reframe = _resolve_target_dimensions(
            src_width, src_height, aspect_ratio, export_quality
        )
        reframe_dims = (target_w, target_h) if needs_reframe else None

        language = job.get("language") or "en"
        words_per_segment = job.get("words_per_segment")
        max_lines = job.get("max_lines", 2)
        font_size_scale = job.get("font_size_scale", 1.0)
        text_transform = job.get("text_transform", "uppercase")

        has_subtitles = generate_ass_from_transcript(
            transcript=updated_transcript,
            duration=duration,
            output_path=ass_path,
            caption_style=job.get("caption_style", "hormozi"),
            caption_position=job.get("caption_position", 10),
            language=language,
            video_width=target_w,
            video_height=target_h,
            words_per_segment=words_per_segment,
            max_lines=max_lines,
            font_family=job.get("font_family"),
            font_size_scale=font_size_scale,
            text_transform=text_transform,
            primary_color=job.get("primary_color"),
            highlight_color=job.get("highlight_color"),
            outline_enabled=job.get("outline_enabled", True),
            outline_color=job.get("outline_color"),
            outline_size=job.get("outline_size"),
            animation_type=job.get("animation_type"),
            alignment=job.get("alignment", "center"),
            background_mode=job.get("background_mode", "none"),
            background_color=job.get("background_color"),
            background_opacity=job.get("background_opacity", 75),
            hook_text=job.get("hook_text"),
            hook_duration=job.get("hook_duration", 3.0),
        )

        if has_subtitles and os.path.isfile(ass_path):
            _export_all_text_formats(
                updated_transcript, duration, output_dir, ass_path,
                language, target_w, target_h,
                words_per_segment, max_lines, font_size_scale, text_transform,
            )
            burn_subtitles(
                video_path,
                ass_path,
                output_path,
                reframe_dims=reframe_dims,
                audio_codec=audio_codec,
                loudnorm=job.get("loudnorm", False),
                export_quality=export_quality,
            )
        else:
            _reframe_or_copy_video(
                video_path, output_path, reframe_dims, audio_codec,
                loudnorm=job.get("loudnorm", False), export_quality=export_quality,
            )
            for fname, content in (
                ("subtitles.ass", "[Script Info]\nTitle: Empty Subtitles\n"),
                ("subtitles.srt", ""),
                ("subtitles.vtt", "WEBVTT\n\n"),
                ("transcript.txt", ""),
            ):
                with open(os.path.join(output_dir, fname), "w", encoding="utf-8") as f:
                    f.write(content)

        storage.update_status(
            job_id,
            status="completed",
            progress=100,
            output_path=output_path,
            transcript=updated_transcript,
        )
        return True
    finally:
        if os.path.isdir(temp_job_dir):
            shutil.rmtree(temp_job_dir, ignore_errors=True)
