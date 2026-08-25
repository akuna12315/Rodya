# -*- coding: utf-8 -*-
"""安全、只读地提取 .docx 正文、表格及页眉页脚文本。"""
import argparse
import json
import sys
import zipfile
from pathlib import Path

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8')

try:
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph
except ImportError as error:
    raise SystemExit('DOCX_DEPENDENCY_MISSING: 请安装 python-docx。') from error


MAX_ARCHIVE_BYTES = 50 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
MAX_ZIP_ENTRIES = 10_000
MAX_BLOCKS = 100_000


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))


def validate_archive(path):
    if path.stat().st_size > MAX_ARCHIVE_BYTES:
        raise ValueError('DOCX_FILE_TOO_LARGE')
    with zipfile.ZipFile(str(path), 'r') as archive:
        entries = archive.infolist()
        if len(entries) > MAX_ZIP_ENTRIES:
            raise ValueError('DOCX_TOO_MANY_PARTS')
        total = sum(entry.file_size for entry in entries)
        if total > MAX_UNCOMPRESSED_BYTES:
            raise ValueError('DOCX_EXPANDED_TOO_LARGE')
        if any(entry.flag_bits & 0x1 for entry in entries):
            raise ValueError('DOCX_ENCRYPTED_PART')


def iter_items(container):
    try:
        return container.iter_inner_content()
    except AttributeError:
        return list(container.paragraphs) + list(container.tables)


def collect_blocks(container, part, blocks, table_counter):
    for item in iter_items(container):
        if len(blocks) >= MAX_BLOCKS:
            raise ValueError('DOCX_TOO_MANY_BLOCKS')
        if isinstance(item, Paragraph):
            text = item.text.strip()
            if text:
                style = item.style.name if item.style is not None else ''
                blocks.append({'type': 'paragraph', 'part': part, 'style': style, 'text': text})
        elif isinstance(item, Table):
            table_counter[0] += 1
            table_index = table_counter[0]
            for row_index, row in enumerate(item.rows, 1):
                if len(blocks) >= MAX_BLOCKS:
                    raise ValueError('DOCX_TOO_MANY_BLOCKS')
                seen = set()
                cells = []
                for cell in row.cells:
                    identity = id(cell._tc)
                    if identity in seen:
                        continue
                    seen.add(identity)
                    cells.append(cell.text.strip())
                blocks.append({'type': 'table_row', 'part': part, 'table': table_index, 'row': row_index, 'cells': cells, 'text': '\t'.join(cells)})


def paginate(blocks, offset, max_chars):
    cursor = 0
    indexed = []
    for block in blocks:
        start = cursor
        end = start + len(block['text'])
        indexed.append((start, end, block))
        cursor = end + 1
    total_chars = cursor
    window_start = min(offset, total_chars)
    window_end = min(total_chars, window_start + max_chars)
    selected = []
    returned = 0
    for start, end, block in indexed:
        left = max(start, window_start)
        right = min(end, window_end)
        if left >= right:
            continue
        text = block['text'][left - start:right - start]
        item = dict(block)
        item['text'] = text
        if left != start or right != end:
            item['partial'] = True
            item.pop('cells', None)
        selected.append(item)
        returned += len(text)
    return {
        'totalChars': total_chars,
        'returnedChars': returned,
        'offset': window_start,
        'nextOffset': window_end,
        'truncated': window_end < total_chars,
        'blocks': selected
    }


def main():
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument('path')
    parser.add_argument('--max-chars', type=int, default=30_000)
    parser.add_argument('--offset', type=int, default=0)
    args = parser.parse_args()
    path = Path(args.path)
    try:
        validate_archive(path)
        document = Document(str(path))
        blocks = []
        table_counter = [0]
        collect_blocks(document, 'body', blocks, table_counter)
        seen_parts = set()
        for section in document.sections:
            for label, part in (('header', section.header), ('footer', section.footer)):
                part_name = str(part.part.partname)
                if part_name in seen_parts:
                    continue
                seen_parts.add(part_name)
                collect_blocks(part, label, blocks, table_counter)
        data = paginate(blocks, max(0, args.offset), max(1_000, min(args.max_chars, 100_000)))
        data['blockCount'] = len(blocks)
        emit({'ok': True, 'data': data})
    except Exception as error:
        emit({'ok': False, 'error': str(error) if isinstance(error, ValueError) else f'DOCX_READ_ERROR:{type(error).__name__}'})


if __name__ == '__main__':
    main()
