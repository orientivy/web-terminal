import asyncio
import base64
import hashlib
import io
import json
import os
import re
import signal
import sqlite3
import sys
import tarfile
import urllib.request
from contextlib import closing, suppress
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
VENDOR = FRONTEND / "vendor"
DB_PATH = ROOT / "terminal.db"


def install_vendor():
    """
    从 npm 官方包仓库下载固定版本，并验证 metadata.dist.integrity。

    不需要 Node.js，也不在浏览器运行时使用 CDN。
    """
    packages = [
        (
            "xterm",
            "5.3.0",
            {
                "package/lib/xterm.js": "xterm.js",
                "package/css/xterm.css": "xterm.css",
            },
        ),
        (
            "xterm-addon-fit",
            "0.8.0",
            {
                "package/lib/xterm-addon-fit.js": "xterm-addon-fit.js",
            },
        ),
        (
            "xterm-addon-web-links",
            "0.9.0",
            {
                "package/lib/xterm-addon-web-links.js":
                    "xterm-addon-web-links.js",
            },
        ),
    ]

    VENDOR.mkdir(parents=True, exist_ok=True)

    for name, version, files in packages:
        metadata_url = f"https://registry.npmjs.org/{name}/{version}"

        print(f"Downloading metadata: {name}@{version}")
        with urllib.request.urlopen(metadata_url, timeout=30) as response:
            metadata = json.load(response)

        dist = metadata["dist"]
        tarball_url = dist["tarball"]

        # 只接受官方 npm 包仓库地址。
        parsed = urlsplit(tarball_url)
        if parsed.scheme != "https" or parsed.hostname != "registry.npmjs.org":
            raise RuntimeError(f"Unexpected tarball host: {tarball_url}")

        with urllib.request.urlopen(tarball_url, timeout=60) as response:
            content = response.read()

        integrity = dist.get("integrity", "")
        sha512_entry = next(
            (
                item
                for item in integrity.split()
                if item.startswith("sha512-")
            ),
            None,
        )

        if not sha512_entry:
            raise RuntimeError(f"No SHA-512 integrity metadata for {name}")

        expected = base64.b64decode(
            sha512_entry.removeprefix("sha512-"),
            validate=True,
        )
        actual = hashlib.sha512(content).digest()

        if actual != expected:
            raise RuntimeError(f"Integrity verification failed for {name}")

        with tarfile.open(fileobj=io.BytesIO(content), mode="r:gz") as archive:
            for source_name, target_name in files.items():
                member = archive.getmember(source_name)

                if not member.isfile():
                    raise RuntimeError(f"Not a regular file: {source_name}")

                source = archive.extractfile(member)
                if source is None:
                    raise RuntimeError(f"Cannot read: {source_name}")

                target = VENDOR / target_name
                target.write_bytes(source.read())
                print(f"  wrote {target.relative_to(ROOT)}")

    print("Frontend dependencies are ready.")


if __name__ == "__main__" and "--vendor" in sys.argv:
    install_vendor()
    raise SystemExit(0)


from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


app = FastAPI(title="Local Web Terminal")


# ----------------------------
# 数据库
# ----------------------------

def connect_db():
    db = sqlite3.connect(DB_PATH, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def init_db():
    with closing(connect_db()) as db:
        with db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS command_groups (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE
                );

                CREATE TABLE IF NOT EXISTS commands (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    group_id INTEGER NOT NULL,
                    name TEXT NOT NULL,
                    content TEXT NOT NULL,
                    auto_enter INTEGER NOT NULL DEFAULT 1,
                    FOREIGN KEY (group_id)
                        REFERENCES command_groups(id)
                        ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )

            count = db.execute(
                "SELECT COUNT(*) FROM command_groups"
            ).fetchone()[0]

            if count == 0:
                first = db.execute(
                    "INSERT INTO command_groups(name) VALUES (?)",
                    ("常用",),
                ).lastrowid

                second = db.execute(
                    "INSERT INTO command_groups(name) VALUES (?)",
                    ("Python",),
                ).lastrowid

                db.executemany(
                    """
                    INSERT INTO commands(group_id, name, content, auto_enter)
                    VALUES (?, ?, ?, ?)
                    """,
                    [
                        (first, "测试输出", "echo Hello, terminal!", 1),
                        (first, "准备输入", "echo ", 0),
                        (second, "Python 版本", "python --version", 1),
                        (
                            second,
                            "多行示例",
                            "echo First line\necho Second line",
                            1,
                        ),
                    ],
                )

            db.execute(
                "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                ("title", "Web Terminal"),
            )
            db.execute(
                "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                ("logo", ""),
            )
            db.execute(
                "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                ("title", "Web Terminal"),
            )
            db.execute(
                "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                ("logo", ""),
            )
            db.execute(
                "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                ("font_size", "16"),
            )



init_db()


# ----------------------------
# 本机访问限制
# ----------------------------

HOST_RE = re.compile(r"^(127\.0\.0\.1|localhost)(:\d{1,5})?$", re.I)


def valid_host(host: str) -> bool:
    return bool(HOST_RE.fullmatch(host))


def valid_origin(origin: str, host: str) -> bool:
    return origin == f"http://{host}"


@app.middleware("http")
async def local_only(request: Request, call_next):
    host = request.headers.get("host", "")

    if not valid_host(host):
        return JSONResponse({"detail": "Invalid Host"}, status_code=403)

    origin = request.headers.get("origin")

    if origin and not valid_origin(origin, host):
        return JSONResponse({"detail": "Invalid Origin"}, status_code=403)

    if request.method not in ("GET", "HEAD", "OPTIONS"):
        if not origin or not valid_origin(origin, host):
            return JSONResponse(
                {"detail": "Origin required"},
                status_code=403,
            )

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    return response


# ----------------------------
# API 数据模型
# ----------------------------

class GroupInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class CommandInput(BaseModel):
    group_id: int
    name: str = Field(min_length=1, max_length=100)
    content: str = Field(min_length=1, max_length=100_000)
    auto_enter: bool = True


class SettingsInput(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=100)
    logo: str | None = Field(default=None, max_length=2_000_000)
    font_size: int | None = Field(default=None, ge=10, le=32)

def clean_name(value: str) -> str:
    value = value.strip()

    if not value:
        raise HTTPException(400, "名称不能为空")

    return value


def row_dict(row):
    return dict(row) if row is not None else None


def ensure_group(db, group_id: int):
    exists = db.execute(
        "SELECT 1 FROM command_groups WHERE id = ?",
        (group_id,),
    ).fetchone()

    if not exists:
        raise HTTPException(404, "分组不存在")


@app.get("/api/groups")
def get_groups():
    with closing(connect_db()) as db:
        groups = [
            dict(row)
            for row in db.execute(
                "SELECT id, name FROM command_groups ORDER BY id"
            )
        ]

        commands = [
            dict(row)
            for row in db.execute(
                """
                SELECT id, group_id, name, content, auto_enter
                FROM commands
                ORDER BY id
                """
            )
        ]

    for command in commands:
        command["auto_enter"] = bool(command["auto_enter"])

    for group in groups:
        group["commands"] = [
            command
            for command in commands
            if command["group_id"] == group["id"]
        ]

    return groups


@app.post("/api/groups")
def create_group(data: GroupInput):
    name = clean_name(data.name)

    try:
        with closing(connect_db()) as db, db:
            group_id = db.execute(
                "INSERT INTO command_groups(name) VALUES (?)",
                (name,),
            ).lastrowid
    except sqlite3.IntegrityError:
        raise HTTPException(409, "分组名称已存在")

    return {"id": group_id, "name": name}


@app.put("/api/groups/{group_id}")
def update_group(group_id: int, data: GroupInput):
    name = clean_name(data.name)

    try:
        with closing(connect_db()) as db, db:
            result = db.execute(
                "UPDATE command_groups SET name = ? WHERE id = ?",
                (name, group_id),
            )

            if result.rowcount == 0:
                raise HTTPException(404, "分组不存在")
    except sqlite3.IntegrityError:
        raise HTTPException(409, "分组名称已存在")

    return {"ok": True}


@app.delete("/api/groups/{group_id}")
def delete_group(group_id: int):
    with closing(connect_db()) as db, db:
        result = db.execute(
            "DELETE FROM command_groups WHERE id = ?",
            (group_id,),
        )

        if result.rowcount == 0:
            raise HTTPException(404, "分组不存在")

    return {"ok": True}


@app.post("/api/commands")
def create_command(data: CommandInput):
    name = clean_name(data.name)

    with closing(connect_db()) as db, db:
        ensure_group(db, data.group_id)

        command_id = db.execute(
            """
            INSERT INTO commands(group_id, name, content, auto_enter)
            VALUES (?, ?, ?, ?)
            """,
            (
                data.group_id,
                name,
                data.content,
                int(data.auto_enter),
            ),
        ).lastrowid

    return {"id": command_id}


@app.put("/api/commands/{command_id}")
def update_command(command_id: int, data: CommandInput):
    name = clean_name(data.name)

    with closing(connect_db()) as db, db:
        ensure_group(db, data.group_id)

        result = db.execute(
            """
            UPDATE commands
            SET group_id = ?, name = ?, content = ?, auto_enter = ?
            WHERE id = ?
            """,
            (
                data.group_id,
                name,
                data.content,
                int(data.auto_enter),
                command_id,
            ),
        )

        if result.rowcount == 0:
            raise HTTPException(404, "快捷命令不存在")

    return {"ok": True}


@app.delete("/api/commands/{command_id}")
def delete_command(command_id: int):
    with closing(connect_db()) as db, db:
        result = db.execute(
            "DELETE FROM commands WHERE id = ?",
            (command_id,),
        )

        if result.rowcount == 0:
            raise HTTPException(404, "快捷命令不存在")

    return {"ok": True}


def validate_logo(logo: str):
    if not logo:
        return

    if logo.startswith("data:"):
        pattern = (
            r"jpeg|svg\+xml);base64,"
            r"([A-Za-z0-9+/]*={0,2})$"
        )
        match = re.fullmatch(pattern, logo)

        if not match:
            raise HTTPException(400, "不支持的图片数据")

        try:
            raw = base64.b64decode(match.group(2), validate=True)
        except ValueError:
            raise HTTPException(400, "图片 Base64 无效")

        if len(raw) > 1_000_000:
            raise HTTPException(400, "图片不能超过 1 MB")

        return

    parsed = urlsplit(logo)

    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(400, "Logo 地址必须是 HTTP(S) URL")


@app.get("/api/settings")
def get_settings():
    with closing(connect_db()) as db:
        values = {
            row["key"]: row["value"]
            for row in db.execute("SELECT key, value FROM settings")
        }

    try:
        font_size = max(10, min(32, int(values.get("font_size", 16))))
    except (TypeError, ValueError):
        font_size = 16

    return {
        "title": values.get("title", "Web Terminal"),
        "logo": values.get("logo", ""),
        "font_size": font_size,
    }

@app.put("/api/settings")
def save_settings(data: SettingsInput):
    updates = []

    if data.title is not None:
        updates.append(("title", clean_name(data.title)))

    if data.logo is not None:
        validate_logo(data.logo)
        updates.append(("logo", data.logo))

    if data.font_size is not None:
        clamped_size = max(10, min(32, int(data.font_size)))
        updates.append(("font_size", str(clamped_size)))

    if not updates:
        return {"ok": True}

    with closing(connect_db()) as db, db:
        db.executemany(
            """
            INSERT INTO settings(key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            updates,
        )

    return {"ok": True}

class FileSaveInput(BaseModel):
    path: str = Field(min_length=1, max_length=1000)
    content: str = Field(max_length=5_000_000)


@app.get("/api/file")
def read_local_file(path: str):
    file_path = Path(path.strip().strip('"').strip("'")).expanduser()
    if not file_path.exists() or not file_path.is_file():
        raise HTTPException(404, f"文件不存在: {file_path}")
    if file_path.stat().st_size > 2_000_000:
        raise HTTPException(400, "文件超过 2 MB，不支持在网页端直接打开")

    for enc in ("utf-8", "utf-8-sig", "gbk", "latin-1"):
        try:
            content = file_path.read_text(encoding=enc)
            return {
                "path": str(file_path.resolve()),
                "content": content,
                "encoding": enc,
            }
        except UnicodeDecodeError:
            continue

    raise HTTPException(400, "无法识别该文件的文本编码（可能是二进制文件）")


@app.put("/api/file")
def save_local_file(data: FileSaveInput):
    file_path = Path(data.path.strip().strip('"').strip("'")).expanduser()
    file_path.parent.mkdir(parents=True, exist_ok=True)
    file_path.write_text(data.content, encoding="utf-8")
    return {"ok": True, "path": str(file_path.resolve())}
@app.get("/api/fs/list")
def list_directory(path: str = ""):
    raw = path.strip().strip('"').strip("'")

    # 1. 如果传 "__drives__"，列出 Windows 盘符或根目录
    if raw == "__drives__":
        items = []
        if os.name == "nt":
            import string
            for letter in string.ascii_uppercase:
                drive = Path(f"{letter}:\\")
                if drive.exists():
                    items.append({
                        "name": f"{letter}:\\",
                        "path": str(drive),
                        "is_dir": True,
                    })
        else:
            items.append({"name": "/", "path": "/", "is_dir": True})
        return {"current": "__drives__", "parent": None, "items": items}

    # 2. 默认打开项目根目录
    target = Path(raw).expanduser() if raw else ROOT
    if not target.exists() or not target.is_dir():
        raise HTTPException(404, f"目录不存在: {target}")

    resolved = target.resolve()
    parent = str(resolved.parent) if resolved.parent != resolved else "__drives__"

    entries = []
    try:
        for child in resolved.iterdir():
            name = child.name
            if name.startswith(".") and name not in (".env", ".gitignore"):
                continue
            if name in ("__pycache__", "node_modules", ".git", ".venv", "venv"):
                continue
            try:
                is_dir = child.is_dir()
            except OSError:
                continue
            entries.append({
                "name": name,
                "path": str(child),
                "is_dir": is_dir,
            })
    except PermissionError:
        raise HTTPException(403, f"无权限访问目录: {resolved}")

    # 文件夹排在前面，按名称字母序排列
    entries.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))

    return {
        "current": str(resolved),
        "parent": parent,
        "items": entries,
    }


# ----------------------------
# PTY
# ----------------------------
class TerminalProcess:
    def __init__(self, rows: int = 24, cols: int = 80):
        self.closed = False
        rows = max(2, min(int(rows), 500))
        cols = max(2, min(int(cols), 1000))

        if os.name == "nt":
            from winpty import PtyProcess

            shell = os.environ.get(
                "WEB_TERMINAL_SHELL",
                os.environ.get("COMSPEC", "cmd.exe"),
            )

            # list 形式可避免含空格的可执行文件路径被错误拆分。
            self.process = PtyProcess.spawn(
                [shell],
                dimensions=(rows, cols),
            )
        else:
            import pty

            shell = os.environ.get(
                "WEB_TERMINAL_SHELL",
                os.environ.get("SHELL", "/bin/sh"),
            )

            pid, fd = pty.fork()

            if pid == 0:
                env = os.environ.copy()
                env["TERM"] = "xterm-256color"
                env["COLORTERM"] = "truecolor"

                try:
                    os.execvpe(shell, [shell, "-i"], env)
                except Exception as exc:
                    os.write(
                        2,
                        f"Shell startup failed: {exc}\r\n".encode(),
                    )
                    os._exit(1)

            self.pid = pid
            self.fd = fd
    def isalive(self) -> bool:
        if self.closed:
            return False
        if os.name == "nt":
            try:
                return bool(self.process.isalive())
            except Exception:
                return False
        try:
            pid, _ = os.waitpid(self.pid, os.WNOHANG)
            return pid == 0
        except ChildProcessError:
            return False

    def read(self):
        try:
            if os.name == "nt":
                return self.process.read(8192)

            return os.read(self.fd, 8192)

        except EOFError:
            return None

        except OSError as exc:
            if self.closed or not self.isalive():
                return None
            # 瞬时管道抖动且进程仍存活时，返回空串继续读取，不中断会话
            return ""

    def write(self, data: str):
        if self.closed:
            return

        if os.name == "nt":
            self.process.write(data)
        else:
            payload = data.encode("utf-8")

            while payload:
                written = os.write(self.fd, payload)
                payload = payload[written:]

    def resize(self, rows: int, cols: int):
        rows = max(2, min(int(rows), 500))
        cols = max(2, min(int(cols), 1000))

        if self.closed:
            return

        if os.name == "nt":
            self.process.setwinsize(rows, cols)
        else:
            import fcntl
            import struct
            import termios

            fcntl.ioctl(
                self.fd,
                termios.TIOCSWINSZ,
                struct.pack("HHHH", rows, cols, 0, 0),
            )

    def close(self):
        if self.closed:
            return

        self.closed = True

        if os.name == "nt":
            with suppress(Exception):
                self.process.close(force=True)
        else:
            with suppress(OSError):
                os.close(self.fd)

            with suppress(ProcessLookupError, PermissionError):
                os.kill(self.pid, signal.SIGHUP)

            pid = self.pid

            def reap():
                import time

                for _ in range(20):
                    try:
                        ended, _ = os.waitpid(pid, os.WNOHANG)
                        if ended:
                            return
                    except ChildProcessError:
                        return
                    time.sleep(0.1)

                with suppress(ProcessLookupError, PermissionError):
                    os.kill(pid, signal.SIGKILL)

                with suppress(ChildProcessError):
                    os.waitpid(pid, 0)

            import threading

            threading.Thread(target=reap, daemon=True).start()



@app.websocket("/ws/terminal")
async def terminal_socket(websocket: WebSocket):
    host = websocket.headers.get("host", "")
    origin = websocket.headers.get("origin", "")

    if not valid_host(host) or not valid_origin(origin, host):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    init_rows = websocket.query_params.get("rows", 24)
    init_cols = websocket.query_params.get("cols", 80)
    try:
        process = TerminalProcess(rows=init_rows, cols=init_cols)
    except Exception as exc:
        await websocket.send_json(
            {"type": "error", "message": f"无法启动 Shell：{exc}"}
        )
        await websocket.close()
        return

    async def pump_output():
        try:
            while not process.closed:
                data = await asyncio.to_thread(process.read)

                if data is None:
                    break

                if not data:
                    if not process.isalive():
                        break
                    await asyncio.sleep(0.005)
                    continue

                if isinstance(data, bytes):
                    await websocket.send_bytes(data)
                else:
                    await websocket.send_bytes(data.encode("utf-8", errors="replace"))
        except Exception:
            if not process.closed:
                import traceback
                print("[PTY output pump error]", flush=True)
                traceback.print_exc()
        finally:
            await asyncio.to_thread(process.close)
            with suppress(Exception):
                await websocket.close()


    output_task = asyncio.create_task(pump_output())

    try:
        while True:
            message = await websocket.receive_json()
            message_type = message.get("type")

            if message_type == "input":
                data = message.get("data", "")

                if isinstance(data, str) and len(data) <= 200_000:
                    await asyncio.to_thread(process.write, data)

            elif message_type == "resize":
                try:
                    rows = int(message.get("rows", 24))
                    cols = int(message.get("cols", 80))
                    await asyncio.to_thread(process.resize, rows, cols)
                except (TypeError, ValueError, OSError):
                    pass

    except Exception:
        pass
    finally:
        await asyncio.to_thread(process.close)
        output_task.cancel()

        with suppress(asyncio.CancelledError, Exception):
            await output_task


# ----------------------------
# 前端静态文件
# ----------------------------

@app.get("/")
def index():
    return FileResponse(FRONTEND / "index.html")


app.mount(
    "/static",
    StaticFiles(directory=FRONTEND),
    name="static",
)


if __name__ == "__main__":
    import uvicorn

    required = [
        VENDOR / "xterm.js",
        VENDOR / "xterm.css",
        VENDOR / "xterm-addon-fit.js",
        VENDOR / "xterm-addon-web-links.js",
    ]

    missing = [str(path) for path in required if not path.exists()]

    if missing:
        print("Missing frontend libraries. Run:")
        print("  python backend/main.py --vendor")
        raise SystemExit(1)

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8080,
        log_level="info",
        ws_ping_interval=30,
        ws_ping_timeout=60,
        ws_max_size=16 * 1024 * 1024,
    )
