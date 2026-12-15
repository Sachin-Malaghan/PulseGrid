"""Minimal Python SDK for the PulseGrid REST API (standard library only)."""
import hashlib
import hmac
import json
import time
import urllib.error
import urllib.request


class PulseGridError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


class PulseGrid:
    def __init__(self, base_url, token):
        self.base = base_url.rstrip("/") + "/api/v1"
        self.token = token

    def request(self, method, path, body=None, headers=None):
        data = None if body is None else json.dumps(body).encode()
        head = {"authorization": f"Bearer {self.token}", **(headers or {})}
        if data is not None:
            head["content-type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, headers=head, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.loads(res.read() or b"null")
        except urllib.error.HTTPError as err:
            try:
                info = json.loads(err.read())["error"]
            except (ValueError, KeyError):
                info = {"code": "error", "message": str(err)}
            raise PulseGridError(err.code, info.get("code"), info.get("message")) from None

    def accounts(self):
        return self.request("GET", "/accounts")

    def create_post(self, text, account_ids, idempotency_key=None):
        headers = {"idempotency-key": idempotency_key} if idempotency_key else None
        return self.request("POST", "/posts", {"text": text, "targets": [{"accountId": a} for a in account_ids]}, headers)

    def publish(self, post_id, at=None):
        return self.request("POST", f"/posts/{post_id}/publish", {"at": at} if at else {})

    def post(self, post_id):
        return self.request("GET", f"/posts/{post_id}")


def verify_webhook(secret, signature_header, raw_body, tolerance=300):
    parts = dict(p.split("=", 1) for p in signature_header.split(",") if "=" in p)
    if "t" not in parts or abs(time.time() - int(parts["t"])) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{parts['t']}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))
