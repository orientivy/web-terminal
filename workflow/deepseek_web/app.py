import os
import re
import json
import edge_tts
from fastapi import FastAPI, Query
from fastapi.responses import HTMLResponse, StreamingResponse, Response
from pydantic import BaseModel
from openai import OpenAI

app = FastAPI()

# 优先从环境变量读取 API Key，请替换为你的新 Key
API_KEY = os.getenv("DEEPSEEK_API_KEY", "sk-你的新DeepSeek_API_Key")

client = OpenAI(
    api_key="sk-cde5a44844e74c8382c8e2c84cbcb4be",
    base_url="https://api.deepseek.com"
)
class ChatRequest(BaseModel):
    messages: list
    model: str = "deepseek-chat"

@app.get("/", response_class=HTMLResponse)
async def serve_index():
    with open("index.html", "r", encoding="utf-8") as f:
        return f.read()

@app.post("/api/chat")
async def chat_stream(req: ChatRequest):
    def generate():
        try:
            response = client.chat.completions.create(
                model=req.model,
                messages=req.messages,
                stream=True
            )
            for chunk in response:
                content = chunk.choices[0].delta.content
                if content:
                    yield content
        except Exception as e:
            yield f"\n[请求出错: {str(e)}]"

    return StreamingResponse(generate(), media_type="text/plain; charset=utf-8")
@app.get("/api/tts")
async def text_to_speech(
    text: str = Query(..., max_length=200),
    voice: str = Query("en-US-AriaNeural", max_length=60)
):
    # 若文本包含中文且当前选的是英文发音人，自动切为中文自然女声；否则使用用户指定的微软发音人
    if re.search(r"[\u4e00-\u9fff]", text) and not voice.startswith("zh-"):
        target_voice = "zh-CN-XiaoxiaoNeural"
    else:
        target_voice = voice

    communicate = edge_tts.Communicate(text, voice=target_voice)
    audio_bytes = bytearray()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio_bytes.extend(chunk["data"])
    return Response(content=bytes(audio_bytes), media_type="audio/mpeg")
@app.get("/api/dict")
async def lookup_word_with_deepseek(word: str = Query(..., max_length=60)):
    prompt = f"""请作为专业英语词典，为英文单词 "{word}" 生成精炼、地道的双语词典卡片数据，严格返回如下 JSON 格式（不要输出任何额外文字）：
{{
  "word": "{word}",
  "phonetic": "/美式音标/",
  "meanings": [
    {{"pos": "词性缩写(如 n. / v. / adj.)", "zh": "精准中文释义（多个义项用分号隔开）"}}
  ],
  "collocation": "1~2个最核心的常见搭配或词根助记（简短中文说明）",
  "example_en": "一句地道自然的英文例句",
  "example_zh": "例句对应的流畅中文翻译"
}}"""
    try:
        response = client.chat.completions.create(
            model="deepseek-chat",
            messages=[{"role": "user", "content": prompt}],
            response_format={"type": "json_object"},
            temperature=0.3,
            max_tokens=300
        )
        data = json.loads(response.choices[0].message.content)
        return data
    except Exception as e:
        return {"error": str(e)}
        
if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8090)
