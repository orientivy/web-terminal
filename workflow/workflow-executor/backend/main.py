import os
import json
from typing import Any, Dict, List
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from executors import render_template, execute_action_stream, EXPORT_DIR

app = FastAPI(title="GeekFlow Interactive Workflow Executor")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.abspath(os.path.join(BASE_DIR, "../frontend"))
DATA_FILE = os.path.abspath(os.path.join(BASE_DIR, "../workflows.json"))

# 挂载前端静态资源与 Excel 导出目录
app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")
app.mount("/exports", StaticFiles(directory=EXPORT_DIR), name="exports")


# 默认初始工作流示例
DEFAULT_WORKFLOWS = [
    {
        "id": "wf_demo_1",
        "name": "数据清洗与智能分析流",
        "steps": [
            {
                "uid": "node_init",
                "title": "生成模拟业务数据 (Python)",
                "inputs": [
                    {"name": "count", "label": "生成记录条数", "type": "text", "default": "5"}
                ],
                "template": "import random\nitems = ['服务器A', '数据库B', '网关C']\nresult = [{'node': random.choice(items), 'cpu': random.randint(20, 98), 'status': 'OK'} for _ in range({{ count }})]\nprint(f'已生成 {len(result)} 条监控数据')",
                "action": {"type": "python", "config": {}}
            },
            {
                "uid": "node_llm",
                "title": "AI 异常分析报告 (LLM)",
                "inputs": [
                    {"name": "focus", "label": "重点关注指标", "type": "select", "options": ["高CPU负载节点", "整体稳定性评估"], "default": "高CPU负载节点"}
                ],
                "template": "以下是系统监控 JSON 数据：\n{{ node_init.output }}\n\n请重点围绕【{{ focus }}】给出简短的运维排查建议。",
                "action": {
                    "type": "llm",
                    "config": {
                        "base_url": "https://deepseek.com",
                        "model": "deepseek-chat",
                        "api_key": ""
                    }
                }
            },
            {
                "uid": "node_excel",
                "title": "原始数据归档至 Excel",
                "inputs": [],
                "template": "{{ node_init.output }}",
                "action": {
                    "type": "excel",
                    "config": {"filename": "monitor_report.xlsx"}
                }
            }
        ]
    }
]


def load_workflows() -> List[Dict[str, Any]]:
    if not os.path.exists(DATA_FILE):
        save_workflows(DEFAULT_WORKFLOWS)
        return DEFAULT_WORKFLOWS
    with open(DATA_FILE, "r", encoding="utf-8") as f:
        return json.load(f)


def save_workflows(data: List[Dict[str, Any]]):
    with open(DATA_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


class StepExecuteRequest(BaseModel):
    step: Dict[str, Any]
    inputs: Dict[str, Any]
    context: Dict[str, Any]


@app.get("/")
async def index():
    return FileResponse(os.path.join(FRONTEND_DIR, "index.html"))


@app.get("/api/workflows")
async def get_workflows():
    return load_workflows()


@app.post("/api/workflows")
async def update_workflows(workflows: List[Dict[str, Any]]):
    save_workflows(workflows)
    return {"status": "saved"}


@app.post("/api/execute_step")
async def execute_step(req: StepExecuteRequest):
    # 合并当前步骤输入与历史上下文供 Jinja2 渲染
    render_ctx = {**req.context, **req.inputs}

    async def event_generator():
        try:
            rendered_prompt = render_template(req.step.get("template", ""), render_ctx)
            # 先将渲染后的真实指令推送给前端终端预览
            yield f"data: {json.dumps({'type': 'rendered', 'data': rendered_prompt}, ensure_ascii=False)}\n\n"

            async for event in execute_action_stream(req.step.get("action", {}), rendered_prompt, render_ctx):
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'type': 'error', 'data': f'模板渲染失败: {str(e)}'}, ensure_ascii=False)}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=9000, reload=True)
