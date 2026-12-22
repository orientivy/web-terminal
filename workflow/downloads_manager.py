import os
import shutil
from datetime import datetime
from pathlib import Path


def get_downloads_dir() -> Path:
    """自动获取当前用户的下载文件夹路径"""
    downloads = Path.home() / "Downloads"
    if downloads.exists():
        return downloads
    return Path.cwd()


def format_size(size_bytes: int) -> str:
    """格式化文件大小"""
    for unit in ("B", "KB", "MB", "GB"):
        if size_bytes < 1024:
            return f"{size_bytes:.1f} {unit}" if unit != "B" else f"{size_bytes} B"
        size_bytes /= 1024
    return f"{size_bytes:.1f} TB"


def get_recent_files(folder: Path, limit: int = 5) -> list[Path]:
    """获取最近修改的 N 个文件（排除隐藏临时文件）"""
    files = [
        f for f in folder.iterdir()
        if f.is_file() and not f.name.startswith(".") and not f.name.endswith(".crdownload")
    ]
    files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
    return files[:limit]


import unicodedata


def pad_display_width(text: str, width: int) -> str:
    """按终端显示宽度（中文占2格，英文/数字占1格）补齐空格，超长自动截断"""
    cur_width = 0
    result = []
    for ch in text:
        w = 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1
        if cur_width + w > width - 3:
            result.append("...")
            cur_width += 3
            break
        result.append(ch)
        cur_width += w
    return "".join(result) + " " * max(0, width - cur_width)


def print_file_list(folder: Path, files: list[Path]) -> None:
    """单行对齐打印文件列表（文件名 + 大小 + 修改时间在同一行）"""
    print("\n" + "=" * 92)
    print(f"📂 当前目录: {folder}")
    print("-" * 92)
    if not files:
        print("  (下载文件夹中暂无可用文件)")
    else:
        for idx, file_path in enumerate(files, start=1):
            stat = file_path.stat()
            mtime = datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
            size_str = format_size(stat.st_size)
            name_col = pad_display_width(file_path.name, 46)
            print(f"  [{idx}] {name_col} | 大小: {size_str:<10} | 修改时间: {mtime}")
    print("-" * 92)
    print("  [R] 刷新列表    [Q] 退出程序")
    print("=" * 92)



def handle_rename(target: Path) -> None:
    """重命名文件（自动保留原扩展名，除非用户主动输入新扩展名）"""
    new_name = input(f"请输入新文件名 (原名: {target.name}，直接回车取消): ").strip()
    if not new_name:
        print("已取消重命名。")
        return

    # 如果用户未输入扩展名，自动保留原文件后缀
    if "." not in new_name and target.suffix:
        new_name += target.suffix

    dest = target.parent / new_name
    if dest.exists():
        print(f"❌ 目标文件已存在: {dest.name}")
        return

    target.rename(dest)
    print(f"✅ 已重命名为: {dest.name}")


def handle_delete(target: Path) -> None:
    """删除文件（二次确认）"""
    confirm = input(f"⚠️ 确定永久删除 '{target.name}' 吗？(输入 y 确认，其他取消): ").strip().lower()
    if confirm == "y":
        target.unlink()
        print(f"🗑️ 已删除: {target.name}")
    else:
        print("已取消删除。")


def handle_move(target: Path) -> None:
    """移动文件到指定文件夹"""
    dest_input = input("请输入目标文件夹路径 (支持拖拽文件夹到此，直接回车取消): ").strip().strip('"').strip("'")
    if not dest_input:
        print("已取消移动。")
        return

    dest_dir = Path(dest_input).expanduser()
    if not dest_dir.exists():
        create = input(f"目录 '{dest_dir}' 不存在，是否自动创建？(y/n): ").strip().lower()
        if create == "y":
            dest_dir.mkdir(parents=True, exist_ok=True)
        else:
            print("已取消移动。")
            return

    if not dest_dir.is_dir():
        print("❌ 输入的路径不是一个有效的文件夹。")
        return

    dest_file = dest_dir / target.name
    if dest_file.exists():
        print(f"❌ 目标文件夹中已存在同名文件: {dest_file}")
        return

    shutil.move(str(target), str(dest_file))
    print(f"🚚 已移动到: {dest_file}")


def main() -> None:
    downloads_dir = get_downloads_dir()

    while True:
        try:
            recent_files = get_recent_files(downloads_dir, limit=5)
            print_file_list(downloads_dir, recent_files)

            choice = input("请选择文件编号 [1-5] 或操作 [R/Q]: ").strip().lower()

            if choice == "q":
                print("👋 已退出文件管理工具。")
                break
            if choice == "r" or choice == "":
                continue

            if not choice.isdigit() or not (1 <= int(choice) <= len(recent_files)):
                print("⚠️ 无效的选择，请输入列表中的有效数字编号。")
                continue

            selected_file = recent_files[int(choice) - 1]
            if not selected_file.exists():
                print("⚠️ 该文件已不存在，正在刷新列表...")
                continue

            print(f"\n👉 已选中: {selected_file.name}")
            print("请选择操作:  [1] 重命名   [2] 删除   [3] 移动   [0] 返回")
            action = input("请输入操作编号 [0-3]: ").strip()

            if action == "1":
                handle_rename(selected_file)
            elif action == "2":
                handle_delete(selected_file)
            elif action == "3":
                handle_move(selected_file)
            elif action == "0" or action == "":
                print("已返回文件列表。")
            else:
                print("⚠️ 无效的操作编号。")

        except KeyboardInterrupt:
            print("\n👋 检测到中断信号，已安全退出。")
            break
        except Exception as exc:
            print(f"❌ 操作出错: {exc}")


if __name__ == "__main__":
    main()
