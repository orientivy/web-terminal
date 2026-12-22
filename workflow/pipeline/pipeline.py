import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List

import openpyxl
import pandas as pd
from sqlalchemy import create_engine, text

IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")


@dataclass
class TemplateVar:
    name: str
    label: str
    default: str


@dataclass
class SqlTemplate:
    title: str
    description: str
    variables: List[TemplateVar]
    output_sheet: str
    start_row: int
    sql: str


def validate_identifier(name: str, field_name: str = "identifier") -> str:
    if not IDENTIFIER_RE.match(name):
        raise ValueError(f"非法的 {field_name}：{name}")
    return name


def strip_first_row_to_work(src_file: Path, work_dir: Path) -> Path:
    """不修改 Downloads 原文件，复制到 work/ 后删除第 1 行"""
    work_dir.mkdir(parents=True, exist_ok=True)
    dst_file = work_dir / f"no_header_{src_file.name}"
    shutil.copy2(src_file, dst_file)

    suffix = dst_file.suffix.lower()
    if suffix == ".xlsx":
        wb = openpyxl.load_workbook(dst_file)
        ws = wb.active
        ws.delete_rows(1, amount=1)
        wb.save(dst_file)
    elif suffix == ".csv":
        lines = dst_file.read_text(encoding="utf-8-sig").splitlines(keepends=True)
        dst_file.write_text("".join(lines[1:]), encoding="utf-8-sig")
    else:
        raise ValueError(f"暂不支持删首行的格式：{suffix}")
    return dst_file


def import_excel_to_mysql(
    file_path: Path,
    mysql_url: str,
    table_name: str,
    if_exists: str = "replace",
) -> int:
    """将删掉首行后的 Excel 导入 MySQL"""
    safe_table = validate_identifier(table_name, "table_name")
    df = pd.read_excel(file_path, header=0)
    engine = create_engine(mysql_url, future=True, pool_pre_ping=True)
    with engine.begin() as conn:
        df.to_sql(
            name=safe_table,
            con=conn,
            if_exists=if_exists,
            index=False,
            chunksize=1000,
        )
    return len(df)


def parse_sql_template(template_path: Path) -> SqlTemplate:
    """解析备注里的变量声明与 SQL 主体"""
    title = template_path.stem
    description = ""
    output_sheet = "Sheet1"
    start_row = 2
    variables: List[TemplateVar] = []
    sql_lines: List[str] = []

    for raw_line in template_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if line.startswith("-- @title "):
            title = line.removeprefix("-- @title ").strip()
        elif line.startswith("-- @desc "):
            description = line.removeprefix("-- @desc ").strip()
        elif line.startswith("-- @output_sheet "):
            output_sheet = line.removeprefix("-- @output_sheet ").strip()
        elif line.startswith("-- @start_row "):
            start_row = int(line.removeprefix("-- @start_row ").strip())
        elif line.startswith("-- @var "):
            parts = [p.strip() for p in line.removeprefix("-- @var ").split("|")]
            name = parts[0]
            label = parts[1] if len(parts) > 1 else name
            default = parts[2] if len(parts) > 2 else ""
            variables.append(TemplateVar(name=name, label=label, default=default))
        else:
            sql_lines.append(raw_line)

    return SqlTemplate(
        title=title,
        description=description,
        variables=variables,
        output_sheet=output_sheet,
        start_row=start_row,
        sql="\n".join(sql_lines).strip(),
    )


def execute_template_and_export(
    mysql_url: str,
    template: SqlTemplate,
    imported_table: str,
    user_vars: Dict[str, Any],
    xlsx_template_path: Path,
    output_path: Path,
) -> int:
    """执行模板 SQL，并将结果写入 Excel 模板"""
    safe_table = validate_identifier(imported_table, "imported_table")
    rendered_sql = template.sql.replace("{{imported_table}}", safe_table)

    allowed_keys = {v.name for v in template.variables}
    params = {k: v for k, v in user_vars.items() if k in allowed_keys}

    engine = create_engine(mysql_url, future=True, pool_pre_ping=True)
    with engine.connect() as conn:
        result = conn.execute(text(rendered_sql), params)
        rows = [list(r) for r in result.fetchall()]

    output_path.parent.mkdir(parents=True, exist_ok=True)
    wb = openpyxl.load_workbook(xlsx_template_path)
    ws = wb[template.output_sheet] if template.output_sheet in wb.sheetnames else wb.active

    for r_offset, row_values in enumerate(rows):
        target_row = template.start_row + r_offset
        for c_offset, val in enumerate(row_values, start=1):
            ws.cell(row=target_row, column=c_offset, value=val)

    wb.save(output_path)
    return len(rows)