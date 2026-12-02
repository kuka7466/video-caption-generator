"""Tests for Flask API endpoints."""
import io
import os
from unittest.mock import patch


def test_health_endpoint(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.get_json()
    assert data["status"] == "ok"
    assert "version" in data
    assert "ffmpeg_available" in data


def test_process_no_file(client):
    response = client.post("/api/process", data={"captionStyle": "hormozi", "captionPosition": "10"})
    assert response.status_code == 400
    assert "error" in response.get_json()


def test_process_invalid_style(client):
    data = {"file": (io.BytesIO(b"fake video content"), "test.mp4"), "captionStyle": "nonexistent", "captionPosition": "10"}
    response = client.post("/api/process", data=data, content_type="multipart/form-data")
    assert response.status_code == 400


def test_process_invalid_position(client):
    data = {"file": (io.BytesIO(b"fake video content"), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "99"}
    response = client.post("/api/process", data=data, content_type="multipart/form-data")
    assert response.status_code == 400


def test_process_invalid_file_type(client):
    data = {"file": (io.BytesIO(b"not a video"), "test.txt"), "captionStyle": "hormozi", "captionPosition": "10"}
    response = client.post("/api/process", data=data, content_type="multipart/form-data")
    assert response.status_code == 400


def test_process_invalid_model_size(client):
    data = {
        "file": (io.BytesIO(b"\x00" * 100), "test.mp4"),
        "captionStyle": "hormozi",
        "captionPosition": "10",
        "modelSize": "malicious/hf-repo",
    }
    response = client.post("/api/process", data=data, content_type="multipart/form-data")
    assert response.status_code == 400


def test_process_invalid_hex_color(client):
    data = {
        "file": (io.BytesIO(b"\x00" * 100), "test.mp4"),
        "captionStyle": "hormozi",
        "captionPosition": "10",
        "highlightColor": "not-a-color",
    }
    response = client.post("/api/process", data=data, content_type="multipart/form-data")
    assert response.status_code == 400


def test_process_valid_request_and_non_ascii_filename(app, client):
    data = {"file": (io.BytesIO(b"\x00" * 100), "वीडियो.webm"), "captionStyle": "hormozi", "captionPosition": "10"}
    response = client.post("/api/process", data=data, content_type="multipart/form-data")
    assert response.status_code == 200
    result = response.get_json()
    job = app.config["STORAGE"].get_job(result["jobId"])
    assert job["original_filename"] == "video.webm"


def test_status_not_found(client):
    response = client.get("/api/status/nonexistent-id")
    assert response.status_code == 404


def test_status_after_submit(client):
    data = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "mrbeast", "captionPosition": "20"}
    submit_response = client.post("/api/process", data=data, content_type="multipart/form-data")
    job_id = submit_response.get_json()["jobId"]
    response = client.get(f"/api/status/{job_id}")
    assert response.status_code == 200
    status_data = response.get_json()
    assert status_data["jobId"] == job_id
    assert status_data["status"] in ("pending", "processing")


def test_delete_job(client):
    data = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    submit_response = client.post("/api/process", data=data, content_type="multipart/form-data")
    job_id = submit_response.get_json()["jobId"]
    response = client.delete(f"/api/jobs/{job_id}")
    assert response.status_code == 200
    assert response.get_json()["deleted"] is True
    response = client.get(f"/api/status/{job_id}")
    assert response.status_code == 404


def test_delete_nonexistent(client):
    response = client.delete("/api/jobs/nonexistent")
    assert response.status_code == 404


def test_download_not_found(client):
    response = client.get("/api/download/nonexistent")
    assert response.status_code == 404


def test_download_not_completed(client):
    data = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    submit_response = client.post("/api/process", data=data, content_type="multipart/form-data")
    job_id = submit_response.get_json()["jobId"]
    response = client.get(f"/api/download/{job_id}")
    assert response.status_code == 409


def test_download_completed_forces_mp4_extension(app, client):
    storage = app.config["STORAGE"]
    data_dir = app.config["DATA_DIR"]
    form = {"file": (io.BytesIO(b"\x00" * 100), "clip.webm"), "captionStyle": "hormozi", "captionPosition": "10"}
    submit_response = client.post("/api/process", data=form, content_type="multipart/form-data")
    job_id = submit_response.get_json()["jobId"]

    output_dir = os.path.join(data_dir, "output", job_id)
    os.makedirs(output_dir, exist_ok=True)
    output_file = os.path.join(output_dir, "captioned.mp4")
    with open(output_file, "wb") as f:
        f.write(b"\x00\x00\x00\x1cftypisom")

    storage.update_status(job_id, status="completed", progress=100, output_path=output_file)
    response = client.get(f"/api/download/{job_id}")
    assert response.status_code == 200
    assert "captioned_clip.mp4" in response.headers.get("Content-Disposition", "")


def test_concurrent_job_limit(app, client):
    app.config["MAX_CONCURRENT"] = 2
    for _ in range(2):
        form = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
        resp = client.post("/api/process", data=form, content_type="multipart/form-data")
        assert resp.status_code == 200
    form = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    response = client.post("/api/process", data=form, content_type="multipart/form-data")
    assert response.status_code == 429
    assert "concurrent" in response.get_json()["error"].lower()


def test_download_srt_and_ass_formats(app, client):
    storage = app.config["STORAGE"]
    data_dir = app.config["DATA_DIR"]
    form = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    submit_response = client.post("/api/process", data=form, content_type="multipart/form-data")
    job_id = submit_response.get_json()["jobId"]

    output_dir = os.path.join(data_dir, "output", job_id)
    os.makedirs(output_dir, exist_ok=True)
    with open(os.path.join(output_dir, "subtitles.srt"), "w", encoding="utf-8") as f:
        f.write("1\n00:00:00,000 --> 00:00:01,000\nHello\n")
    with open(os.path.join(output_dir, "subtitles.ass"), "w", encoding="utf-8") as f:
        f.write("[Script Info]\nTitle: Test\n")

    storage.update_status(job_id, status="completed", progress=100)

    srt_resp = client.get(f"/api/download/{job_id}?format=srt")
    assert srt_resp.status_code == 200
    assert b"Hello" in srt_resp.data

    ass_resp = client.get(f"/api/download/{job_id}?format=ass")
    assert ass_resp.status_code == 200
    assert b"Script Info" in ass_resp.data


def test_process_persists_outline_animation_and_aspect_ratio(app, client):
    data = {
        "file": (io.BytesIO(b"\x00" * 100), "test.mp4"),
        "captionStyle": "cyberpunk",
        "captionPosition": "15",
        "wordsPerSegment": "2",
        "maxLines": "1",
        "fontFamily": "Anton",
        "fontSizeScale": "1.25",
        "textTransform": "uppercase",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FF007F",
        "outlineEnabled": "true",
        "outlineColor": "#000000",
        "outlineSize": "5",
        "animationType": "stretch",
        "aspectRatio": "vertical",
    }
    response = client.post("/api/process", data=data, content_type="multipart/form-data")
    assert response.status_code == 200
    job_id = response.get_json()["jobId"]
    job = app.config["STORAGE"].get_job(job_id)
    assert job["outline_enabled"] is True
    assert job["outline_color"] == "#000000"
    assert job["outline_size"] == 5.0
    assert job["animation_type"] == "stretch"
    assert job["aspect_ratio"] == "vertical"


def test_cleanup_preserves_protected_uploads_and_removes_orphans(app, client):
    data_dir = app.config["DATA_DIR"]
    form = {"file": (io.BytesIO(b"\x00" * 100), "keep.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    resp = client.post("/api/process", data=form, content_type="multipart/form-data")
    job_id = resp.get_json()["jobId"]
    job = app.config["STORAGE"].get_job(job_id)

    orphan_upload = os.path.join(data_dir, "uploads", "orphan_file.mp4")
    with open(orphan_upload, "wb") as f:
        f.write(b"123456")

    cleanup_resp = client.post("/api/cleanup")
    assert cleanup_resp.status_code == 200
    assert not os.path.exists(orphan_upload)
    assert os.path.exists(job["video_path"])


def test_transcript_and_rerender_endpoints(app, client):
    storage = app.config["STORAGE"]
    form = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    resp = client.post("/api/process", data=form, content_type="multipart/form-data")
    job_id = resp.get_json()["jobId"]

    sample_transcript = {"language": "en", "segments": [{"start": 0.0, "end": 1.0, "text": "Hi", "words": []}]}
    storage.update_status(job_id, status="completed", transcript=sample_transcript)

    tr_resp = client.get(f"/api/transcript/{job_id}")
    assert tr_resp.status_code == 200
    tr_json = tr_resp.get_json()
    assert tr_json["transcript"]["segments"][0]["text"] == "Hi"
    assert "styleSettings" in tr_json

    with patch("app.rerender_caption_job", return_value=True) as mock_rerender:
        rr_resp = client.post(
            f"/api/rerender/{job_id}",
            json={
                "transcript": sample_transcript,
                "styleSettings": {
                    "captionStyle": "cyberpunk",
                    "backgroundMode": "pill",
                    "alignment": "left",
                    "exportQuality": "balanced",
                },
            },
        )
        assert rr_resp.status_code == 200
        mock_rerender.assert_called_once()
    updated_job = storage.get_job(job_id)
    assert updated_job["caption_style"] == "cyberpunk"
    assert updated_job["background_mode"] == "pill"
    assert updated_job["alignment"] == "left"
    assert updated_job["export_quality"] == "balanced"


def test_system_info_and_cancel_endpoint(client):
    sys_resp = client.get("/api/system")
    assert sys_resp.status_code == 200
    sys_data = sys_resp.get_json()
    assert "ffmpegAvailable" in sys_data
    assert "cachedModels" in sys_data

    form = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    resp = client.post("/api/process", data=form, content_type="multipart/form-data")
    job_id = resp.get_json()["jobId"]

    cancel_resp = client.post(f"/api/jobs/{job_id}/cancel")
    assert cancel_resp.status_code == 200
    assert cancel_resp.get_json()["cancelled"] is True
    status_resp = client.get(f"/api/status/{job_id}")
    assert status_resp.get_json()["status"] == "cancelled"


def test_download_vtt_and_txt_formats(app, client):
    storage = app.config["STORAGE"]
    data_dir = app.config["DATA_DIR"]
    form = {"file": (io.BytesIO(b"\x00" * 100), "test.mp4"), "captionStyle": "hormozi", "captionPosition": "10"}
    job_id = client.post("/api/process", data=form, content_type="multipart/form-data").get_json()["jobId"]

    output_dir = os.path.join(data_dir, "output", job_id)
    os.makedirs(output_dir, exist_ok=True)
    with open(os.path.join(output_dir, "subtitles.vtt"), "w", encoding="utf-8") as f:
        f.write("WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\nHELLO\n")
    with open(os.path.join(output_dir, "transcript.txt"), "w", encoding="utf-8") as f:
        f.write("Hello\n")

    storage.update_status(job_id, status="completed", progress=100)
    assert b"WEBVTT" in client.get(f"/api/download/{job_id}?format=vtt").data
    assert b"Hello" in client.get(f"/api/download/{job_id}?format=txt").data
