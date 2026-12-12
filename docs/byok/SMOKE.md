# Desktop BYOK smoke checks

CI uses mock providers. From the repository root run
`npm test --workspace=@diffusionstudio/desktop -- src/ai-providers/e2e.test.ts`.
This exercises the gateway and import boundary with a simulated library. Use the checks below for playback and actual library persistence.

## Before a live request

1. Create disposable projects A and B. Open A and switch Desktop Settings → AI Providers to BYOK. Use a test profile, enable only the provider under test and leave CLI/MCP access off. Save credentials only through Settings.
2. Choose individual rows below. For each, check the account's current rates, included usage, minimum charge and rounding. Record the estimated debit in credits or currency for **one** request and agree a total spending cap with the account owner. Include both input and output charges. Skip paid rows without credentials, an estimate and explicit spending approval. The app's unavailable cost is not a zero price.
3. Check the selected model, output count and duration before submitting once. If the UI cannot select the specified limits, stop and re-estimate. For an ambiguous submission, check provider history before considering a separately authorized retry.

## Desktop generator

| Provider and model | Small request | Usage to price | Expected result |
| --- | --- | --- | --- |
| Google `gemini-3.8-flash-tts` | Voice, Kore, “Hello” | Text input and short audio output | Playable speech WAV |
| fal `fal-ai/flux-2/klein/9b` | Image, “Blue dot”, 1:1, count 1 | One square HD output | One decodable image |
| fal `fal-ai/flux-2/klein/9b/edit` | Same settings with one synthetic PNG attached, “Make the dot red” | One input plus one square HD output | Edited image, source intact |
| ElevenLabs `eleven_multilingual_v2` | Voice, George, “Hello” | Five characters | Speech MP3 |
| ElevenLabs `music_v1` | Audio, “Soft piano”, 3 s | Three seconds subject to minimum billing | Music MP3 |
| ElevenLabs `eleven_text_to_sound_v3` | Audio, “Bell”, 1 s, loop off | One short sound generation | Sound effect MP3 |

For each submission, wait for completion. Verify exactly one new asset in A, preview it, reopen A and confirm it still plays or displays. Open B and verify the result is absent. Return to A before the next row. Check the provider ledger for a single generation and record the debit. Pause if charges are pending or unexpected.

## Public rates and limits

Checked 2026-12-12. These USD examples assume linear billing before rounding, minimums and account-specific terms. Recheck before each run. [Desktop catalog limits](../../packages/ai-providers/src/catalog.ts) apply independently of provider quotas.

- [Google standard paid pricing](https://ai.google.dev/gemini-api/docs/pricing) through December 31, 2026 is $0.50 per million text tokens and $9 per million audio tokens. Ten seconds of output would cost $0.00225 plus input. The listed rates double January 1, 2027. Desktop caps prompt and style at 16,000 and 1,000 characters respectively. Check the project's [active request and token quotas](https://ai.google.dev/gemini-api/docs/rate-limits) in AI Studio.
- fal [generation](https://fal.ai/models/fal-ai/flux-2/klein/9b) costs $0.006 per megapixel. [Editing](https://fal.ai/models/fal-ai/flux-2/klein/9b/edit) costs $0.011 per input and output megapixel, about $0.022 for one reference resized to 1 MP and one 1024×1024 output. Desktop allows 4,000 prompt characters, 1–4 outputs and 1–4 edit inputs up to 10 MiB each and 20 MiB combined. New accounts start at [two concurrent requests](https://fal.ai/docs/documentation/model-apis/faq). Wait for queued work.
- [ElevenLabs API pricing](https://elevenlabs.io/pricing/api) gives $0.08 per 1,000 Multilingual v2 characters ($0.0004 for five), $0.15 per music minute ($0.0075 for 3 s) and $0.12 per sound effects minute ($0.002 for 1 s). Confirm the sound model and plan use this rate. Desktop caps TTS, music and effects at 10,000, 4,000 and 1,000 prompt characters respectively. Effects accept 0.5–30 s in the catalog, with a 1 s UI minimum. The [music API](https://elevenlabs.io/docs/api-reference/music/compose) accepts 3–600 s while the pricing page lists 5 minutes. Use 3 s. Check [plan concurrency](https://elevenlabs.io/docs/overview/models) first, especially music, which has no slots on Free.

## Separate checks

- **Apple on device**. On a supported Mac with local voices installed, enable Apple and disconnect networking. Generate “Hello” with `apple-speech` (en-US) and play the WAV. If Desktop reports upscale support, select a synthetic 64×64 PNG and run `apple-upscale` at 4×. Verify a 256×256 PNG. Repeat the project isolation checks. Record unavailable hardware capabilities as skipped.
- **External tool**. In A, select an action unsupported by the enabled providers. Verify the handoff offers a task for A and contains no credentials. If no handoff exists, record it as blocked. In an approved local tool, use a synthetic PNG and request a uniquely named copy in A without network calls. Verify one library import in A and none in B. A paid agent requires separate spending approval.

## Record

For each row record date, app revision, OS, provider, model, estimated and actual debit, result (pass, failed, blocked or skipped) and a sanitized reason. Exclude credentials, prompts, raw responses and private paths. Update [STATUS.md](STATUS.md) with verified results and add a minimal synthetic fixture for any contract mismatch. Restore the original app settings and remove temporary credentials.
