#!/usr/bin/env python3
"""
SalvaThreat pipeline: feed it architecture documentation (free text, IaC/cloud
JSON, whatever) and it will:

  1. Log in (or reuse a token you already have).
  2. Find or create the product + diagram.
  3. Send the documentation to the AI, which proposes a diagram
     (elements + data flows) built from it.
  4. Approve everything proposed so far (writes the diagram).
  5. Ask for a full threat analysis. The AI's own system prompt already
     checks what's already covered and never re-proposes an existing
     threat/mitigation, so re-running this script against a diagram that
     was partially analyzed before only fills in the gaps.
  6. Approve everything proposed by the analysis.

Stdlib only — no pip install required. Exits non-zero on any failure, so it's
safe to drop into a CI job.

Usage:
  python3 threat_model_pipeline.py \
    --api-url http://localhost:8002 \
    --email admin@acme.com --password '...' \
    --product-name "Payments Service" \
    --diagram-name "Architecture" \
    --doc-file architecture.md

  # Re-run analysis only, against an existing diagram (skips the build step):
  python3 threat_model_pipeline.py \
    --api-url http://localhost:8002 --token "$SALVATHREAT_TOKEN" \
    --diagram-id 756 --skip-build

  # Everything can also come from environment variables:
  #   SALVATHREAT_API_URL, SALVATHREAT_TOKEN,
  #   SALVATHREAT_EMAIL, SALVATHREAT_PASSWORD
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_ANALYSIS_PROMPT = (
    "Perform a comprehensive threat model of this entire diagram. "
    "For every element (process, data store, external entity, data flow, and "
    "trust boundary), systematically work through the STRIDE categories "
    "(Spoofing, Tampering, Repudiation, Information disclosure, Denial of "
    "service, Elevation of privilege) and identify the threats that "
    "genuinely apply. For each threat you find, propose it, and where a "
    "control is warranted propose a linked mitigation. Prefer "
    "knowledge-base entries when they fit. Do not invent elements that are "
    "not in the diagram. Finish with a short summary of the most important "
    "risks."
)


class PipelineError(RuntimeError):
    """Any failure that should stop the pipeline and exit non-zero."""


def log(msg: str) -> None:
    print(f"[pipeline] {msg}", file=sys.stderr, flush=True)


class SalvaThreatClient:
    def __init__(self, api_url: str, token: str | None, timeout: int):
        self.api_url = api_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    # ── low-level HTTP ──────────────────────────────────────────────────
    def _request(self, method: str, path: str, body: dict | None = None, stream: bool = False):
        url = f"{self.api_url}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if self.token:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            resp = urllib.request.urlopen(req, timeout=self.timeout)
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")
            raise PipelineError(f"{method} {path} -> HTTP {e.code}: {detail}") from e
        except urllib.error.URLError as e:
            raise PipelineError(f"{method} {path} -> connection failed: {e.reason}") from e
        if stream:
            return resp
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else None

    def get(self, path: str):
        return self._request("GET", path)

    def post(self, path: str, body: dict | None = None):
        return self._request("POST", path, body)

    def post_delete(self, path: str):
        return self._request("DELETE", path)

    def post_sse(self, path: str, body: dict) -> dict:
        """POST to an SSE (text/event-stream) endpoint and return the final
        `data:` event's parsed JSON — that's always the `{done: true,
        message: {...}}` payload emitted once the AI turn finishes."""
        resp = self._request("POST", path, body, stream=True)
        last_event: dict | None = None
        buffer = ""
        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="replace").rstrip("\n").rstrip("\r")
            if line.startswith("data:"):
                buffer = line[len("data:"):].strip()
                if not buffer:
                    continue
                try:
                    parsed = json.loads(buffer)
                except json.JSONDecodeError:
                    continue
                last_event = parsed
        if last_event is None:
            raise PipelineError(f"POST {path} produced no SSE data — check the AI provider is configured and reachable")
        if "error" in last_event:
            raise PipelineError(f"AI turn failed: {last_event['error']}")
        return last_event

    # ── auth ────────────────────────────────────────────────────────────
    def login(self, email: str, password: str) -> str:
        result = self.post("/api/auth/login", {"email": email, "password": password})
        token = result.get("access_token") if result else None
        if not token:
            raise PipelineError("Login succeeded but no access_token in response")
        self.token = token
        return token

    # ── products / diagrams ────────────────────────────────────────────
    def find_or_create_product(self, name: str, description: str = "") -> int:
        products = self.get("/api/products") or []
        for p in products:
            if p.get("name") == name:
                log(f"Reusing existing product '{name}' (id={p['id']})")
                return p["id"]
        created = self.post("/api/products", {"name": name, "description": description})
        log(f"Created product '{name}' (id={created['id']})")
        return created["id"]

    def find_or_create_diagram(self, product_id: int, name: str) -> int:
        diagrams = self.get(f"/api/diagrams?product_id={product_id}") or []
        for d in diagrams:
            if d.get("name") == name:
                log(f"Reusing existing diagram '{name}' (id={d['id']})")
                return d["id"]
        created = self.post(
            "/api/diagrams",
            {"name": name, "product_id": product_id, "diagram_data": {"nodes": [], "edges": []}},
        )
        log(f"Created diagram '{name}' (id={created['id']})")
        return created["id"]

    # ── AI conversation ─────────────────────────────────────────────────
    def create_conversation(self, diagram_id: int, title: str) -> int:
        conv = self.post("/api/ai-conversations", {"diagram_id": diagram_id, "title": title})
        return conv["id"]

    def send_message(self, conversation_id: int, content: str) -> dict:
        event = self.post_sse(f"/api/ai-conversations/{conversation_id}/messages", {"content": content})
        return event["message"]

    def approve_all(self, conversation_id: int) -> dict:
        return self.post(f"/api/ai-conversations/{conversation_id}/approve-all")

    def delete_conversation(self, conversation_id: int) -> None:
        self.post_delete(f"/api/ai-conversations/{conversation_id}")


def summarize_proposals(message: dict) -> None:
    proposals = message.get("proposals") or []
    if not proposals:
        log("No proposals in this turn.")
        return
    counts: dict[str, int] = {}
    for p in proposals:
        counts[p["type"]] = counts.get(p["type"], 0) + 1
    log("Proposals this turn: " + ", ".join(f"{v} {k}" for k, v in counts.items()))
    for p in proposals:
        if p["type"] in ("threat", "mitigation"):
            log(f"  [{p['type']}] {p.get('name')} — {p.get('element_id')}")
        elif p["type"] == "create_diagram":
            log(f"  [create_diagram] {p.get('name')}")
        elif p["type"] == "create_model":
            log(f"  [create_model] {p.get('name')}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--api-url", default=os.environ.get("SALVATHREAT_API_URL", "http://localhost:8002"))
    parser.add_argument("--token", default=os.environ.get("SALVATHREAT_TOKEN"), help="Skip login if you already have a JWT.")
    parser.add_argument("--email", default=os.environ.get("SALVATHREAT_EMAIL"))
    parser.add_argument("--password", default=os.environ.get("SALVATHREAT_PASSWORD"))

    parser.add_argument("--product-id", type=int, help="Reuse this product instead of --product-name.")
    parser.add_argument("--product-name", help="Find-or-create the product by this name.")
    parser.add_argument("--diagram-id", type=int, help="Reuse this diagram instead of --diagram-name.")
    parser.add_argument("--diagram-name", default="Architecture", help="Find-or-create the diagram by this name.")

    parser.add_argument("--doc-file", help="Path to the documentation file to feed the AI (any text/JSON).")
    parser.add_argument("--doc-text", help="Documentation text inline, instead of --doc-file.")
    parser.add_argument(
        "--build-prompt",
        default="Here is the architecture documentation:\n\n{doc}\n\nBuild the diagram from this — identify every "
        "element, the data flows between them, protocols, encryption, data sensitivity, and trust boundaries "
        "where the input names them.",
        help="Template used for the build message; {doc} is replaced with --doc-file/--doc-text content.",
    )
    parser.add_argument("--skip-build", action="store_true", help="Skip steps 3-4 — analyze an existing diagram as-is.")
    parser.add_argument("--skip-analysis", action="store_true", help="Skip steps 5-6 — only build the diagram.")
    parser.add_argument("--analysis-prompt", default=DEFAULT_ANALYSIS_PROMPT)
    parser.add_argument("--timeout", type=int, default=900, help="Per-request timeout in seconds (analysis can be slow on local models).")
    parser.add_argument("--keep-conversation", action="store_true", help="Don't delete the AI conversation when done.")
    args = parser.parse_args()

    if not args.skip_build and not (args.doc_file or args.doc_text):
        parser.error("--doc-file or --doc-text is required unless --skip-build is set")
    if not args.token and not (args.email and args.password):
        parser.error("Provide --token, or --email/--password (or the matching env vars)")

    client = SalvaThreatClient(args.api_url, args.token, args.timeout)

    try:
        if not client.token:
            log(f"Logging in as {args.email}…")
            client.login(args.email, args.password)

        if args.diagram_id:
            diagram_id = args.diagram_id
            log(f"Using diagram id={diagram_id}")
        else:
            if args.product_id:
                product_id = args.product_id
            elif args.product_name:
                product_id = client.find_or_create_product(args.product_name)
            else:
                parser.error("Provide --diagram-id, or --product-id/--product-name")
                return 2
            diagram_id = client.find_or_create_diagram(product_id, args.diagram_name)

        conversation_id = client.create_conversation(diagram_id, "Pipeline run")
        log(f"Created conversation id={conversation_id}")

        try:
            if not args.skip_build:
                doc = args.doc_text
                if args.doc_file:
                    with open(args.doc_file, "r", encoding="utf-8") as f:
                        doc = f.read()
                build_message = args.build_prompt.format(doc=doc)

                log("Sending documentation, waiting for the AI to propose a diagram (this can take a while)…")
                message = client.send_message(conversation_id, build_message)
                summarize_proposals(message)

                log("Approving diagram proposal…")
                result = client.approve_all(conversation_id)
                log(f"approve-all result: {result}")

            if not args.skip_analysis:
                log("Requesting full threat analysis (skips anything already covered)…")
                message = client.send_message(conversation_id, args.analysis_prompt)
                summarize_proposals(message)

                log("Approving analysis proposals…")
                result = client.approve_all(conversation_id)
                log(f"approve-all result: {result}")

        finally:
            if not args.keep_conversation:
                client.delete_conversation(conversation_id)
                log("Conversation cleaned up.")

        log(f"Done. Diagram: {args.api_url.replace('8002', '3001')}/diagrams?diagram={diagram_id}")
        return 0

    except PipelineError as e:
        log(f"FAILED: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
