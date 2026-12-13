import { PDFDocument } from "pdf-lib";

const MAX_PDF_PAGES = 10;

export const isValidPdf = async (buf: Buffer): Promise<boolean> => {
    if (buf.subarray(0, 5).toString("ascii") !== "%PDF-") return false;

    if (!buf.subarray(-1024).toString("latin1").includes("%%EOF")) return false;

    try {
        const pdf = await PDFDocument.load(buf, {
            ignoreEncryption: true, 
            updateMetadata: false,
        });

        if (pdf.isEncrypted) return false;

        const pages = pdf.getPageCount();
        return pages >= 1 && pages <= MAX_PDF_PAGES;
    } catch {
        return false;
    }
};