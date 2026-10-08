"""Laya decision service: answers choice, score and yes/no questions with probabilities.

Serves `POST /v1/systemone` on loopback. Request bodies:
  {"kind": "choice", "question": str, "options": [str, ...]}
  {"kind": "score",  "question": str}
  {"kind": "noul",   "question": str}
Responses:
  choice -> {"kind": "choice", "choice": str, "probability": float}
  score  -> {"kind": "score", "score": float in 0..1, "probability": float}
  noul   -> {"kind": "noul", "probability": float}  (probability the answer is yes)

Usage: python server.py --model <hf-repo-or-path> --port 8790 --cache-dir .state/laya
"""

import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

SCORE_LEVELS = ["trivial", "easy", "moderate", "hard", "very hard"]
SCORE_VALUES = [0.0, 0.25, 0.5, 0.75, 1.0]
YES_NO = ["yes", "no"]
KINDS = ("choice", "score", "noul")


class Laya:
    def __init__(self, model: str):
        from transformers import pipeline

        self._classify = pipeline("zero-shot-classification", model=model)

    def _probabilities(self, text: str, labels: list[str]) -> dict[str, float]:
        result = self._classify(text, candidate_labels=labels, multi_label=False)
        return dict(zip(result["labels"], (float(s) for s in result["scores"])))

    def answer(self, body: dict) -> dict:
        kind = body["kind"]
        question = body["question"]
        if kind == "choice":
            options = body["options"]
            probs = self._probabilities(question, options)
            choice = max(probs, key=probs.get)
            return {"kind": "choice", "choice": choice, "probability": probs[choice]}
        if kind == "score":
            probs = self._probabilities(question, SCORE_LEVELS)
            score = sum(probs[level] * value for level, value in zip(SCORE_LEVELS, SCORE_VALUES))
            return {"kind": "score", "score": score, "probability": max(probs.values())}
        probs = self._probabilities(question, YES_NO)
        return {"kind": "noul", "probability": probs["yes"]}


def validate(body: object) -> str | None:
    if not isinstance(body, dict):
        return "body must be a JSON object"
    kind = body.get("kind")
    if kind not in KINDS:
        return f"kind must be one of {', '.join(KINDS)}"
    if not isinstance(body.get("question"), str) or not body["question"]:
        return "question must be a non-empty string"
    if kind == "choice":
        options = body.get("options")
        if not isinstance(options, list) or len(options) < 2 or not all(isinstance(o, str) and o for o in options):
            return "options must be a list of at least two non-empty strings"
    return None


def make_handler(laya: Laya):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != "/v1/systemone":
                self._send(404, {"error": "not found"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length) or b"null")
            except (ValueError, json.JSONDecodeError):
                self._send(400, {"error": "body must be JSON"})
                return
            problem = validate(body)
            if problem:
                self._send(400, {"error": problem})
                return
            try:
                self._send(200, laya.answer(body))
            except Exception as error:  # the model failed; the client treats any non-2xx as unavailable
                self._send(500, {"error": str(error)})

        def _send(self, status: int, payload: dict) -> None:
            data = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, format, *args):
            pass

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", required=True, help="Hugging Face repo id (or local path) of the Laya model")
    parser.add_argument("--port", type=int, default=8790)
    parser.add_argument("--cache-dir", required=True, help="where the model is downloaded (kept out of the repo)")
    args = parser.parse_args()

    os.environ["HF_HOME"] = os.path.abspath(args.cache_dir)
    laya = Laya(args.model)
    server = HTTPServer(("127.0.0.1", args.port), make_handler(laya))
    print(f"Laya serving {args.model} on http://127.0.0.1:{args.port}/v1/systemone", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
