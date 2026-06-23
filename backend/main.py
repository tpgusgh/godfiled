"""Aether Duel - auth & ranking backend (FastAPI + SQLite).

Owns the player accounts and KR ratings. The Node game server delegates
auth and score updates here over REST.

Run:  uvicorn main:app --reload --port 8000
"""
import os
import re
import hmac
import random
import hashlib
import secrets
import sqlite3
import threading
from contextlib import closing

from fastapi import FastAPI, HTTPException, Header
from pydantic import BaseModel

DB_PATH = os.environ.get("DB_PATH", os.path.join(os.path.dirname(__file__), "ad.sqlite"))
INTERNAL_KEY = os.environ.get("INTERNAL_KEY", "dev-internal-key")
START_KR = 1000
USERNAME_RE = re.compile(r"^[A-Za-z0-9_가-힣]{2,16}$")  # 2-16 letters/numbers/Korean/_

_lock = threading.Lock()
_conn = sqlite3.connect(DB_PATH, check_same_thread=False)
_conn.row_factory = sqlite3.Row


def init_db():
    with _lock, _conn:
        _conn.execute(
            """CREATE TABLE IF NOT EXISTS accounts (
                   username   TEXT PRIMARY KEY,
                   hash       TEXT NOT NULL,
                   salt       TEXT NOT NULL,
                   created_at INTEGER NOT NULL
               )"""
        )
        _conn.execute(
            """CREATE TABLE IF NOT EXISTS ratings (
                   name   TEXT PRIMARY KEY,
                   kr     INTEGER NOT NULL DEFAULT 1000,
                   wins   INTEGER NOT NULL DEFAULT 0,
                   losses INTEGER NOT NULL DEFAULT 0,
                   games  INTEGER NOT NULL DEFAULT 0
               )"""
        )
        _conn.execute(
            """CREATE TABLE IF NOT EXISTS sessions (
                   token    TEXT PRIMARY KEY,
                   username TEXT NOT NULL
               )"""
        )


init_db()
app = FastAPI(title="Aether Duel Backend")


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 100_000).hex()


def ensure_rating(name: str):
    """Create a ratings row at 1000 KR if it doesn't exist."""
    with _lock, _conn:
        _conn.execute("INSERT OR IGNORE INTO ratings (name, kr) VALUES (?, ?)", (name, START_KR))


def get_rating(name: str):
    row = _conn.execute("SELECT * FROM ratings WHERE name = ?", (name,)).fetchone()
    return dict(row) if row else None


def issue_token(username: str) -> str:
    token = secrets.token_hex(24)
    with _lock, _conn:
        _conn.execute("INSERT INTO sessions (token, username) VALUES (?, ?)", (token, username))
    return token


# --------------------------------------------------------------------------- #
# Models
# --------------------------------------------------------------------------- #
class Credentials(BaseModel):
    username: str
    password: str


class RankedApply(BaseModel):
    winner: str | None
    players: list[str]


# --------------------------------------------------------------------------- #
# Endpoints
# --------------------------------------------------------------------------- #
@app.get("/health")
def health():
    return {"ok": True}


@app.post("/auth/register")
def register(body: Credentials):
    username = (body.username or "").strip()
    if not USERNAME_RE.match(username):
        raise HTTPException(400, "아이디는 2~16자 (영문/숫자/한글)입니다.")
    if not body.password or len(body.password) < 4:
        raise HTTPException(400, "비밀번호는 4자 이상이어야 합니다.")

    if _conn.execute("SELECT 1 FROM accounts WHERE username = ?", (username,)).fetchone():
        raise HTTPException(400, "이미 존재하는 아이디입니다.")

    salt = secrets.token_hex(16)
    with _lock, _conn:
        _conn.execute(
            "INSERT INTO accounts (username, hash, salt, created_at) VALUES (?, ?, ?, strftime('%s','now'))",
            (username, hash_password(body.password, salt), salt),
        )
    ensure_rating(username)
    return {"name": username, "kr": get_rating(username)["kr"], "token": issue_token(username)}


@app.post("/auth/login")
def login(body: Credentials):
    username = (body.username or "").strip()
    row = _conn.execute("SELECT * FROM accounts WHERE username = ?", (username,)).fetchone()
    if not row or not hmac.compare_digest(row["hash"], hash_password(body.password or "", row["salt"])):
        raise HTTPException(401, "아이디 또는 비밀번호가 틀렸습니다.")
    ensure_rating(username)
    return {"name": username, "kr": get_rating(username)["kr"], "token": issue_token(username)}


class Token(BaseModel):
    token: str


@app.post("/auth/resume")
def resume(body: Token):
    row = _conn.execute("SELECT username FROM sessions WHERE token = ?", (body.token or "",)).fetchone()
    if not row:
        raise HTTPException(401, "세션이 만료되었습니다.")
    name = row["username"]
    ensure_rating(name)
    return {"name": name, "kr": get_rating(name)["kr"]}


@app.post("/auth/logout")
def logout(body: Token):
    with _lock, _conn:
        _conn.execute("DELETE FROM sessions WHERE token = ?", (body.token or "",))
    return {"ok": True}


@app.get("/ranking")
def ranking():
    rows = _conn.execute(
        "SELECT name, kr, wins, losses, games FROM ratings ORDER BY kr DESC LIMIT 50"
    ).fetchall()
    return [dict(r) for r in rows]


@app.get("/rating/{name}")
def rating(name: str):
    r = get_rating(name)
    if not r:
        raise HTTPException(404, "기록이 없습니다.")
    return r


@app.post("/ranked/apply")
def ranked_apply(body: RankedApply, x_internal_key: str = Header(default="")):
    # Only the trusted game server may change scores.
    if not hmac.compare_digest(x_internal_key, INTERNAL_KEY):
        raise HTTPException(403, "forbidden")

    results = []
    with _lock, _conn:
        for name in body.players:
            _conn.execute("INSERT OR IGNORE INTO ratings (name, kr) VALUES (?, ?)", (name, START_KR))
            won = name == body.winner
            delta = random.randint(14, 20) if won else -random.randint(13, 18)
            row = _conn.execute("SELECT kr FROM ratings WHERE name = ?", (name,)).fetchone()
            new_kr = max(0, row["kr"] + delta)
            _conn.execute(
                "UPDATE ratings SET kr = ?, wins = wins + ?, losses = losses + ?, games = games + 1 WHERE name = ?",
                (new_kr, 1 if won else 0, 0 if won else 1, name),
            )
            results.append({"name": name, "delta": delta, "kr": new_kr, "win": won})
    return {"results": results}
