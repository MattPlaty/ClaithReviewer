import PDFDocument from "pdfkit";
import { reportFieldLabels, reportFields } from "../domain/assessment-report.ts";
import type { ReportCitation, ReportFileFormat, ReportVersion } from "../domain/assessment-report.ts";
import { reviewPriorityLabels } from "../domain/assessment-review.ts";

export const reportFileTypes: Record<ReportFileFormat, string> = {
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
};

const colours = { ink: "#193238", muted: "#48615e", accent: "#15675d", line: "#c6d8d3" };
const reportBasis = "The report reflects the supplied evidence and saved human decisions. It provides no certification.";

function statusText(report: ReportVersion): string {
  return report.status === "issued" ? "ISSUED - HUMAN APPROVED" : "DRAFT - HUMAN REVIEW REQUIRED";
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function markdownText(value: string): string {
  return escapeHtml(value).replace(/[\\\x60*_{}\[\]()#+.!|]/g, "\\$&");
}

function citationUrl(citation: ReportCitation, report: ReportVersion, projectId: string, origin: string): string {
  const projectPath = `/projects/${encodeURIComponent(projectId)}/assessments/${encodeURIComponent(report.assessmentId)}`;
  return new URL(`${projectPath}#source-${encodeURIComponent(citation.findingId)}-${encodeURIComponent(citation.chunkId)}`, origin).href;
}

function reportHtml(report: ReportVersion, projectId: string, origin: string): string {
  function citationItem(citation: ReportCitation): string {
    return `<li><a href="${escapeHtml(citationUrl(citation, report, projectId, origin))}">${escapeHtml(citation.title)} · ${escapeHtml(citation.sourceAnchor)}</a></li>`;
  }
  const metadata = reportFields.map((field) =>
    `<div><dt>${reportFieldLabels[field]}</dt><dd>${escapeHtml(report.documentControl[field] || "Pending")}</dd></div>`).join("");
  const contents = report.sections.map((section, index) =>
    `<li><a href="#report-section-${index}">${escapeHtml(section.title)}</a></li>`).join("");
  const sections = report.sections.map((section, index) => {
    const findings = section.findings.map((finding) => `<article>
      <h3>${escapeHtml(finding.criterionReference)} · ${escapeHtml(finding.title)}</h3>
      ${finding.priority ? `<p>Confirmed priority: ${reviewPriorityLabels[finding.priority]}</p>` : ""}
      <p>${escapeHtml(finding.interpretation)}</p><ul>${finding.citations.map(citationItem).join("")}</ul>
      <p><strong>Recommendation ${finding.recommendationNumber}</strong> ${escapeHtml(finding.action)}</p>
    </article>`).join("");
    return `<section id="report-section-${index}"><h2>${index + 1}. ${escapeHtml(section.title)}</h2>
      <p>${escapeHtml(section.body)}</p>${findings}
      ${section.inventory ? `<ul>${section.inventory.map(citationItem).join("")}</ul>` : ""}</section>`;
  }).join("");

  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(report.title)}</title>
    <style>
      @page { size: A4; margin: 20mm; }
      body { max-width: 52rem; margin: 2rem auto; padding: 0 1rem; font: 16px/1.55 system-ui; color: #193238; }
      header { border-top: .35rem solid #15675d; padding-block: 1rem; }
      dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr)); gap: .8rem; }
      dd { margin: 0; } dt, .status { font-weight: bold; }
      p, dd { white-space: pre-wrap; overflow-wrap: anywhere; }
      h2, h3 { break-after: avoid; } a { color: #15675d; }
      article { border-top: 1px solid #c6d8d3; }
      @media print { header, nav { break-after: page; } }
    </style></head><body>
    <header><p class="status">${statusText(report)} · CLIENT CONFIDENTIAL</p><h1>${escapeHtml(report.title)}</h1>
    <p>Version ${report.version}</p><dl>${metadata}</dl></header>
    <nav aria-label="Report contents"><h2>Contents</h2><ol>${contents}</ol></nav>
    <main>${sections}</main><footer><p>${reportBasis}</p>
    ${report.issuedBy ? `<p>Issued by ${escapeHtml(report.issuedBy)} on ${escapeHtml(report.createdAt.slice(0, 10))}.</p>` : ""}
    </footer></body></html>`;
}

function reportMarkdown(report: ReportVersion, projectId: string, origin: string): string {
  const content = [
    `# ${markdownText(report.title)}`, `${statusText(report)} · CLIENT CONFIDENTIAL`, `Version ${report.version}`,
    ...reportFields.map((field) => `${reportFieldLabels[field]}: ${markdownText(report.documentControl[field] || "Pending")}`),
    "## Contents", report.sections.map((section, index) => `${index + 1}. ${markdownText(section.title)}`).join("\n"),
  ];
  function citationLine(citation: ReportCitation): string {
    return `- [${markdownText(citation.title)} · ${markdownText(citation.sourceAnchor)}](<${citationUrl(citation, report, projectId, origin)}>)`;
  }
  for (const [index, section] of report.sections.entries()) {
    content.push(`## ${index + 1}. ${markdownText(section.title)}`, markdownText(section.body));
    for (const finding of section.findings) {
      content.push(`### ${markdownText(finding.criterionReference)} · ${markdownText(finding.title)}`);
      if (finding.priority) content.push(`Confirmed priority: ${reviewPriorityLabels[finding.priority]}`);
      content.push(markdownText(finding.interpretation), finding.citations.map(citationLine).join("\n"),
        `Recommendation ${finding.recommendationNumber}: ${markdownText(finding.action)}`);
    }
    if (section.inventory) content.push(section.inventory.map(citationLine).join("\n"));
  }
  content.push(reportBasis);
  if (report.issuedBy) content.push(`Issued by ${markdownText(report.issuedBy)} on ${report.createdAt.slice(0, 10)}.`);
  return `${content.join("\n\n")}\n`;
}

function reportPdf(report: ReportVersion, projectId: string, origin: string): Promise<Buffer> {
  const margin = 52;
  const document = new PDFDocument({
    size: "A4", margins: { top: 70, left: margin, right: margin, bottom: 64 },
    bufferPages: true, autoFirstPage: false,
    info: { Title: report.title, Author: report.documentControl.preparedBy || "Cliath" },
  });

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    function ensureSpace(height: number) {
      if (document.y + height > document.page.height - document.page.margins.bottom) document.addPage();
    }

    function heading(text: string, size: number) {
      ensureSpace(size + 44);
      document.font("Helvetica-Bold").fontSize(size).fillColor(colours.accent).text(text).moveDown(0.35);
    }

    function paragraph(text: string) {
      document.font("Helvetica").fontSize(11).fillColor(colours.ink).text(text, { lineGap: 3 }).moveDown(0.6);
    }

    function source(citation: ReportCitation) {
      document.font("Helvetica").fontSize(10).fillColor(colours.accent)
        .text(`${citation.title} · ${citation.sourceAnchor}`, {
          underline: true, link: citationUrl(citation, report, projectId, origin),
        }).moveDown(0.3);
    }

    try {
      document.addPage();
      document.y = 105;
      paragraph("CLIENT CONFIDENTIAL");
      heading(report.title, 28);
      heading(report.documentControl.organisation || "Organisation pending", 18);
      paragraph(`${statusText(report)} · Version ${report.version}`);
      for (const field of reportFields) {
        if (field === "objective" || field === "scope") continue;
        paragraph(`${reportFieldLabels[field]}: ${report.documentControl[field] || "Pending"}`);
      }

      document.addPage();
      const contentsPage = document.bufferedPageRange().count - 1;
      document.addPage();
      const starts: number[] = [];
      for (const [index, section] of report.sections.entries()) {
        ensureSpace(90);
        starts.push(document.bufferedPageRange().count);
        heading(`${index + 1}. ${section.title}`, 15);
        paragraph(section.body);
        for (const finding of section.findings) {
          heading(`${finding.criterionReference} · ${finding.title}`, 12);
          if (finding.priority) paragraph(`Confirmed priority: ${reviewPriorityLabels[finding.priority]}`);
          paragraph(finding.interpretation);
          finding.citations.forEach(source);
          paragraph(`Recommendation ${finding.recommendationNumber}: ${finding.action}`);
        }
        section.inventory?.forEach(source);
      }
      heading("Report basis and issue", 15);
      paragraph(reportBasis);
      if (report.issuedBy) paragraph(`Issued by ${report.issuedBy} on ${report.createdAt.slice(0, 10)}.`);

      const pageCount = document.bufferedPageRange().count;
      document.switchToPage(contentsPage);
      document.y = 70;
      heading("Contents", 24);
      for (const [index, section] of report.sections.entries()) {
        document.font("Helvetica").fontSize(10).fillColor(colours.ink)
          .text(`${index + 1}. ${section.title}  ·  ${starts[index]}`, { lineGap: 4 });
      }

      for (let index = 0; index < pageCount; index += 1) {
        document.switchToPage(index);
        const { height, width, margins } = document.page;
        const bottom = margins.bottom;
        margins.bottom = 0;
        document.strokeColor(colours.line).lineWidth(0.6).moveTo(margin, 50).lineTo(width - margin, 50).stroke();
        document.font("Helvetica-Bold").fontSize(8).fillColor(colours.accent)
          .text("CLIATH · CLIENT CONFIDENTIAL", margin, 32, { lineBreak: false });
        document.font("Helvetica").fontSize(8).fillColor(colours.muted)
          .text(`${statusText(report)} · Page ${index + 1} of ${pageCount}`, margin, height - 40, { lineBreak: false });
        margins.bottom = bottom;
      }
      document.end();
    } catch (error) {
      document.destroy();
      reject(error);
    }
  });
}

export async function renderReport(report: ReportVersion, projectId: string, origin: string, format: ReportFileFormat) {
  if (format === "pdf") return new Uint8Array(await reportPdf(report, projectId, origin));
  if (format === "html") return reportHtml(report, projectId, origin);
  if (format === "md") return reportMarkdown(report, projectId, origin);
  return JSON.stringify(report, null, 2);
}
