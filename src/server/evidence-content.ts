import { createHash } from "node:crypto";
import { maximumEvidenceBytes, maximumTextEvidenceBytes } from "../domain/project-evidence.ts";
import { ApplicationError } from "./application-error.ts";
import { readBoundedBody } from "./bounded-body.ts";
import { requireText } from "./validation.ts";

const mediaTypes = {
  txt: { type: "text/plain", encoding: "text" },
  md: { type: "text/markdown", encoding: "text" },
  markdown: { type: "text/markdown", encoding: "text" },
  csv: { type: "text/csv", encoding: "text" },
  pdf: { type: "application/pdf", encoding: "pdf" },
  docx: { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", encoding: "office" },
  xlsx: { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", encoding: "office" },
} as const;

export interface EvidenceExtract {
  anchor: string;
  content: string;
}

export interface InspectedEvidence {
  filename: string;
  mediaType: string;
  bytes: Buffer;
  sha256: string;
  extracts: EvidenceExtract[];
}

export function evidenceHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function uploadFilename(header: string | null): string {
  if (!header || header.length > 2400) {
    throw new ApplicationError(400, "evidence_filename_invalid", "Provide a file name.");
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(header);
  } catch {
    throw new ApplicationError(400, "evidence_filename_invalid", "The file name is invalid.");
  }
  const filename = requireText(decoded.normalize("NFC"), "File name", 200);
  if (/[\\/\u0000-\u001f\u007f-\u009f]/u.test(filename)) {
    throw new ApplicationError(400, "evidence_filename_invalid", "Use a file name without folder names or control characters.");
  }
  return filename;
}

function extractLines(bytes: Buffer): EvidenceExtract[] {
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ApplicationError(422, "evidence_encoding_invalid", "Save the document as UTF-8 before uploading it.");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(decoded)) {
    throw new ApplicationError(422, "evidence_encoding_invalid", "The text contains unsupported control characters.");
  }

  const extracts: EvidenceExtract[] = [];
  const lines = decoded.split(/\r\n|\n|\r/u);
  for (const [lineIndex, line] of lines.entries()) {
    const characters = Array.from(line);
    for (let column = 0; column < characters.length; column += 2000) {
      const content = characters.slice(column, column + 2000).join("").trim();
      if (!content) continue;
      if (extracts.length >= 2000) {
        throw new ApplicationError(422, "evidence_extract_limit", "Split this text into smaller documents before uploading.");
      }
      const lineAnchor = `line:${lineIndex + 1}`;
      extracts.push({ anchor: column === 0 ? lineAnchor : `${lineAnchor}:col:${column + 1}`, content });
    }
  }
  if (!extracts.length) throw new ApplicationError(422, "evidence_empty", "The document contains no visible text.");
  return extracts;
}

export async function inspectEvidenceUpload(request: Request): Promise<InspectedEvidence> {
  if (request.headers.get("Content-Type") !== "application/octet-stream") {
    throw new ApplicationError(415, "evidence_body_invalid", "Send the original file as binary data.");
  }
  const filename = uploadFilename(request.headers.get("X-Cliath-File-Name"));
  const extension = filename.includes(".") ? filename.split(".").at(-1)?.toLowerCase() ?? "" : "";
  const media = Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension as keyof typeof mediaTypes] : null;
  if (!media) throw new ApplicationError(415, "evidence_type_unsupported", "Choose a TXT, Markdown, CSV, PDF, DOCX or XLSX file.");

  const maximum = media.encoding === "text" ? maximumTextEvidenceBytes : maximumEvidenceBytes;
  const declaredSize = request.headers.get("Content-Length");
  if (declaredSize && Number(declaredSize) > maximum) {
    throw new ApplicationError(413, "request_too_large", "The file exceeds its size limit.");
  }
  const bytes = await readBoundedBody(request.body, maximum);
  if (bytes.length === 0) throw new ApplicationError(422, "evidence_empty", "Choose a file with content.");

  if (media.encoding === "pdf" && !/^%PDF-[12]\.[0-9]/.test(bytes.subarray(0, 8).toString("ascii"))) {
    throw new ApplicationError(422, "evidence_signature_invalid", "The original does not have a PDF file header.");
  }
  if (media.encoding === "office" && !bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) {
    throw new ApplicationError(422, "evidence_signature_invalid", "The original does not have an Office file header.");
  }

  const extracts = media.encoding === "text" ? extractLines(bytes) : [];
  return { filename, bytes, mediaType: media.type, sha256: evidenceHash(bytes), extracts };
}
