import re
import html
import sys
import json
import webbrowser
from pathlib import Path
from http.server import HTTPServer, BaseHTTPRequestHandler
import markdown
import jieba
from bs4 import BeautifulSoup
from pygments.formatters import HtmlFormatter

# 1. 初始化词库（内置基础复合词 + 外挂 user_dict.txt）
USER_DICT_PATH = Path(__file__).parent / "user_dict.txt"

CUSTOM_WORDS = [
    "实时数仓", "离线数仓", "数据仓库", "数据湖", "湖仓一体", "数据中台",
    "流批一体", "流式计算", "增量同步", "全量同步", "数据血缘", "数据治理",
    "维度建模", "星型模型", "雪花模型", "宽表", "事实表", "维度表",
    "埋点数据", "数据倾斜", "背压机制", "水位线", "状态后端",
    "一键复制", "语法高亮", "代码块", "命令行", "环境变量", "存储过程",
]

for w in CUSTOM_WORDS:
    jieba.add_word(w, freq=100000)

if USER_DICT_PATH.exists():
    jieba.load_userdict(str(USER_DICT_PATH))

PYGMENTS_CSS = HtmlFormatter(style="default").get_style_defs(".codehilite")

CSS_STYLES = "\n".join([
    ":root {",
    "  --bg-color: #ffffff;",
    "  --text-primary: #242424;",
    "  --text-secondary: #6b6b6b;",
    "  --accent-color: #1a8917;",
    "  --highlight-bg: rgba(26, 137, 23, 0.12);",
    "  --border-color: #f2f2f2;",
    "  --code-bg: #f8f9fa;",
    "  --font-serif: Georgia, Cambria, 'Times New Roman', 'Noto Serif SC', 'Songti SC', serif;",
    "  --font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;",
    "  --font-mono: 'JetBrains Mono', 'Fira Code', Menlo, Monaco, Consolas, monospace;",
    "}",
    "* { box-sizing: border-box; margin: 0; padding: 0; }",
    "body {",
    "  background-color: var(--bg-color);",
    "  color: var(--text-primary);",
    "  font-family: var(--font-serif);",
    "  line-height: 1.85;",
    "  font-size: 20px;",
    "  -webkit-font-smoothing: antialiased;",
    "  -moz-osx-font-smoothing: grayscale;",
    "  padding-bottom: 120px;",
    "}",
    "#progress-bar {",
    "  position: fixed; top: 0; left: 0; height: 3px;",
    "  background: var(--accent-color); width: 0%; z-index: 1000;",
    "  transition: width 0.1s ease-out;",
    "}",
    ".top-bar {",
    "  position: sticky; top: 0;",
    "  background: rgba(255, 255, 255, 0.94);",
    "  backdrop-filter: blur(8px);",
    "  border-bottom: 1px solid var(--border-color);",
    "  padding: 12px 24px;",
    "  display: flex; justify-content: space-between; align-items: center;",
    "  z-index: 999; font-family: var(--font-sans); font-size: 14px; color: var(--text-secondary);",
    "}",
    ".toggle-btn {",
    "  display: inline-flex; align-items: center; gap: 6px;",
    "  padding: 6px 14px; border-radius: 20px;",
    "  border: 1px solid #e0e0e0; background: #fff; color: var(--text-primary);",
    "  cursor: pointer; font-size: 13px; font-weight: 500; transition: all 0.2s;",
    "}",
    ".toggle-btn.active {",
    "  border-color: var(--accent-color); color: var(--accent-color);",
    "  background: rgba(26, 137, 23, 0.05);",
    "}",
    ".article-container { max-width: 1360px; width: 92%; margin: 48px auto 0; padding: 0 24px; }",
    "h1, h2, h3, h4 {",
    "  font-family: var(--font-sans); font-weight: 700;",
    "  color: var(--text-primary); letter-spacing: -0.02em; line-height: 1.3;",
    "}",
    "h1 { font-size: 40px; margin-bottom: 20px; line-height: 1.2; }",
    ".article-meta {",
    "  font-family: var(--font-sans); font-size: 14px; color: var(--text-secondary);",
    "  margin-bottom: 40px; padding-bottom: 24px;",
    "  border-bottom: 1px solid var(--border-color); display: flex; gap: 16px;",
    "}",
    "h2 { font-size: 28px; margin-top: 52px; margin-bottom: 16px; }",
    "h3 { font-size: 22px; margin-top: 36px; margin-bottom: 12px; }",
    "p { margin-bottom: 28px; letter-spacing: 0.01em; word-break: break-word; }",
    "blockquote {",
    "  border-left: 3px solid var(--text-primary); padding-left: 20px;",
    "  margin: 32px 0; font-style: italic; color: #4a4a4a;",
    "}",
    "ul, ol { margin: 0 0 28px 28px; }",
    "li { margin-bottom: 10px; padding-left: 4px; }",
    "a {",
    "  color: inherit; text-decoration: underline;",
    "  text-decoration-color: rgba(36, 36, 36, 0.4);",
    "  text-underline-offset: 4px; transition: text-decoration-color 0.2s;",
    "}",
    "a:hover { text-decoration-color: var(--text-primary); }",
    ":not(pre) > code {",
    "  font-family: var(--font-mono); font-size: 0.85em;",
    "  background-color: var(--code-bg); padding: 3px 6px;",
    "  border-radius: 4px; color: #d63384; border: 1px solid #ececec;",
    "}",
    ".code-wrapper {",
    "  position: relative; margin: 32px 0;",
    "  border: 1px solid #e6e8eb; border-radius: 8px;",
    "  background-color: var(--code-bg); overflow: hidden;",
    "}",
    ".code-header {",
    "  display: flex; justify-content: space-between; align-items: center;",
    "  padding: 8px 16px; background-color: #f1f3f5;",
    "  border-bottom: 1px solid #e6e8eb;",
    "  font-family: var(--font-sans); font-size: 12px; color: var(--text-secondary);",
    "}",
    ".code-lang { font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: #555; }",
    ".copy-code-btn {",
    "  display: inline-flex; align-items: center; gap: 4px;",
    "  padding: 4px 10px; font-size: 12px; font-family: var(--font-sans);",
    "  color: #495057; background-color: #ffffff; border: 1px solid #d0d7de;",
    "  border-radius: 5px; cursor: pointer; transition: all 0.15s ease;",
    "}",
    ".copy-code-btn:hover { background-color: #f3f4f6; border-color: #bbc0c4; color: #242424; }",
    ".copy-code-btn.copied { border-color: var(--accent-color); color: var(--accent-color); background-color: rgba(26, 137, 23, 0.06); }",
    ".code-wrapper .codehilite { margin: 0; background: transparent; }",
    ".code-wrapper pre {",
    "  margin: 0; padding: 18px 20px; overflow-x: auto;",
    "  line-height: 1.55; font-family: var(--font-mono); font-size: 14.5px;",
    "  background: transparent !important;",
    "}",
    ".code-wrapper code { font-family: var(--font-mono); background: none; padding: 0; border: none; }",
    PYGMENTS_CSS,
    "table { width: 100%; border-collapse: collapse; margin: 32px 0; font-family: var(--font-sans); font-size: 16px; }",
    "th, td { border-bottom: 1px solid #e6e6e6; padding: 12px 16px; text-align: left; }",
    "th { font-weight: 600; background-color: #fafafa; }",
    "img { max-width: 100%; height: auto; display: block; margin: 36px auto; border-radius: 4px; }",
    "hr { border: none; text-align: center; margin: 48px 0; }",
    "hr::before { content: '...'; font-size: 28px; letter-spacing: 16px; color: var(--text-secondary); }",
    "body.seg-enabled .seg-word {",
    "  cursor: pointer; border-radius: 4px; padding: 1px 2px; margin: 0 -1px;",
    "  transition: background-color 0.15s ease, color 0.15s ease;",
    "}",
    "body.seg-enabled .seg-word:hover {",
    "  background-color: var(--highlight-bg); color: var(--accent-color);",
    "  box-shadow: 0 0 0 1px rgba(26, 137, 23, 0.25);",
    "}",
    "body.seg-enabled .seg-word:active { transform: scale(0.97); background-color: rgba(26, 137, 23, 0.25); }",
    "/* 划词添加词库悬浮气泡 */",

    "#dict-popover {",
    "  position: absolute; display: none; align-items: center; gap: 6px;",
    "  background: #242424; color: #ffffff; padding: 6px 12px;",
    "  border-radius: 20px; font-family: var(--font-sans); font-size: 13px;",
    "  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2); z-index: 2500;",
    "  cursor: pointer; user-select: none; transition: transform 0.12s ease, background 0.15s;",
    "}",
    "#dict-popover:hover { background: var(--accent-color); transform: translateY(-1px); }",
    "#copy-toast {",
    "  position: fixed; bottom: 36px; left: 50%;",
    "  transform: translateX(-50%) translateY(20px);",
    "  background: #242424; color: #ffffff; font-family: var(--font-sans);",
    "  font-size: 14px; padding: 10px 20px; border-radius: 24px;",
    "  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);",
    "  opacity: 0; pointer-events: none;",
    "  transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1); z-index: 2000;",
    "}",
    "#copy-toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }",
    "@media (max-width: 768px) {",
    "  body { font-size: 18px; }",
    "  h1 { font-size: 32px; }",
    "  h2 { font-size: 24px; }",
    "  .article-container { margin-top: 32px; }",
    "}"
])

JS_SCRIPT = "\n".join([
    "window.addEventListener('scroll', () => {",
    "  const scrollTop = window.scrollY;",
    "  const docHeight = document.documentElement.scrollHeight - window.innerHeight;",
    "  const progress = docHeight > 0 ? (scrollTop / docHeight) * 100 : 0;",
    "  document.getElementById('progress-bar').style.width = progress + '%';",
    "});",
    "const toggleBtn = document.getElementById('toggle-seg');",
    "toggleBtn.addEventListener('click', () => {",
    "  document.body.classList.toggle('seg-enabled');",
    "  const isEnabled = document.body.classList.contains('seg-enabled');",
    "  toggleBtn.classList.toggle('active', isEnabled);",
    "  toggleBtn.innerHTML = isEnabled ? '<span>✦ 分词复制：已开启</span>' : '<span>✧ 分词复制：已关闭</span>';",
    "});",
    "let toastTimer = null;",
    "function showToast(message) {",
    "  const toast = document.getElementById('copy-toast');",
    "  toast.textContent = message;",
    "  toast.classList.add('show');",
    "  clearTimeout(toastTimer);",
    "  toastTimer = setTimeout(() => { toast.classList.remove('show'); }, 2000);",
    "}",
    "async function copyToClipboard(text, toastMessage) {",
    "  try {",
    "    await navigator.clipboard.writeText(text);",
    "    showToast(toastMessage);",
    "  } catch (err) {",
    "    const textarea = document.createElement('textarea');",
    "    textarea.value = text;",
    "    textarea.style.position = 'fixed';",
    "    textarea.style.opacity = '0';",
    "    document.body.appendChild(textarea);",
    "    textarea.select();",
    "    document.execCommand('copy');",
    "    document.body.removeChild(textarea);",
    "    showToast(toastMessage);",
    "  }",
    "}",
        "function mergeNewWordInDOM(newWord) {",
    "  const container = document.querySelector('.article-container');",
    "  if (!container) return;",
    "  const normalizedTarget = newWord.replace(/\\s+/g, ' ').trim();",
    "  const blocks = container.querySelectorAll('p, li, blockquote, h1, h2, h3, h4, td, th');",
    "  blocks.forEach(block => {",
    "    if (block.closest('.code-wrapper')) return;",
    "    const children = Array.from(block.childNodes);",
    "    for (let i = 0; i < children.length; i++) {",
    "      let combined = '';",
    "      let matchedNodes = [];",
    "      for (let j = i; j < children.length; j++) {",
    "        const node = children[j];",
    "        if (node.nodeType === Node.ELEMENT_NODE && node.classList.contains('seg-word')) {",
    "          combined += node.textContent;",
    "          matchedNodes.push(node);",
    "        } else if (node.nodeType === Node.TEXT_NODE) {",
    "          combined += node.textContent;",
    "          matchedNodes.push(node);",
    "        } else {",
    "          break;",
    "        }",
    "        const normalizedCombined = combined.replace(/\\s+/g, ' ').trim();",
    "        if (normalizedCombined === normalizedTarget && matchedNodes.length >= 1) {",
    "          const hasMultipleOrDiff = matchedNodes.length > 1 || !(matchedNodes[0].nodeType === Node.ELEMENT_NODE && matchedNodes[0].classList.contains('seg-word'));",
    "          if (hasMultipleOrDiff) {",
    "            const newSpan = document.createElement('span');",
    "            newSpan.className = 'seg-word';",
    "            newSpan.textContent = newWord;",
    "            block.insertBefore(newSpan, matchedNodes[0]);",
    "            matchedNodes.forEach(n => n.remove());",
    "          }",
    "          break;",
    "        }",
    "        if (normalizedCombined.length > normalizedTarget.length) break;",
    "      }",
    "    }",
    "  });",
    "}",

    "const dictPopover = document.getElementById('dict-popover');",
    "let selectedPhrase = '';",
    "let ignoreNextClick = false;",
    "document.addEventListener('mouseup', (e) => {",
    "  if (e.target.closest('#dict-popover')) return;",
    "  setTimeout(() => {",
    "    const sel = window.getSelection();",
    "    const text = sel ? sel.toString().trim() : '';",
    "    const anchorNode = sel && sel.anchorNode ? (sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode) : null;",
    "    if (text && text.length >= 2 && text.length <= 20 && !text.includes('\\n') && anchorNode && anchorNode.closest('.article-container') && !anchorNode.closest('.code-wrapper')) {",
    "      selectedPhrase = text;",
    "      ignoreNextClick = true;",
    "      const range = sel.getRangeAt(0);",
    "      const rect = range.getBoundingClientRect();",
    "      dictPopover.textContent = '+ 加入词库: \"' + text + '\"';",
    "      dictPopover.style.display = 'inline-flex';",
    "      dictPopover.style.top = (window.scrollY + rect.top - 42) + 'px';",
    "      dictPopover.style.left = Math.max(12, window.scrollX + rect.left) + 'px';",
    "    } else {",
    "      dictPopover.style.display = 'none';",
    "      selectedPhrase = '';",
    "    }",
    "  }, 10);",
    "});",
    "dictPopover.addEventListener('mousedown', async (e) => {",
    "  e.preventDefault();",
    "  e.stopPropagation();",
    "  if (!selectedPhrase) return;",
    "  const wordToAdd = selectedPhrase;",
    "  dictPopover.style.display = 'none';",
    "  window.getSelection().removeAllRanges();",
    "  try {",
    "    const res = await fetch('/api/add-word', {",
    "      method: 'POST',",
    "      headers: { 'Content-Type': 'application/json' },",
    "      body: JSON.stringify({ word: wordToAdd })",
    "    });",
    "    const data = await res.json();",
    "    if (data.ok) {",
    "      mergeNewWordInDOM(wordToAdd);",
    "      copyToClipboard(wordToAdd, '已加入词库并复制: \"' + wordToAdd + '\"');",
    "    } else {",
    "      showToast('添加失败: ' + (data.error || '未知错误'));",
    "    }",
    "  } catch (err) {",
    "    showToast('当前为静态文件模式，请通过脚本启动本地服务以保存词库');",
    "  }",
    "});",
    "document.addEventListener('click', (e) => {",
    "  if (ignoreNextClick) {",
    "    ignoreNextClick = false;",
    "    return;",
    "  }",
    "  const copyBtn = e.target.closest('.copy-code-btn');",
    "  if (copyBtn) {",
    "    const wrapper = copyBtn.closest('.code-wrapper');",
    "    const preBlock = wrapper ? wrapper.querySelector('pre') : null;",
    "    if (preBlock) {",
    "      const codeText = preBlock.innerText;",
    "      copyToClipboard(codeText, '已复制完整代码块');",
    "      const originalHtml = copyBtn.innerHTML;",
    "      copyBtn.classList.add('copied');",
    "      copyBtn.innerHTML = '✓ 已复制';",
    "      setTimeout(() => {",
    "        copyBtn.classList.remove('copied');",
    "        copyBtn.innerHTML = originalHtml;",
    "      }, 1800);",
    "    }",
    "    return;",
    "  }",
    "  if (!document.body.classList.contains('seg-enabled')) return;",
    "  const target = e.target.closest('.seg-word');",
    "  if (target) {",
    "    const selection = window.getSelection().toString();",
    "    if (selection && selection.length > 0) return;",
    "    const word = target.textContent.trim();",
    "    if (word) {",
    "      copyToClipboard(word, '已复制: \"' + word + '\"');",
    "    }",
    "  }",
    "});"
])

PUNCTUATION_PATTERN = re.compile(r'^[\s\W_]+$', re.UNICODE)

LANG_ALIAS_MAP = {
    "cmd": ("bat", "CMD"),
    "bat": ("bat", "Batch / CMD"),
    "dos": ("bat", "CMD"),
    "shell": ("bash", "Shell"),
    "sh": ("bash", "Shell"),
    "bash": ("bash", "Bash"),
    "zsh": ("zsh", "Zsh"),
    "powershell": ("powershell", "PowerShell"),
    "ps1": ("powershell", "PowerShell"),
    "vba": ("vbnet", "VBA"),
    "vb": ("vbnet", "VB / VBA"),
    "vbscript": ("vbscript", "VBScript"),
    "mysql": ("mysql", "MySQL"),
    "sql": ("sql", "SQL"),
    "python": ("python", "Python"),
    "py": ("python", "Python"),
    "js": ("javascript", "JavaScript"),
    "javascript": ("javascript", "JavaScript"),
    "ts": ("typescript", "TypeScript"),
    "json": ("json", "JSON"),
    "html": ("html", "HTML"),
    "css": ("css", "CSS"),
}

def normalize_markdown_code_fences(md_text: str) -> str:
    lines = md_text.splitlines()
    normalized_lines = []
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            fence = stripped[:3]
            lang_part = stripped[3:].strip().lower()
            if lang_part and lang_part.isalnum():
                lexer_name, _ = LANG_ALIAS_MAP.get(lang_part, (lang_part, lang_part.upper()))
                normalized_lines.append(f"{fence}{lexer_name}")
                continue
        normalized_lines.append(line)
    return "\n".join(normalized_lines)

def enhance_code_blocks(soup: BeautifulSoup):
    for codehilite_div in soup.find_all("div", class_="codehilite"):
        lang_label = "CODE"
        classes = codehilite_div.get("class") or []
        for cls in classes:
            if cls.startswith("language-"):
                raw = cls.replace("language-", "").lower()
                _, lang_label = LANG_ALIAS_MAP.get(raw, (raw, raw.upper()))
                break

        wrapper = soup.new_tag("div", attrs={"class": "code-wrapper"})
        header = soup.new_tag("div", attrs={"class": "code-header"})

        lang_span = soup.new_tag("span", attrs={"class": "code-lang"})
        lang_span.string = lang_label

        copy_btn = soup.new_tag("button", attrs={"class": "copy-code-btn", "type": "button"})
        copy_btn.string = "复制代码"

        header.append(lang_span)
        header.append(copy_btn)

        codehilite_div.insert_before(wrapper)
        wrapper.append(header)
        wrapper.append(codehilite_div)

def get_all_custom_phrases() -> list:
    """汇总内存 CUSTOM_WORDS 与外挂 user_dict.txt 中的所有词条，按长度降序排列"""
    phrases = set(CUSTOM_WORDS)
    if USER_DICT_PATH.exists():
        for line in USER_DICT_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            # 兼容 "Apache Flink 100000" 格式：去掉末尾纯数字词频部分
            parts = line.rsplit(" ", 1)
            if len(parts) == 2 and parts[1].isdigit():
                phrases.add(parts[0].strip())
            else:
                phrases.add(line)
    # 按长度从长到短排序，确保 "Apache Flink SQL" 优先于 "Apache Flink" 匹配
    return sorted([p for p in phrases if p], key=len, reverse=True)


def segment_text_node(text: str, soup: BeautifulSoup) -> list:
    phrases = get_all_custom_phrases()
    if phrases:
        # 构造前置正则，优先锁定所有自定义词组（包括带空格的英文短语）
        pattern = re.compile("(" + "|".join(re.escape(p) for p in phrases) + ")")
        chunks = pattern.split(text)
    else:
        chunks = [text]

    phrase_set = set(phrases)
    nodes = []
    for chunk in chunks:
        if not chunk:
            continue
        # 命中自定义短语（如 "Apache Flink"），直接作为整体包裹，不再送入 jieba
        if chunk in phrase_set:
            span = soup.new_tag("span", attrs={"class": "seg-word"})
            span.string = chunk
            nodes.append(span)
            continue

        # 其余普通文本正常走 jieba 分词
        for token in jieba.cut(chunk, cut_all=False):
            if not token:
                continue
            if PUNCTUATION_PATTERN.match(token):
                nodes.append(token)
            else:
                span = soup.new_tag("span", attrs={"class": "seg-word"})
                span.string = token
                nodes.append(span)
    return nodes


def process_html_segmentation(raw_html: str) -> str:
    soup = BeautifulSoup(raw_html, "html.parser")
    enhance_code_blocks(soup)

    skip_tags = {"pre", "code", "script", "style", "a", "button"}
    text_nodes = []
    for element in soup.find_all(string=True):
        if any(parent.name in skip_tags for parent in element.parents):
            continue
        if any("code-wrapper" in (parent.get("class") or []) for parent in element.parents if parent.name == "div"):
            continue
        if element.strip():
            text_nodes.append(element)

    for text_node in text_nodes:
        new_nodes = segment_text_node(str(text_node), soup)
        for node in new_nodes:
            text_node.insert_before(node)
        text_node.extract()

    return str(soup)

def build_full_html(title: str, content: str) -> str:
    return "\n".join([
        "<!DOCTYPE html>",
        '<html lang="zh-CN">',
        "<head>",
        '<meta charset="UTF-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
        f"<title>{html.escape(title)}</title>",
        "<style>",
        CSS_STYLES,
        "</style>",
        "</head>",
        '<body class="seg-enabled">',
        '<div id="progress-bar"></div>',
        '<div class="top-bar">',
        "  <span>点击词语一键复制 · 鼠标划选多个词可「+ 加入词库」</span>",
        '  <button id="toggle-seg" class="toggle-btn active" title="开启或关闭点击分词复制">',
        "    <span>✦ 分词复制：已开启</span>",
        "  </button>",
        "</div>",
        '<main class="article-container">',
        content,
        "</main>",
        '<div id="dict-popover"></div>',
        '<div id="copy-toast"></div>',
        "<script>",
        JS_SCRIPT,
        "</script>",
        "</body>",
        "</html>"
    ])
def convert_markdown_to_medium_html(md_text: str, output_path: str = "output.html") -> str:
    title = "Medium Style Reader"
    for line in md_text.splitlines():
        if line.startswith("# "):
            title = line[2:].strip()
            break

    word_count = len(re.sub(r'\s+', '', md_text))
    read_minutes = max(1, round(word_count / 350))
    normalized_md = normalize_markdown_code_fences(md_text)

    md = markdown.Markdown(
        extensions=["extra", "codehilite", "toc", "sane_lists", "smarty"],
        extension_configs={
            "codehilite": {
                "css_class": "codehilite",
                "guess_lang": True,
                "use_pygments": True,
            }
        }
    )
    raw_html = md.convert(normalized_md)

    soup = BeautifulSoup(raw_html, "html.parser")
    first_h1 = soup.find("h1")
    if first_h1:
        meta_div = soup.new_tag("div", attrs={"class": "article-meta"})
        meta_div.string = f"预计阅读时间 {read_minutes} 分钟  ·  约 {word_count} 字"
        first_h1.insert_after(meta_div)

    segmented_html = process_html_segmentation(str(soup))
    final_html = build_full_html(title=title, content=segmented_html)
    Path(output_path).write_text(final_html, encoding="utf-8")
    print(f"转换成功！已生成：{Path(output_path).resolve()}")
    return final_html


def save_word_to_user_dict(new_word: str):
    new_word = new_word.strip()
    if not new_word:
        return
    jieba.add_word(new_word, freq=100000)
    existing = set()
    if USER_DICT_PATH.exists():
        for line in USER_DICT_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.rsplit(" ", 1)
            word_part = parts[0].strip() if (len(parts) == 2 and parts[1].isdigit()) else line
            existing.add(word_part)
    if new_word not in existing:
        with USER_DICT_PATH.open("a", encoding="utf-8") as f:
            f.write(f"{new_word} 100000\n")
        print(f"[词库更新] 已添加自定义词：{new_word} -> {USER_DICT_PATH.name}")



def start_reader_server(html_content: str):
    class ReaderHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_GET(self):
            if self.path == "/" or self.path.startswith("/index"):
                body = html_content.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_error(404)

        def do_POST(self):
            if self.path == "/api/add-word":
                length = int(self.headers.get("Content-Length", 0))
                raw_body = self.rfile.read(length).decode("utf-8")
                try:
                    payload = json.loads(raw_body)
                    word = payload.get("word", "").strip()
                    if not word or len(word) > 30:
                        raise ValueError("词条长度不合法")
                    save_word_to_user_dict(word)
                    resp = json.dumps({"ok": True, "word": word}).encode("utf-8")
                    self.send_response(200)
                except Exception as e:
                    resp = json.dumps({"ok": False, "error": str(e)}).encode("utf-8")
                    self.send_response(400)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(resp)))
                self.end_headers()
                self.wfile.write(resp)
            else:
                self.send_error(404)

    server = HTTPServer(("127.0.0.1", 0), ReaderHandler)
    port = server.server_address[1]
    url = f"http://127.0.0.1:{port}/"
    print(f"本地阅读与词库服务已启动：{url}")
    print("提示：阅读完毕后在 CMD 窗口按 Ctrl + C 即可关闭服务。")
    webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已关闭。")
        server.server_close()


if __name__ == "__main__":
    if len(sys.argv) > 1:
        input_file = Path(sys.argv[1])
        if not input_file.exists():
            print(f"找不到文件：{input_file}")
            sys.exit(1)
        out_file = input_file.with_suffix(".html")
        rendered_html = convert_markdown_to_medium_html(input_file.read_text(encoding="utf-8"), str(out_file))
        start_reader_server(rendered_html)
    else:
        print("=" * 55)
        print("请粘贴或输入 Markdown（留一个空行再回车即开始转换）：")
        print("=" * 55)

        lines = []
        prev_blank = False
        try:
            while True:
                line = sys.stdin.readline()
                if line == "":
                    break
                stripped = line.rstrip("\r\n")
                if stripped == "":
                    if prev_blank:
                        break
                    prev_blank = True
                    lines.append("")
                else:
                    prev_blank = False
                    lines.append(stripped)
        except KeyboardInterrupt:
            print("\n已取消输入。")
            sys.exit(0)

        md_content = "\n".join(lines).strip()
        if not md_content:
            print("未检测到任何输入内容，程序退出。")
            sys.exit(0)

        output_path = Path("medium_output.html")
        rendered_html = convert_markdown_to_medium_html(md_content, str(output_path))
        start_reader_server(rendered_html)
