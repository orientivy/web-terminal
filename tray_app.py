import os
import sys
import time
import socket
import subprocess
import threading
import webbrowser
import winreg
from pathlib import Path

import pystray
from PIL import Image, ImageDraw

# 项目路径与服务配置
BASE_DIR = Path(__file__).resolve().parent
BACKEND_SCRIPT = BASE_DIR / "backend" / "main.py"
APP_URL = "http://127.0.0.1:8080"
APP_NAME = "WebTerminalTray"
PORT = 8080

server_process = None
process_lock = threading.Lock()


def create_tray_icon():
    """用 Pillow 动态绘制一个极简暗黑科技蓝终端图标（无需外部 .ico 文件）"""
    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # 圆角暗黑背景 (#0F172A) + 科技蓝边框 (#38BDF8)
    draw.rounded_rectangle(
        [(2, 2), (size - 2, size - 2)],
        radius=14,
        fill=(15, 23, 42, 255),
        outline=(56, 189, 248, 255),
        width=3,
    )

    # 绘制 ">_" 终端提示符
    # ">" 符号
    draw.line([(16, 20), (30, 32), (16, 44)], fill=(56, 189, 248, 255), width=5)
    # "_" 下划线光标
    draw.line([(34, 44), (48, 44)], fill=(163, 230, 53, 255), width=5)

    return img


def get_pythonw_executable():
    """优先使用 pythonw.exe，确保启动子进程时不弹出黑色控制台窗口"""
    exe = Path(sys.executable)
    pythonw = exe.with_name("pythonw.exe")
    return str(pythonw if pythonw.exists() else exe)


def is_port_in_use(port=PORT):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def start_backend():
    """后台静默启动 FastAPI 后端服务"""
    global server_process
    with process_lock:
        if server_process and server_process.poll() is None:
            return

        # 如果端口已被残留进程占用，先尝试清理
        if is_port_in_use(PORT):
            kill_process_on_port(PORT)
            time.sleep(0.5)

        creationflags = 0
        if os.name == "nt":
            # CREATE_NO_WINDOW 确保完全隐藏控制台窗口
            creationflags = subprocess.CREATE_NO_WINDOW

        server_process = subprocess.Popen(
            [get_pythonw_executable(), str(BACKEND_SCRIPT)],
            cwd=str(BASE_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )


def stop_backend():
    """停止后端服务及其子进程"""
    global server_process
    with process_lock:
        if server_process and server_process.poll() is None:
            try:
                # Windows 下用 taskkill /T 连带清理所有子进程（如 cmd.exe / winpty）
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(server_process.pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
            except Exception:
                server_process.terminate()
        server_process = None


def kill_process_on_port(port=PORT):
    """清理占用指定端口的残留进程"""
    if os.name != "nt":
        return
    try:
        output = subprocess.check_output(
            f'netstat -ano | findstr ":{port}"',
            shell=True,
            text=True,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        pids = set()
        for line in output.strip().splitlines():
            parts = line.split()
            if len(parts) >= 5 and "LISTENING" in line:
                pids.add(parts[-1])
        for pid in pids:
            if pid.isdigit() and int(pid) != os.getpid():
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", pid],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
    except Exception:
        pass


# ----------------------------
# 开机自启动（Windows 注册表 Run 键）
# ----------------------------

RUN_KEY_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"


def is_autostart_enabled():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_READ) as key:
            val, _ = winreg.QueryValueEx(key, APP_NAME)
            return bool(val)
    except FileNotFoundError:
        return False
    except Exception:
        return False


def set_autostart(enable: bool):
    try:
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_SET_VALUE
        ) as key:
            if enable:
                # 使用 pythonw.exe 无黑框运行当前托盘脚本
                cmd = f'"{get_pythonw_executable()}" "{Path(__file__).resolve()}"'
                winreg.SetValueEx(key, APP_NAME, 0, winreg.REG_SZ, cmd)
            else:
                try:
                    winreg.DeleteValue(key, APP_NAME)
                except FileNotFoundError:
                    pass
    except Exception as e:
        print(f"设置开机自启失败: {e}")


# ----------------------------
# 托盘菜单交互事件
# ----------------------------

def on_open_terminal(icon, item):
    # 若服务意外停止则自动拉起
    if not is_port_in_use(PORT):
        start_backend()
        for _ in range(20):
            if is_port_in_use(PORT):
                break
            time.sleep(0.15)
    webbrowser.open(APP_URL)


def on_restart_server(icon, item):
    icon.notify("正在重启 Web Terminal 服务...", "Web Terminal")
    stop_backend()
    time.sleep(0.5)
    start_backend()
    for _ in range(20):
        if is_port_in_use(PORT):
            break
        time.sleep(0.15)
    icon.notify("服务重启完成！", "Web Terminal")


def on_toggle_autostart(icon, item):
    target_state = not is_autostart_enabled()
    set_autostart(target_state)
    icon.update_menu()


def on_exit(icon, item):
    stop_backend()
    icon.stop()


def main():
    # 防止重复启动多个托盘实例
    if is_port_in_use(PORT):
        webbrowser.open(APP_URL)
        return

    # 1. 启动后端服务
    start_backend()

    # 2. 构建系统托盘菜单（default=True 支持左键单击/双击托盘图标直接打开终端）
    menu = pystray.Menu(
        pystray.MenuItem("🚀 打开 Web 终端", on_open_terminal, default=True),
        pystray.MenuItem("🔄 重启后端服务", on_restart_server),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem(
            "✅ 开机自动启动",
            on_toggle_autostart,
            checked=lambda item: is_autostart_enabled(),
        ),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("❌ 退出程序", on_exit),
    )

    icon = pystray.Icon(
        name=APP_NAME,
        icon=create_tray_icon(),
        title="Web Terminal (运行中 - 127.0.0.1:8080)",
        menu=menu,
    )

    icon.run()


if __name__ == "__main__":
    main()
