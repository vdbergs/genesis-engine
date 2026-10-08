# Laya (local decision model)

Laya (Convai Innovations, Apache-2.0) is the free local stand-in for Jev. It answers
choice, score and yes/no questions with probabilities. No text is generated.

`server.py` serves it on loopback at `POST /v1/systemone` (`choice`, `score`, `noul`).
The dispatcher calls it through the `local-systemone` provider in `src/providers/`.

## Setup

    python -m pip install -r tools/laya/requirements.txt

`tools/start-laya.ps1` reads `local.laya` from `genesis.config.yaml` and starts the service.

## First start

The model is downloaded on first start into `.state/laya/` (inside the repo's ignored
`.state/` folder, not the user's global Hugging Face cache). Download size: not measured yet
(no model is downloaded in tests or CI). The owner's first-start check fills it in here:
note the size of `.state/laya/` after the first start. Check the model card for the
repo id before changing the model the server loads.

The dispatcher itself calls Ollama (`local.ollama`), not this server. `local.laya.model` is the
default Ollama model tag (for example `gemma`), and `local.laya.models` can set a tag per
decision type (`triage`, `routing`, `pass_fail`, for example `qwen`).

## Wire format

| kind   | request                          | response                                            |
|--------|----------------------------------|-----------------------------------------------------|
| choice | `question`, `options` (2+)       | `choice`, `probability`                             |
| score  | `question`                       | `score` (0..1), `probability`                       |
| noul   | `question`                       | `probability` that the answer is yes                |

Errors: `400` for a malformed request, `500` when the model fails. The client treats
either, and any network failure or timeout, as Laya unavailable.
