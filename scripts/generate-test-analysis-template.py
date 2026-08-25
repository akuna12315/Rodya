# -*- coding: utf-8 -*-
"""Generate the built-in test-analysis ReportSpec Word template."""
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'templates' / 'test-analysis-report-v1.docx'
BLUE = '1F4D78'
LIGHT_BLUE = 'E8EEF5'
LIGHT_GRAY = 'F2F4F7'
MUTED = '666666'
WIDTH_DXA = 9360
INDENT_DXA = 120


def set_font(run, size=10.5, bold=False, color='000000', east_asia='宋体'):
    run.font.name = 'Calibri'
    run.font.size = Pt(size)
    run.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)
    fonts = run._element.get_or_add_rPr().rFonts
    fonts.set(qn('w:ascii'), 'Calibri')
    fonts.set(qn('w:hAnsi'), 'Calibri')
    fonts.set(qn('w:eastAsia'), east_asia)


def set_cell_margins(cell, top=80, start=120, bottom=80, end=120):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in('w:tcMar')
    if tc_mar is None:
        tc_mar = OxmlElement('w:tcMar')
        tc_pr.append(tc_mar)
    for edge, value in (('top', top), ('start', start), ('bottom', bottom), ('end', end)):
        node = tc_mar.find(qn('w:' + edge))
        if node is None:
            node = OxmlElement('w:' + edge)
            tc_mar.append(node)
        node.set(qn('w:w'), str(value))
        node.set(qn('w:type'), 'dxa')


def shade(cell, fill):
    node = OxmlElement('w:shd')
    node.set(qn('w:fill'), fill)
    cell._tc.get_or_add_tcPr().append(node)


def repeat_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    node = OxmlElement('w:tblHeader')
    node.set(qn('w:val'), 'true')
    tr_pr.append(node)


def set_table_geometry(table, widths):
    table.autofit = False
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    tbl_pr = table._tbl.tblPr
    tbl_w = tbl_pr.first_child_found_in('w:tblW')
    if tbl_w is None:
        tbl_w = OxmlElement('w:tblW'); tbl_pr.append(tbl_w)
    tbl_w.set(qn('w:w'), str(sum(widths))); tbl_w.set(qn('w:type'), 'dxa')
    tbl_ind = tbl_pr.first_child_found_in('w:tblInd')
    if tbl_ind is None:
        tbl_ind = OxmlElement('w:tblInd'); tbl_pr.append(tbl_ind)
    tbl_ind.set(qn('w:w'), str(INDENT_DXA)); tbl_ind.set(qn('w:type'), 'dxa')
    grid = table._tbl.tblGrid
    for child in list(grid):
        grid.remove(child)
    for width in widths:
        col = OxmlElement('w:gridCol'); col.set(qn('w:w'), str(width)); grid.append(col)
    for row in table.rows:
        for index, cell in enumerate(row.cells):
            width = widths[min(index, len(widths) - 1)]
            tc_w = cell._tc.get_or_add_tcPr().first_child_found_in('w:tcW')
            if tc_w is None:
                tc_w = OxmlElement('w:tcW'); cell._tc.get_or_add_tcPr().append(tc_w)
            tc_w.set(qn('w:w'), str(width)); tc_w.set(qn('w:type'), 'dxa')
            set_cell_margins(cell)
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER


def cell_text(cell, value, bold=False, color='000000', align=WD_ALIGN_PARAGRAPH.LEFT, size=9.5):
    paragraph = cell.paragraphs[0]
    paragraph.alignment = align
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(0)
    paragraph.paragraph_format.line_spacing = 1.15
    run = paragraph.add_run(value)
    set_font(run, size=size, bold=bold, color=color)


def page_field(paragraph):
    paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = paragraph.add_run('第 ')
    set_font(run, size=9, color=MUTED)
    fld = OxmlElement('w:fldSimple'); fld.set(qn('w:instr'), 'PAGE')
    paragraph._p.append(fld)
    run = paragraph.add_run(' 页')
    set_font(run, size=9, color=MUTED)


def configure_styles(document):
    normal = document.styles['Normal']
    normal.font.name = 'Calibri'; normal.font.size = Pt(10.5)
    normal._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.25
    normal.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    for name, size, before, after, color in (
        ('Heading 1', 16, 18, 10, BLUE), ('Heading 2', 13, 14, 7, BLUE), ('Heading 3', 12, 10, 5, BLUE), ('Heading 4', 11, 8, 4, BLUE)
    ):
        style = document.styles[name]
        style.font.name = 'Calibri'; style.font.size = Pt(size); style.font.bold = True; style.font.color.rgb = RGBColor.from_string(color)
        style._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
        style.paragraph_format.space_before = Pt(before); style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True


def add_title(document):
    paragraph = document.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(28)
    paragraph.paragraph_format.space_after = Pt(8)
    set_font(paragraph.add_run('{{field:report_name}}'), size=24, bold=True, color=BLUE, east_asia='黑体')
    subtitle = document.add_paragraph()
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    subtitle.paragraph_format.space_after = Pt(22)
    set_font(subtitle.add_run('规范化测试分析报告 · {{field:report_version}}'), size=11, color=MUTED)


def add_metadata_table(document):
    table = document.add_table(rows=3, cols=4)
    table.style = 'Table Grid'
    widths = [1320, 3360, 1320, 3360]
    values = [
        ('测试对象编号', '{{field:test_object_id}}', '测试批次', '{{field:batch_id}}'),
        ('测试时段', '{{field:test_period}}', '测试阶段', '{{field:test_stage}}'),
        ('报告规范', 'test-analysis-v1', '生成方式', '结构化事实 + 确定性规则')
    ]
    for row_index, row_values in enumerate(values):
        for column_index, value in enumerate(row_values):
            cell = table.cell(row_index, column_index)
            label = column_index % 2 == 0
            if label:
                shade(cell, LIGHT_GRAY)
            cell_text(cell, value, bold=label, color=BLUE if label else '000000', size=9.5)
    set_table_geometry(table, widths)


def add_summary_table(document):
    caption = document.add_paragraph()
    caption.paragraph_format.space_before = Pt(12)
    caption.paragraph_format.space_after = Pt(4)
    set_font(caption.add_run('测试判定汇总'), size=11, bold=True, color=BLUE, east_asia='黑体')
    table = document.add_table(rows=3, cols=3)
    table.style = 'Table Grid'
    widths = [1800, 1200, 6360]
    top = table.rows[0]
    cell_text(top.cells[0], '判定类别', bold=True, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
    cell_text(top.cells[1], '统计结果', bold=True, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
    top.cells[1].merge(top.cells[2])
    for cell in top.cells:
        shade(cell, LIGHT_BLUE)
    second = table.rows[1]
    top.cells[0].merge(second.cells[0])
    cell_text(second.cells[1], '数量', bold=True, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
    cell_text(second.cells[2], '测试编号清单', bold=True, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
    for cell in second.cells:
        shade(cell, LIGHT_BLUE)
    repeat_header(top); repeat_header(second)
    marker = table.rows[2]
    cell_text(marker.cells[0], '{{rows:judgement_summary}}{{row:judgement}}')
    cell_text(marker.cells[1], '{{row:count}}', align=WD_ALIGN_PARAGRAPH.CENTER)
    cell_text(marker.cells[2], '{{row:ids}}')
    set_table_geometry(table, widths)


def build():
    document = Document()
    section = document.sections[0]
    section.page_width = Inches(8.5); section.page_height = Inches(11)
    section.top_margin = section.right_margin = section.bottom_margin = section.left_margin = Inches(1)
    section.header_distance = section.footer_distance = Inches(0.492)
    configure_styles(document)
    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.LEFT
    set_font(header.add_run('Rodya · 罗佳 · 标准测试分析报告'), size=9, color=MUTED)
    page_field(section.footer.paragraphs[0])
    add_title(document)
    add_metadata_table(document)
    add_summary_table(document)
    note = document.add_paragraph()
    note.paragraph_format.space_before = Pt(8); note.paragraph_format.space_after = Pt(0)
    set_font(note.add_run('说明：本页字段、统计数量和编号清单均由 ReportSpec 从结构化事实确定性生成。'), size=9, color=MUTED)
    document.add_page_break()
    marker = document.add_paragraph('{{content}}')
    marker.paragraph_format.space_after = Pt(0)
    settings = document.settings._element
    update = OxmlElement('w:updateFields'); update.set(qn('w:val'), 'true'); settings.append(update)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    document.save(OUTPUT)
    print(OUTPUT)


if __name__ == '__main__':
    build()
