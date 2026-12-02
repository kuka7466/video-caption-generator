"""Tests for caption job processing pipeline (with mocked heavy dependencies)."""
import os
import tempfile
from unittest.mock import patch
import pytest
from job_storage import JobStorage


@pytest.fixture
def storage():
    return JobStorage(persist_path=None)


@pytest.fixture
def temp_dir():
    d = tempfile.mkdtemp()
    yield d
    import shutil
    shutil.rmtree(d, ignore_errors=True)


def _create_fake_video(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"\x00" * 1000)


def test_process_updates_status_to_completed(storage, temp_dir):
    from caption_job import process_caption_job
    video_path = os.path.join(temp_dir, "uploads", "original.mp4")
    _create_fake_video(video_path)
    job_id = storage.create_job(video_path, "hormozi", 10, "test.mp4", 1000)
    fake_transcript = {
        "language": "en",
        "segments": [{"start": 0.0, "end": 2.0, "text": "Hello world",
            "words": [{"word": "Hello", "start": 0.0, "end": 0.5}, {"word": "world", "start": 0.6, "end": 1.0}]}]
    }
    with patch("caption_job._probe_media") as mock_probe, \
         patch("caption_job.transcribe_audio") as mock_transcribe, \
         patch("caption_job.generate_ass_from_transcript") as mock_ass, \
         patch("caption_job.burn_subtitles") as mock_burn:
        mock_probe.return_value = (1920, 1080, 5.0, "aac")
        mock_transcribe.return_value = fake_transcript
        mock_ass.return_value = True
        mock_burn.return_value = True
        output_dir = os.path.join(temp_dir, "output", job_id)
        os.makedirs(output_dir, exist_ok=True)
        with open(os.path.join(output_dir, "captioned.mp4"), "wb") as f:
            f.write(b"\x00" * 500)
        process_caption_job(storage, job_id, video_path, "hormozi", 10, temp_dir)
    job = storage.get_job(job_id)
    assert job["status"] == "completed"
    assert job["progress"] == 100
    assert job["language"] == "en"
    assert job["duration_seconds"] == 5.0
    assert job["output_path"] is not None
    assert job["output_path"].endswith("captioned.mp4")


def test_process_enforces_max_duration(storage, temp_dir):
    from caption_job import process_caption_job
    video_path = os.path.join(temp_dir, "uploads", "long.mp4")
    _create_fake_video(video_path)
    job_id = storage.create_job(video_path, "hormozi", 10, "long.mp4", 1000)
    with patch("caption_job._probe_media") as mock_probe:
        mock_probe.return_value = (1920, 1080, 3600.0, "aac")
        process_caption_job(storage, job_id, video_path, "hormozi", 10, temp_dir, max_duration_minutes=30)
    job = storage.get_job(job_id)
    assert job["status"] == "failed"
    assert "exceeds maximum allowed" in job["error_message"]


def test_process_handles_error(storage, temp_dir):
    from caption_job import process_caption_job
    video_path = os.path.join(temp_dir, "uploads", "original.mp4")
    _create_fake_video(video_path)
    job_id = storage.create_job(video_path, "hormozi", 10, "test.mp4", 1000)
    with patch("caption_job._probe_media") as mock_probe:
        mock_probe.side_effect = Exception("ffprobe failed")
        process_caption_job(storage, job_id, video_path, "hormozi", 10, temp_dir)
    job = storage.get_job(job_id)
    assert job["status"] == "failed"
    assert "ffprobe failed" in job["error_message"]


def test_rerender_requires_source_video(storage, temp_dir):
    from caption_job import rerender_caption_job
    missing_path = os.path.join(temp_dir, "uploads", "missing.mp4")
    job_id = storage.create_job(missing_path, "hormozi", 10, "missing.mp4", 1000)
    with pytest.raises(FileNotFoundError):
        rerender_caption_job(storage, job_id, {"language": "en", "segments": []}, temp_dir)


def test_rerender_preserves_saved_outline_and_animation(storage, temp_dir):
    from caption_job import rerender_caption_job
    video_path = os.path.join(temp_dir, "uploads", "source.mp4")
    _create_fake_video(video_path)
    job_id = storage.create_job(
        video_path,
        "cyberpunk",
        20,
        "source.mp4",
        1000,
        outline_enabled=True,
        outline_color="#112233",
        outline_size=6.0,
        animation_type="glitch",
        aspect_ratio="vertical",
    )
    updated_transcript = {
        "language": "en",
        "segments": [{"start": 0.0, "end": 1.5, "text": "Edited", "words": [{"word": "Edited", "start": 0.0, "end": 1.2}]}],
    }

    with patch("caption_job._probe_media") as mock_probe, \
         patch("caption_job.burn_subtitles", return_value=True) as mock_burn:
        mock_probe.return_value = (1920, 1080, 5.0, "opus")
        ok = rerender_caption_job(storage, job_id, updated_transcript, temp_dir)

    assert ok is True
    mock_burn.assert_called_once()
    _, kwargs = mock_burn.call_args
    assert kwargs["reframe_dims"] == (1080, 1920)
    assert kwargs["audio_codec"] == "opus"
    ass_out = os.path.join(temp_dir, "output", job_id, "subtitles.ass")
    assert os.path.isfile(ass_out)
    with open(ass_out, "r", encoding="utf-8") as f:
        ass_text = f.read()
    assert r"\3c&HFF007F&" in ass_text  # glitch animation applied
