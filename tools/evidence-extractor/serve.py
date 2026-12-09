"""Run document scanning and extraction in a credential-free private service."""

import json
import os
import resource
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

from extract_evidence import MAX_SOURCE_BYTES, MEDIA_TYPES


EXTRACTOR = Path(__file__).with_name("extract_evidence.py")
MAX_OUTPUT_BYTES = 8 * 1024 * 1024
FORMAT_BY_MEDIA_TYPE = {media_type: file_format for file_format, media_type in MEDIA_TYPES.items()}
CHILD_ENVIRONMENT = {"PATH": os.defpath, "LANG": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1"}


def scan_document(source_file, directory):
    # Treat all alerts, including documents the scanner could not fully inspect,
    # as a quarantine. Scanner errors and stale signatures are retriable.
    command = [
        "clamscan",
        "--database=/var/lib/clamav",
        "--official-db-only=yes",
        "--fail-if-cvd-older-than=2",
        "--alert-exceeds-max=yes",
        "--alert-encrypted=yes",
        "--alert-broken=yes",
        "--alert-macros=yes",
        "--max-filesize=16M",
        "--max-scansize=80M",
        "--max-scantime=45000",
        f"--tempdir={directory}",
        str(source_file),
    ]
    try:
        scanner = subprocess.run(command, cwd=directory, env=CHILD_ENVIRONMENT, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=50, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return "retry"
    return {0: "clean", 1: "quarantined"}.get(scanner.returncode, "retry")


def extraction_process_limits():
    # The service has a separate workload identity and container resources.
    # The child also has its own output, address space and CPU ceilings.
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES))
    resource.setrlimit(resource.RLIMIT_AS, (384 * 1024 * 1024, 384 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (20, 21))


def parse_scanned_document(file_format, source_file, directory):
    with (directory / "extract.json").open("w+b") as output, (directory / "reason").open("w+b") as error:
        try:
            parser = subprocess.run(
                [sys.executable, "-I", str(EXTRACTOR), file_format, str(source_file)], cwd=directory,
                env=CHILD_ENVIRONMENT, stdin=subprocess.DEVNULL, stdout=output, stderr=error,
                timeout=25, check=False, preexec_fn=extraction_process_limits,
            )
        except (OSError, subprocess.TimeoutExpired, subprocess.SubprocessError):
            return {"status": "retry"}

        if parser.returncode == 1:
            error.seek(0)
            reason = error.read(128).strip()
            if reason == b"pdf_requires_ocr":
                return {"status": "needs_ocr"}
            if reason.endswith(b"limit_exceeded"):
                return {"status": "limit_exceeded"}
            return {"status": "unreadable"}
        if parser.returncode != 0:
            return {"status": "retry"}

        output.seek(0)
        document = json.loads(output.read(MAX_OUTPUT_BYTES))
        if document["pdfPagesWithoutText"]:
            return {"status": "needs_ocr"}
        document["scanPolicy"] = "cliath-clamav-v1"
        return {"status": "ready", "document": document}


def inspect_document(source, media_type):
    file_format = FORMAT_BY_MEDIA_TYPE[media_type]
    with TemporaryDirectory(prefix="cliath-document-") as temporary_path:
        directory = Path(temporary_path)
        source_file = directory / f"original.{file_format}"
        source_file.write_bytes(source)
        scan_status = scan_document(source_file, directory)
        if scan_status != "clean":
            return {"status": scan_status}
        return parse_scanned_document(file_format, source_file, directory)


class DocumentRequest(BaseHTTPRequestHandler):
    timeout = 30

    def log_message(self, *_args):
        # Request bodies, filenames, extracted text and scanner output stay private.
        return

    def reply(self, status, result):
        response = json.dumps(result, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(response)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(response)

    def do_POST(self):
        if self.path != "/extract":
            self.reply(404, {"status": "unavailable"})
            return

        media_type = self.headers.get("Content-Type")
        length_header = self.headers.get("Content-Length", "")
        if (media_type not in FORMAT_BY_MEDIA_TYPE or not length_header.isascii()
                or not length_header.isdecimal() or len(length_header) > 8 or self.headers.get("Transfer-Encoding")):
            self.reply(400, {"status": "unavailable"})
            return

        byte_size = int(length_header)
        if not 0 < byte_size <= MAX_SOURCE_BYTES:
            self.reply(413, {"status": "limit_exceeded"})
            return

        try:
            source = self.rfile.read(byte_size)
            if len(source) != byte_size:
                self.reply(400, {"status": "unavailable"})
                return
            result = inspect_document(source, media_type)
        except Exception:
            self.reply(503, {"status": "retry"})
            return
        self.reply(200, result)


class DocumentServer(HTTPServer):
    def handle_error(self, _request, _address):
        print("cliath.document_parser_request_failed", file=sys.stderr)


if __name__ == "__main__":
    with DocumentServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), DocumentRequest) as server:
        server.serve_forever()
