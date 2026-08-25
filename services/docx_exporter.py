import argparse
from copy import deepcopy
import json
import os
import re
import shutil
import sys
from datetime import date
from pathlib import Path

try:
    from docx import Document
    from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Inches, Pt, RGBColor
except ImportError as error:
    raise SystemExit('DOCX_DEPENDENCY_MISSING: 请为导出所用 Python 安装 python-docx。') from error


PLACEHOLDERS = ('document_title', 'subtitle', 'author', 'date', 'content')
INLINE_PATTERN = re.compile(r'(\*\*.+?\*\*|`.+?`|\*[^*]+?\*)')
IMAGE_PATTERN = re.compile(r'^!\[([^\]]*)\]\(([^)]+)\)\s*$')
TABLE_SEPARATOR = re.compile(r'^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$')
REPORT_ROW_PATTERN = re.compile(r'\{\{rows:([a-zA-Z0-9_.-]+)\}\}')
REPORT_VALUE_PATTERN = re.compile(r'\{\{row:([a-zA-Z0-9_.-]+)\}\}')


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))


def set_run_font(run, name=None):
    if not name:
        return
    run.font.name = name
    if run._element.get_or_add_rPr().rFonts is None:
        run._element.get_or_add_rPr().append(OxmlElement('w:rFonts'))
    fonts = run._element.get_or_add_rPr().rFonts
    fonts.set(qn('w:ascii'), name)
    fonts.set(qn('w:hAnsi'), name)
    fonts.set(qn('w:eastAsia'), name)


def replace_paragraph_text(paragraph, replacements):
    original = ''.join(run.text for run in paragraph.runs) or paragraph.text
    updated = original
    for key, value in replacements.items():
        updated = updated.replace('{{' + key + '}}', value)
    if updated == original:
        return False
    if paragraph.runs:
        paragraph.runs[0].text = updated
        for run in paragraph.runs[1:]:
            run.text = ''
    else:
        paragraph.add_run(updated)
    return True


def display_value(value):
    if value is None:
        return ''
    if isinstance(value, bool):
        return '是' if value else '否'
    return str(value)


def replace_element_tokens(element, replacements):
    nodes = list(element.iter(qn('w:t')))
    if not nodes:
        return False
    original = ''.join(node.text or '' for node in nodes)
    updated = original
    for token, value in replacements.items():
        updated = updated.replace(token, display_value(value))
    if updated == original:
        return False
    nodes[0].text = updated
    for node in nodes[1:]:
        node.text = ''
    return True


def expand_report_rows(document, tables):
    expanded = 0
    for table in document.tables:
        for row in list(table.rows):
            row_text = ''.join(node.text or '' for node in row._tr.iter(qn('w:t')))
            match = REPORT_ROW_PATTERN.search(row_text)
            if not match:
                continue
            table_id = match.group(1)
            records = tables.get(table_id) if isinstance(tables, dict) else None
            records = records if isinstance(records, list) else []
            if not records:
                records = [{'_empty': '无本批次数据'}]
            for record in records:
                clone = deepcopy(row._tr)
                replacements = {match.group(0): ''}
                for key, value in (record if isinstance(record, dict) else {}).items():
                    replacements['{{row:' + str(key) + '}}'] = value
                if record.get('_empty'):
                    replacements.update({token.group(0): '' for token in REPORT_VALUE_PATTERN.finditer(''.join(node.text or '' for node in clone.iter(qn('w:t'))))})
                    replacements['{{row:id}}'] = record['_empty']
                for cell in clone.iter(qn('w:tc')):
                    replace_element_tokens(cell, replacements)
                row._tr.addprevious(clone)
                expanded += 1
            row._tr.getparent().remove(row._tr)
    return expanded


def apply_report_template_data(document, report_data):
    report_data = report_data if isinstance(report_data, dict) else {}
    fields = report_data.get('fields') if isinstance(report_data.get('fields'), dict) else {}
    expand_report_rows(document, report_data.get('tables') or {})
    replacements = {'field:' + str(key): display_value(value) for key, value in fields.items()}
    for paragraph in all_part_paragraphs(document):
        replace_paragraph_text(paragraph, replacements)


def walk_table_paragraphs(table):
    for row in table.rows:
        for cell in row.cells:
            yield from cell.paragraphs
            for nested in cell.tables:
                yield from walk_table_paragraphs(nested)


def all_part_paragraphs(document):
    yield from document.paragraphs
    for table in document.tables:
        yield from walk_table_paragraphs(table)
    for section in document.sections:
        for part in (section.header, section.footer, section.first_page_header, section.first_page_footer):
            yield from part.paragraphs
            for table in part.tables:
                yield from walk_table_paragraphs(table)


def style_name(document, candidates, fallback='Normal'):
    available = {style.name for style in document.styles}
    return next((candidate for candidate in candidates if candidate in available), fallback)


def add_inline(paragraph, text, code_font='Consolas'):
    position = 0
    for match in INLINE_PATTERN.finditer(text):
        if match.start() > position:
            paragraph.add_run(text[position:match.start()])
        token = match.group(0)
        if token.startswith('**'):
            run = paragraph.add_run(token[2:-2]); run.bold = True
        elif token.startswith('`'):
            run = paragraph.add_run(token[1:-1]); set_run_font(run, code_font); run.font.size = Pt(9.5)
        else:
            run = paragraph.add_run(token[1:-1]); run.italic = True
        position = match.end()
    if position < len(text):
        paragraph.add_run(text[position:])


def move_before(element, marker):
    marker._p.addprevious(element)


def new_paragraph(document, marker, style=None, text=''):
    paragraph = document.add_paragraph(style=style)
    if text:
        add_inline(paragraph, text)
    if marker is not None:
        move_before(paragraph._p, marker)
    return paragraph


def split_table_row(line):
    value = line.strip().strip('|')
    cells, current, escaped = [], [], False
    for char in value:
        if escaped:
            current.append(char); escaped = False
        elif char == '\\':
            escaped = True
        elif char == '|':
            cells.append(''.join(current).strip()); current = []
        else:
            current.append(char)
    if escaped:
        current.append('\\')
    cells.append(''.join(current).strip())
    return cells


def content_width_dxa(document):
    section = document.sections[0]
    return max(1440, int(section.page_width - section.left_margin - section.right_margin))


def set_cell_margins(cell, top=80, start=120, bottom=80, end=120):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in('w:tcMar')
    if tc_mar is None:
        tc_mar = OxmlElement('w:tcMar'); tc_pr.append(tc_mar)
    for edge, value in (('top', top), ('start', start), ('bottom', bottom), ('end', end)):
        node = tc_mar.find(qn('w:' + edge))
        if node is None:
            node = OxmlElement('w:' + edge); tc_mar.append(node)
        node.set(qn('w:w'), str(value)); node.set(qn('w:type'), 'dxa')


def set_table_geometry(table, widths_dxa):
    total = sum(widths_dxa)
    table.autofit = False
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    tbl_pr = table._tbl.tblPr
    tbl_w = tbl_pr.first_child_found_in('w:tblW')
    if tbl_w is None:
        tbl_w = OxmlElement('w:tblW'); tbl_pr.append(tbl_w)
    tbl_w.set(qn('w:w'), str(total)); tbl_w.set(qn('w:type'), 'dxa')
    tbl_ind = tbl_pr.first_child_found_in('w:tblInd')
    if tbl_ind is None:
        tbl_ind = OxmlElement('w:tblInd'); tbl_pr.append(tbl_ind)
    tbl_ind.set(qn('w:w'), '120'); tbl_ind.set(qn('w:type'), 'dxa')
    grid = table._tbl.tblGrid
    for child in list(grid):
        grid.remove(child)
    for width in widths_dxa:
        col = OxmlElement('w:gridCol'); col.set(qn('w:w'), str(width)); grid.append(col)
    for row in table.rows:
        for index, cell in enumerate(row.cells):
            width = widths_dxa[min(index, len(widths_dxa) - 1)]
            tc_w = cell._tc.get_or_add_tcPr().first_child_found_in('w:tcW')
            if tc_w is None:
                tc_w = OxmlElement('w:tcW'); cell._tc.get_or_add_tcPr().append(tc_w)
            tc_w.set(qn('w:w'), str(width)); tc_w.set(qn('w:type'), 'dxa')
            set_cell_margins(cell)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER


def add_table(document, marker, rows):
    columns = max(len(row) for row in rows)
    normalized = [row + [''] * (columns - len(row)) for row in rows]
    table = document.add_table(rows=len(normalized), cols=columns)
    try:
        table.style = style_name(document, ('Technical Table', 'Table Grid'))
    except KeyError:
        pass
    available = content_width_dxa(document)
    widths = [available // columns] * columns
    widths[-1] += available - sum(widths)
    for row_index, values in enumerate(normalized):
        for column_index, value in enumerate(values):
            paragraph = table.cell(row_index, column_index).paragraphs[0]
            paragraph.paragraph_format.first_line_indent = Inches(0)
            paragraph.paragraph_format.line_spacing = 1.15
            paragraph.paragraph_format.space_after = Pt(0)
            add_inline(paragraph, value)
            if row_index == 0:
                for run in paragraph.runs:
                    run.bold = True
                shading = OxmlElement('w:shd'); shading.set(qn('w:fill'), 'E8EEF5'); table.cell(row_index, column_index)._tc.get_or_add_tcPr().append(shading)
    set_table_geometry(table, widths)
    if marker is not None:
        marker._p.addprevious(table._tbl)
    return table


def safe_image_path(project_root, raw_path):
    candidate = Path(raw_path.strip().strip('<>'))
    if candidate.is_absolute():
        return None
    root = Path(project_root).resolve()
    resolved = (root / candidate).resolve()
    try:
        resolved.relative_to(root)
    except ValueError:
        return None
    return resolved if resolved.is_file() else None


def render_markdown(document, marker, markdown, section_title, project_root):
    lines = str(markdown or '').replace('\r\n', '\n').split('\n')
    while lines and not lines[0].strip():
        lines.pop(0)
    if lines and re.sub(r'^#{1,6}\s+', '', lines[0]).strip() == section_title.strip():
        lines.pop(0)
    index = 0
    paragraph_lines = []

    def flush_paragraph():
        nonlocal paragraph_lines
        text = ' '.join(value.strip() for value in paragraph_lines).strip()
        if text:
            new_paragraph(document, marker, style_name(document, ('Normal',)), text=text)
        paragraph_lines = []

    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not stripped:
            flush_paragraph(); index += 1; continue
        if stripped.startswith('```'):
            flush_paragraph(); language = stripped[3:].strip(); code_lines = []; index += 1
            while index < len(lines) and not lines[index].strip().startswith('```'):
                code_lines.append(lines[index]); index += 1
            index += 1 if index < len(lines) else 0
            paragraph = new_paragraph(document, marker, style_name(document, ('Code Block', 'Normal')))
            run = paragraph.add_run('\n'.join(code_lines)); set_run_font(run, 'Consolas'); run.font.size = Pt(9)
            shading = OxmlElement('w:shd'); shading.set(qn('w:fill'), 'F2F4F7'); paragraph._p.get_or_add_pPr().append(shading)
            if language:
                paragraph.paragraph_format.space_before = Pt(4)
            continue
        heading = re.match(r'^(#{1,6})\s+(.+)$', stripped)
        if heading:
            flush_paragraph(); level = min(4, max(2, len(heading.group(1)) + 1)); new_paragraph(document, marker, style_name(document, (f'Heading {level}', 'Normal')), heading.group(2)); index += 1; continue
        image = IMAGE_PATTERN.match(stripped)
        if image:
            flush_paragraph(); image_path = safe_image_path(project_root, image.group(2))
            if image_path:
                paragraph = new_paragraph(document, marker, style_name(document, ('Normal',))); paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
                paragraph.add_run().add_picture(str(image_path), width=Inches(5.8))
                if image.group(1):
                    caption = new_paragraph(document, marker, style_name(document, ('Caption', 'Normal')), image.group(1)); caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
            else:
                new_paragraph(document, marker, style_name(document, ('Quote', 'Normal')), f'[图片未找到：{image.group(2)}]')
            index += 1; continue
        if '|' in stripped and index + 1 < len(lines) and TABLE_SEPARATOR.match(lines[index + 1]):
            flush_paragraph(); rows = [split_table_row(stripped)]; index += 2
            while index < len(lines) and '|' in lines[index] and lines[index].strip():
                rows.append(split_table_row(lines[index])); index += 1
            add_table(document, marker, rows); continue
        bullet = re.match(r'^[-*+]\s+(.+)$', stripped)
        numbered = re.match(r'^\d+[.)]\s+(.+)$', stripped)
        if bullet or numbered:
            flush_paragraph(); style = style_name(document, ('List Bullet' if bullet else 'List Number', 'Normal'))
            new_paragraph(document, marker, style, (bullet or numbered).group(1)); index += 1; continue
        if stripped.startswith('>'):
            flush_paragraph(); new_paragraph(document, marker, style_name(document, ('Quote', 'Normal')), stripped.lstrip('>').strip()); index += 1; continue
        paragraph_lines.append(line); index += 1
    flush_paragraph()


def set_update_fields(document):
    settings = document.settings._element
    existing = settings.find(qn('w:updateFields'))
    if existing is None:
        existing = OxmlElement('w:updateFields'); settings.append(existing)
    existing.set(qn('w:val'), 'true')


def numbered_section_titles(sections, enabled):
    counters = [0, 0, 0]
    last_depth = 0
    result = []
    unnumbered_front_matter = {'摘要', '关键词', '目录', '参考文献', '致谢', '附录'}
    for index, section in enumerate(sections):
        requested = max(0, min(int(section.get('level') or 2) - 2, 2))
        depth = 0 if index == 0 else min(requested, last_depth + 1)
        title = str(section.get('title') or '未命名章节').strip()
        if enabled and title in unnumbered_front_matter:
            result.append((section, title))
            continue
        counters[depth] += 1
        for lower in range(depth + 1, len(counters)):
            counters[lower] = 0
        already_numbered = re.match(r'^(?:第[一二三四五六七八九十百]+[章节篇]|\d+(?:\.\d+)*(?:[.、\s]|$))', title)
        prefix = '.'.join(str(value) for value in counters[:depth + 1] if value)
        result.append((section, title if not enabled or already_numbered else f'{prefix} {title}'))
        last_depth = depth
    return result


def export_document(args):
    payload = json.loads(Path(args.input_json).read_text(encoding='utf-8'))
    data = payload['document']
    template = Path(args.template).resolve()
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(f'.{output.name}.{os.getpid()}.tmp.docx')
    shutil.copyfile(template, temporary)
    try:
        document = Document(str(temporary))
        replacements = {
            'document_title': str(data.get('title') or ''),
            'subtitle': str(data.get('subtitle') or ''),
            'author': str(payload.get('author') or ''),
            'date': str(payload.get('date') or date.today().isoformat()),
        }
        marker = next((paragraph for paragraph in document.paragraphs if '{{content}}' in paragraph.text), None)
        apply_report_template_data(document, data.get('reportTemplateData') or {})
        for paragraph in all_part_paragraphs(document):
            if paragraph is not marker:
                replace_paragraph_text(paragraph, replacements)
        if marker is None:
            marker = document.add_paragraph('{{content}}')
        project_root = payload.get('projectRoot') or str(output.parent)
        profile = data.get('writingProfile') or {}
        number_headings = profile.get('documentType') in ('technical_report', 'technical_proposal')
        for section, display_title in numbered_section_titles(data.get('sections') or [], number_headings):
            level = max(1, min(int(section.get('level') or 2) - 1, 4))
            new_paragraph(document, marker, style_name(document, (f'Heading {level}', 'Normal')), display_title)
            render_markdown(document, marker, section.get('content') or '', str(section.get('title') or ''), project_root)
        marker._element.getparent().remove(marker._element)
        document.core_properties.title = str(data.get('title') or '')
        document.core_properties.subject = str(data.get('brief') or '')[:255]
        document.core_properties.author = str(payload.get('author') or '搭手')
        set_update_fields(document)
        document.save(str(temporary))
        os.replace(temporary, output)
    finally:
        if temporary.exists():
            temporary.unlink()
    emit({'ok': True, 'output': str(output), 'size': output.stat().st_size, 'sections': len(data.get('sections') or [])})


def inspect_template(args):
    path = Path(args.template).resolve()
    document = Document(str(path))
    placeholders = []
    for paragraph in all_part_paragraphs(document):
        for name in PLACEHOLDERS:
            if '{{' + name + '}}' in paragraph.text and name not in placeholders:
                placeholders.append(name)
    section = document.sections[0]
    styles = [style.name for style in document.styles if style.type in (1, 3)][:120]
    body_content_slot = any('{{content}}' in paragraph.text for paragraph in document.paragraphs)
    emit({'ok': True, 'name': path.stem, 'path': str(path), 'placeholders': placeholders, 'hasContentSlot': body_content_slot, 'styles': styles, 'sections': len(document.sections), 'page': {'widthInches': round(section.page_width.inches, 3), 'heightInches': round(section.page_height.inches, 3), 'topMarginInches': round(section.top_margin.inches, 3), 'rightMarginInches': round(section.right_margin.inches, 3), 'bottomMarginInches': round(section.bottom_margin.inches, 3), 'leftMarginInches': round(section.left_margin.inches, 3)}})


def main():
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest='command', required=True)
    inspect_parser = subparsers.add_parser('inspect'); inspect_parser.add_argument('--template', required=True)
    export_parser = subparsers.add_parser('export'); export_parser.add_argument('--template', required=True); export_parser.add_argument('--input-json', required=True); export_parser.add_argument('--output', required=True)
    args = parser.parse_args()
    try:
        inspect_template(args) if args.command == 'inspect' else export_document(args)
    except Exception as error:
        emit({'ok': False, 'error': str(error), 'type': type(error).__name__})
        raise SystemExit(1)


if __name__ == '__main__':
    main()
