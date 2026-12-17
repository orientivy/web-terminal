import os
import json
import time
import httpx
import pandas as pd
from io import StringIO
from contextlib import redirect_stdout
from jinja2 import Environment, BaseLoader
from openai import AsyncOpenAI
from sqlalchemy import create_engine, text

EXPORT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../exports"))
os.makedirs(EXPORT_DIR, exist_ok=True)


def render_template(template_str: str, context: dict) -> str:
    """使用 Jinja2 渲染模板，支持引用前面步骤的 output 和当前步 inputs"""
    if not template_str:
        return ""
    env = Environment(loader=BaseLoader())
    # 注册 json 解析过滤器，方便模板中处理结构化数据
    env.filters["from_json"] = lambda s: json.loads(s) if isinstance(s, str) else s
    tmpl = env.from_string(template_str)
    return tmpl.render(**context)


async def execute_action_stream(action: dict, rendered_text: str, context: dict):
    """
    统一动作执行生成器，yield 格式为: {"type": "chunk" | "done" | "error", "data": ...}
    """
    action_type = action.get("type", "llm")
    config = action.get("config", {})

    try:
        # 1. OpenAI / DeepSeek 兼容大模型流式调用
        if action_type == "llm":
            api_key = config.get("api_key") or os.getenv("OPENAI_API_KEY", "")
            base_url = config.get("base_url") or "https://deepseek.com"
            model = config.get("model") or "deepseek-chat"

            if not api_key:
                yield {"type": "error", "data": "未配置 API Key，请在步骤配置中填写或设置环境变量 OPENAI_API_KEY。"}
                return

            client = AsyncOpenAI(api_key=api_key, base_url=base_url)
            stream = await client.chat.completions.create(
                model=model,
                messages=[{"role": "user", "content": rendered_text}],
                stream=True,
            )
            full_text = ""
            async for chunk in stream:
                delta = chunk.choices[0].delta.content or ""
                if delta:
                    full_text += delta
                    yield {"type": "chunk", "data": delta}
            yield {"type": "done", "data": full_text}

        # 2. 执行本地 Python 代码
        elif action_type == "python":
            yield {"type": "chunk", "data": ">>> 正在执行本地 Python 脚本...\n"}
            stdout_buf = StringIO()
            local_env = {"context": context, "result": None}
            with redirect_stdout(stdout_buf):
                exec(rendered_text, {}, local_env)

            logs = stdout_buf.getvalue()
            res_val = local_env.get("result")
            if logs:
                yield {"type": "chunk", "data": logs + "\n"}

            final_out = (
                json.dumps(res_val, ensure_ascii=False, indent=2)
                if isinstance(res_val, (dict, list))
                else str(res_val if res_val is not None else logs)
            )
            yield {"type": "done", "data": final_out}

        # 3. 发送 HTTP 请求
        elif action_type == "http":
            method = config.get("method", "GET").upper()
            url = config.get("url", "").strip()
            headers_str = config.get("headers", "{}")
            headers = json.loads(headers_str) if headers_str.strip() else {}

            yield {"type": "chunk", "data": f">>> {method} {url}\n"}
            async with httpx.AsyncClient(timeout=30.0) as client:
                if method in ["POST", "PUT", "PATCH"]:
                    try:
                        json_body = json.loads(rendered_text)
                        resp = await client.request(method, url, headers=headers, json=json_body)
                    except json.JSONDecodeError:
                        resp = await client.request(method, url, headers=headers, content=rendered_text.encode("utf-8"))
                else:
                    resp = await client.request(method, url, headers=headers)

            yield {"type": "chunk", "data": f"<<< HTTP {resp.status_code}\n"}
            yield {"type": "done", "data": resp.text}

        # 4. SQLAlchemy 操作 MySQL 数据库
        elif action_type == "mysql":
            db_url = config.get("db_url", "").strip()
            if not db_url:
                yield {"type": "error", "data": "请填写 SQLAlchemy MySQL 连接字符串 (如 mysql+pymysql://user:pass@host:3306/db)"}
                return

            yield {"type": "chunk", "data": f">>> 执行 SQL:\n{rendered_text}\n"}
            engine = create_engine(db_url)
            with engine.begin() as conn:
                res = conn.execute(text(rendered_text))
                if res.returns_rows:
                    rows = [dict(row._mapping) for row in res.fetchall()]
                    out_json = json.dumps(rows, ensure_ascii=False, default=str, indent=2)
                    yield {"type": "chunk", "data": f"<<< 查询成功，返回 {len(rows)} 条记录。\n"}
                    yield {"type": "done", "data": out_json}
                else:
                    msg = f"执行成功，受影响行数: {res.rowcount}"
                    yield {"type": "chunk", "data": f"<<< {msg}\n"}
                    yield {"type": "done", "data": msg}

        # 5. 保存数据到 Excel 文件
        elif action_type == "excel":
            filename = config.get("filename", "").strip() or f"export_{int(time.time())}.xlsx"
            if not filename.endswith(".xlsx"):
                filename += ".xlsx"
            filepath = os.path.join(EXPORT_DIR, filename)

            yield {"type": "chunk", "data": f">>> 正在解析数据并写入 Excel: {filename}...\n"}
            try:
                parsed = json.loads(rendered_text)
                if isinstance(parsed, dict):
                    parsed = [parsed]
                df = pd.DataFrame(parsed)
            except Exception:
                # 若非 JSON 数组，按行拆分为单列文本保存
                lines = [line for line in rendered_text.splitlines() if line.strip()]
                df = pd.DataFrame({"content": lines})

            df.to_excel(filepath, index=False)
            download_url = f"/exports/{filename}"
            msg = f"Excel 导出成功！共 {len(df)} 行数据。\n下载链接: {download_url}"
            yield {"type": "chunk", "data": msg + "\n"}
            yield {"type": "done", "data": json.dumps({"file": filename, "url": download_url, "rows": len(df)}, ensure_ascii=False)}

        else:
            yield {"type": "error", "data": f"未知的操作类型: {action_type}"}

    except Exception as e:
        yield {"type": "error", "data": f"执行异常: {type(e).__name__} - {str(e)}"}
