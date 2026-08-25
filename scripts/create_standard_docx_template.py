"""Create the built-in Chinese technical-report Word template.

The generated document is intentionally a normal .docx rather than a .dotx:
python-docx can copy it without requiring Microsoft Word, while retaining styles,
section geometry, headers, footers, and placeholder text.
"""

from argparse import ArgumentParser
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor


BLUE = "2E74B5"
DARK_BLUE = "1F4D78"
TEXT = "25282D"
MUTED = "667085"
LIGHT = "E8EEF5"
CODE_BG = "F2F4F7"


def set_font(style, latin="Aptos", east_asia="Microsoft YaHei", size=11, color=TEXT, bold=False):
    style.font.name = latin
    style.font.size = Pt(size)
    style.font.color.rgb = RGBColor.from_string(color)
    style.font.bold = bold
    fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
    fonts.set(qn("w:ascii"), latin)
    fonts.set(qn("w:hAnsi"), latin)
    fonts.set(qn("w:eastAsia"), east_asia)


def set_cell_margins(cell, top=80, start=120, bottom=80, end=120):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for edge, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{edge}"))
        if node is None:
            node = OxmlElement(f"w:{edge}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def add_field(paragraph, instruction):
    run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    text = OxmlElement("w:instrText")
    text.set(qn("xml:space"), "preserve")
    text.text = instruction
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    fallback = OxmlElement("w:t")
    fallback.text = "1"
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.extend((begin, text, separate, fallback, end))
    return run


def shade_paragraph(paragraph, fill):
    shading = OxmlElement("w:shd")
    shading.set(qn("w:fill"), fill)
    paragraph._p.get_or_add_pPr().append(shading)


def configure_styles(document):
    styles = document.styles
    normal = styles["Normal"]
    set_font(normal, size=11)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(4)
    normal.paragraph_format.line_spacing = 1.50
    normal.paragraph_format.first_line_indent = Cm(0.74)
    normal.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY

    title = styles["Title"]
    set_font(title, size=28, color=DARK_BLUE, bold=True)
    title.paragraph_format.space_after = Pt(12)

    subtitle = styles["Subtitle"]
    set_font(subtitle, size=13, color=MUTED)
    subtitle.paragraph_format.space_after = Pt(18)

    for name, size, color, before, after in (
        ("Heading 1", 16, BLUE, 16, 8),
        ("Heading 2", 13, BLUE, 12, 6),
        ("Heading 3", 12, DARK_BLUE, 8, 4),
        ("Heading 4", 11, DARK_BLUE, 6, 3),
    ):
        style = styles[name]
        set_font(style, size=size, color=color, bold=True)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True

    for name in ("List Bullet", "List Number"):
        style = styles[name]
        set_font(style, size=11)
        style.paragraph_format.left_indent = Cm(1.27)
        style.paragraph_format.first_line_indent = Cm(-0.635)
        style.paragraph_format.space_after = Pt(8)
        style.paragraph_format.line_spacing = 1.167

    quote = styles["Quote"]
    set_font(quote, size=10.5, color=MUTED)
    quote.paragraph_format.left_indent = Cm(0.8)
    quote.paragraph_format.right_indent = Cm(0.4)
    quote.paragraph_format.space_after = Pt(8)

    caption = styles["Caption"]
    set_font(caption, size=9, color=MUTED)
    caption.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    caption.paragraph_format.space_after = Pt(8)

    if "Code Block" not in styles:
        code = styles.add_style("Code Block", WD_STYLE_TYPE.PARAGRAPH)
        code.base_style = normal
    else:
        code = styles["Code Block"]
    set_font(code, latin="Consolas", east_asia="Microsoft YaHei", size=9, color=TEXT)
    code.paragraph_format.left_indent = Cm(0.45)
    code.paragraph_format.right_indent = Cm(0.45)
    code.paragraph_format.space_before = Pt(4)
    code.paragraph_format.space_after = Pt(8)
    code.paragraph_format.line_spacing = 1.0
    shade_paragraph(document.add_paragraph(style=code), CODE_BG)
    document.paragraphs[-1]._element.getparent().remove(document.paragraphs[-1]._element)

    if "Technical Table" not in styles:
        table_style = styles.add_style("Technical Table", WD_STYLE_TYPE.TABLE)
        table_style.base_style = styles["Table Grid"]


def configure_section(section):
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.54)
    section.bottom_margin = Cm(2.54)
    section.left_margin = Cm(2.54)
    section.right_margin = Cm(2.54)
    section.header_distance = Cm(1.25)
    section.footer_distance = Cm(1.25)


def configure_header_footer(section):
    header = section.header
    paragraph = header.paragraphs[0]
    paragraph.text = "Rodya · 罗佳  |  标准技术报告  |  {{document_title}}"
    paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    for run in paragraph.runs:
        run.font.size = Pt(8.5)
        run.font.color.rgb = RGBColor.from_string(MUTED)

    footer = section.footer
    paragraph = footer.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run("第 ")
    run.font.size = Pt(8.5)
    page = add_field(paragraph, " PAGE ")
    page.font.size = Pt(8.5)
    run = paragraph.add_run(" 页")
    run.font.size = Pt(8.5)


def create_template(output):
    document = Document()
    configure_styles(document)
    section = document.sections[0]
    configure_section(section)
    configure_header_footer(section)

    spacer = document.add_paragraph()
    spacer.paragraph_format.space_after = Pt(72)

    label = document.add_paragraph()
    label.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = label.add_run("TECHNICAL REPORT")
    run.font.name = "Aptos"
    run.font.size = Pt(10)
    run.font.bold = True
    run.font.color.rgb = RGBColor.from_string(BLUE)

    title = document.add_paragraph("{{document_title}}", style="Title")
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    subtitle = document.add_paragraph("{{subtitle}}", style="Subtitle")
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER

    line = document.add_paragraph()
    line.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = line.add_run("━" * 18)
    run.font.color.rgb = RGBColor.from_string(LIGHT)
    run.font.size = Pt(10)

    metadata = document.add_table(rows=2, cols=2)
    metadata.alignment = 1
    metadata.autofit = False
    labels = (("编制", "{{author}}"), ("日期", "{{date}}"))
    for row, (key, value) in zip(metadata.rows, labels):
        row.cells[0].width = Cm(2.3)
        row.cells[1].width = Cm(7.0)
        row.cells[0].text = key
        row.cells[1].text = value
        for cell in row.cells:
            set_cell_margins(cell, 90, 130, 90, 130)
            for paragraph in cell.paragraphs:
                paragraph.paragraph_format.space_after = Pt(0)
                for run in paragraph.runs:
                    run.font.size = Pt(10)
        for run in row.cells[0].paragraphs[0].runs:
            run.bold = True
            run.font.color.rgb = RGBColor.from_string(DARK_BLUE)

    document.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    marker = document.add_paragraph("{{content}}")
    marker.style = document.styles["Normal"]

    document.core_properties.title = "罗佳标准技术报告模板"
    document.core_properties.subject = "支持罗佳模板化 Word 导出的标准中文技术报告模板"
    document.core_properties.author = "罗佳"
    settings = document.settings._element
    update_fields = OxmlElement("w:updateFields")
    update_fields.set(qn("w:val"), "true")
    settings.append(update_fields)

    output.parent.mkdir(parents=True, exist_ok=True)
    document.save(output)


def main():
    parser = ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    create_template(args.output.resolve())


if __name__ == "__main__":
    main()
