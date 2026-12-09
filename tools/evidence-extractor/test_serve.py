import sys
import unittest
from pathlib import Path
from subprocess import CompletedProcess, TimeoutExpired
from tempfile import TemporaryDirectory
from unittest.mock import patch

from extract_evidence import MEDIA_TYPES
from test_extract_evidence import pdf_fixture, word_package

if sys.platform == "linux":
    from serve import inspect_document, scan_document


@unittest.skipUnless(sys.platform == "linux", "the parser service enforces Linux process limits")
class DocumentServiceTests(unittest.TestCase):
    def test_document_is_extracted_in_a_separate_process_after_a_clean_scan(self):
        source = word_package("<w:p><w:r><w:t>Boiler inspection passed.</w:t></w:r></w:p>")
        with patch("serve.scan_document", return_value="clean") as scan:
            result = inspect_document(source, MEDIA_TYPES["docx"])
        original, directory = scan.call_args.args
        self.assertEqual(original.name, "original.docx")
        self.assertFalse(directory.exists())
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["document"]["scanPolicy"], "cliath-clamav-v1")
        self.assertEqual(result["document"]["extracts"], [
            {"anchor": "paragraph:1", "content": "Boiler inspection passed."},
        ])

    def test_partially_readable_pdf_needs_ocr_before_publication(self):
        with patch("serve.scan_document", return_value="clean"):
            result = inspect_document(pdf_fixture(), MEDIA_TYPES["pdf"])
        self.assertEqual(result, {"status": "needs_ocr"})

    def test_no_extractor_runs_on_an_alert_or_scanner_failure(self):
        for status in ("quarantined", "retry"):
            with self.subTest(status=status), patch("serve.scan_document", return_value=status), \
                    patch("serve.parse_scanned_document") as parse:
                self.assertEqual(inspect_document(b"private fixture", MEDIA_TYPES["xlsx"]), {"status": status})
                parse.assert_not_called()

    def test_scanner_accepts_only_a_successful_exit_and_requires_fresh_official_signatures(self):
        with TemporaryDirectory() as temporary_path:
            directory = Path(temporary_path)
            original = directory / "original.pdf"
            for return_code, expected in ((0, "clean"), (1, "quarantined"), (2, "retry")):
                with self.subTest(return_code=return_code), patch("serve.subprocess.run",
                        return_value=CompletedProcess([], return_code)) as execute:
                    self.assertEqual(scan_document(original, directory), expected)
                    command = execute.call_args.args[0]
                    self.assertIn("--official-db-only=yes", command)
                    self.assertIn("--fail-if-cvd-older-than=2", command)
                    self.assertIn("--alert-exceeds-max=yes", command)
            with patch("serve.subprocess.run", side_effect=TimeoutExpired("clamscan", 50)):
                self.assertEqual(scan_document(original, directory), "retry")
