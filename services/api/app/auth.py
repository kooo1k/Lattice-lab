"""Temporary, account-free sessions from Lattice wallet sign-in messages."""
from datetime import UTC, datetime, timedelta
import hashlib
import os
import re
import secrets
from threading import Lock
from urllib.parse import urlsplit

import base58
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from pydantic import BaseModel, Field

from app.provider import ApiError

router = APIRouter()
MESSAGE_AGE = timedelta(minutes=5)
SESSION_AGE = timedelta(hours=12)
_lock = Lock()
_used_nonces: dict[tuple[str, str], datetime] = {}
_sessions: dict[bytes, tuple[str, datetime]] = {}
_message = re.compile(
    r"(?P<domain>[^\n]+) wants you to sign in with your Solana account:\n"
    r"(?P<wallet>[^\n]+)\n\nSign in to Lattice with this wallet\.[^\n]*\n\n"
    r"URI: (?P<uri>[^\n]+)\nVersion: 1\nNonce: (?P<nonce>[A-Za-z0-9]{16,64})\nIssued At: (?P<issued>[^\n]+)"
)


class SignIn(BaseModel):
    wallet: str = Field(min_length=32, max_length=44)
    message: str = Field(min_length=1, max_length=2048)
    signature: str = Field(min_length=64, max_length=88)


def wallet_for_session(token: str) -> str | None:
    with _lock:
        entry = _sessions.get(hashlib.sha256(token.encode()).digest())
        return entry[0] if entry and entry[1] > datetime.now(UTC) else None


@router.post("/auth/solana")
def auth_solana(body: SignIn, request: Request):
    match = _message.fullmatch(body.message)
    if not match or match["wallet"] != body.wallet:
        raise ApiError(401, "invalid_signin", "The message must identify the Lattice wallet signing in")
    try:
        uri = urlsplit(match["uri"])
        issued = datetime.fromisoformat(match["issued"].replace("Z", "+00:00"))
        key, signature = base58.b58decode(body.wallet), base58.b58decode(body.signature)
        if len(key) != 32 or len(signature) != 64 or issued.tzinfo is None:
            raise ValueError
    except ValueError as exc:
        raise ApiError(401, "invalid_signin", "Invalid sign-in fields") from exc
    allowed = {origin.strip() for origin in os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",")}
    own = urlsplit(str(request.base_url))
    allowed.add(f"{own.scheme}://{own.netloc}")
    if (uri.scheme not in ("http", "https") or uri.netloc != match["domain"] or uri.username is not None
            or uri.path or uri.query or uri.fragment or match["uri"] not in allowed
            or request.headers.get("origin", match["uri"]) != match["uri"]):
        raise ApiError(401, "invalid_signin", "The signed origin is not allowed")
    now = datetime.now(UTC)
    if issued > now + timedelta(seconds=30) or now - issued >= MESSAGE_AGE:
        raise ApiError(401, "invalid_signin", "The signed message is outside its validity window")
    try:
        VerifyKey(key).verify(body.message.encode("utf-8"), signature)
    except BadSignatureError as exc:
        raise ApiError(401, "invalid_signature", "The wallet signature did not verify") from exc
    nonce = (body.wallet, match["nonce"])
    token = secrets.token_urlsafe(32)
    with _lock:
        for item in [item for item, expires in _used_nonces.items() if expires <= now]:
            del _used_nonces[item]
        for item in [item for item, (_, expires) in _sessions.items() if expires <= now]:
            del _sessions[item]
        if nonce in _used_nonces:
            raise ApiError(401, "nonce_reused", "This sign-in message has already been used")
        if max(len(_used_nonces), len(_sessions)) >= 10_000:
            raise ApiError(503, "session_capacity", "Session service is busy")
        _used_nonces[nonce] = issued + MESSAGE_AGE
        _sessions[hashlib.sha256(token.encode()).digest()] = (body.wallet, now + SESSION_AGE)
    return JSONResponse({"token": token}, headers={"Cache-Control": "no-store"})
