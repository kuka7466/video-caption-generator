"""Tests for ASS and SRT subtitle generation."""
import os
import tempfile
import pytest


@pytest.fixture
def sample_transcript():
    return {
        "language": "en",
        "segments": [{
            "start": 0.0,
            "end": 3.0,
            "text": "Hello world how are you",
            "words": [
                {"word": "Hello", "start": 0.0, "end": 0.5},
                {"word": "world", "start": 0.6, "end": 1.0},
                {"word": "how", "start": 1.1, "end": 1.4},
                {"word": "are", "start": 1.5, "end": 1.7},
                {"word": "you", "start": 1.8, "end": 2.0},
            ],
        }],
    }


@pytest.fixture
def output_path():
    fd, path = tempfile.mkstemp(suffix=".ass")
    os.close(fd)
    yield path
    if os.path.exists(path):
        os.unlink(path)


@pytest.fixture
def srt_output_path():
    fd, path = tempfile.mkstemp(suffix=".srt")
    os.close(fd)
    yield path
    if os.path.exists(path):
        os.unlink(path)


def test_generate_ass_creates_file(sample_transcript, output_path):
    from subtitles import generate_ass
    result = generate_ass(sample_transcript, 0, 3.0, output_path, caption_style="hormozi", caption_position=10, language="en", video_width=1080, video_height=1920)
    assert result is True
    assert os.path.exists(output_path)
    assert os.path.getsize(output_path) > 0


def test_generate_ass_contains_style_info(sample_transcript, output_path):
    from subtitles import generate_ass
    generate_ass(sample_transcript, 0, 3.0, output_path, caption_style="hormozi", language="en", video_width=1080, video_height=1920)
    with open(output_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert "[Script Info]" in content
    assert "[V4+ Styles]" in content
    assert "[Events]" in content
    assert "PlayResX: 1080" in content
    assert "PlayResY: 1920" in content
    assert "Dialogue:" in content


def test_generate_ass_all_eleven_styles_and_animations(sample_transcript, output_path):
    from subtitles import generate_ass
    styles = [
        "hormozi", "mrbeast", "karaoke", "minimal", "bounce", "classic",
        "cyberpunk", "aliabdaal", "cinematic", "spotlight", "retrowave",
    ]
    for style in styles:
        result = generate_ass(sample_transcript, 0, 3.0, output_path, caption_style=style, language="en", video_width=1080, video_height=1920)
        assert result is True, f"Style {style} failed"
        assert os.path.getsize(output_path) > 0

    for anim in ["stretch", "glitch", "slide", "blur", "bounce", "scale", "karaoke", "highlight"]:
        result = generate_ass(sample_transcript, 0, 3.0, output_path, caption_style="hormozi", animation_type=anim, language="en", video_width=1080, video_height=1920)
        assert result is True, f"Animation {anim} failed"


def test_generate_ass_parses_emphasis_tags_and_preserves_fsp(output_path):
    from subtitles import generate_ass
    transcript = {
        "language": "en",
        "segments": [{
            "start": 0.0,
            "end": 2.0,
            "text": "<gold>Viral</gold> captions",
            "words": [
                {"word": "<gold>Viral</gold>", "start": 0.0, "end": 0.8},
                {"word": "captions", "start": 0.9, "end": 1.8},
            ],
        }],
    }
    # minimal style has letter_spacing=3.0
    result = generate_ass(transcript, 0, 2.0, output_path, caption_style="minimal", language="en", video_width=1080, video_height=1920)
    assert result is True
    with open(output_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert "<GOLD>" not in content
    assert "&H0000D7FF" in content
    assert r"\fsp3.0" in content


def test_generate_srt_deduplicated_blocks(sample_transcript, srt_output_path):
    from subtitles import generate_srt
    result = generate_srt(sample_transcript, 0, 3.0, srt_output_path, language="en", video_width=1080, video_height=1920, words_per_segment=3, max_lines=1)
    assert result is True
    with open(srt_output_path, "r", encoding="utf-8") as f:
        content = f.read()
    # 5 words with words_per_segment=3 -> exactly 2 SRT blocks (not 5 duplicated blocks)
    assert "HELLO WORLD HOW" in content
    assert "ARE YOU" in content
    assert content.count("-->") == 2


def test_generate_ass_empty_transcript(output_path):
    from subtitles import generate_ass
    empty = {"language": "en", "segments": []}
    result = generate_ass(empty, 0, 3.0, output_path, caption_style="hormozi", language="en", video_width=1080, video_height=1920)
    assert result is False


def test_generate_ass_non_latin(output_path):
    from subtitles import generate_ass
    transcript = {"language": "ja", "segments": [{"start": 0.0, "end": 2.0, "text": "Hello", "words": [{"word": "Hello", "start": 0.0, "end": 1.0}]}]}
    result = generate_ass(transcript, 0, 2.0, output_path, caption_style="hormozi", language="ja", video_width=1080, video_height=1920)
    assert result is True
    with open(output_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert "IBM Plex Sans" in content


def test_generate_ass_landscape_dimensions(sample_transcript, output_path):
    from subtitles import generate_ass
    result = generate_ass(sample_transcript, 0, 3.0, output_path, caption_style="hormozi", language="en", video_width=1920, video_height=1080)
    assert result is True
    with open(output_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert "PlayResX: 1920" in content
    assert "PlayResY: 1080" in content


def test_generate_ass_box_pill_alignment_and_hook(sample_transcript, output_path):
    from subtitles import generate_ass
    result = generate_ass(
        sample_transcript,
        0,
        3.0,
        output_path,
        caption_style="hormozi",
        language="en",
        video_width=1080,
        video_height=1920,
        alignment="left",
        background_mode="pill",
        background_color="#112233",
        background_opacity=80,
        hook_text="Watch this tip",
        hook_duration=2.5,
    )
    assert result is True
    with open(output_path, "r", encoding="utf-8") as f:
        content = f.read()
    assert "Style: HookBanner" in content
    assert "Watch this tip" in content
    assert r"\3a&HFF&" in content


def test_generate_vtt_and_txt_and_filter_words(sample_transcript):
    from subtitles import filter_transcript_words, generate_txt, generate_vtt
    dirty = {
        "language": "en",
        "segments": [{
            "start": 0.0,
            "end": 2.0,
            "text": "um fuck this great app",
            "words": [
                {"word": "um", "start": 0.0, "end": 0.3},
                {"word": "fuck", "start": 0.3, "end": 0.6},
                {"word": "this", "start": 0.6, "end": 0.9},
                {"word": "great", "start": 0.9, "end": 1.3},
                {"word": "app", "start": 1.3, "end": 1.8},
            ],
        }],
    }
    cleaned = filter_transcript_words(dirty, remove_fillers=True, censor_profanity=True)
    words = [w["word"] for w in cleaned["segments"][0]["words"]]
    assert "um" not in words
    assert "f***" in words

    fd_vtt, vtt_path = tempfile.mkstemp(suffix=".vtt")
    os.close(fd_vtt)
    fd_txt, txt_path = tempfile.mkstemp(suffix=".txt")
    os.close(fd_txt)
    try:
        assert generate_vtt(cleaned, 0, 2.0, vtt_path, language="en")
        assert generate_txt(cleaned, txt_path)
        with open(vtt_path, "r", encoding="utf-8") as f:
            vtt_content = f.read()
        with open(txt_path, "r", encoding="utf-8") as f:
            txt_content = f.read()
        assert vtt_content.startswith("WEBVTT")
        assert "F***" in vtt_content
        assert "f*** this great app" in txt_content
    finally:
        if os.path.exists(vtt_path):
            os.unlink(vtt_path)
        if os.path.exists(txt_path):
            os.unlink(txt_path)
