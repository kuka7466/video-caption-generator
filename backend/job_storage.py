"""Thread-safe and process-safe job storage backed by SQLite (with JSON compatibility)."""

import json
import logging
import os
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

logger = logging.getLogger(__name__)

VALID_STATUSES = {"pending", "uploading", "processing", "completed", "failed", "cancelled"}
VALID_PHASES = {"uploading", "transcribing", "burning", "finalizing"}
ACTIVE_STATUSES = ("pending", "uploading", "processing")
STALE_TIMEOUT_SECONDS = 1200  # 20 minutes

_JOB_COLUMNS = (
    "id",
    "job_id",
    "status",
    "progress",
    "current_phase",
    "video_path",
    "output_path",
    "caption_style",
    "caption_position",
    "original_filename",
    "file_size",
    "duration_seconds",
    "language",
    "model_size",
    "words_per_segment",
    "max_lines",
    "font_family",
    "font_size_scale",
    "text_transform",
    "primary_color",
    "highlight_color",
    "outline_enabled",
    "outline_color",
    "outline_size",
    "animation_type",
    "aspect_ratio",
    "alignment",
    "background_mode",
    "background_color",
    "background_opacity",
    "hook_text",
    "hook_duration",
    "translate_to_english",
    "remove_fillers",
    "censor_profanity",
    "custom_prompt",
    "trim_start",
    "trim_end",
    "loudnorm",
    "remove_silence",
    "export_quality",
    "error_message",
    "processing_time_ms",
    "transcript_json",
    "created_at",
    "updated_at",
)

_MIGRATION_COLUMNS: list[tuple[str, str]] = [
    ("alignment", "TEXT NOT NULL DEFAULT 'center'"),
    ("background_mode", "TEXT NOT NULL DEFAULT 'none'"),
    ("background_color", "TEXT"),
    ("background_opacity", "INTEGER NOT NULL DEFAULT 75"),
    ("hook_text", "TEXT"),
    ("hook_duration", "REAL NOT NULL DEFAULT 3.0"),
    ("translate_to_english", "INTEGER NOT NULL DEFAULT 0"),
    ("remove_fillers", "INTEGER NOT NULL DEFAULT 0"),
    ("censor_profanity", "INTEGER NOT NULL DEFAULT 0"),
    ("custom_prompt", "TEXT"),
    ("trim_start", "REAL"),
    ("trim_end", "REAL"),
    ("loudnorm", "INTEGER NOT NULL DEFAULT 0"),
    ("remove_silence", "INTEGER NOT NULL DEFAULT 0"),
    ("export_quality", "TEXT NOT NULL DEFAULT 'studio'"),
]

_BOOL_FIELDS = {
    "outline_enabled",
    "translate_to_english",
    "remove_fillers",
    "censor_profanity",
    "loudnorm",
    "remove_silence",
}

_STYLE_UPDATE_FIELDS = {
    "caption_style",
    "caption_position",
    "words_per_segment",
    "max_lines",
    "font_family",
    "font_size_scale",
    "text_transform",
    "primary_color",
    "highlight_color",
    "outline_enabled",
    "outline_color",
    "outline_size",
    "animation_type",
    "aspect_ratio",
    "alignment",
    "background_mode",
    "background_color",
    "background_opacity",
    "hook_text",
    "hook_duration",
    "export_quality",
}


class JobStorage:
    """Thread-safe store for background caption processing jobs."""

    def __init__(self, persist_path: str | None = None) -> None:
        self._lock = threading.Lock()
        self._persist_path = persist_path
        self._use_json = bool(persist_path and persist_path.endswith(".json"))
        self._jobs: dict[str, dict[str, Any]] = {}
        self._conn: sqlite3.Connection | None = None

        if self._use_json:
            if persist_path and os.path.exists(persist_path):
                self._load_json()
        else:
            db_target = persist_path or ":memory:"
            if persist_path:
                os.makedirs(os.path.dirname(os.path.abspath(persist_path)), exist_ok=True)
            self._conn = sqlite3.connect(db_target, check_same_thread=False, timeout=30.0)
            self._conn.row_factory = sqlite3.Row
            self._init_sqlite()
            if persist_path:
                self._migrate_legacy_json(persist_path)
            self._fail_interrupted_jobs()

    def _init_sqlite(self) -> None:
        assert self._conn is not None
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA synchronous=NORMAL;")
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    job_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    progress INTEGER NOT NULL DEFAULT 0,
                    current_phase TEXT,
                    video_path TEXT NOT NULL,
                    output_path TEXT,
                    caption_style TEXT NOT NULL,
                    caption_position INTEGER NOT NULL,
                    original_filename TEXT NOT NULL,
                    file_size INTEGER NOT NULL,
                    duration_seconds REAL,
                    language TEXT,
                    model_size TEXT,
                    words_per_segment INTEGER,
                    max_lines INTEGER NOT NULL DEFAULT 2,
                    font_family TEXT,
                    font_size_scale REAL NOT NULL DEFAULT 1.0,
                    text_transform TEXT NOT NULL DEFAULT 'uppercase',
                    primary_color TEXT,
                    highlight_color TEXT,
                    outline_enabled INTEGER NOT NULL DEFAULT 1,
                    outline_color TEXT,
                    outline_size REAL,
                    animation_type TEXT,
                    aspect_ratio TEXT,
                    alignment TEXT NOT NULL DEFAULT 'center',
                    background_mode TEXT NOT NULL DEFAULT 'none',
                    background_color TEXT,
                    background_opacity INTEGER NOT NULL DEFAULT 75,
                    hook_text TEXT,
                    hook_duration REAL NOT NULL DEFAULT 3.0,
                    translate_to_english INTEGER NOT NULL DEFAULT 0,
                    remove_fillers INTEGER NOT NULL DEFAULT 0,
                    censor_profanity INTEGER NOT NULL DEFAULT 0,
                    custom_prompt TEXT,
                    trim_start REAL,
                    trim_end REAL,
                    loudnorm INTEGER NOT NULL DEFAULT 0,
                    remove_silence INTEGER NOT NULL DEFAULT 0,
                    export_quality TEXT NOT NULL DEFAULT 'studio',
                    error_message TEXT,
                    processing_time_ms INTEGER,
                    transcript_json TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )
            existing_cols = {
                row["name"]
                for row in self._conn.execute("PRAGMA table_info(jobs)").fetchall()
            }
            for col_name, col_def in _MIGRATION_COLUMNS:
                if col_name not in existing_cols:
                    self._conn.execute(f"ALTER TABLE jobs ADD COLUMN {col_name} {col_def};")
            self._conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);")
            self._conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at);")
            self._conn.commit()

    def _migrate_legacy_json(self, db_path: str) -> None:
        legacy_json = os.path.join(os.path.dirname(os.path.abspath(db_path)), "jobs.json")
        if not os.path.isfile(legacy_json):
            return
        try:
            with open(legacy_json, "r", encoding="utf-8") as f:
                raw_jobs = json.load(f)
            if not isinstance(raw_jobs, dict) or not raw_jobs:
                return
            assert self._conn is not None
            with self._lock:
                for jid, j in raw_jobs.items():
                    if not isinstance(j, dict):
                        continue
                    existing = self._conn.execute("SELECT 1 FROM jobs WHERE id = ?", (jid,)).fetchone()
                    if existing:
                        continue
                    self._insert_job_row(self._normalize_job_dict(jid, j))
                self._conn.commit()
            os.replace(legacy_json, legacy_json + ".migrated")
            logger.info("Migrated legacy jobs.json entries into SQLite store %s", db_path)
        except Exception:
            logger.exception("Failed migrating legacy jobs.json; continuing with SQLite")

    def _fail_interrupted_jobs(self) -> None:
        assert self._conn is not None
        now = datetime.now(timezone.utc).isoformat()
        with self._lock:
            self._conn.execute(
                """
                UPDATE jobs
                SET status = 'failed',
                    error_message = 'Interrupted by server restart',
                    updated_at = ?
                WHERE status IN ('pending', 'uploading', 'processing')
                """,
                (now,),
            )
            self._conn.commit()

    @staticmethod
    def _normalize_job_dict(job_id: str, raw: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        return {
            "id": raw.get("id", job_id),
            "job_id": raw.get("job_id", job_id),
            "status": raw.get("status", "failed"),
            "progress": int(raw.get("progress", 0) or 0),
            "current_phase": raw.get("current_phase"),
            "video_path": raw.get("video_path", ""),
            "output_path": raw.get("output_path"),
            "caption_style": raw.get("caption_style", "hormozi"),
            "caption_position": int(raw.get("caption_position", 10) or 10),
            "original_filename": raw.get("original_filename", "video.mp4"),
            "file_size": int(raw.get("file_size", 0) or 0),
            "duration_seconds": raw.get("duration_seconds"),
            "language": raw.get("language"),
            "model_size": raw.get("model_size"),
            "words_per_segment": raw.get("words_per_segment"),
            "max_lines": int(raw.get("max_lines", 2) or 2),
            "font_family": raw.get("font_family"),
            "font_size_scale": float(raw.get("font_size_scale", 1.0) or 1.0),
            "text_transform": raw.get("text_transform", "uppercase"),
            "primary_color": raw.get("primary_color"),
            "highlight_color": raw.get("highlight_color"),
            "outline_enabled": bool(raw.get("outline_enabled", True)),
            "outline_color": raw.get("outline_color"),
            "outline_size": raw.get("outline_size"),
            "animation_type": raw.get("animation_type"),
            "aspect_ratio": raw.get("aspect_ratio"),
            "alignment": raw.get("alignment", "center"),
            "background_mode": raw.get("background_mode", "none"),
            "background_color": raw.get("background_color"),
            "background_opacity": int(raw.get("background_opacity", 75) if raw.get("background_opacity") is not None else 75),
            "hook_text": raw.get("hook_text"),
            "hook_duration": float(raw.get("hook_duration", 3.0) or 3.0),
            "translate_to_english": bool(raw.get("translate_to_english", False)),
            "remove_fillers": bool(raw.get("remove_fillers", False)),
            "censor_profanity": bool(raw.get("censor_profanity", False)),
            "custom_prompt": raw.get("custom_prompt"),
            "trim_start": raw.get("trim_start"),
            "trim_end": raw.get("trim_end"),
            "loudnorm": bool(raw.get("loudnorm", False)),
            "remove_silence": bool(raw.get("remove_silence", False)),
            "export_quality": raw.get("export_quality", "studio"),
            "error_message": raw.get("error_message"),
            "processing_time_ms": raw.get("processing_time_ms"),
            "transcript": raw.get("transcript"),
            "created_at": raw.get("created_at", now),
            "updated_at": raw.get("updated_at", now),
        }

    def _insert_job_row(self, job: dict[str, Any]) -> None:
        assert self._conn is not None
        transcript_val = job.get("transcript")
        transcript_json = json.dumps(transcript_val) if transcript_val is not None else None
        placeholders = ", ".join("?" for _ in _JOB_COLUMNS)
        cols = ", ".join(_JOB_COLUMNS)
        values = tuple(
            transcript_json if c == "transcript_json"
            else (1 if job.get(c) else 0) if c in _BOOL_FIELDS
            else job.get(c)
            for c in _JOB_COLUMNS
        )
        self._conn.execute(f"INSERT INTO jobs ({cols}) VALUES ({placeholders})", values)

    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        data = dict(row)
        for bf in _BOOL_FIELDS:
            data[bf] = bool(data.get(bf, 0))
        transcript_raw = data.pop("transcript_json", None)
        if transcript_raw:
            try:
                data["transcript"] = json.loads(transcript_raw)
            except json.JSONDecodeError:
                data["transcript"] = None
        else:
            data["transcript"] = None
        return data

    def create_job(
        self,
        video_path: str,
        caption_style: str,
        caption_position: int,
        original_filename: str,
        file_size: int,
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
    ) -> str:
        """Create a new pending job record and return its UUID."""
        job_id = str(uuid.uuid4())
        now = datetime.now(timezone.utc).isoformat()

        job: dict[str, Any] = {
            "id": job_id,
            "job_id": job_id,
            "status": "pending",
            "progress": 0,
            "current_phase": None,
            "video_path": video_path,
            "output_path": None,
            "caption_style": caption_style,
            "caption_position": caption_position,
            "original_filename": original_filename,
            "file_size": file_size,
            "duration_seconds": None,
            "language": language_hint,
            "model_size": model_size,
            "words_per_segment": words_per_segment,
            "max_lines": max_lines,
            "font_family": font_family,
            "font_size_scale": font_size_scale,
            "text_transform": text_transform,
            "primary_color": primary_color,
            "highlight_color": highlight_color,
            "outline_enabled": bool(outline_enabled),
            "outline_color": outline_color,
            "outline_size": outline_size,
            "animation_type": animation_type,
            "aspect_ratio": aspect_ratio,
            "alignment": alignment or "center",
            "background_mode": background_mode or "none",
            "background_color": background_color,
            "background_opacity": background_opacity,
            "hook_text": hook_text,
            "hook_duration": hook_duration,
            "translate_to_english": bool(translate_to_english),
            "remove_fillers": bool(remove_fillers),
            "censor_profanity": bool(censor_profanity),
            "custom_prompt": custom_prompt,
            "trim_start": trim_start,
            "trim_end": trim_end,
            "loudnorm": bool(loudnorm),
            "remove_silence": bool(remove_silence),
            "export_quality": export_quality or "studio",
            "error_message": None,
            "processing_time_ms": None,
            "transcript": None,
            "created_at": now,
            "updated_at": now,
        }

        with self._lock:
            if self._use_json:
                self._jobs[job_id] = job
                self._persist_json()
            else:
                assert self._conn is not None
                self._insert_job_row(job)
                self._conn.commit()

        return job_id

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        """Retrieve a job dict by ID, or None if not found."""
        with self._lock:
            if self._use_json:
                job = self._jobs.get(job_id)
                return dict(job) if job else None
            assert self._conn is not None
            row = self._conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            return self._row_to_dict(row) if row else None

    def update_style_settings(self, job_id: str, settings: dict[str, Any]) -> None:
        """Persist updated styling/layout fields prior to re-rendering."""
        if not settings:
            return
        filtered = {k: v for k, v in settings.items() if k in _STYLE_UPDATE_FIELDS}
        if not filtered:
            return
        now = datetime.now(timezone.utc).isoformat()

        with self._lock:
            if self._use_json:
                job = self._jobs.get(job_id)
                if not job:
                    return
                for k, v in filtered.items():
                    job[k] = bool(v) if k in _BOOL_FIELDS else v
                job["updated_at"] = now
                self._persist_json()
                return

            assert self._conn is not None
            updates = ["updated_at = ?"]
            params: list[Any] = [now]
            for k, v in filtered.items():
                updates.append(f"{k} = ?")
                params.append((1 if v else 0) if k in _BOOL_FIELDS else v)
            params.append(job_id)
            self._conn.execute(f"UPDATE jobs SET {', '.join(updates)} WHERE id = ?", params)
            self._conn.commit()

    def update_status(
        self,
        job_id: str,
        status: str | None = None,
        progress: int | None = None,
        phase: str | None = None,
        output_path: str | None = None,
        duration: float | None = None,
        language: str | None = None,
        error: str | None = None,
        processing_time_ms: int | None = None,
        transcript: dict | None = None,
    ) -> None:
        """Update job fields atomically."""
        now = datetime.now(timezone.utc).isoformat()

        if status is not None and status not in VALID_STATUSES:
            raise ValueError(f"Invalid status: {status}")
        if phase is not None and phase not in VALID_PHASES:
            raise ValueError(f"Invalid phase: {phase}")

        with self._lock:
            if self._use_json:
                job = self._jobs.get(job_id)
                if not job:
                    logger.warning("Attempted to update non-existent job: %s", job_id)
                    return
                if status is not None:
                    job["status"] = status
                if progress is not None:
                    job["progress"] = max(0, min(100, progress))
                if phase is not None:
                    job["current_phase"] = phase
                if output_path is not None:
                    job["output_path"] = output_path
                if duration is not None:
                    job["duration_seconds"] = duration
                if language is not None:
                    job["language"] = language
                if error is not None:
                    job["error_message"] = error
                if processing_time_ms is not None:
                    job["processing_time_ms"] = processing_time_ms
                if transcript is not None:
                    job["transcript"] = transcript
                job["updated_at"] = now
                self._persist_json()
                return

            assert self._conn is not None
            existing = self._conn.execute("SELECT 1 FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not existing:
                logger.warning("Attempted to update non-existent job: %s", job_id)
                return

            updates: list[str] = ["updated_at = ?"]
            params: list[Any] = [now]

            if status is not None:
                updates.append("status = ?")
                params.append(status)
            if progress is not None:
                updates.append("progress = ?")
                params.append(max(0, min(100, progress)))
            if phase is not None:
                updates.append("current_phase = ?")
                params.append(phase)
            if output_path is not None:
                updates.append("output_path = ?")
                params.append(output_path)
            if duration is not None:
                updates.append("duration_seconds = ?")
                params.append(duration)
            if language is not None:
                updates.append("language = ?")
                params.append(language)
            if error is not None:
                updates.append("error_message = ?")
                params.append(error)
            if processing_time_ms is not None:
                updates.append("processing_time_ms = ?")
                params.append(processing_time_ms)
            if transcript is not None:
                updates.append("transcript_json = ?")
                params.append(json.dumps(transcript))

            params.append(job_id)
            self._conn.execute(f"UPDATE jobs SET {', '.join(updates)} WHERE id = ?", params)
            self._conn.commit()

    def delete_job(self, job_id: str) -> bool:
        """Delete a job and its associated video/output files."""
        with self._lock:
            if self._use_json:
                job = self._jobs.pop(job_id, None)
                if not job:
                    return False
                self._remove_job_files(job)
                self._persist_json()
                return True

            assert self._conn is not None
            row = self._conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                return False
            job = self._row_to_dict(row)
            self._remove_job_files(job)
            self._conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
            self._conn.commit()
            return True

    @staticmethod
    def _remove_job_files(job: dict[str, Any]) -> None:
        for key in ("video_path", "output_path"):
            p = job.get(key)
            if p and os.path.isfile(p):
                try:
                    os.remove(p)
                except OSError:
                    pass

    def list_jobs(self) -> list[dict[str, Any]]:
        """List all jobs ordered by creation time descending."""
        with self._lock:
            if self._use_json:
                return [dict(j) for j in self._jobs.values()]
            assert self._conn is not None
            rows = self._conn.execute("SELECT * FROM jobs ORDER BY created_at DESC").fetchall()
            return [self._row_to_dict(r) for r in rows]

    def active_job_count(self) -> int:
        """Count active jobs, expiring any stuck beyond STALE_TIMEOUT_SECONDS."""
        now_dt = datetime.now(timezone.utc)
        now_iso = now_dt.isoformat()

        with self._lock:
            if self._use_json:
                active = 0
                dirty = False
                for j in self._jobs.values():
                    if j.get("status") in ("pending", "uploading", "processing"):
                        updated_at_str = j.get("updated_at") or j.get("created_at")
                        if self._is_expired(updated_at_str, now_dt):
                            j["status"] = "failed"
                            j["error_message"] = "Job timed out"
                            j["updated_at"] = now_iso
                            dirty = True
                            continue
                        active += 1
                if dirty:
                    self._persist_json()
                return active

            assert self._conn is not None
            rows = self._conn.execute(
                "SELECT id, updated_at, created_at FROM jobs WHERE status IN ('pending', 'uploading', 'processing')"
            ).fetchall()
            active = 0
            expired_ids: list[str] = []
            for r in rows:
                updated_at_str = r["updated_at"] or r["created_at"]
                if self._is_expired(updated_at_str, now_dt):
                    expired_ids.append(r["id"])
                else:
                    active += 1
            if expired_ids:
                placeholders = ", ".join("?" for _ in expired_ids)
                self._conn.execute(
                    f"UPDATE jobs SET status = 'failed', error_message = 'Job timed out', updated_at = ? WHERE id IN ({placeholders})",
                    [now_iso, *expired_ids],
                )
                self._conn.commit()
            return active

    def active_protected_paths(self) -> set[str]:
        """Return normalized file paths referenced by active or completed jobs."""
        paths: set[str] = set()
        for j in self.list_jobs():
            if j.get("status") in ("pending", "uploading", "processing", "completed"):
                for key in ("video_path", "output_path"):
                    val = j.get(key)
                    if val:
                        paths.add(os.path.abspath(val))
        return paths

    def active_job_ids(self) -> set[str]:
        """Return IDs of currently running jobs."""
        return {j["id"] for j in self.list_jobs() if j.get("status") in ACTIVE_STATUSES}

    def prune_expired_jobs(self, ttl_hours: float) -> int:
        """Delete terminal jobs older than ttl_hours and return count removed."""
        if ttl_hours <= 0:
            return 0
        cutoff = (datetime.now(timezone.utc) - timedelta(hours=ttl_hours)).isoformat()
        removed = 0
        for job in self.list_jobs():
            if job.get("status") in ("completed", "failed", "cancelled") and (job.get("updated_at") or "") < cutoff:
                if self.delete_job(job["id"]):
                    removed += 1
        return removed

    @staticmethod
    def _is_expired(ts_str: str | None, now_dt: datetime) -> bool:
        if not ts_str:
            return False
        try:
            up_dt = datetime.fromisoformat(ts_str)
            if up_dt.tzinfo is None:
                up_dt = up_dt.replace(tzinfo=timezone.utc)
            return (now_dt - up_dt).total_seconds() > STALE_TIMEOUT_SECONDS
        except Exception:
            return False

    def _persist_json(self) -> None:
        if not self._persist_path:
            return
        try:
            temp_path = self._persist_path + ".tmp"
            with open(temp_path, "w", encoding="utf-8") as f:
                json.dump(self._jobs, f, indent=2)
            os.replace(temp_path, self._persist_path)
        except Exception:
            logger.exception("Failed to persist job storage to %s", self._persist_path)

    def _load_json(self) -> None:
        if not self._persist_path or not os.path.exists(self._persist_path):
            return
        try:
            with open(self._persist_path, "r", encoding="utf-8") as f:
                self._jobs = json.load(f)
            for j in self._jobs.values():
                if j.get("status") in ("pending", "uploading", "processing"):
                    j["status"] = "failed"
                    j["error_message"] = "Interrupted by server restart"
            self._persist_json()
        except Exception:
            logger.exception("Failed to load job storage from %s", self._persist_path)
            self._jobs = {}
