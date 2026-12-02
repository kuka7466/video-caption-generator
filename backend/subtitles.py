"""ASS, SRT, VTT, and TXT subtitle generation with creator styles and layout controls."""

import re
import pysubs2

from caption_styles import get_caption_style, get_output_format
from subtitle_utils import (
    escape_ass_text,
    get_subtitle_layout,
    is_latin_language,
    is_rtl_language,
    strip_emojis,
)

_EMPHASIS_TAG_COLORS: dict[str, str] = {
    "gold": "&H0000D7FF",   # #FFD700
    "cyan": "&H00FFFF00",   # #00FFFF
    "pink": "&H00B469FF",   # #FF69B4
    "green": "&H0088FF00",  # #00FF88
    "red": "&H004444FF",    # #FF4444
}
_EMPHASIS_TAG_RE = re.compile(r"^<(gold|cyan|pink|green|red)>(.*)</\1>$", re.IGNORECASE)
_ANY_EMPHASIS_RE = re.compile(r"</?(gold|cyan|pink|green|red)>", re.IGNORECASE)

_FILLER_WORDS = {"um", "umm", "uh", "uhh", "erm", "ah", "ahh", "hmm", "hmmm"}
_PROFANITY_WORDS = {
    "fuck", "fucking", "fucked", "fucker", "shit", "shitty", "bullshit",
    "bitch", "bitches", "asshole", "bastard", "damn", "cunt", "dick",
}


def filter_transcript_words(
    transcript: dict,
    *,
    remove_fillers: bool = False,
    censor_profanity: bool = False,
) -> dict:
    """Optionally strip filler words and mask profanity in a transcript dict."""
    if not remove_fillers and not censor_profanity:
        return transcript

    new_segments = []
    for seg in transcript.get("segments", []):
        kept_words = []
        for w in seg.get("words", []):
            raw = str(w.get("word", ""))
            plain, _ = _strip_emphasis_tag(raw)
            norm = re.sub(r"[^a-zA-Z]", "", plain).lower()

            if remove_fillers and norm in _FILLER_WORDS:
                continue

            word_out = raw
            if censor_profanity and norm in _PROFANITY_WORDS and len(norm) >= 3:
                masked = norm[0] + ("*" * (len(norm) - 1))
                word_out = re.sub(re.escape(norm), masked, raw, flags=re.IGNORECASE)

            kept_words.append({**w, "word": word_out})

        seg_text = " ".join(w["word"].strip() for w in kept_words if w["word"].strip())
        new_segments.append({**seg, "text": seg_text, "words": kept_words})

    return {**transcript, "segments": new_segments}


def _strip_emphasis_tag(raw_word: str) -> tuple[str, str | None]:
    """Extract (plain_word, ass_color_or_None) from an optional <tag>word</tag> token."""
    cleaned = raw_word.strip()
    match = _EMPHASIS_TAG_RE.match(cleaned)
    if match:
        tag_name = match.group(1).lower()
        inner = _ANY_EMPHASIS_RE.sub("", match.group(2)).strip()
        return inner, _EMPHASIS_TAG_COLORS.get(tag_name)
    return _ANY_EMPHASIS_RE.sub("", cleaned).strip(), None


def _apply_text_transform(text: str, transform: str) -> str:
    """Apply text casing transformation."""
    if not transform or transform == "uppercase":
        return text.upper()
    if transform == "titlecase":
        return text.title()
    if transform == "lowercase":
        return text.lower()
    return text


def _parse_ass_or_hex_color(col: str | None, fallback_ass: str, alpha_override: int | None = None) -> pysubs2.Color:
    """Parse hex (#RRGGBB) or ASS (&HAABBGGRR) color string into pysubs2.Color."""
    if col:
        try:
            col_s = col.strip()
            if col_s.startswith("#"):
                hex_part = col_s.lstrip("#")
                if len(hex_part) == 6:
                    r = int(hex_part[0:2], 16)
                    g = int(hex_part[2:4], 16)
                    b = int(hex_part[4:6], 16)
                    a = alpha_override if alpha_override is not None else 0
                    return pysubs2.Color(r, g, b, max(0, min(255, a)))
            if col_s.startswith("&H"):
                color_hex = col_s.replace("&H", "").replace("&", "").zfill(8)
                alpha = alpha_override if alpha_override is not None else int(color_hex[0:2], 16)
                blue = int(color_hex[2:4], 16)
                green = int(color_hex[4:6], 16)
                red = int(color_hex[6:8], 16)
                return pysubs2.Color(red, green, blue, max(0, min(255, alpha)))
        except Exception:
            pass

    color_hex = fallback_ass.replace("&H", "").replace("&", "").zfill(8)
    alpha = alpha_override if alpha_override is not None else int(color_hex[0:2], 16)
    return pysubs2.Color(
        int(color_hex[6:8], 16),
        int(color_hex[4:6], 16),
        int(color_hex[2:4], 16),
        max(0, min(255, alpha)),
    )


def _color_to_ass(col: str | None, fallback_ass: str) -> str:
    """Convert hex or ASS color to normalized ASS &HAABBGGRR string."""
    c = _parse_ass_or_hex_color(col, fallback_ass)
    return f"&H{c.a:02X}{c.b:02X}{c.g:02X}{c.r:02X}"


def _compute_layout_metrics(
    video_width: int | None,
    video_height: int | None,
    language: str,
    font_size_scale: float,
) -> tuple[int, int, float, int]:
    """Return (play_res_x, play_res_y, dimension_scale, max_chars_per_line)."""
    if video_width and video_height:
        play_res_x = video_width
        play_res_y = video_height
        is_landscape = video_width > video_height
        is_square = abs(video_width - video_height) < 50

        if is_landscape:
            dimension_scale = max(video_height / 1080, 0.45)
            base_chars_per_line = 36
        elif is_square:
            dimension_scale = max(video_height / 1080, 0.40)
            base_chars_per_line = 24
        else:
            dimension_scale = max(video_height / 1920, 0.35)
            base_chars_per_line = 18
    else:
        format_config = get_output_format("vertical")
        play_res_x = format_config.width
        play_res_y = format_config.height
        dimension_scale = 1.0
        base_chars_per_line = 18

    if not is_latin_language(language):
        base_chars_per_line = int(base_chars_per_line * 0.65)

    safe_font_scale = max(0.75, min(2.0, float(font_size_scale)))
    max_chars_per_line = max(6, int(base_chars_per_line / safe_font_scale))
    return play_res_x, play_res_y, dimension_scale, max_chars_per_line


def _group_transcript_words(
    transcript: dict,
    clip_start: float,
    clip_end: float,
    max_chars_per_line: int,
    words_per_segment: int | None,
    max_lines: int,
) -> list[tuple[float, float, list[tuple[str, float, float, int, str | None]]]]:
    """Group transcript words into display blocks."""
    clip_words: list[dict] = []
    for segment in transcript.get("segments", []):
        for word_info in segment.get("words", []):
            w_start = word_info.get("start")
            w_end = word_info.get("end")
            if w_end is None or w_start is None:
                continue
            if w_end <= clip_start or w_start >= clip_end:
                continue
            raw_word = str(word_info.get("word", ""))
            plain_word, tag_color = _strip_emphasis_tag(raw_word)
            clean_word = strip_emojis(plain_word)
            if not clean_word:
                continue
            clip_words.append({
                "word": clean_word,
                "start": float(w_start),
                "end": float(w_end),
                "tag_color": tag_color,
            })

    if not clip_words:
        return []

    effective_max_lines = max(1, min(2, int(max_lines)))
    target_words = int(words_per_segment) if words_per_segment and int(words_per_segment) > 0 else None

    subtitles: list[tuple[float, float, list[tuple[str, float, float, int, str | None]]]] = []
    current_lines: list[list[tuple[str, float, float, str | None]]] = [[]]
    current_line_chars: list[int] = [0]
    current_word_count = 0
    current_start: float | None = None
    current_end: float | None = None

    def _flush() -> None:
        if current_start is None or current_end is None or not any(current_lines):
            return
        flattened: list[tuple[str, float, float, int, str | None]] = []
        for l_idx, line in enumerate(current_lines):
            for w_text, ws, we, t_col in line:
                flattened.append((w_text, ws, we, l_idx, t_col))
        subtitles.append((current_start, max(current_start + 0.05, current_end), flattened))

    for seg in clip_words:
        word = seg["word"]
        start_rel = max(0.0, seg["start"] - clip_start)
        end_rel = max(start_rel + 0.04, seg["end"] - clip_start)
        tag_color = seg["tag_color"]
        word_length = len(word)

        if not any(current_lines):
            current_start = start_rel
            current_end = end_rel
            current_lines = [[(word, start_rel, end_rel, tag_color)]]
            current_line_chars = [word_length]
            current_word_count = 1
            continue

        line_idx = len(current_lines) - 1
        line = current_lines[line_idx]
        chars_with_word = current_line_chars[line_idx] + (1 if line else 0) + word_length
        word_limit_reached = target_words is not None and current_word_count >= target_words

        if not word_limit_reached and chars_with_word <= max_chars_per_line:
            line.append((word, start_rel, end_rel, tag_color))
            current_line_chars[line_idx] = chars_with_word
            current_end = max(current_end or end_rel, end_rel)
            current_word_count += 1
        elif not word_limit_reached and line_idx + 1 < effective_max_lines:
            current_lines.append([(word, start_rel, end_rel, tag_color)])
            current_line_chars.append(word_length)
            current_end = max(current_end or end_rel, end_rel)
            current_word_count += 1
        else:
            _flush()
            current_start = start_rel
            current_end = end_rel
            current_lines = [[(word, start_rel, end_rel, tag_color)]]
            current_line_chars = [word_length]
            current_word_count = 1

    _flush()
    return subtitles


def generate_srt(
    transcript: dict,
    clip_start: float,
    clip_end: float,
    output_path: str,
    *,
    language: str = "en",
    video_width: int | None = None,
    video_height: int | None = None,
    words_per_segment: int | None = 2,
    max_lines: int = 2,
    font_size_scale: float = 1.0,
    text_transform: str = "uppercase",
) -> bool:
    """Generate a clean, deduplicated SRT file from grouped transcript blocks."""
    language = transcript.get("language", language) or "en"
    _, _, _, max_chars_per_line = _compute_layout_metrics(
        video_width, video_height, language, font_size_scale
    )
    groups = _group_transcript_words(
        transcript, clip_start, clip_end, max_chars_per_line, words_per_segment, max_lines
    )
    if not groups:
        return False

    subs = pysubs2.SSAFile()
    for block_start, block_end, word_list in groups:
        lines_map: dict[int, list[str]] = {}
        for word, _ws, _we, line_idx, _tag_color in word_list:
            lines_map.setdefault(line_idx, []).append(_apply_text_transform(word, text_transform))
        text = "\n".join(" ".join(lines_map[k]) for k in sorted(lines_map.keys()))
        subs.events.append(
            pysubs2.SSAEvent(
                start=pysubs2.make_time(s=block_start),
                end=pysubs2.make_time(s=max(block_start + 0.05, block_end)),
                text=text,
            )
        )
    subs.save(output_path)
    return True


def _format_vtt_time(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    hours = ms_total // 3600000
    minutes = (ms_total % 3600000) // 60000
    secs = (ms_total % 60000) // 1000
    ms = ms_total % 1000
    return f"{hours:02d}:{minutes:02d}:{secs:02d}.{ms:03d}"


def generate_vtt(
    transcript: dict,
    clip_start: float,
    clip_end: float,
    output_path: str,
    *,
    language: str = "en",
    video_width: int | None = None,
    video_height: int | None = None,
    words_per_segment: int | None = 2,
    max_lines: int = 2,
    font_size_scale: float = 1.0,
    text_transform: str = "uppercase",
) -> bool:
    """Generate a clean WebVTT (.vtt) subtitle file from grouped blocks."""
    language = transcript.get("language", language) or "en"
    _, _, _, max_chars_per_line = _compute_layout_metrics(
        video_width, video_height, language, font_size_scale
    )
    groups = _group_transcript_words(
        transcript, clip_start, clip_end, max_chars_per_line, words_per_segment, max_lines
    )
    if not groups:
        return False

    cues = ["WEBVTT", ""]
    for idx, (block_start, block_end, word_list) in enumerate(groups, start=1):
        lines_map: dict[int, list[str]] = {}
        for word, _ws, _we, line_idx, _tag_color in word_list:
            lines_map.setdefault(line_idx, []).append(_apply_text_transform(word, text_transform))
        text = "\n".join(" ".join(lines_map[k]) for k in sorted(lines_map.keys()))
        cues.append(f"{idx}")
        cues.append(f"{_format_vtt_time(block_start)} --> {_format_vtt_time(max(block_start + 0.05, block_end))}")
        cues.append(text)
        cues.append("")

    with open(output_path, "w", encoding="utf-8") as f:
        f.write("\n".join(cues))
    return True


def generate_txt(transcript: dict, output_path: str) -> bool:
    """Generate a clean plain-text transcript file."""
    lines = []
    for seg in transcript.get("segments", []):
        raw_text = str(seg.get("text", "")).strip()
        clean = _ANY_EMPHASIS_RE.sub("", raw_text).strip()
        if clean:
            lines.append(clean)
    with open(output_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + ("\n" if lines else ""))
    return bool(lines)


def generate_ass(
    transcript: dict,
    clip_start: float,
    clip_end: float,
    output_path: str,
    *,
    caption_style: str = "hormozi",
    caption_position: int = 10,
    language: str = "en",
    video_width: int | None = None,
    video_height: int | None = None,
    words_per_segment: int | None = 2,
    max_lines: int = 1,
    font_family: str | None = None,
    font_size_scale: float = 1.0,
    text_transform: str = "uppercase",
    primary_color_override: str | None = None,
    highlight_color_override: str | None = None,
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
    """Generate an ASS subtitle file with styled word-by-word animations, pills/boxes, and hooks."""
    style_config = get_caption_style(caption_style)
    language = transcript.get("language", language) or "en"

    play_res_x, play_res_y, dimension_scale, max_chars_per_line = _compute_layout_metrics(
        video_width, video_height, language, font_size_scale
    )

    subtitles = _group_transcript_words(
        transcript, clip_start, clip_end, max_chars_per_line, words_per_segment, max_lines
    )
    has_hook = bool(hook_text and hook_text.strip())
    if not subtitles and not has_hook:
        return False

    _, font_scale = get_subtitle_layout(language, style_config.font_size)

    subs = pysubs2.SSAFile()
    subs.info["WrapStyle"] = 3
    subs.info["ScaledBorderAndShadow"] = "yes"
    subs.info["PlayResX"] = play_res_x
    subs.info["PlayResY"] = play_res_y
    subs.info["ScriptType"] = "v4.00+"

    style_name = "Default"
    new_style = pysubs2.SSAStyle()

    if font_family and font_family.strip():
        clean_font = re.sub(r"[,{}\r\n]", "", font_family.strip())[:64]
        new_style.fontname = clean_font or style_config.font_name
    elif is_latin_language(language):
        new_style.fontname = style_config.font_name
    else:
        new_style.fontname = style_config.font_name_fallback

    clamped_scale = max(0.5, min(2.0, float(font_size_scale)))
    effective_scale = font_scale * dimension_scale * clamped_scale
    new_style.fontsize = max(14, int(style_config.font_size * effective_scale))

    new_style.primarycolor = _parse_ass_or_hex_color(
        primary_color_override or style_config.primary_color, style_config.primary_color
    )
    new_style.bold = style_config.bold
    new_style.italic = style_config.italic

    bg_mode = (background_mode or "none").lower()
    ass_alpha = round((100 - max(0, min(100, int(background_opacity)))) * 255 / 100)
    bg_color_obj = _parse_ass_or_hex_color(background_color or "#000000", "&H00000000", alpha_override=ass_alpha)
    bg_color_ass = f"&H{bg_color_obj.a:02X}{bg_color_obj.b:02X}{bg_color_obj.g:02X}{bg_color_obj.r:02X}"

    if bg_mode in ("box", "pill"):
        new_style.borderstyle = 3
        new_style.outline = max(4.0, round(8.0 * effective_scale, 1))
        new_style.outlinecolor = bg_color_obj
        new_style.shadow = 0.0
    else:
        new_style.borderstyle = 1
        if outline_enabled is False or (outline_size is not None and float(outline_size) <= 0):
            new_style.outline = 0.0
        else:
            base_outline = max(0.0, min(20.0, float(outline_size))) if outline_size is not None else style_config.outline_size
            new_style.outline = round(base_outline * effective_scale, 1)
            new_style.outlinecolor = _parse_ass_or_hex_color(
                outline_color or style_config.outline_color, style_config.outline_color
            )
        new_style.shadow = round(style_config.shadow_depth * effective_scale, 1)
        new_style.shadowcolor = _parse_ass_or_hex_color(style_config.shadow_color, style_config.shadow_color)

    align_map = {
        "left": pysubs2.Alignment.BOTTOM_LEFT,
        "center": pysubs2.Alignment.BOTTOM_CENTER,
        "right": pysubs2.Alignment.BOTTOM_RIGHT,
    }
    new_style.alignment = align_map.get((alignment or "center").lower(), pysubs2.Alignment.BOTTOM_CENTER)
    side_margin = 60 if alignment in ("left", "right") else 40
    new_style.marginl = int(side_margin * dimension_scale)
    new_style.marginr = int(side_margin * dimension_scale)
    clamped_pos = max(5, min(90, int(caption_position)))
    new_style.marginv = int(play_res_y * clamped_pos / 100)
    new_style.spacing = style_config.letter_spacing

    subs.styles[style_name] = new_style

    # Optional Opening Hook Banner at top-center
    if has_hook and hook_text:
        hook_style = pysubs2.SSAStyle()
        hook_style.fontname = new_style.fontname
        hook_style.fontsize = max(22, int(play_res_y * 0.036))
        hook_style.bold = True
        hook_style.primarycolor = pysubs2.Color(255, 255, 255, 0)
        hook_style.borderstyle = 3
        hook_style.outline = max(6.0, round(10.0 * dimension_scale, 1))
        hook_style.outlinecolor = pysubs2.Color(17, 24, 39, 40)
        hook_style.shadow = 0.0
        hook_style.alignment = pysubs2.Alignment.TOP_CENTER
        hook_style.marginl = int(48 * dimension_scale)
        hook_style.marginr = int(48 * dimension_scale)
        hook_style.marginv = int(play_res_y * 0.07)
        subs.styles["HookBanner"] = hook_style

        hook_end_sec = min(max(0.5, float(clip_end or hook_duration)), max(0.5, float(hook_duration)))
        subs.events.append(
            pysubs2.SSAEvent(
                start=pysubs2.make_time(s=0),
                end=pysubs2.make_time(s=hook_end_sec),
                text=escape_ass_text(hook_text.strip()),
                style="HookBanner",
                layer=1,
            )
        )

    highlight_color = _color_to_ass(highlight_color_override, style_config.highlight_color)
    effective_anim = animation_type if animation_type and animation_type != "default" else style_config.animation_type
    reset_tag = f"{{\\r\\fsp{style_config.letter_spacing}}}" if style_config.letter_spacing != 0 else "{\\r}"
    pill_hide_tag = "\\3a&HFF&\\4a&HFF&" if bg_mode == "pill" else ""
    pill_rgb_ass = f"&H{bg_color_obj.b:02X}{bg_color_obj.g:02X}{bg_color_obj.r:02X}&"
    pill_show_tag = f"\\3c{pill_rgb_ass}\\3a&H{bg_color_obj.a:02X}&" if bg_mode == "pill" else ""

    for _, line_end, word_list in subtitles:
        for idx, (_word, word_start, _word_end_time, _line_idx, _tag_col) in enumerate(word_list):
            if idx < len(word_list) - 1:
                next_start = word_list[idx + 1][1]
                event_end = max(word_start + 0.04, next_start)
            else:
                event_end = max(word_start + 0.04, line_end)

            w_duration_ms = max(120, int((event_end - word_start) * 1000))
            lines_tokens: dict[int, list[str]] = {}

            for i, (w, w_start, w_end, line_idx, tag_color) in enumerate(word_list):
                w_display = _apply_text_transform(w, text_transform)
                w_escaped = escape_ass_text(w_display)
                token_list = lines_tokens.setdefault(line_idx, [])

                if i == idx:
                    word_color = tag_color or highlight_color
                    active_prefix = f"{pill_show_tag}\\c{word_color}" if bg_mode == "pill" else f"\\c{word_color}"

                    if effective_anim == "karaoke":
                        if is_rtl_language(language):
                            token_list.append(f"{{{active_prefix}}}{w_escaped}{reset_tag}")
                        else:
                            duration_cs = max(10, int((w_end - w_start) * 100)) if w_end > w_start else 30
                            token_list.append(f"{{{pill_show_tag}\\kf{duration_cs}\\c{word_color}}}{w_escaped}{reset_tag}")
                    elif effective_anim == "stretch":
                        t1 = int(w_duration_ms * 0.35)
                        t2 = int(w_duration_ms * 0.70)
                        token_list.append(
                            f"{{{pill_show_tag}\\t(0,{t1},\\fscx135\\fscy78)"
                            f"\\t({t1},{t2},\\fscx95\\fscy106)"
                            f"\\t({t2},{w_duration_ms},\\fscx100\\fscy100)"
                            f"\\c{word_color}}}{w_escaped}{reset_tag}"
                        )
                    elif effective_anim == "glitch":
                        t1 = int(w_duration_ms * 0.20)
                        t2 = int(w_duration_ms * 0.45)
                        token_list.append(
                            f"{{{pill_show_tag}\\c&H00F0FF&\\3c&HFF007F&"
                            f"\\t(0,{t1},\\c&HFF007F&\\3c&H00F0FF&)"
                            f"\\t({t1},{t2},\\c&H00F0FF&\\3c&H000000&)"
                            f"\\t({t2},{w_duration_ms},\\c{word_color})}}{w_escaped}{reset_tag}"
                        )
                    elif effective_anim == "slide":
                        t1 = int(w_duration_ms * 0.40)
                        t2 = int(w_duration_ms * 0.80)
                        token_list.append(
                            f"{{{pill_show_tag}\\t(0,{t1},\\frz-4\\fscy116)"
                            f"\\t({t1},{t2},\\frz0\\fscy100)"
                            f"\\c{word_color}}}{w_escaped}{reset_tag}"
                        )
                    elif effective_anim == "blur":
                        t1 = int(w_duration_ms * 0.50)
                        token_list.append(
                            f"{{{pill_show_tag}\\blur7\\t(0,{t1},\\blur0)"
                            f"\\c{word_color}}}{w_escaped}{reset_tag}"
                        )
                    elif effective_anim == "scale":
                        t1 = int(w_duration_ms * 0.40)
                        token_list.append(
                            f"{{{pill_show_tag}\\t(0,{t1},\\fscx122\\fscy122)"
                            f"\\t({t1},{w_duration_ms},\\fscx100\\fscy100)"
                            f"\\c{word_color}}}{w_escaped}{reset_tag}"
                        )
                    elif effective_anim == "bounce":
                        t1 = int(w_duration_ms * 0.35)
                        t2 = int(w_duration_ms * 0.70)
                        bounce_pct = 126 if font_scale >= 1.0 else 118
                        token_list.append(
                            f"{{{pill_show_tag}\\t(0,{t1},\\fscx{bounce_pct}\\fscy{bounce_pct})"
                            f"\\t({t1},{t2},\\fscx95\\fscy95)"
                            f"\\t({t2},{w_duration_ms},\\fscx100\\fscy100)"
                            f"\\c{word_color}}}{w_escaped}{reset_tag}"
                        )
                    else:
                        token_list.append(f"{{{active_prefix}}}{w_escaped}{reset_tag}")
                elif tag_color:
                    if bg_mode == "pill":
                        token_list.append(f"{{{pill_hide_tag}\\c{tag_color}}}{w_escaped}{reset_tag}")
                    else:
                        token_list.append(f"{{\\c{tag_color}}}{w_escaped}{reset_tag}")
                else:
                    if bg_mode == "pill":
                        token_list.append(f"{{{pill_hide_tag}}}{w_escaped}{reset_tag}")
                    else:
                        token_list.append(w_escaped)

            if style_config.word_spacing != 100:
                space = f"{{\\fscx{style_config.word_spacing}}} {{\\fscx100}}"
            else:
                space = " "

            rendered_lines = [space.join(lines_tokens[k]) for k in sorted(lines_tokens.keys())]
            text = "\\N".join(rendered_lines)

            if style_config.letter_spacing != 0:
                text = f"{{\\fsp{style_config.letter_spacing}}}{text}"

            subs.events.append(
                pysubs2.SSAEvent(
                    start=pysubs2.make_time(s=word_start),
                    end=pysubs2.make_time(s=event_end),
                    text=text,
                    style=style_name,
                )
            )

    subs.save(output_path)
    return True
