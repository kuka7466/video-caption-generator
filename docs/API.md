# API Documentation

Base URL: `http://localhost:5000`

## Endpoints

### Health & System Capabilities

```
GET /api/health
GET /api/system
```

`/api/system` returns hardware acceleration (`cudaAvailable`, `activeDevice`), `ffmpegAvailable`, and locally `cachedModels`.

### Process Video

```
POST /api/process
Content-Type: multipart/form-data
```

Core & styling fields:
- `file` — Video file (`mp4`, `mov`, or `webm`)
- `captionStyle` — `hormozi`, `mrbeast`, `karaoke`, `minimal`, `bounce`, `classic`, `cyberpunk`, `aliabdaal`, `cinematic`, `spotlight`, `retrowave`
- `captionPosition` — Integer `5`–`90` (percentage from bottom)
- `alignment` *(optional)* — `left`, `center`, `right`
- `aspectRatio` *(optional)* — `auto`, `landscape`, `vertical`, `square`, `portrait`
- `language` *(optional)* — Language code (`auto`, `hinglish`, `en`, `hi`, `es`, etc.)
- `modelSize` *(optional)* — `tiny`, `tiny.en`, `base`, `base.en`, `small`, `small.en`, `medium`, `medium.en`, `large-v2`, `large-v3`, `large-v3-turbo`
- `wordsPerSegment`, `maxLines`, `fontFamily`, `fontSizeScale`, `textTransform`
- `primaryColor`, `highlightColor`, `outlineEnabled`, `outlineColor`, `outlineSize`, `animationType`
- `backgroundMode` *(optional)* — `none`, `box`, `pill`
- `backgroundColor` *(optional)* — Hex `#RRGGBB`
- `backgroundOpacity` *(optional)* — Integer `0`–`100`
- `hookText` *(optional)* — Opening top banner text
- `hookDuration` *(optional)* — Float `0.5`–`15.0` seconds
- `translateToEnglish` *(optional)* — `true`/`false`
- `removeFillers` *(optional)* — `true`/`false`
- `censorProfanity` *(optional)* — `true`/`false`
- `customPrompt` *(optional)* — Custom vocabulary / speaker names prompt
- `trimStart`, `trimEnd` *(optional)* — Clip trim timestamps in seconds
- `loudnorm` *(optional)* — Normalize audio to `-14 LUFS`
- `removeSilence` *(optional)* — A/V-synced jump-cut silence removal
- `exportQuality` *(optional)* — `studio` (CRF 18), `balanced` (CRF 23), `compact` (720p CRF 26)

### Job Status & Cancellation

```
GET /api/status/{jobId}
POST /api/jobs/{jobId}/cancel
```

Status values: `pending`, `uploading`, `processing`, `completed`, `failed`, `cancelled`

### Download Result

```
GET /api/download/{jobId}?format=mp4|srt|vtt|ass|txt|greenscreen|webm_alpha
```

- `mp4` (default): Burned captioned MP4 (`Range` supported)
- `srt` / `vtt` / `ass` / `txt`: Subtitle & plain-text exports
- `greenscreen`: Chroma green-screen overlay MP4
- `webm_alpha`: Transparent VP9 (`yuva420p`) WebM overlay

### Transcript & Re-Style / Re-Render

```
GET /api/transcript/{jobId}
POST /api/rerender/{jobId}
```

`POST /api/rerender/{jobId}` accepts `transcript` and optional `styleSettings` JSON to update styling/layout and re-burn without re-running Whisper.

### Delete Job & Cache Cleanup

```
DELETE /api/jobs/{jobId}
POST /api/cleanup
```
