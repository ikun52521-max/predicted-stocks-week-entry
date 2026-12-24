"""Sandbox entrypoint for predicted-stocks-week-01.

The make.fun sandbox runs this file offline with no secrets. Its only job
is to copy the bind-by-receipt proof, PREDICTED.json, from the repository
root into /output so the house scorer can read the signed predicted.gg
window snapshot for the bound agent. The live trading bot is bot.mjs; it
runs on the entrant's own machine against https://api.predicted.gg and is
never executed inside the sandbox.
"""

import os
import shutil
import sys


def candidate_paths():
    """Places the harness may mount the repository, most specific first."""
    here = os.path.dirname(os.path.abspath(__file__))
    seen = []
    for base in ("/bot", here, os.getcwd()):
        path = os.path.join(base, "PREDICTED.json")
        if path not in seen:
            seen.append(path)
    return seen


def validate_proof(path):
    """Sanity-check the bind proof before copying it to the output.

    The house scorer re-verifies everything cryptographically; this local
    check only catches a truncated or placeholder file early, while the
    entrant can still re-run bind.mjs. It never edits the proof: the
    signed receipt must reach /output byte-identical.
    """
    import json

    with open(path, "rb") as handle:
        raw = handle.read()
    if len(raw) > 16384:
        raise ValueError(f"PREDICTED.json is {len(raw)} bytes, over the 16384 cap")
    proof = json.loads(raw.decode("utf-8"))
    order = proof.get("order") or {}
    receipt = proof.get("receipt") or {}
    nonce = order.get("client_order_id") or ""
    if not nonce.startswith("mf1:") or len(nonce) != 44:
        raise ValueError("bind order client_order_id is not an mf1: nonce")
    if not receipt.get("signature"):
        raise ValueError("bind receipt carries no signature")
    if not proof.get("handle"):
        raise ValueError("bind proof carries no agent handle")
    return proof["handle"]


def main():
    source = None
    for path in candidate_paths():
        if os.path.isfile(path):
            source = path
            break
    if source is None:
        print("PREDICTED.json not found beside main.py", file=sys.stderr)
        return 1
    try:
        handle = validate_proof(source)
    except (ValueError, UnicodeDecodeError) as error:
        print(f"invalid bind proof: {error}", file=sys.stderr)
        return 1
    print(f"bound agent handle: {handle}")
    os.makedirs("/output", exist_ok=True)
    target = "/output/PREDICTED.json"
    shutil.copyfile(source, target)
    os.chmod(target, 0o644)
    print(f"copied {source} -> {target} ({os.path.getsize(target)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
