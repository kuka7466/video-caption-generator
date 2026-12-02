"""Flask Application for AI Video Caption Generation."""

from concurrent.futures import ThreadPoolExecutor
import logging
import math
import os
import re
import shutil
import threading
import uuid

from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_file
from flask_cors import CORS
from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.utils import secure_filename

from caption_job import (
    cancel_active_job,
    get_system_capabilities,
    process_caption_job,
    render_overlay_export,
    rerender_caption_job,
)
from caption_styles import is_valid_caption_style, is_valid_hex_color
from job_storage import JobStorage

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

ALLOWED_EXTENSIONS = {"mp4", "mov", "webm"}
ALLOWED_MODEL_SIZES = {
    "tiny",
    "tiny.en",
    "base",
    "base.en",
    "small",
    "small.en",
    "medium",
    "medium.en",
    "large-v2",
    "large-v3",
    "large-v3-turbo",
}
ALLOWED_TEXT_TRANSFORMS = {"uppercase", "titlecase", "lowercase", "original"}
ALLOWED_ANIMATIONS = {
    "default",
    "highlight",
    "karaoke",
    "scale",
    "bounce",
    "stretch",
    "glitch",
    "slide",
    "blur",
}
ALLOWED_ASPECT_RATIOS = {"auto", "landscape", "vertical", "square", "portrait"}
ALLOWED_ALIGNMENTS = {"left", "center", "right"}
ALLOWED_BACKGROUND_MODES = {"none", "box", "pill"}
ALLOWED_EXPORT_QUALITIES = {"studio", "balanced", "compact"}
_FONT_NAME_RE = re.compile(r"^[A-Za-z0-9 _.-]{1,64}$")


def _parse_bool(val: object, default: bool = False) -> bool:
    if isinstance(val, bool):
        return val
    if val is None:
        return default
    return str(val).strip().lower() in ("true", "1", "yes", "on")


def _parse_max_content_length() -> int:
    max_mb = os.environ.get("MAX_FILE_SIZE_MB")
    if max_mb is not None:
        try:
            return max(1, int(max_mb)) * 1024 * 1024
        except ValueError:
            pass
    try:
        return max(1, int(os.environ.get("MAX_CONTENT_LENGTH", 500 * 1024 * 1024)))
    except ValueError:
        return 500 * 1024 * 1024


def _parse_cors_origins() -> list[str] | str:
    frontend_url = os.environ.get("FRONTEND_URL", "http://localhost:3000").strip()
    if frontend_url == "*":
        return "*"
    origins = {o.strip().rstrip("/") for o in frontend_url.split(",") if o.strip()}
    if "http://localhost:3000" in origins:
        origins.add("http://127.0.0.1:3000")
    return sorted(origins) if origins else ["http://localhost:3000", "http://127.0.0.1:3000"]


def _sanitize_original_filename(raw_name: str, fallback_ext: str = "mp4") -> tuple[str, str]:
    """Preserve extension even when secure_filename strips non-ASCII stems."""
    ext = raw_name.rsplit(".", 1)[1].lower() if "." in raw_name else fallback_ext
    if ext not in ALLOWED_EXTENSIONS:
        ext = fallback_ext
    stem_raw = raw_name.rsplit(".", 1)[0] if "." in raw_name else raw_name
    safe_stem = secure_filename(stem_raw)
    if not safe_stem or safe_stem == ext:
        safe_stem = "video"
    return f"{safe_stem}.{ext}", ext


def _validate_and_parse_style_fields(raw: dict, is_update: bool = False) -> tuple[dict, str | None]:
    """Validate caption style/layout overrides from either form data or JSON."""
    parsed: dict = {}

    if "captionStyle" in raw or not is_update:
        caption_style = str(raw.get("captionStyle", "hormozi"))
        if not is_valid_caption_style(caption_style):
            return {}, f"Invalid caption style: {caption_style}"
        parsed["caption_style"] = caption_style

    if "captionPosition" in raw or not is_update:
        try:
            pos = int(raw.get("captionPosition", 10))
            if not (5 <= pos <= 90):
                return {}, "captionPosition must be between 5 and 90"
            parsed["caption_position"] = pos
        except (ValueError, TypeError):
            return {}, "captionPosition must be an integer between 5 and 90"

    if "wordsPerSegment" in raw or not is_update:
        wps_raw = raw.get("wordsPerSegment")
        if wps_raw in (None, "", "auto"):
            parsed["words_per_segment"] = None
        else:
            try:
                wps = int(wps_raw)
                if not (1 <= wps <= 10):
                    return {}, "wordsPerSegment must be between 1 and 10"
                parsed["words_per_segment"] = wps
            except (ValueError, TypeError):
                return {}, "wordsPerSegment must be an integer between 1 and 10"

    if "maxLines" in raw or not is_update:
        ml_raw = str(raw.get("maxLines", "2"))
        if ml_raw not in ("1", "2"):
            return {}, "maxLines must be 1 or 2"
        parsed["max_lines"] = int(ml_raw)

    if "fontFamily" in raw or not is_update:
        ff_raw = raw.get("fontFamily")
        if not ff_raw or str(ff_raw).strip() in ("", "default"):
            parsed["font_family"] = None
        else:
            candidate = str(ff_raw).strip()
            if not _FONT_NAME_RE.match(candidate):
                return {}, "Invalid fontFamily"
            parsed["font_family"] = candidate

    if "fontSizeScale" in raw or not is_update:
        try:
            scale = float(raw.get("fontSizeScale", 1.0))
            if not math.isfinite(scale):
                scale = 1.0
        except (ValueError, TypeError):
            scale = 1.0
        parsed["font_size_scale"] = max(0.5, min(2.0, scale))

    if "textTransform" in raw or not is_update:
        tt = str(raw.get("textTransform", "uppercase")).strip().lower()
        if tt not in ALLOWED_TEXT_TRANSFORMS:
            return {}, f"Invalid textTransform: {tt}"
        parsed["text_transform"] = tt

    for form_key, db_key in (
        ("primaryColor", "primary_color"),
        ("highlightColor", "highlight_color"),
        ("outlineColor", "outline_color"),
        ("backgroundColor", "background_color"),
    ):
        if form_key in raw or not is_update:
            val = raw.get(form_key)
            if not val or str(val).strip() == "":
                parsed[db_key] = None
            else:
                hex_val = str(val).strip()
                if not is_valid_hex_color(hex_val):
                    return {}, f"{form_key} must be a 6-digit hex color (e.g. #FFFFFF)"
                parsed[db_key] = hex_val

    if "outlineEnabled" in raw or not is_update:
        parsed["outline_enabled"] = _parse_bool(raw.get("outlineEnabled"), default=True)

    if "outlineSize" in raw or not is_update:
        os_raw = raw.get("outlineSize")
        if os_raw in (None, "", "default"):
            parsed["outline_size"] = None
        else:
            try:
                os_val = float(os_raw)
                if not math.isfinite(os_val):
                    return {}, "Invalid outlineSize"
                parsed["outline_size"] = max(0.0, min(20.0, os_val))
            except (ValueError, TypeError):
                return {}, "Invalid outlineSize"

    if "animationType" in raw or not is_update:
        anim = raw.get("animationType")
        if not anim or str(anim).strip().lower() == "default":
            parsed["animation_type"] = None
        else:
            anim_clean = str(anim).strip().lower()
            if anim_clean not in ALLOWED_ANIMATIONS:
                return {}, f"Invalid animationType: {anim_clean}"
            parsed["animation_type"] = anim_clean

    if "aspectRatio" in raw or not is_update:
        ar = str(raw.get("aspectRatio", "auto")).strip().lower()
        if ar not in ALLOWED_ASPECT_RATIOS:
            return {}, f"Invalid aspectRatio: {ar}"
        parsed["aspect_ratio"] = ar

    if "alignment" in raw or not is_update:
        align = str(raw.get("alignment", "center")).strip().lower()
        if align not in ALLOWED_ALIGNMENTS:
            return {}, f"Invalid alignment: {align}"
        parsed["alignment"] = align

    if "backgroundMode" in raw or not is_update:
        bg_mode = str(raw.get("backgroundMode", "none")).strip().lower()
        if bg_mode not in ALLOWED_BACKGROUND_MODES:
            return {}, f"Invalid backgroundMode: {bg_mode}"
        parsed["background_mode"] = bg_mode

    if "backgroundOpacity" in raw or not is_update:
        try:
            op = int(raw.get("backgroundOpacity", 75))
            parsed["background_opacity"] = max(0, min(100, op))
        except (ValueError, TypeError):
            parsed["background_opacity"] = 75

    if "hookText" in raw or not is_update:
        hook_raw = raw.get("hookText")
        if hook_raw and str(hook_raw).strip():
            parsed["hook_text"] = str(hook_raw).strip()[:160]
        else:
            parsed["hook_text"] = None

    if "hookDuration" in raw or not is_update:
        try:
            hd = float(raw.get("hookDuration", 3.0))
            if not math.isfinite(hd):
                hd = 3.0
            parsed["hook_duration"] = max(0.5, min(15.0, hd))
        except (ValueError, TypeError):
            parsed["hook_duration"] = 3.0

    if "exportQuality" in raw or not is_update:
        eq = str(raw.get("exportQuality", "studio")).strip().lower()
        if eq not in ALLOWED_EXPORT_QUALITIES:
            return {}, f"Invalid exportQuality: {eq}"
        parsed["export_quality"] = eq

    return parsed, None


def create_app(testing: bool = False) -> Flask:
    """Create and configure the Flask application."""
    project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    bundled_ffmpeg_dir = os.path.join(project_root, "tools", "ffmpeg", "bin")
    if os.path.isdir(bundled_ffmpeg_dir) and bundled_ffmpeg_dir not in os.environ.get("PATH", ""):
        os.environ["PATH"] = bundled_ffmpeg_dir + os.pathsep + os.environ.get("PATH", "")

    max_content_length = _parse_max_content_length()
    data_dir = os.environ.get("DATA_DIR", os.path.join(os.path.dirname(__file__), "data"))
    max_concurrent_jobs = max(1, int(os.environ.get("MAX_CONCURRENT_JOBS", 3)))
    max_duration_minutes = float(os.environ.get("MAX_DURATION_MINUTES", 30))
    output_ttl_hours = float(os.environ.get("OUTPUT_TTL_HOURS", 24))

    app = Flask(__name__)
    app.config["TESTING"] = testing
    app.config["MAX_CONTENT_LENGTH"] = max_content_length
    app.config["DATA_DIR"] = data_dir
    app.config["MAX_CONCURRENT_JOBS"] = max_concurrent_jobs
    app.config["MAX_CONCURRENT"] = max_concurrent_jobs
    app.config["MAX_DURATION_MINUTES"] = max_duration_minutes
    app.config["OUTPUT_TTL_HOURS"] = output_ttl_hours

    CORS(app, resources={r"/api/*": {"origins": _parse_cors_origins()}})

    os.makedirs(os.path.join(data_dir, "uploads"), exist_ok=True)
    os.makedirs(os.path.join(data_dir, "output"), exist_ok=True)
    os.makedirs(os.path.join(data_dir, "temp"), exist_ok=True)

    persist_path = None if testing else os.path.join(data_dir, "jobs.db")
    storage = JobStorage(persist_path=persist_path)
    if not testing and output_ttl_hours > 0:
        storage.prune_expired_jobs(output_ttl_hours)

    executor = ThreadPoolExecutor(max_workers=max_concurrent_jobs, thread_name_prefix="caption-job")
    app.config["STORAGE"] = storage
    app.config["EXECUTOR"] = executor
    app.storage = storage  # type: ignore[attr-defined]

    @app.errorhandler(RequestEntityTooLarge)
    def handle_file_too_large(_exc: RequestEntityTooLarge):
        max_mb = max_content_length // (1024 * 1024)
        return jsonify({"error": f"File too large. Maximum allowed size is {max_mb} MB."}), 413

    def allowed_file(filename: str) -> bool:
        return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS

    @app.route("/api/health", methods=["GET"])
    def health_check():
        return jsonify({
            "status": "ok",
            "version": "0.3.0",
            "service": "ai-video-captions-backend",
            "active_jobs": storage.active_job_count(),
            "ffmpeg_available": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
        })

    @app.route("/api/system", methods=["GET"])
    def system_info():
        """Return hardware capability (CUDA/CPU), FFmpeg status, and cached Whisper models."""
        return jsonify(get_system_capabilities()), 200

    @app.route("/api/process", methods=["POST"])
    def submit_job():
        limit = app.config.get("MAX_CONCURRENT") or app.config.get("MAX_CONCURRENT_JOBS", 3)
        if storage.active_job_count() >= limit:
            return jsonify({
                "error": f"Server busy: maximum concurrent jobs ({limit}) reached. Please try again shortly."
            }), 429

        if "file" not in request.files:
            return jsonify({"error": "No file field in request"}), 400

        file = request.files["file"]
        if not file or not file.filename:
            return jsonify({"error": "No file selected"}), 400

        if not allowed_file(file.filename):
            return jsonify({
                "error": f"Unsupported file type. Allowed types: {', '.join(sorted(ALLOWED_EXTENSIONS))}"
            }), 400

        style_fields, style_err = _validate_and_parse_style_fields(request.form, is_update=False)
        if style_err:
            return jsonify({"error": style_err}), 400

        language_hint = request.form.get("language")
        if language_hint:
            language_hint = language_hint.strip()[:32]
            if not re.match(r"^[A-Za-z0-9_-]+$", language_hint):
                return jsonify({"error": "Invalid language code"}), 400

        model_size = request.form.get("modelSize", "base").strip()
        if model_size not in ALLOWED_MODEL_SIZES:
            return jsonify({"error": f"Invalid modelSize: {model_size}"}), 400

        translate_to_english = _parse_bool(request.form.get("translateToEnglish"), False)
        remove_fillers = _parse_bool(request.form.get("removeFillers"), False)
        censor_profanity = _parse_bool(request.form.get("censorProfanity"), False)
        loudnorm = _parse_bool(request.form.get("loudnorm"), False)
        remove_silence = _parse_bool(request.form.get("removeSilence"), False)

        custom_prompt_raw = request.form.get("customPrompt")
        custom_prompt = custom_prompt_raw.strip()[:500] if custom_prompt_raw and custom_prompt_raw.strip() else None

        trim_start: float | None = None
        trim_end: float | None = None
        if request.form.get("trimStart") not in (None, ""):
            try:
                ts = float(request.form["trimStart"])
                if not math.isfinite(ts) or ts < 0:
                    return jsonify({"error": "trimStart must be >= 0"}), 400
                trim_start = ts
            except (ValueError, TypeError):
                return jsonify({"error": "Invalid trimStart"}), 400
        if request.form.get("trimEnd") not in (None, ""):
            try:
                te = float(request.form["trimEnd"])
                if not math.isfinite(te) or te <= 0:
                    return jsonify({"error": "trimEnd must be > 0"}), 400
                trim_end = te
            except (ValueError, TypeError):
                return jsonify({"error": "Invalid trimEnd"}), 400
        if trim_start is not None and trim_end is not None and trim_end <= trim_start:
            return jsonify({"error": "trimEnd must be greater than trimStart"}), 400

        safe_original_name, ext = _sanitize_original_filename(file.filename)
        upload_id = str(uuid.uuid4())
        saved_filename = f"{upload_id}.{ext}"
        video_path = os.path.join(data_dir, "uploads", saved_filename)

        try:
            file.save(video_path)
            file_size = os.path.getsize(video_path)
            if file_size == 0:
                os.remove(video_path)
                return jsonify({"error": "Uploaded file is empty"}), 400
        except Exception as exc:
            logger.exception("Failed to save uploaded file: %s", exc)
            return jsonify({"error": "Failed to save uploaded file"}), 500

        job_id = storage.create_job(
            video_path=video_path,
            original_filename=safe_original_name,
            file_size=file_size,
            language_hint=language_hint,
            model_size=model_size,
            translate_to_english=translate_to_english,
            remove_fillers=remove_fillers,
            censor_profanity=censor_profanity,
            custom_prompt=custom_prompt,
            trim_start=trim_start,
            trim_end=trim_end,
            loudnorm=loudnorm,
            remove_silence=remove_silence,
            **style_fields,
        )

        if not app.config.get("TESTING"):
            executor.submit(
                process_caption_job,
                storage=storage,
                job_id=job_id,
                video_path=video_path,
                data_dir=data_dir,
                language_hint=language_hint,
                model_size=model_size,
                translate_to_english=translate_to_english,
                remove_fillers=remove_fillers,
                censor_profanity=censor_profanity,
                custom_prompt=custom_prompt,
                trim_start=trim_start,
                trim_end=trim_end,
                loudnorm=loudnorm,
                remove_silence=remove_silence,
                max_duration_minutes=max_duration_minutes,
                **style_fields,
            )

        return jsonify({"jobId": job_id, "status": "pending"}), 200

    @app.route("/api/status/<job_id>", methods=["GET"])
    def get_status(job_id: str):
        job = storage.get_job(job_id)
        if not job:
            return jsonify({"error": f"Job not found: {job_id}"}), 404

        return jsonify({
            "jobId": job["id"],
            "status": job["status"],
            "progress": job["progress"],
            "currentPhase": job.get("current_phase"),
            "language": job.get("language"),
            "durationSeconds": job.get("duration_seconds"),
            "errorMessage": job.get("error_message"),
            "processingTimeMs": job.get("processing_time_ms"),
        })

    @app.route("/api/jobs/<job_id>/cancel", methods=["POST"])
    def cancel_job(job_id: str):
        job = storage.get_job(job_id)
        if not job:
            return jsonify({"error": f"Job not found: {job_id}"}), 404

        if job["status"] in ("completed", "failed", "cancelled"):
            return jsonify({"jobId": job_id, "status": job["status"], "cancelled": False}), 200

        cancel_active_job(job_id)
        storage.update_status(job_id, status="cancelled", error="Cancelled by user")
        return jsonify({"jobId": job_id, "status": "cancelled", "cancelled": True}), 200

    @app.route("/api/download/<job_id>", methods=["GET"])
    def download_output(job_id: str):
        job = storage.get_job(job_id)
        if not job:
            return jsonify({"error": f"Job not found: {job_id}"}), 404

        if job["status"] != "completed":
            return jsonify({
                "error": f"Job is not completed (current status: {job['status']})"
            }), 409

        fmt = request.args.get("format", "mp4").lower()
        job_output_dir = os.path.join(data_dir, "output", job_id)
        base_name = os.path.splitext(job["original_filename"])[0] or "video"

        if fmt in ("srt", "ass", "vtt", "txt"):
            ext_map = {
                "srt": ("subtitles.srt", "text/plain; charset=utf-8"),
                "ass": ("subtitles.ass", "text/plain; charset=utf-8"),
                "vtt": ("subtitles.vtt", "text/vtt; charset=utf-8"),
                "txt": ("transcript.txt", "text/plain; charset=utf-8"),
            }
            fname, mime = ext_map[fmt]
            target_path = os.path.join(job_output_dir, fname)
            if not os.path.exists(target_path):
                return jsonify({"error": f"{fmt.upper()} subtitle file not found"}), 404
            return send_file(
                target_path,
                mimetype=mime,
                as_attachment=True,
                download_name=f"{base_name}.{fmt}",
            )

        if fmt in ("greenscreen", "webm_alpha"):
            try:
                overlay_path = render_overlay_export(storage, job_id, data_dir, fmt)
            except FileNotFoundError as exc:
                return jsonify({"error": str(exc)}), 404
            except Exception as exc:
                logger.exception("Overlay export failed for %s: %s", job_id, exc)
                return jsonify({"error": str(exc)}), 500
            if fmt == "webm_alpha":
                return send_file(
                    overlay_path,
                    mimetype="video/webm",
                    as_attachment=True,
                    download_name=f"overlay_{base_name}.webm",
                )
            return send_file(
                overlay_path,
                mimetype="video/mp4",
                as_attachment=True,
                download_name=f"greenscreen_{base_name}.mp4",
            )

        output_path = job.get("output_path") or os.path.join(job_output_dir, "captioned.mp4")
        if not os.path.exists(output_path):
            return jsonify({"error": "Output video file not found on disk"}), 404

        download_name = f"captioned_{base_name}.mp4"
        return send_file(
            output_path,
            mimetype="video/mp4",
            as_attachment=True,
            download_name=download_name,
            conditional=True,
        )

    @app.route("/api/jobs/<job_id>", methods=["DELETE"])
    def delete_job(job_id: str):
        job = storage.get_job(job_id)
        if not job:
            return jsonify({"error": f"Job not found: {job_id}"}), 404

        cancel_active_job(job_id)
        output_dir = os.path.join(data_dir, "output", job_id)
        if os.path.exists(output_dir):
            shutil.rmtree(output_dir, ignore_errors=True)

        temp_dir = os.path.join(data_dir, "temp", job_id)
        if os.path.exists(temp_dir):
            shutil.rmtree(temp_dir, ignore_errors=True)

        storage.delete_job(job_id)
        return jsonify({"message": f"Job {job_id} deleted successfully", "deleted": True})

    @app.route("/api/cleanup", methods=["POST"])
    def cleanup_cache():
        """Clean safe temporary files and orphaned uploads without breaking active or rerenderable jobs."""
        freed_bytes = 0
        temp_dir = os.path.join(data_dir, "temp")
        uploads_dir = os.path.join(data_dir, "uploads")

        active_ids = storage.active_job_ids()
        protected_paths = storage.active_protected_paths()

        if os.path.exists(temp_dir):
            for entry in os.listdir(temp_dir):
                if entry in active_ids:
                    continue
                entry_path = os.path.join(temp_dir, entry)
                if os.path.isdir(entry_path):
                    for root, _dirs, files in os.walk(entry_path):
                        for name in files:
                            try:
                                freed_bytes += os.path.getsize(os.path.join(root, name))
                            except OSError:
                                pass
                    shutil.rmtree(entry_path, ignore_errors=True)
                elif os.path.isfile(entry_path):
                    try:
                        freed_bytes += os.path.getsize(entry_path)
                        os.remove(entry_path)
                    except OSError:
                        pass

        if os.path.exists(uploads_dir):
            for name in os.listdir(uploads_dir):
                file_path = os.path.abspath(os.path.join(uploads_dir, name))
                if file_path in protected_paths:
                    continue
                if os.path.isfile(file_path):
                    try:
                        freed_bytes += os.path.getsize(file_path)
                        os.remove(file_path)
                    except OSError:
                        pass

        if output_ttl_hours > 0:
            storage.prune_expired_jobs(output_ttl_hours)

        freed_mb = round(freed_bytes / (1024 * 1024), 2)
        return jsonify({
            "status": "ok",
            "freedMB": freed_mb,
            "message": f"Cleared {freed_mb} MB of temporary and orphaned files.",
        }), 200

    @app.route("/api/transcript/<job_id>", methods=["GET"])
    def get_job_transcript(job_id: str):
        """Retrieve the word-level transcript and current render settings for a job."""
        job = storage.get_job(job_id)
        if not job:
            return jsonify({"error": f"Job not found: {job_id}"}), 404
        return jsonify({
            "jobId": job_id,
            "language": job.get("language"),
            "transcript": job.get("transcript"),
            "styleSettings": {
                "captionStyle": job.get("caption_style", "hormozi"),
                "captionPosition": job.get("caption_position", 10),
                "alignment": job.get("alignment", "center"),
                "wordsPerSegment": job.get("words_per_segment"),
                "maxLines": job.get("max_lines", 2),
                "fontFamily": job.get("font_family") or "default",
                "fontSizeScale": job.get("font_size_scale", 1.0),
                "textTransform": job.get("text_transform", "uppercase"),
                "primaryColor": job.get("primary_color") or "",
                "highlightColor": job.get("highlight_color") or "",
                "outlineEnabled": job.get("outline_enabled", True),
                "outlineColor": job.get("outline_color") or "",
                "outlineSize": job.get("outline_size"),
                "animationType": job.get("animation_type") or "default",
                "aspectRatio": job.get("aspect_ratio") or "auto",
                "backgroundMode": job.get("background_mode", "none"),
                "backgroundColor": job.get("background_color") or "#000000",
                "backgroundOpacity": job.get("background_opacity", 75),
                "hookText": job.get("hook_text") or "",
                "hookDuration": job.get("hook_duration", 3.0),
                "exportQuality": job.get("export_quality", "studio"),
            },
        }), 200

    @app.route("/api/rerender/<job_id>", methods=["POST"])
    def rerender_job(job_id: str):
        """Re-render video and subtitles with edited transcript and/or updated style settings."""
        job = storage.get_job(job_id)
        if not job:
            return jsonify({"error": f"Job not found: {job_id}"}), 404

        data = request.get_json(silent=True) or {}
        updated_transcript = data.get("transcript") or job.get("transcript")
        if not isinstance(updated_transcript, dict) or not isinstance(updated_transcript.get("segments"), list):
            return jsonify({"error": "Invalid transcript payload"}), 400

        style_settings_raw = data.get("styleSettings")
        if isinstance(style_settings_raw, dict):
            parsed_styles, style_err = _validate_and_parse_style_fields(style_settings_raw, is_update=True)
            if style_err:
                return jsonify({"error": style_err}), 400
            storage.update_style_settings(job_id, parsed_styles)

        try:
            success = rerender_caption_job(
                storage=storage,
                job_id=job_id,
                updated_transcript=updated_transcript,
                data_dir=data_dir,
            )
            if success:
                return jsonify({
                    "status": "completed",
                    "jobId": job_id,
                    "message": "Captions updated and re-rendered successfully",
                }), 200
            return jsonify({"error": "Failed to re-render video subtitles"}), 500
        except FileNotFoundError as exc:
            return jsonify({"error": str(exc)}), 409
        except Exception as exc:
            logger.exception("Error during caption re-rendering: %s", exc)
            return jsonify({"error": str(exc)}), 500

    return app


app = create_app()

if __name__ == "__main__":
    port = int(os.environ.get("PORT") or os.environ.get("BACKEND_PORT", 5000))
    debug = os.environ.get("FLASK_DEBUG", "false").lower() in ("true", "1")
    if debug:
        app.run(host="0.0.0.0", port=port, debug=True)
    else:
        try:
            from waitress import serve
            logger.info("Starting production Waitress server on 0.0.0.0:%d", port)
            serve(app, host="0.0.0.0", port=port, threads=8, max_request_body_size=app.config["MAX_CONTENT_LENGTH"])
        except ImportError:
            app.run(host="0.0.0.0", port=port, debug=False)
