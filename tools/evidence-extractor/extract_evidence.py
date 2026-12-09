"""Extract anchored text from one staged evidence file in an isolated process."""

import argparse
import hashlib
import json
import logging
import re
import sys
from io import BytesIO
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree
from zipfile import ZipFile

from pypdf import PdfReader


MAX_SOURCE_BYTES = 8 * 1024 * 1024
MAX_ARCHIVE_ENTRIES = 4096
MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
MAX_XML_BYTES = 12 * 1024 * 1024
MAX_PDF_PAGES = 500
MAX_EXTRACT_COUNT = 2000
MAX_EXTRACT_LENGTH = 2000
MAX_EXTRACT_BYTES = 1024 * 1024

MEDIA_TYPES = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
SHEET = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
OFFICE_RELATIONS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PACKAGE_RELATIONS = "{http://schemas.openxmlformats.org/package/2006/relationships}"
WORKSHEET_RELATION = OFFICE_RELATIONS[1:-1] + "/worksheet"
CELL_REFERENCE = re.compile(r"[A-Z]{1,3}[1-9][0-9]{0,6}")
ROW_NUMBER = re.compile(r"[1-9][0-9]{0,6}")
UNSAFE_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]")
XML_DECLARATION = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)


class ExtractionError(Exception):
    """A fixed reason code safe to return outside the parser."""


class AnchoredExtracts:
    def __init__(self):
        self.items = []
        self.content_bytes = 0

    def add(self, anchor, text):
        cleaned_text = UNSAFE_TEXT.sub("", text).strip()
        if not cleaned_text:
            return

        for start in range(0, len(cleaned_text), MAX_EXTRACT_LENGTH):
            content = cleaned_text[start:start + MAX_EXTRACT_LENGTH].strip()
            if not content:
                continue

            self.content_bytes += len(content.encode("utf-8"))
            if len(self.items) >= MAX_EXTRACT_COUNT or self.content_bytes > MAX_EXTRACT_BYTES:
                raise ExtractionError("extract_limit_exceeded")

            part = start // MAX_EXTRACT_LENGTH + 1
            part_anchor = anchor if part == 1 else f"{anchor}:part:{part}"
            self.items.append({"anchor": part_anchor, "content": content})


def extract_pdf(source, extracts):
    if not source.startswith(b"%PDF-"):
        raise ExtractionError("invalid_pdf_header")

    reader = PdfReader(BytesIO(source), strict=True)
    if reader.is_encrypted:
        raise ExtractionError("encrypted_document")
    if len(reader.pages) > MAX_PDF_PAGES:
        raise ExtractionError("pdf_page_limit_exceeded")

    pages_without_text = []
    for page_number, page in enumerate(reader.pages, start=1):
        extract_count = len(extracts.items)
        extracts.add(f"page:{page_number}", page.extract_text())
        if len(extracts.items) == extract_count:
            pages_without_text.append(page_number)
    return pages_without_text


def office_archive_entries(archive):
    entries = archive.infolist()
    if len(entries) > MAX_ARCHIVE_ENTRIES:
        raise ExtractionError("archive_limit_exceeded")

    names = set()
    expanded_bytes = 0
    for entry in entries:
        name = entry.orig_filename
        path_segments = name.rstrip("/").split("/")
        if any(segment in ("", ".", "..") for segment in path_segments):
            raise ExtractionError("invalid_archive_path")
        if "\\" in name or ":" in name or "\x00" in name or name in names:
            raise ExtractionError("invalid_archive_path")
        if entry.flag_bits & 1:
            raise ExtractionError("encrypted_document")
        if path_segments[-1].casefold() in ("vbaproject.bin", "vbaprojectsignature.bin"):
            raise ExtractionError("macro_enabled_document")

        names.add(name)
        expanded_bytes += entry.file_size
        if expanded_bytes > MAX_ARCHIVE_BYTES:
            raise ExtractionError("archive_limit_exceeded")

    return names


def read_office_xml(archive, name):
    # Read only the selected member and bound the actual decompressed bytes.
    if archive.getinfo(name).file_size > MAX_XML_BYTES:
        raise ExtractionError("office_xml_limit_exceeded")
    with archive.open(name) as member:
        xml_bytes = member.read(MAX_XML_BYTES + 1)
    if len(xml_bytes) > MAX_XML_BYTES:
        raise ExtractionError("office_xml_limit_exceeded")

    xml_text = xml_bytes.decode("utf-8-sig")
    if "\x00" in xml_text or XML_DECLARATION.search(xml_text):
        raise ExtractionError("unsafe_xml_declaration")
    return ElementTree.fromstring(xml_text)


def word_paragraph_text(paragraph):
    pieces = []
    for element in paragraph.iter():
        if element.tag == WORD + "t":
            pieces.append(element.text or "")
        elif element.tag == WORD + "tab":
            pieces.append("\t")
        elif element.tag in (WORD + "br", WORD + "cr"):
            pieces.append("\n")
    return "".join(pieces)


def extract_word(archive, extracts):
    document = read_office_xml(archive, "word/document.xml")
    body = document.find(WORD + "body")
    if document.tag != WORD + "document" or body is None:
        raise ExtractionError("invalid_word_document")

    # Count blank paragraphs too, so the anchor survives an empty source paragraph.
    for paragraph_number, paragraph in enumerate(body.iter(WORD + "p"), start=1):
        extracts.add(f"paragraph:{paragraph_number}", word_paragraph_text(paragraph))


def worksheet_paths(archive):
    relations = read_office_xml(archive, "xl/_rels/workbook.xml.rels")
    paths = {}
    for relationship in relations.findall(PACKAGE_RELATIONS + "Relationship"):
        if relationship.get("Type") != WORKSHEET_RELATION:
            continue

        target = relationship.get("Target", "")
        target = target[1:] if target.startswith("/") else f"xl/{target}"
        target_path = PurePosixPath(target)
        relation_id = relationship.get("Id")
        if (
            relationship.get("TargetMode", "Internal") != "Internal"
            or target_path.parent != PurePosixPath("xl/worksheets")
            or target_path.suffix != ".xml"
            or str(target_path) != target
            or not relation_id
            or relation_id in paths
        ):
            raise ExtractionError("invalid_worksheet_relation")
        paths[relation_id] = target
    return paths


def spreadsheet_text(container):
    if container is None:
        return ""
    # Phonetic annotations are separate from the cell text shown in the sheet.
    parts = container.findall(SHEET + "t") + container.findall(f"{SHEET}r/{SHEET}t")
    return "".join(part.text or "" for part in parts)


def spreadsheet_cell_value(cell, shared_strings):
    cell_type = cell.get("t")
    value = cell.findtext(SHEET + "v", default="")
    if cell_type == "s":
        if not value.isascii() or not value.isdecimal() or len(value) > 8:
            raise ExtractionError("invalid_shared_string_reference")
        index = int(value)
        if index >= len(shared_strings):
            raise ExtractionError("invalid_shared_string_reference")
        value = shared_strings[index]
    elif cell_type == "inlineStr":
        value = spreadsheet_text(cell.find(SHEET + "is"))
    elif cell_type == "b":
        value = {"0": "FALSE", "1": "TRUE"}.get(value, value)

    formula = cell.findtext(SHEET + "f", default="")
    if formula:
        saved_value = f" (saved value: {value})" if value else " (no saved value)"
        return f"={formula}{saved_value}"
    return value


def extract_worksheet(worksheet, sheet_name, sheet_number, shared_strings, extracts):
    sheet_data = worksheet.find(SHEET + "sheetData")
    if worksheet.tag != SHEET + "worksheet" or sheet_data is None:
        raise ExtractionError("invalid_worksheet")

    previous_row_number = 0
    for row in sheet_data.findall(SHEET + "row"):
        row_label = row.get("r", str(previous_row_number + 1))
        if not ROW_NUMBER.fullmatch(row_label):
            raise ExtractionError("invalid_worksheet_row")
        row_number = int(row_label)
        if not previous_row_number < row_number <= 1048576:
            raise ExtractionError("invalid_worksheet_row")
        previous_row_number = row_number

        cells = []
        row_bytes = len(sheet_name.encode("utf-8"))
        for cell in row.findall(SHEET + "c"):
            value = spreadsheet_cell_value(cell, shared_strings)
            if not value:
                continue
            reference = cell.get("r", "")
            column = reference.rstrip("0123456789")
            if not CELL_REFERENCE.fullmatch(reference) or column + row_label != reference:
                raise ExtractionError("invalid_spreadsheet_cell")
            cell_text = f"{reference}: {value}"
            row_bytes += len(cell_text.encode("utf-8")) + 1
            if extracts.content_bytes + row_bytes > MAX_EXTRACT_BYTES:
                raise ExtractionError("extract_limit_exceeded")
            cells.append(cell_text)

        if cells:
            content = "\n".join([sheet_name, *cells])
            extracts.add(f"sheet:{sheet_number}:row:{row_number}", content)


def extract_spreadsheet(archive, archive_names, extracts):
    workbook = read_office_xml(archive, "xl/workbook.xml")
    if workbook.tag != SHEET + "workbook":
        raise ExtractionError("invalid_spreadsheet")

    paths = worksheet_paths(archive)
    shared_strings = []
    if "xl/sharedStrings.xml" in archive_names:
        strings = read_office_xml(archive, "xl/sharedStrings.xml")
        shared_strings = [spreadsheet_text(item) for item in strings.findall(SHEET + "si")]

    seen_paths = set()
    for sheet_number, sheet in enumerate(workbook.findall(f"{SHEET}sheets/{SHEET}sheet"), start=1):
        relationship_id = sheet.get(OFFICE_RELATIONS + "id")
        sheet_name = sheet.get("name")
        sheet_path = paths.get(relationship_id)
        if not sheet_name or not sheet_path or sheet_path in seen_paths:
            raise ExtractionError("invalid_worksheet_relation")

        seen_paths.add(sheet_path)
        worksheet = read_office_xml(archive, sheet_path)
        extract_worksheet(worksheet, sheet_name, sheet_number, shared_strings, extracts)


def extract_evidence(source, source_format):
    if source_format not in MEDIA_TYPES:
        raise ExtractionError("unsupported_format")
    if not source or len(source) > MAX_SOURCE_BYTES:
        raise ExtractionError("source_size_out_of_bounds")

    extracts = AnchoredExtracts()
    pages_without_text = []
    if source_format == "pdf":
        pages_without_text = extract_pdf(source, extracts)
    else:
        with ZipFile(BytesIO(source)) as archive:
            archive_names = office_archive_entries(archive)
            if "[Content_Types].xml" not in archive_names:
                raise ExtractionError("invalid_office_package")
            if source_format == "docx":
                extract_word(archive, extracts)
            else:
                extract_spreadsheet(archive, archive_names, extracts)

    if not extracts.items:
        reason = "pdf_requires_ocr" if source_format == "pdf" else "no_extractable_text"
        raise ExtractionError(reason)

    return {
        "sourceSha256": hashlib.sha256(source).hexdigest(),
        "byteSize": len(source),
        "mediaType": MEDIA_TYPES[source_format],
        "extractionVersion": "cliath-evidence-extractor/1",
        "pdfPagesWithoutText": pages_without_text,
        "extracts": extracts.items,
    }


def main():
    arguments = argparse.ArgumentParser(description=__doc__)
    arguments.add_argument("format", choices=MEDIA_TYPES)
    arguments.add_argument("source", type=Path)
    options = arguments.parse_args()

    # Library diagnostics may contain document contents. The CLI emits fixed errors.
    logging.disable(logging.CRITICAL)
    try:
        with options.source.open("rb") as source_file:
            source = source_file.read(MAX_SOURCE_BYTES + 1)
        result = extract_evidence(source, options.format)
    except ExtractionError as failure:
        print(str(failure), file=sys.stderr)
        return 1
    except Exception:
        print("document_could_not_be_parsed", file=sys.stderr)
        return 1

    # The caller owns this private result stream and the processing time/memory limits.
    json.dump(result, sys.stdout, separators=(",", ":"))
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
