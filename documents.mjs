// 文档文本提取：PDF / DOCX / TXT / MD。
// 纯 JS 实现，不依赖 textutil、unzip、libreoffice 等系统命令，
// 因此 Windows 本地、Linux 服务器上行为一致。
import { extname } from "node:path";
import { extractText as extractPdfText, getDocumentProxy } from "unpdf";
import mammoth from "mammoth";

export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
export const SUPPORTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"];

// 统一换行、去掉零宽字符和过量的连续空白，但保留段落结构给大模型读。
export function normalizeText(raw) {
  return String(raw || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

async function readPdf(buffer) {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
  } catch {
    // 文件损坏、被加密、或根本不是 PDF：给用户可操作的提示，而不是 500。
    throw Object.assign(new Error("无法打开这份 PDF，可能已损坏或设置了打开密码。请换一份文件，或把简历内容粘贴到文本框。"), { code: "NO_TEXT_LAYER" });
  }
  const { text, totalPages } = await extractPdfText(pdf, { mergePages: true });
  const merged = Array.isArray(text) ? text.join("\n") : text;
  return { text: normalizeText(merged), pages: totalPages || 0, method: "unpdf" };
}

async function readDocx(buffer) {
  let value;
  try {
    ({ value } = await mammoth.extractRawText({ buffer }));
  } catch {
    throw Object.assign(new Error("无法读取这份 Word 文件，可能已损坏或不是标准 .docx。请另存为 .docx 后重试。"), { code: "NO_TEXT_LAYER" });
  }
  return { text: normalizeText(value), pages: 0, method: "mammoth" };
}

/**
 * 从上传文件里取出可读文本。
 * @param {Buffer} buffer 文件原始字节
 * @param {string} filename 原始文件名（用于判断格式）
 */
export async function readDocument(buffer, filename) {
  const extension = extname(String(filename || "")).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.includes(extension)) {
    const hint = extension === ".doc" ? "（旧版 .doc 无法直接读取，请另存为 .docx 或 PDF）" : "";
    throw Object.assign(new Error(`仅支持 PDF、DOCX、TXT、MD 格式的简历${hint}。`), { code: "UNSUPPORTED_FORMAT" });
  }
  if (!buffer?.length) throw Object.assign(new Error("文件内容为空。"), { code: "EMPTY_FILE" });
  if (buffer.length > MAX_DOCUMENT_BYTES) {
    throw Object.assign(new Error(`文件不能超过 ${MAX_DOCUMENT_BYTES / 1024 / 1024}MB。`), { code: "FILE_TOO_LARGE" });
  }

  let result;
  if (extension === ".pdf") result = await readPdf(buffer);
  else if (extension === ".docx") result = await readDocx(buffer);
  else result = { text: normalizeText(buffer.toString("utf8")), pages: 0, method: "plain" };

  if (!result.text) {
    const reason = extension === ".pdf"
      ? "这份 PDF 可能是扫描件或图片版，没有可提取的文字。请上传可复制文字的 PDF，或把简历内容直接粘贴到下方文本框。"
      : "没有从文件中读到文字，请确认文件是否损坏。";
    throw Object.assign(new Error(reason), { code: "NO_TEXT_LAYER" });
  }
  return { ...result, extension, characters: result.text.length };
}
