import re
import html
import sys
import subprocess
import tempfile
import webbrowser
from pathlib import Path
import jieba
import fitz
from bs4 import BeautifulSoup

# 1. 加载自定义词库
USER_DICT_PATH = Path(__file__).parent / "user_dict.txt"
CUSTOM_WORDS = [
    "实时数仓", "离线数仓", "数据仓库", "数据湖", "湖仓一体",
    "概率密度函数", "最大似然估计", "梯度下降", "线性回归", "特征值",
    "拉格朗日乘数法", "傅里叶变换", "泰勒展开", "偏导数", "协方差矩阵",
]

for w in CUSTOM_WORDS:
    jieba.add_word(w, freq=100000)

if USER_DICT_PATH.exists():
    jieba.load_userdict(str(USER_DICT_PATH))

CSS_STYLES = "\n".join([
    ":root {",
    "  --bg-color: #ffffff;",
    "  --text-primary: #242424;",
    "  --text-secondary: #6b6b6b;",
    "  --accent-color: #1a8917;",
    "  --highlight-bg: rgba(26, 137, 23, 0.12);",
    "  --border-color: #ececec;",
    "  --math-bg: #f8f9fa;",
    "  --font-serif: Georgia, Cambria, 'Times New Roman', 'Noto Serif SC', 'Songti SC', serif;",
    "  --font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;",
    "  --font-mono: 'JetBrains Mono', 'Fira Code', Menlo, Monaco, Consolas, monospace;",
    "}",
    "* { box-sizing: border-box; margin: 0; padding: 0; }",
    "body {",
    "  background-color: var(--bg-color);",
    "  color: var(--text-primary);",
    "  font-family: var(--font-serif);",
    "  line-height: 1.9;",
    "  font-size: 20px;",
    "  -webkit-font-smoothing: antialiased;",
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
    "  color: var(--text-primary); letter-spacing: -0.02em; line-height: 1.35;",
    "}",
    "h1 { font-size: 38px; margin-bottom: 16px; }",
    ".article-meta {",
    "  font-family: var(--font-sans); font-size: 14px; color: var(--text-secondary);",
    "  margin-bottom: 40px; padding-bottom: 20px;",
    "  border-bottom: 1px solid var(--border-color);",
    "}",
    "h2 { font-size: 28px; margin-top: 48px; margin-bottom: 16px; }",
    "h3 { font-size: 22px; margin-top: 36px; margin-bottom: 12px; }",
    "p { margin-bottom: 26px; word-break: break-word; }",
    "ul, ol { margin: 0 0 28px 28px; }",
    "li { margin-bottom: 10px; padding-left: 4px; }",
    "blockquote {",
    "  border-left: 3px solid var(--text-primary); padding-left: 20px;",
    "  margin: 32px 0; font-style: italic; color: #4a4a4a;",
    "}",
    ".math-block-wrapper {",
    "  position: relative; margin: 28px 0; padding: 24px 28px;",
    "  background: var(--math-bg); border: 1px solid #e6e8eb; border-radius: 8px;",
    "  overflow-x: auto; text-align: center;",
    "}",
    ".tikz-block-wrapper {",
    "  position: relative; margin: 32px 0; padding: 32px 24px;",
    "  background: #ffffff; border: 1px solid #e6e8eb; border-radius: 8px;",
    "  overflow-x: auto; text-align: center;",
    "}",
    ".tikz-block-wrapper svg { width: 100%; max-width: 100%; height: auto; max-height: 82vh; margin: 0 auto; display: block; }",

    ".copy-latex-btn {",
    "  position: absolute; top: 8px; right: 10px;",
    "  padding: 4px 10px; font-size: 12px; font-family: var(--font-sans);",
    "  color: #495057; background: #ffffff; border: 1px solid #d0d7de;",
    "  border-radius: 5px; cursor: pointer; opacity: 0.75; transition: all 0.15s; z-index: 10;",
    "}",
    ".math-block-wrapper:hover .copy-latex-btn, .tikz-block-wrapper:hover .copy-latex-btn { opacity: 1; }",
    ".copy-latex-btn:hover { background: #f3f4f6; color: #242424; }",
    ".copy-latex-btn.copied { border-color: var(--accent-color); color: var(--accent-color); opacity: 1; }",
    ".math-inline { padding: 0 3px; cursor: pointer; border-radius: 3px; }",
    ".math-inline:hover { background-color: rgba(26, 137, 23, 0.08); }",
    "body.seg-enabled .seg-word {",
    "  cursor: pointer; border-radius: 4px; padding: 1px 2px; margin: 0 -1px;",
    "  transition: background-color 0.15s ease, color 0.15s ease;",
    "}",
    "body.seg-enabled .seg-word:hover {",
    "  background-color: var(--highlight-bg); color: var(--accent-color);",
    "  box-shadow: 0 0 0 1px rgba(26, 137, 23, 0.25);",
    "}",
    ".latex-env {",
    "  margin: 28px 0; padding: 18px 24px;",
    "  background: #fdfdfd; border-left: 4px solid var(--accent-color);",
    "  border-top: 1px solid #f0f0f0; border-right: 1px solid #f0f0f0; border-bottom: 1px solid #f0f0f0;",
    "  border-radius: 0 6px 6px 0;",
    "}",
    ".latex-env-title {",
    "  font-family: var(--font-sans); font-weight: 700; font-size: 16px;",
    "  color: var(--accent-color); margin-bottom: 8px;",
    "}",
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
    "function showToast(msg) {",
    "  const toast = document.getElementById('copy-toast');",
    "  toast.textContent = msg;",
    "  toast.classList.add('show');",
    "  clearTimeout(toastTimer);",
    "  toastTimer = setTimeout(() => toast.classList.remove('show'), 1800);",
    "}",
    "async function copyText(text, msg) {",
    "  try {",
    "    await navigator.clipboard.writeText(text);",
    "    showToast(msg);",
    "  } catch (e) {",
    "    const ta = document.createElement('textarea');",
    "    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';",
    "    document.body.appendChild(ta); ta.select(); document.execCommand('copy');",
    "    document.body.removeChild(ta); showToast(msg);",
    "  }",
    "}",
    "document.addEventListener('click', (e) => {",
    "  const latexBtn = e.target.closest('.copy-latex-btn');",
    "  if (latexBtn) {",
    "    const wrapper = latexBtn.closest('.math-block-wrapper, .tikz-block-wrapper');",
    "    const rawLatex = wrapper ? wrapper.getAttribute('data-latex') : '';",
    "    if (rawLatex) {",
    "      copyText(rawLatex, '已复制 LaTeX / TikZ 源码');",
    "      const old = latexBtn.textContent;",
    "      latexBtn.classList.add('copied'); latexBtn.textContent = '✓ 已复制';",
    "      setTimeout(() => { latexBtn.classList.remove('copied'); latexBtn.textContent = old; }, 1600);",
    "    }",
    "    return;",
    "  }",
    "  const inlineMath = e.target.closest('.math-inline');",
    "  if (inlineMath) {",
    "    const raw = inlineMath.getAttribute('data-latex');",
    "    if (raw) copyText(raw, '已复制行内公式: ' + raw);",
    "    return;",
    "  }",
    "  if (!document.body.classList.contains('seg-enabled')) return;",
    "  const wordEl = e.target.closest('.seg-word');",
    "  if (wordEl) {",
    "    if (window.getSelection().toString().length > 0) return;",
    "    const word = wordEl.textContent.trim();",
    "    if (word) copyText(word, '已复制: \"' + word + '\"');",
    "  }",
    "});"
])

PUNCTUATION_PATTERN = re.compile(r'^[\s\W_]+$', re.UNICODE)

def get_all_custom_phrases() -> list:
    phrases = set(CUSTOM_WORDS)
    if USER_DICT_PATH.exists():
        for line in USER_DICT_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.rsplit(" ", 1)
            if len(parts) == 2 and parts[1].isdigit():
                phrases.add(parts[0].strip())
            else:
                phrases.add(line)
    return sorted([p for p in phrases if p], key=len, reverse=True)

def compile_tikz_with_tectonic(raw_tikz: str, preamble: str = "") -> str:
    """调用同目录下的 tectonic.exe 编译含中文的 TikZ 为高清内联 SVG"""
    print("正在使用 Tectonic 编译 TikZ 矢量图形，请稍候...")
    default_libs = r"\usetikzlibrary{arrows.meta,positioning,fit,backgrounds,calc,shapes.geometric}"
    tex_source = "\n".join([
        r"\documentclass[tikz,border=10pt]{standalone}",
        r"\usepackage{ctex}",
        default_libs,
        preamble,
        r"\begin{document}",
        raw_tikz,
        r"\end{document}"
    ])
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_path = Path(tmpdir)
        tex_file = tmp_path / "fig.tex"
        pdf_file = tmp_path / "fig.pdf"
        tex_file.write_text(tex_source, encoding="utf-8")

        local_tectonic = Path(__file__).parent / "tectonic.exe"
        tectonic_cmd = str(local_tectonic) if local_tectonic.exists() else "tectonic"

        try:
            res = subprocess.run(
                [tectonic_cmd, "fig.tex"],
                cwd=tmpdir, capture_output=True, text=True, encoding="utf-8", errors="replace"
            )
        except FileNotFoundError:
            return "<pre style='color:#d63384;text-align:left;'>未找到 tectonic.exe，请将其放置在脚本同级目录下。</pre>"

        if not pdf_file.exists():
            err_msg = html.escape((res.stderr or res.stdout)[-1000:])
            return f"<pre style='color:#d63384;text-align:left;font-size:13px;'>TikZ 编译失败:\n{err_msg}</pre>"

        doc = fitz.open(str(pdf_file))
        svg_code = doc[0].get_svg_image()
        doc.close()
        # 移除固定 width/height 属性，仅保留 viewBox 以实现 100% 自适应无损放大
        svg_code = re.sub(r'(<svg\b[^>]*?)\s+width="[^"]+"', r'\1', svg_code, count=1)
        svg_code = re.sub(r'(<svg\b[^>]*?)\s+height="[^"]+"', r'\1', svg_code, count=1)
        return svg_code


def parse_latex_to_html(latex_text: str) -> tuple[str, str, str]:
    """将 LaTeX 文本解析为结构化 HTML，支持 MathJax 公式与本地 Tectonic 矢量绘图"""
    title = "LaTeX 排版阅读器"
    author = ""

    extra_preamble_lines = []
    for m in re.finditer(r'\\usetikzlibrary\{[^}]+\}', latex_text):
        extra_preamble_lines.append(m.group(0))
    for m in re.finditer(r'\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}', latex_text):
        pkg = m.group(1).strip()
        if pkg not in {"ctex", "tikz"}:
            extra_preamble_lines.append(m.group(0))
    preamble_str = "\n".join(extra_preamble_lines)

    title_m = re.search(r'\\title\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}', latex_text)
    if title_m:
        title = re.sub(r'\\[a-zA-Z]+\{([^}]*)\}', r'\1', title_m.group(1)).strip()

    author_m = re.search(r'\\author\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}', latex_text)
    if author_m:
        author = re.sub(r'\\[a-zA-Z]+\{([^}]*)\}', r'\1', author_m.group(1)).strip()

    doc_m = re.search(r'\\begin\{document\}(.*?)\\end\{document\}', latex_text, flags=re.DOTALL)
    body = doc_m.group(1) if doc_m else latex_text

    body = re.sub(r'\\(maketitle|tableofcontents|newpage|clearpage|noindent)\b', '', body)
    body = re.sub(r'(?<!\\)%.*$', '', body, flags=re.MULTILINE)

    # 0. 保护 TikZ 绘图环境
    tikz_blocks = []
    def store_tikz_block(m):
        raw_tikz = m.group(0).strip()
        idx = len(tikz_blocks)
        tikz_blocks.append(raw_tikz)
        return f"\n\n@@TIKZ_BLOCK_{idx}@@\n\n"

    body = re.sub(r'\\begin\{tikzpicture\}.*?\\end\{tikzpicture\}', store_tikz_block, body, flags=re.DOTALL)

    # 1. 保护块级公式
    math_blocks = []
    def store_block_math(m):
        raw_tex = m.group(0).strip()
        idx = len(math_blocks)
        math_blocks.append(raw_tex)
        return f"\n\n@@MATH_BLOCK_{idx}@@\n\n"

    block_patterns = [
        r'\$\$.*?\$\$',
        r'\\\[.*?\\\]',
        r'\\begin\{equation\*?\}.*?\\end\{equation\*?\}',
        r'\\begin\{align\*?\}.*?\\end\{align\*?\}',
        r'\\begin\{gather\*?\}.*?\\end\{gather\*?\}',
        r'\\begin\{cases\}.*?\\end\{cases\}',
    ]
    for pat in block_patterns:
        body = re.sub(pat, store_block_math, body, flags=re.DOTALL)

    # 2. 保护行内公式
    inline_maths = []
    def store_inline_math(m):
        raw_tex = m.group(0).strip()
        idx = len(inline_maths)
        inline_maths.append(raw_tex)
        return f"@@MATH_INLINE_{idx}@@"

    body = re.sub(r'(?<!\\)\$(?!\$)(.+?)(?<!\\)\$', store_inline_math, body)
    body = re.sub(r'\\\((.+?)\\\)', store_inline_math, body)

    # 3. 转换章节与文本格式命令
    body = re.sub(r'\\section\*?\{([^}]*)\}', r'<h2>\1</h2>', body)
    body = re.sub(r'\\subsection\*?\{([^}]*)\}', r'<h3>\1</h3>', body)
    body = re.sub(r'\\subsubsection\*?\{([^}]*)\}', r'<h4>\1</h4>', body)
    body = re.sub(r'\\textbf\{([^}]*)\}', r'<strong>\1</strong>', body)
    body = re.sub(r'\\textit\{([^}]*)\}', r'<em>\1</em>', body)
    body = re.sub(r'\\emph\{([^}]*)\}', r'<em>\1</em>', body)
    body = re.sub(r'\\underline\{([^}]*)\}', r'<u>\1</u>', body)
    body = re.sub(r'\\texttt\{([^}]*)\}', r'<code>\1</code>', body)
    body = re.sub(r'\\href\{([^}]*)\}\{([^}]*)\}', r'<a href="\1" target="_blank">\2</a>', body)

    # 4. 转换列表环境
    def convert_list(m):
        tag = "ul" if m.group(1) == "itemize" else "ol"
        items_raw = m.group(2).split(r'\item')
        lis = [f"<li>{item.strip()}</li>" for item in items_raw if item.strip()]
        return f"<{tag}>" + "".join(lis) + f"</{tag}>"

    body = re.sub(r'\\begin\{(itemize|enumerate)\}(.*?)\\end\{\1\}', convert_list, body, flags=re.DOTALL)

    # 5. 转换定理/定义/证明/引用/居中环境
    env_labels = {"theorem": "定理", "lemma": "引理", "definition": "定义", "proof": "证明", "remark": "注"}
    def convert_env(m):
        env_name = m.group(1)
        label = env_labels.get(env_name, env_name.capitalize())
        return f'<div class="latex-env"><div class="latex-env-title">{label}</div><div>{m.group(2).strip()}</div></div>'

    body = re.sub(r'\\begin\{(theorem|lemma|definition|proof|remark)\}(.*?)\\end\{\1\}', convert_env, body, flags=re.DOTALL)
    body = re.sub(r'\\begin\{quote\}(.*?)\\end\{quote\}', r'<blockquote>\1</blockquote>', body, flags=re.DOTALL)
    body = re.sub(r'\\begin\{center\}(.*?)\\end\{center\}', r'<div style="text-align:center;">\1</div>', body, flags=re.DOTALL)

    # 6. 按空行分段
    paragraphs = [p.strip() for p in re.split(r'\n\s*\n', body) if p.strip()]
    html_parts = []
    for p in paragraphs:
        if p.startswith(("<h2", "<h3", "<h4", "<ul", "<ol", "<div", "<blockquote", "@@MATH_BLOCK_", "@@TIKZ_BLOCK_")):
            html_parts.append(p)
        else:
            p_clean = p.replace(r'\\', '<br>')
            html_parts.append(f"<p>{p_clean}</p>")

    rendered = "\n".join(html_parts)

    # 7. 调用本地 Tectonic 编译 TikZ 为内联 SVG
    for idx, raw_tikz in enumerate(tikz_blocks):
        escaped_attr = html.escape(raw_tikz, quote=True)
        svg_output = compile_tikz_with_tectonic(raw_tikz, preamble_str)
        tikz_html = (
            f'<div class="tikz-block-wrapper" data-latex="{escaped_attr}">'
            f'<button class="copy-latex-btn" type="button">复制 TikZ</button>'
            f'{svg_output}'
            f'</div>'
        )
        rendered = rendered.replace(f"@@TIKZ_BLOCK_{idx}@@", tikz_html)

    # 8. 还原块级公式与行内公式
    for idx, raw_tex in enumerate(math_blocks):
        escaped_attr = html.escape(raw_tex, quote=True)
        block_html = (
            f'<div class="math-block-wrapper" data-latex="{escaped_attr}">'
            f'<button class="copy-latex-btn" type="button">复制 LaTeX</button>'
            f'{html.escape(raw_tex)}'
            f'</div>'
        )
        rendered = rendered.replace(f"@@MATH_BLOCK_{idx}@@", block_html)

    for idx, raw_tex in enumerate(inline_maths):
        escaped_attr = html.escape(raw_tex, quote=True)
        inline_html = f'<span class="math-inline" data-latex="{escaped_attr}" title="点击复制 LaTeX 公式">{html.escape(raw_tex)}</span>'
        rendered = rendered.replace(f"@@MATH_INLINE_{idx}@@", inline_html)

    return title, author, rendered

def segment_html_text(raw_html: str) -> str:
    """对正文进行分词（严格跳过公式、SVG 图形容器与脚本）"""
    soup = BeautifulSoup(raw_html, "html.parser")
    phrases = get_all_custom_phrases()
    phrase_pattern = re.compile("(" + "|".join(re.escape(p) for p in phrases) + ")") if phrases else None
    phrase_set = set(phrases)

    skip_tags = {"script", "style", "button", "code", "pre", "svg"}
    skip_classes = {"math-block-wrapper", "math-inline", "tikz-block-wrapper"}
    text_nodes = []
    for el in soup.find_all(string=True):
        if any(p.name in skip_tags for p in el.parents):
            continue
        if any(
            bool(skip_classes.intersection(p.get("class") or []))
            for p in el.parents
        ):
            continue
        if el.strip():
            text_nodes.append(el)

    for text_node in text_nodes:
        text = str(text_node)
        chunks = phrase_pattern.split(text) if phrase_pattern else [text]
        new_nodes = []
        for chunk in chunks:
            if not chunk:
                continue
            if chunk in phrase_set:
                span = soup.new_tag("span", attrs={"class": "seg-word"})
                span.string = chunk
                new_nodes.append(span)
                continue
            for token in jieba.cut(chunk, cut_all=False):
                if not token:
                    continue
                if PUNCTUATION_PATTERN.match(token):
                    new_nodes.append(token)
                else:
                    span = soup.new_tag("span", attrs={"class": "seg-word"})
                    span.string = token
                    new_nodes.append(span)
        for node in new_nodes:
            text_node.insert_before(node)
        text_node.extract()

    return str(soup)

def convert_latex_to_html(latex_text: str, output_path: str = "latex_output.html"):
    title, author, body_html = parse_latex_to_html(latex_text)
    segmented_body = segment_html_text(body_html)

    meta_info = f"作者：{html.escape(author)}  ·  " if author else ""
    meta_info += "点击公式/图形右上角可复制源码 · 点击正文词语可一键复制"

    header_block = f'<h1>{html.escape(title)}</h1>\n<div class="article-meta">{meta_info}</div>\n'

    full_html = "\n".join([
        "<!DOCTYPE html>",
        '<html lang="zh-CN">',
        "<head>",
        '<meta charset="UTF-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
        f"<title>{html.escape(title)}</title>",
        "<style>",
        CSS_STYLES,
        "</style>",
        "<script>",
        "window.MathJax = {",
        "  tex: {",
        "    inlineMath: [['$', '$'], ['\\\\(', '\\\\)']],",
        "    displayMath: [['$$', '$$'], ['\\\\[', '\\\\]']],",
        "    processEscapes: true",
        "  },",
        "  options: { skipHtmlTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'svg'] }",
        "};",
        "</script>",
        '<script id="MathJax-script" async src="https://jsdelivr.net"></script>',
        "</head>",
        '<body class="seg-enabled">',
        '<div id="progress-bar"></div>',
        '<div class="top-bar">',
        "  <span>LaTeX 优雅排版 · 支持中文 TikZ 矢量编译 · 点击词语复制关键词</span>",
        '  <button id="toggle-seg" class="toggle-btn active" title="开启或关闭点击分词复制">',
        "    <span>✦ 分词复制：已开启</span>",
        "  </button>",
        "</div>",
        '<main class="article-container">',
        header_block,
        segmented_body,
        "</main>",
        '<div id="copy-toast"></div>',
        "<script>",
        JS_SCRIPT,
        "</script>",
        "</body>",
        "</html>"
    ])

    out_file = Path(output_path)
    out_file.write_text(full_html, encoding="utf-8")
    print(f"转换成功！已生成：{out_file.resolve()}")
    webbrowser.open(out_file.resolve().as_uri())

if __name__ == "__main__":
    if len(sys.argv) > 1:
        in_file = Path(sys.argv[1])
        if not in_file.exists():
            print(f"找不到文件：{in_file}")
            sys.exit(1)
        convert_latex_to_html(in_file.read_text(encoding="utf-8"), str(in_file.with_suffix(".html")))
    else:
        print("=" * 55)
        print("请粘贴或输入 LaTeX / TikZ 内容（结束后再留一个空行并回车即开始转换）：")
        print("=" * 55)

        lines = []
        prev_blank = False
        env_depth = 0
        try:
            while True:
                line = sys.stdin.readline()
                if line == "":
                    break
                stripped = line.rstrip("\r\n")
                env_depth += len(re.findall(r'\\begin\{', stripped))
                env_depth -= len(re.findall(r'\\end\{', stripped))
                env_depth = max(0, env_depth)

                if stripped == "":
                    if prev_blank and env_depth == 0:
                        break
                    prev_blank = True
                    lines.append("")
                else:
                    prev_blank = False
                    lines.append(stripped)
        except KeyboardInterrupt:
            print("\n已取消输入。")
            sys.exit(0)

        latex_content = "\n".join(lines).strip()
        if not latex_content:
            print("未检测到输入内容，程序退出。")
            sys.exit(0)

        convert_latex_to_html(latex_content, "latex_output.html")
