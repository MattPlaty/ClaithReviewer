import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from extract_evidence import ExtractionError, extract_evidence


WORD_NAMESPACE = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
SHEET_NAMESPACE = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
DOCUMENT_RELATION = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_RELATION = "http://schemas.openxmlformats.org/package/2006/relationships"


def office_package(members):
    result = BytesIO()
    with ZipFile(result, "w") as archive:
        archive.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        for name, value in members.items():
            archive.writestr(name, value)
    return result.getvalue()


def word_package(body, declarations="", other_members=None):
    document = f'{declarations}<w:document xmlns:w="{WORD_NAMESPACE}"><w:body>{body}</w:body></w:document>'
    return office_package({"word/document.xml": document, **(other_members or {})})


def spreadsheet_package(target="worksheets/sheet1.xml", target_mode="Internal"):
    return office_package({
        "xl/workbook.xml": f'<workbook xmlns="{SHEET_NAMESPACE}" xmlns:r="{DOCUMENT_RELATION}">'
                           '<sheets><sheet name="Inspection register" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{PACKAGE_RELATION}">'
                                     f'<Relationship Id="rId1" Type="{DOCUMENT_RELATION}/worksheet"'
                                     f' Target="{target}" TargetMode="{target_mode}"/></Relationships>',
        "xl/sharedStrings.xml": f'<sst xmlns="{SHEET_NAMESPACE}">'
                                '<si><r><t>Pump</t></r><r><t> A</t></r></si></sst>',
        "xl/worksheets/sheet1.xml": f'<worksheet xmlns="{SHEET_NAMESPACE}"><sheetData><row r="7">'
                                    '<c r="A7" t="s"><v>0</v></c>'
                                    '<c r="B7"><f>SUM(2,3)</f><v>5</v></c>'
                                    '<c r="C7" t="inlineStr"><is><t>Complete</t></is></c>'
                                    '</row></sheetData></worksheet>',
    })


def pdf_fixture(has_text=True, encrypted=False):
    writer = PdfWriter()
    writer.add_blank_page(width=300, height=300)
    if has_text:
        page = writer.add_blank_page(width=300, height=300)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({
                NameObject("/F1"): DictionaryObject({
                    NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/Type1"),
                    NameObject("/BaseFont"): NameObject("/Helvetica"),
                }),
            }),
        })
        stream = DecodedStreamObject()
        stream.set_data(b"BT /F1 11 Tf 20 60 Td (Pump inspection complete) Tj ET")
        page.replace_contents(stream)

    if encrypted:
        writer.encrypt("fictional-fixture-password")
    result = BytesIO()
    writer.write(result)
    return result.getvalue()


class EvidenceExtractionTests(unittest.TestCase):
    def test_pdf_keeps_the_original_page_and_reports_pages_without_text(self):
        source = pdf_fixture()
        result = extract_evidence(source, "pdf")
        self.assertEqual(result["sourceSha256"], hashlib.sha256(source).hexdigest())
        self.assertEqual(result["byteSize"], len(source))
        self.assertEqual(result["mediaType"], "application/pdf")
        self.assertEqual(result["pdfPagesWithoutText"], [1])
        self.assertEqual(result["extracts"], [{"anchor": "page:2", "content": "Pump inspection complete"}])

    def test_pdf_without_text_and_encrypted_pdf_require_separate_handling(self):
        with self.assertRaisesRegex(ExtractionError, "pdf_requires_ocr"):
            extract_evidence(pdf_fixture(has_text=False), "pdf")
        with self.assertRaisesRegex(ExtractionError, "encrypted_document"):
            extract_evidence(pdf_fixture(encrypted=True), "pdf")

    def test_word_anchors_count_blank_paragraphs_and_table_contents(self):
        source = word_package(
            '<w:p><w:r><w:t>Inspection</w:t><w:tab/><w:t>passed</w:t></w:r></w:p><w:p/>'
            '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Pump A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
        )
        result = extract_evidence(source, "docx")
        self.assertEqual(result["extracts"], [
            {"anchor": "paragraph:1", "content": "Inspection\tpassed"},
            {"anchor": "paragraph:3", "content": "Pump A"},
        ])

    def test_spreadsheet_keeps_sheet_row_cell_and_saved_formula_value(self):
        result = extract_evidence(spreadsheet_package(), "xlsx")
        self.assertEqual(result["extracts"], [{
            "anchor": "sheet:1:row:7",
            "content": "Inspection register\nA7: Pump A\nB7: =SUM(2,3) (saved value: 5)\nC7: Complete",
        }])

    def test_office_declines_external_worksheets_xml_entities_and_macros(self):
        cases = [
            (spreadsheet_package("https://example.invalid/sheet.xml", "External"), "xlsx", "invalid_worksheet_relation"),
            (spreadsheet_package("worksheets/../secrets.xml"), "xlsx", "invalid_worksheet_relation"),
            (word_package("", '<!DOCTYPE w:document [<!ENTITY proof "PRIVATE">]>'), "docx", "unsafe_xml_declaration"),
            (word_package("", other_members={"word/vbaProject.bin": b"fixture"}), "docx", "macro_enabled_document"),
            (word_package("", other_members={"../evidence.xml": b"fixture"}), "docx", "invalid_archive_path"),
        ]
        for source, source_format, reason in cases:
            with self.subTest(reason=reason), self.assertRaisesRegex(ExtractionError, reason):
                extract_evidence(source, source_format)

    def test_archive_and_extract_limits_reject_instead_of_silently_truncating(self):
        source = word_package(f'<w:p><w:r><w:t>{"P" * 2005}</w:t></w:r></w:p>')
        result = extract_evidence(source, "docx")
        self.assertEqual([item["anchor"] for item in result["extracts"]], ["paragraph:1", "paragraph:1:part:2"])
        self.assertEqual([len(item["content"]) for item in result["extracts"]], [2000, 5])
        for limit, reason in (
            ("MAX_ARCHIVE_BYTES", "archive_limit_exceeded"),
            ("MAX_XML_BYTES", "office_xml_limit_exceeded"),
            ("MAX_EXTRACT_BYTES", "extract_limit_exceeded"),
            ("MAX_SOURCE_BYTES", "source_size_out_of_bounds"),
        ):
            with self.subTest(limit=limit), patch(f"extract_evidence.{limit}", 1):
                with self.assertRaisesRegex(ExtractionError, reason):
                    extract_evidence(source, "docx")

    def test_cli_returns_private_json_and_fixed_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "private name.docx")
            script = Path(__file__).with_name("extract_evidence.py")
            command = [sys.executable, str(script), "docx", str(path)]
            path.write_bytes(word_package("<w:p><w:r><w:t>Private contents</w:t></w:r></w:p>"))
            success = subprocess.run(command, capture_output=True, check=True)
            self.assertEqual(success.stderr, b"")
            self.assertEqual(json.loads(success.stdout)["extracts"][0]["content"], "Private contents")

            path.write_bytes(b"private data from a malformed file")
            failure = subprocess.run(command, capture_output=True, check=False)
            self.assertEqual(failure.returncode, 1)
            self.assertEqual(failure.stdout, b"")
            self.assertEqual(failure.stderr.strip(), b"document_could_not_be_parsed")


if __name__ == "__main__":
    unittest.main()
