import asyncio
import json
import os
import re
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

import openpyxl
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from pipeline import (
    SqlTemplate,
    TemplateVar,
    execute_template_and_export,
    import_excel_to_mysql,
    parse_sql_template,
    strip_first_row_to_work,
    validate_identifier,
)

# ==========================================
# 1. 目录与配置
# ==========================================
ROOT_DIR = Path(__file__).resolve().parent
STATIC_DIR = ROOT_DIR / "static"
WORK_DIR = ROOT_DIR / "work"
OUTPUT_DIR = ROOT_DIR / "outputs"
SQL_TEMPLATES_DIR = ROOT_DIR / "templates_sql"
XLSX_TEMPLATES_DIR = ROOT_DIR / "templates_xlsx"

for d in (STATIC_DIR, WORK_DIR, OUTPUT_DIR, SQL_TEMPLATES_DIR, XLSX_TEMPLATES_DIR):
    d.mkdir(parents=True, exist_ok=True)


def get_downloads_dir() -> Path:
    env_dir = os.getenv("WATCH_DIR", "").strip()
    target = (
        Path(env_dir).expanduser().resolve()
        if env_dir
        else (Path.home() / "Downloads").resolve()
    )
    if not target.exists() or not target.is_dir():
        raise RuntimeError(f"下载目录不存在或不是文件夹：{target}")
    return target


BASE_DIR = get_downloads_dir()
MYSQL_URL = os.getenv(
    "MYSQL_URL",
    "mysql+pymysql://root:123456@127.0.0.1:3306/app_db?charset=utf8mb4",
)
MOCK_DB = os.getenv("MOCK_DB", "true").lower() == "true"
IGNORED_SUFFIXES = (".crdownload", ".part", ".tmp", ".download")

sample_sql = SQL_TEMPLATES_DIR / "monthly_reconcile.sql.txt"
if not sample_sql.exists():
    sample_sql.write_text(
        "\n".join([
            "-- @title 月度对账报表",
            "-- @desc 结合导入的 Excel 表与业务条件生成导出报表",
            "-- @var start_date | 开始日期 | 2026-12-01",
            "-- @var end_date   | 结束日期 | 2026-12-31",
            "-- @var channel    | 渠道编码 | ONLINE",
            "-- @output_sheet Sheet1",
            "-- @start_row    2",
            "SELECT biz_id, amount, :channel AS channel",
            "FROM {{imported_table}}",
            "WHERE created_at >= :start_date AND created_at < :end_date;",
        ]),
        encoding="utf-8",
    )

# ==========================================
# 2. 单人会话 + 手动步进循环状态
# ==========================================
SESSION: Optional[dict] = None
LOG_QUEUES: List[asyncio.Queue] = []
RUN_LOCK = asyncio.Lock()

LOOP_STATE: Dict[str, Any] = {
    "active": True,   # True: 完成后自动进下一轮；False: 用户主动退出循环
    "round": 0,       # 当前第几轮
}


class ImportStepRequest(BaseModel):
    index: int = Field(..., ge=0)
    target_table: str = Field(..., min_length=1, max_length=64)
    template_name: str = Field(..., min_length=1)
    if_exists: str = Field(default="replace")


class QueryExportRequest(BaseModel):
    vars: Dict[str, Any] = Field(default_factory=dict)
    xlsx_template_name: Optional[str] = None
    output_filename: Optional[str] = None


def safe_template_path(base: Path, name: str) -> Path:
    cleaned = Path(name).name
    if cleaned != name or cleaned in ("", ".", ".."):
        raise HTTPException(status_code=400, detail="非法模板文件名")
    target = (base.resolve() / cleaned).resolve()
    if target.parent != base.resolve() or not target.exists():
        raise HTTPException(status_code=404, detail=f"模板不存在：{name}")
    return target


def safe_output_path(filename: Optional[str], fallback: str = "report_result.xlsx") -> Path:
    raw = (filename or fallback).strip()
    cleaned = re.sub(r"[^A-Za-z0-9_.\-\u4e00-\u9fff]", "_", Path(raw).name)
    if not cleaned:
        cleaned = fallback
    if not cleaned.lower().endswith(".xlsx"):
        cleaned += ".xlsx"
    target = (OUTPUT_DIR.resolve() / cleaned).resolve()
    if target.parent != OUTPUT_DIR.resolve():
        raise HTTPException(status_code=400, detail="非法输出文件名")
    return target


def scan_files() -> List[dict]:
    items: List[dict] = []
    candidates = sorted(
        [
            p for p in BASE_DIR.iterdir()
            if p.is_file()
            and not p.name.startswith(".")
            and not p.name.lower().endswith(IGNORED_SUFFIXES)
        ],
        key=lambda p: p.name.lower(),
    )
    for idx, p in enumerate(candidates):
        try:
            st = p.stat()
        except OSError:
            continue
        items.append({
            "index": idx,
            "name": p.name,
            "size": st.st_size,
            "mtime": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        })
    return items


def list_templates() -> dict:
    sql_templates = sorted([p.name for p in SQL_TEMPLATES_DIR.iterdir() if p.is_file()])
    xlsx_templates = sorted([
        p.name for p in XLSX_TEMPLATES_DIR.iterdir()
        if p.is_file() and p.suffix.lower() == ".xlsx"
    ])
    return {"sql_templates": sql_templates, "xlsx_templates": xlsx_templates}


async def emit_log(level: str, message: str, extra: Optional[dict] = None) -> None:
    entry = {
        "time": datetime.now().strftime("%H:%M:%S"),
        "level": level,
        "message": message,
        **(extra or {}),
    }
    if SESSION is not None:
        SESSION["logs"].append(entry)
    for q in list(LOG_QUEUES):
        await q.put(entry)


def _start_next_round_session(keep_logs: bool = True) -> dict:
    global SESSION
    LOOP_STATE["active"] = True
    LOOP_STATE["round"] += 1
    prev_logs = SESSION["logs"] if (keep_logs and SESSION) else []
    prev_output = SESSION.get("output_path") if SESSION else None
    prev_result = SESSION.get("result") if SESSION else None

    SESSION = {
        "round": LOOP_STATE["round"],
        "status": "WAITING_SELECTION",
        "files": scan_files(),
        "templates": list_templates(),
        "selected_file": None,
        "imported_table": None,
        "sql_template": None,
        "output_path": prev_output,
        "result": prev_result,
        "logs": prev_logs,
    }
    return SESSION


@asynccontextmanager
async def lifespan(app: FastAPI):
    _start_next_round_session(keep_logs=False)
    yield
    LOG_QUEUES.clear()


app = FastAPI(title="下载目录步进循环 ETL 控制台", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/", response_class=HTMLResponse)
def index() -> str:
    return (STATIC_DIR / "index.html").read_text(encoding="utf-8")


@app.get("/api/meta")
def meta() -> dict:
    return {
        "downloads_dir": str(BASE_DIR),
        "mock_db": MOCK_DB,
        "loop": LOOP_STATE,
        **list_templates(),
    }


@app.get("/api/session")
def get_session() -> dict:
    if SESSION is None:
        _start_next_round_session(keep_logs=False)
    return {
        "loop": LOOP_STATE,
        "session": SESSION,
    }


@app.post("/api/loop/restart")
async def restart_loop() -> dict:
    if RUN_LOCK.locked():
        raise HTTPException(status_code=409, detail="当前步骤正在执行中")
    LOOP_STATE["round"] = 0
    sess = _start_next_round_session(keep_logs=False)
    await emit_log("INFO", f"循环已开启，进入第 {sess['round']} 轮（扫描 {len(sess['files'])} 个文件）")
    return {"loop": LOOP_STATE, "session": sess}


@app.post("/api/loop/exit")
async def exit_loop() -> dict:
    LOOP_STATE["active"] = False
    if SESSION is not None:
        SESSION["status"] = "EXITED"
    await emit_log("DONE", "你已主动退出循环，本轮结束后不会再自动开启下一轮。")
    return {"loop": LOOP_STATE}


@app.get("/api/session/stream")
async def stream_logs():
    history = list(SESSION["logs"]) if SESSION else []
    queue: asyncio.Queue = asyncio.Queue()
    LOG_QUEUES.append(queue)

    async def event_generator():
        try:
            for item in history:
                yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"
            while True:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=20.0)
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            if queue in LOG_QUEUES:
                LOG_QUEUES.remove(queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _do_import_step(req: ImportStepRequest) -> None:
    async with RUN_LOCK:
        if SESSION is None:
            return
        files = SESSION["files"]
        if req.index < 0 or req.index >= len(files):
            SESSION["status"] = "FAILED"
            await emit_log("ERROR", "文件编号越界，请重新扫描")
            return

        src_file = BASE_DIR / files[req.index]["name"]
        SESSION["selected_file"] = src_file.name
        SESSION["status"] = "RUNNING"

        try:
            safe_table = validate_identifier(req.target_table.strip(), "target_table")
            tpl_path = safe_template_path(SQL_TEMPLATES_DIR, req.template_name)

            await emit_log("INFO", f"[第 {LOOP_STATE['round']} 轮] 1/3 复制并删除首行：{src_file.name}")
            cleaned_file = await asyncio.to_thread(strip_first_row_to_work, src_file, WORK_DIR)

            await emit_log("INFO", f"[第 {LOOP_STATE['round']} 轮] 2/3 导入 MySQL 表 `{safe_table}`...")
            if MOCK_DB:
                await asyncio.sleep(0.4)
                imported_rows = 25
            else:
                imported_rows = await asyncio.to_thread(
                    import_excel_to_mysql,
                    cleaned_file,
                    MYSQL_URL,
                    safe_table,
                    req.if_exists,
                )
            await emit_log("INFO", f"MySQL 导入完成（{imported_rows} 行）")

            await emit_log("INFO", f"[第 {LOOP_STATE['round']} 轮] 3/3 解析 SQL 模板：{tpl_path.name}")
            parsed: SqlTemplate = await asyncio.to_thread(parse_sql_template, tpl_path)

            SESSION["imported_table"] = safe_table
            SESSION["sql_template"] = asdict(parsed)
            SESSION["status"] = "WAITING_TEMPLATE_VARS"
            await emit_log("INFO", f"请填写模板「{parsed.title}」变量并点击导出")
        except Exception as exc:
            SESSION["status"] = "FAILED"
            await emit_log("ERROR", f"导入阶段失败：{exc}")


@app.post("/api/session/import-step")
async def session_import_step(req: ImportStepRequest) -> dict:
    if SESSION is None:
        raise HTTPException(status_code=404, detail="会话未初始化")
    if RUN_LOCK.locked():
        raise HTTPException(status_code=409, detail="当前步骤正在执行")
    asyncio.create_task(_do_import_step(req))
    return {"accepted": True}


async def _do_query_export(req: QueryExportRequest) -> None:
    async with RUN_LOCK:
        if SESSION is None:
            return
        tpl_dict = SESSION.get("sql_template")
        imported_table = SESSION.get("imported_table")
        if not tpl_dict or not imported_table:
            SESSION["status"] = "FAILED"
            await emit_log("ERROR", "缺少已解析的 SQL 模板或导入表名")
            return

        SESSION["status"] = "RUNNING"

        try:
            parsed = SqlTemplate(
                title=tpl_dict["title"],
                description=tpl_dict["description"],
                variables=[TemplateVar(**v) for v in tpl_dict["variables"]],
                output_sheet=tpl_dict["output_sheet"],
                start_row=tpl_dict["start_row"],
                sql=tpl_dict["sql"],
            )
            output_path = safe_output_path(req.output_filename)
            xlsx_tpl_path: Optional[Path] = None
            if req.xlsx_template_name:
                xlsx_tpl_path = safe_template_path(XLSX_TEMPLATES_DIR, req.xlsx_template_name)

            await emit_log("INFO", f"[第 {LOOP_STATE['round']} 轮] 执行 SQL 并写入 Excel...")
            if MOCK_DB:
                await asyncio.sleep(0.5)
                wb = openpyxl.load_workbook(xlsx_tpl_path) if xlsx_tpl_path else openpyxl.Workbook()
                ws = wb[parsed.output_sheet] if parsed.output_sheet in wb.sheetnames else wb.active
                sample_rows = [
                    ["BIZ-001", 1280.50, req.vars.get("channel", "ONLINE")],
                    ["BIZ-002", 640.00, req.vars.get("channel", "ONLINE")],
                ]
                for idx, r in enumerate(sample_rows):
                    for c_idx, val in enumerate(r, start=1):
                        ws.cell(row=parsed.start_row + idx, column=c_idx, value=val)
                wb.save(output_path)
                exported_rows = len(sample_rows)
            else:
                if not xlsx_tpl_path:
                    raise ValueError("正式模式下必须指定 Excel 导出模板")
                exported_rows = await asyncio.to_thread(
                    execute_template_and_export,
                    MYSQL_URL,
                    parsed,
                    imported_table,
                    req.vars,
                    xlsx_tpl_path,
                    output_path,
                )

            SESSION["output_path"] = str(output_path)
            SESSION["result"] = {"rows": exported_rows, "file_name": output_path.name}
            await emit_log("DONE", f"[第 {LOOP_STATE['round']} 轮] 导出完成（{exported_rows} 行）：{output_path.name}")

            # 关键差异：最后一步完成后，若未主动退出，直接进入下一轮
            if LOOP_STATE["active"]:
                next_sess = _start_next_round_session(keep_logs=True)
                await emit_log(
                    "INFO",
                    f"自动进入第 {next_sess['round']} 轮，已重新扫描下载目录（共 {len(next_sess['files'])} 个文件）",
                    extra={"next_round": True},
                )
            else:
                SESSION["status"] = "EXITED"
        except Exception as exc:
            SESSION["status"] = "FAILED"
            await emit_log("ERROR", f"查数或导出失败：{exc}")


@app.post("/api/session/query-export")
async def session_query_export(req: QueryExportRequest) -> dict:
    if SESSION is None:
        raise HTTPException(status_code=404, detail="会话未初始化")
    if RUN_LOCK.locked():
        raise HTTPException(status_code=409, detail="当前步骤正在执行")
    asyncio.create_task(_do_query_export(req))
    return {"accepted": True}


@app.get("/api/session/download")
def download_report():
    if SESSION is None or not SESSION.get("output_path"):
        raise HTTPException(status_code=404, detail="暂无可下载的报表")
    path = Path(SESSION["output_path"])
    if not path.exists():
        raise HTTPException(status_code=404, detail="报表文件已丢失")
    return FileResponse(
        path=path,
        filename=path.name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        reload=False,
    )