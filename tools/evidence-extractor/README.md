# Cliath evidence extractor

This command converts the bytes of one staged file into cited text. Run it in a separate process with a private working directory and enforced time and memory limits. Give it the staged copy whose size and SHA-256 the caller has already checked against the project evidence record.

```sh
python -m pip install --require-hashes -r tools/evidence-extractor/requirements.txt
python tools/evidence-extractor/extract_evidence.py pdf /path/to/fictional-evidence.pdf
python -m unittest discover -s tools/evidence-extractor -p 'test_*.py'
```

The format argument accepts `pdf`, `docx` or `xlsx`. The JSON result includes the source hash, byte size, media type, extractor version, and text with stable page, paragraph, or sheet and row anchors. Spreadsheet rows preserve cell coordinates and any saved formula result. The extractor never evaluates formulas. `pdfPagesWithoutText` tells the caller which pages may need OCR or a manual preview. A PDF with no extractable text returns `pdf_requires_ocr`. Word extraction covers body text and tables, while spreadsheets use stored cell values. Scans, Office images, comments and headers have their own verification requirements.

A caller must capture successful standard output privately because it contains evidence. Failures print a fixed reason to standard error and return exit code `1`. The CLI applies input, Office archive, PDF page and extracted-text limits. The worker still needs to verify content safety, handle failed or partial extraction, and publish results under the correct project permission. The web app currently stages and quarantines these formats pending that worker connection.
