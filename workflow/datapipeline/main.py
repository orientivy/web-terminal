import io
import os
import re
import sqlite3
from typing import Any, Dict, Optional

import pandas as pd
import uvicorn
import yaml
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy import create_engine, text
from fastapi.staticfiles import StaticFiles
import shutil  # 新增导入，用于保存前自动备份

class SaveTemplatesRequest(BaseModel):
    default_db: Dict[str, Any]
    templates: list

app = FastAPI(title="Web DB Query Tool")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

CONFIG_PATH = "templates.yaml"
current_engine = None


def init_demo_sqlite():
    """初始化演示用的 SQLite 数据库，方便开箱即用"""
    if not os.path.exists("demo.db"):
        conn = sqlite3.connect("demo.db")
        cur = conn.cursor()
        cur.execute("""
            CREATE TABLE orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_name TEXT, product TEXT, amount REAL, status TEXT, created_at TEXT
            )
        """)
        sample_orders = [
            (f"用户_{i}", f"高性能服务器节点-{i%5+1}", round(199.9 + i * 15.5, 2),
             ["paid", "pending", "cancelled"][i % 3], f"2026-12-{(i%28)+1:02d} 10:20:00")
            for i in range(1, 86)
        ]
        cur.executemany("INSERT INTO orders (user_name, product, amount, status, created_at) VALUES (?,?,?,?,?)", sample_orders)

        cur.execute("""
            CREATE TABLE sys_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                module TEXT, action TEXT, operator TEXT, ip TEXT, log_time TEXT
            )
        """)
        sample_logs = [
            (["认证中心", "订单服务", "报表引擎"][i % 3], f"执行操作_{i}", "admin", f"192.168.1.{i%250+1}", "2026-12-23 18:00:00")
            for i in range(1, 35)
        ]
        cur.executemany("INSERT INTO sys_logs (module, action, operator, ip, log_time) VALUES (?,?,?,?,?)", sample_logs)
        conn.commit()
        conn.close()


init_demo_sqlite()


class DBConfig(BaseModel):
    type: str
    host: Optional[str] = "127.0.0.1"
    port: Optional[int] = 3306
    user: Optional[str] = ""
    password: Optional[str] = ""
    database: str


class QueryRequest(BaseModel):
    template_id: str
    params: Dict[str, Any] = {}
    page: int = 1
    page_size: int = 20
    export_excel: bool = False


def load_yaml_config() -> dict:
    if not os.path.exists(CONFIG_PATH):
        raise FileNotFoundError(f"配置文件 {CONFIG_PATH} 不存在")
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def build_dynamic_sql(template: dict, user_params: dict):
    """根据前端传入的非空参数，动态保留或剔除 SQL 条件块 /*{param_name}*/"""
    raw_sql = template["sql"]
    param_defs = {p["name"]: p for p in template.get("params", [])}
    bind_params = {}

    lines = raw_sql.splitlines()
    final_lines = []

    for line in lines:
        match = re.search(r"/\*\{(\w+)\}\*/", line)
        if match:
            p_name = match.group(1)
            val = user_params.get(p_name)
            if val is not None and str(val).strip() != "":
                clean_line = re.sub(r"/\*\{\w+\}\*/", "", line)
                final_lines.append(clean_line)
                p_def = param_defs.get(p_name, {})
                if p_def.get("like"):
                    bind_params[p_name] = f"%{str(val).strip()}%"
                elif p_def.get("type") == "number":
                    bind_params[p_name] = float(val)
                else:
                    bind_params[p_name] = str(val).strip()
        else:
            final_lines.append(line)

    return "\n".join(final_lines), bind_params

app.mount("/js", StaticFiles(directory="js"), name="js")
@app.get("/")
def serve_index():

    return FileResponse("index.html")


@app.get("/api/templates")
def get_templates():
    try:
        cfg = load_yaml_config()
        return {"status": "ok", "data": cfg}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"YAML 解析失败: {str(e)}")
class SaveConfigRequest(BaseModel):
    yaml_content: str

@app.get("/api/templates/raw")
def get_raw_templates():
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            return {"status": "ok", "content": f.read()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取失败: {str(e)}")

@app.post("/api/templates/save")
def save_raw_templates(req: SaveConfigRequest):
    try:
        # 1. 先校验 YAML 语法是否合法，防止写入错误格式导致崩溃
        parsed = yaml.safe_load(req.yaml_content)
        if not isinstance(parsed, dict) or "templates" not in parsed:
            raise ValueError("YAML 必须包含顶层的 'templates' 列表")
        
        # 2. 写入文件
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            f.write(req.yaml_content)
        return {"status": "ok", "message": "模板配置保存成功"}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"YAML 格式校验失败: {str(e)}")
       
@app.post("/api/templates/save")
def save_templates(req: SaveTemplatesRequest):
    try:
        # 1. 保存前自动备份一份 templates.yaml.bak，防止误操作丢失
        if os.path.exists(CONFIG_PATH):
            shutil.copy2(CONFIG_PATH, f"{CONFIG_PATH}.bak")

        # 2. 组装标准配置结构并写入 YAML
        new_cfg = {
            "default_db": req.default_db,
            "templates": req.templates
        }
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            yaml.safe_dump(
                new_cfg,
                f,
                allow_unicode=True,
                sort_keys=False,
                default_flow_style=False,
                indent=2
            )
        return {"status": "ok", "message": "已成功保存到 templates.yaml"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 YAML 失败: {str(e)}")


@app.post("/api/connect")
def connect_db(cfg: DBConfig):
    global current_engine
    try:
        db_type = cfg.type.lower()
        if db_type == "sqlite":
            url = f"sqlite:///{cfg.database}"
        elif db_type == "mysql":
            url = f"mysql+pymysql://{cfg.user}:{cfg.password}@{cfg.host}:{cfg.port}/{cfg.database}?charset=utf8mb4"
        elif db_type == "postgresql":
            url = f"postgresql+psycopg2://{cfg.user}:{cfg.password}@{cfg.host}:{cfg.port}/{cfg.database}"
        else:
            raise ValueError(f"不支持的数据库类型: {cfg.type}")

        engine = create_engine(url, pool_pre_ping=True)
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        current_engine = engine
        return {"status": "ok", "message": f"已成功连接 ({db_type}: {cfg.database})"}
    except Exception as e:
        current_engine = None
        raise HTTPException(status_code=400, detail=f"连接失败: {str(e)}")


@app.post("/api/query")
def execute_query(req: QueryRequest):
    if current_engine is None:
        raise HTTPException(status_code=400, detail="请先在左上角连接数据库")

    cfg = load_yaml_config()
    tpl = next((t for t in cfg.get("templates", []) if t["id"] == req.template_id), None)
    if not tpl:
        raise HTTPException(status_code=404, detail="未找到指定的查询模板")

    sql_str, bind_params = build_dynamic_sql(tpl, req.params)

    try:
        with current_engine.connect() as conn:
            # 导出 Excel 模式：查询全量符合条件的数据
            if req.export_excel:
                result = conn.execute(text(sql_str), bind_params)
                columns = list(result.keys())
                rows = result.fetchall()
                df = pd.DataFrame(rows, columns=columns)

                output = io.BytesIO()
                with pd.ExcelWriter(output, engine="openpyxl") as writer:
                    df.to_excel(writer, index=False, sheet_name="查询结果")
                output.seek(0)
                headers = {"Content-Disposition": f'attachment; filename="export_{req.template_id}.xlsx"'}
                return StreamingResponse(
                    output,
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers=headers,
                )


            # 分页查询模式
            count_sql = f"SELECT COUNT(*) FROM ({sql_str}) AS sub_cnt"
            total = conn.execute(text(count_sql), bind_params).scalar() or 0

            offset = (req.page - 1) * req.page_size
            paged_sql = f"SELECT * FROM ({sql_str}) AS sub_page LIMIT :limit OFFSET :offset"
            paged_params = {**bind_params, "limit": req.page_size, "offset": offset}

            result = conn.execute(text(paged_sql), paged_params)
            columns = list(result.keys())
            rows = [dict(zip(columns, row)) for row in result.fetchall()]

            return {
                "status": "ok",
                "columns": columns,
                "rows": rows,
                "total": total,
                "page": req.page,
                "page_size": req.page_size,
            }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"查询执行出错: {str(e)}")


if __name__ == "__main__":
    uvicorn.run("main:app", host="127.0.0.1", port=8082, reload=True)
