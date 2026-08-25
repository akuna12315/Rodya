# -*- coding: utf-8 -*-
"""Structural audit for a generated ReportSpec DOCX."""
import argparse
import json
import re
import zipfile
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('path')
    parser.add_argument('--expected-summary-rows', type=int, default=0)
    args = parser.parse_args()
    path = Path(args.path)
    document = Document(str(path))
    with zipfile.ZipFile(path, 'r') as archive:
        word_xml = '\n'.join(archive.read(name).decode('utf-8', errors='replace') for name in archive.namelist() if name.startswith('word/') and name.endswith('.xml'))
    visible = '\n'.join(paragraph.text for paragraph in document.paragraphs)
    problems = []
    placeholders = sorted(set(re.findall(r'\{\{[^{}]+\}\}', word_xml)))
    if placeholders:
        problems.append(f'存在未替换占位符：{placeholders}')
    if len(document.tables) < 2:
        problems.append('缺少元数据表或判定汇总表。')
    if args.expected_summary_rows and len(document.tables) >= 2:
        actual = len(document.tables[1].rows) - 2
        if actual != args.expected_summary_rows:
            problems.append(f'判定汇总动态行应为 {args.expected_summary_rows}，实际为 {actual}。')
    if '本批次共 4 项：合格 2 项（T-001、T-002）、不合格 1 项（T-003）、数据缺失 1 项（T-004）。' not in visible:
        problems.append('固定统计句缺失或被改写。')
    heading_count = sum(1 for paragraph in document.paragraphs if paragraph.style and paragraph.style.name.startswith('Heading'))
    if heading_count < 29:
        problems.append(f'正文标题不足 29 个，实际 {heading_count}。')
    geometry_failures = []
    for index, table in enumerate(document.tables, 1):
        tbl_pr = table._tbl.tblPr
        tbl_w = tbl_pr.first_child_found_in('w:tblW')
        tbl_grid = table._tbl.tblGrid
        if tbl_w is None or tbl_w.get(qn('w:type')) != 'dxa' or not list(tbl_grid):
            geometry_failures.append(index)
    if geometry_failures:
        problems.append(f'表格缺少固定 DXA 几何：{geometry_failures}')
    output = {
        'ok': not problems,
        'path': str(path.resolve()),
        'size': path.stat().st_size,
        'paragraphs': len(document.paragraphs),
        'headings': heading_count,
        'tables': len(document.tables),
        'summaryRows': len(document.tables[1].rows) - 2 if len(document.tables) >= 2 else None,
        'placeholders': placeholders,
        'problems': problems
    }
    print(json.dumps(output, ensure_ascii=False, indent=2))
    raise SystemExit(0 if output['ok'] else 1)


if __name__ == '__main__':
    main()
