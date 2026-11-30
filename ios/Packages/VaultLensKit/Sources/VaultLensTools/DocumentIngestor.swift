import Foundation
import ImageIO
import PDFKit
import UIKit
import Vision
import VaultLensContracts
import VaultLensPolicy

public struct IngestedDocumentResult: Codable, Sendable, Equatable, Hashable {
    public let title: String
    public let kind: RecordKind
    public let extractedText: String
    public let mimeType: String
    public let byteCount: Int
    public let pageCount: Int?
    public let parsedCsv: ParsedCsvDataset?

    public init(
        title: String,
        kind: RecordKind,
        extractedText: String,
        mimeType: String,
        byteCount: Int,
        pageCount: Int? = nil,
        parsedCsv: ParsedCsvDataset? = nil
    ) {
        self.title = title
        self.kind = kind
        self.extractedText = extractedText
        self.mimeType = mimeType
        self.byteCount = byteCount
        self.pageCount = pageCount
        self.parsedCsv = parsedCsv
    }
}

/// Native on-device document, dataset, and image OCR ingestion pipeline:
/// - `PDFKit` (`PDFDocument(data:)`) bounded page extraction up to 200 pages / 512 KiB
/// - `Vision` (`VNRecognizeTextRequest` on `UIImage(data:)?.cgImage`) local OCR with image dimension bounds
/// - Strict UTF-8 Markdown, plain-text, JSON, and CSV/TSV ingestion (`CsvDatasetParser`)
/// - Enforces bounded input size (`<= 25 MiB`).
public struct DocumentIngestor: Sendable, Equatable {
    public static let maxInputBytes = 25 * 1024 * 1024
    public static let maxPdfPages = 200
    public static let maxExtractedTextBytes = 512 * 1024
    public static let maxImageDimension = 8_192
    public static let maxDecodedRgbaBytes: Int64 = 64 * 1024 * 1024

    private static let disallowedBinaryExtensions: Set<String> = [
        "zip", "gz", "tar", "7z", "rar", "dmg", "pkg", "ipa", "app", "exe", "dll",
        "dylib", "so", "bin", "doc", "xls", "ppt", "pptx",
        "mp3", "mp4", "m4a", "wav", "ogg", "flac", "mov", "avi", "mkv", "sqlite", "db",
    ]

    public init() {}

    // MARK: - Public Entry Points

    public static func ingest(
        fileURL: URL,
        mimeTypeHint: String? = nil
    ) throws -> IngestedDocumentResult {
        let attributes = try? FileManager.default.attributesOfItem(atPath: fileURL.path)
        if let fileSize = (attributes?[.size] as? NSNumber)?.intValue {
            if fileSize <= 0 {
                throw VaultToolsError.invalidInput("Document file is empty")
            }
            if fileSize > maxInputBytes {
                throw VaultToolsError.quotaExceeded("Document file exceeds \(maxInputBytes) bytes")
            }
        }
        let data: Data
        do {
            data = try Data(contentsOf: fileURL, options: [.mappedIfSafe])
        } catch {
            throw VaultToolsError.invalidInput("Unable to read document at \(fileURL.lastPathComponent)")
        }
        return try ingest(
            data: data,
            fileName: fileURL.lastPathComponent,
            mimeTypeHint: mimeTypeHint
        )
    }

    public static func ingest(
        data: Data,
        fileName: String,
        mimeTypeHint: String? = nil
    ) throws -> IngestedDocumentResult {
        guard !data.isEmpty else {
            throw VaultToolsError.invalidInput("Document data must not be empty")
        }
        guard data.count <= maxInputBytes else {
            throw VaultToolsError.quotaExceeded("Document exceeds maximum size of \(maxInputBytes) bytes")
        }

        let safeFileName = try sanitizeFileName(fileName)
        if let mimeTypeHint, mimeTypeHint.contains("\0") {
            throw VaultToolsError.invalidInput("MIME type hint contains invalid NUL character")
        }

        let title = deriveTitle(from: safeFileName)
        let detectedMime = try detectMimeType(data: data, fileName: safeFileName, mimeTypeHint: mimeTypeHint)

        switch detectedMime {
        case "application/pdf":
            let extracted = try extractPdfText(from: data)
            return IngestedDocumentResult(
                title: title,
                kind: .document,
                extractedText: extracted.text,
                mimeType: detectedMime,
                byteCount: data.count,
                pageCount: extracted.pageCount,
                parsedCsv: nil
            )

        case OfficeDocumentExtractor.docxMimeType:
            let rawMarkdown = try OfficeDocumentExtractor.extractDocxMarkdown(from: data)
            let normalized = normalizePlainText(rawMarkdown)
            return IngestedDocumentResult(
                title: title,
                kind: .document,
                extractedText: truncateUtf8(normalized, maxBytes: maxExtractedTextBytes),
                mimeType: OfficeDocumentExtractor.docxMimeType,
                byteCount: data.count,
                pageCount: nil,
                parsedCsv: nil
            )

        case OfficeDocumentExtractor.xlsxMimeType:
            let csvText = try OfficeDocumentExtractor.extractXlsxCsv(from: data)
            let parsedCsv = try? CsvDatasetParser.parse(csvText, delimiter: ",")
            let searchableText: String
            if let parsedCsv {
                searchableText = buildDatasetSearchableText(parsedCsv)
            } else {
                let normalizedCsv = normalizePlainText(csvText).trimmingCharacters(in: .whitespacesAndNewlines)
                searchableText = truncateUtf8(normalizedCsv, maxBytes: maxExtractedTextBytes)
            }
            return IngestedDocumentResult(
                title: title,
                kind: .dataset,
                extractedText: searchableText,
                mimeType: OfficeDocumentExtractor.xlsxMimeType,
                byteCount: data.count,
                pageCount: nil,
                parsedCsv: parsedCsv
            )

        case "image/png", "image/jpeg", "image/heic", "image/webp":
            let ocrText = try performImageOcr(on: data)
            return IngestedDocumentResult(
                title: title,
                kind: .document,
                extractedText: ocrText,
                mimeType: detectedMime,
                byteCount: data.count,
                pageCount: nil,
                parsedCsv: nil
            )

        case "text/csv", "text/tab-separated-values":
            let rawText = try decodeStrictUtf8(data)
            let delimiter: Character = (detectedMime == "text/tab-separated-values") ? "\t" : ","
            let parsedCsv = try CsvDatasetParser.parse(rawText, delimiter: delimiter)
            let searchableText = buildDatasetSearchableText(parsedCsv)
            return IngestedDocumentResult(
                title: title,
                kind: .dataset,
                extractedText: searchableText,
                mimeType: detectedMime,
                byteCount: data.count,
                pageCount: nil,
                parsedCsv: parsedCsv
            )

        case "text/markdown":
            let normalized = normalizePlainText(try decodeStrictUtf8(data))
            return IngestedDocumentResult(
                title: title,
                kind: .note,
                extractedText: truncateUtf8(normalized, maxBytes: maxExtractedTextBytes),
                mimeType: detectedMime,
                byteCount: data.count,
                pageCount: nil,
                parsedCsv: nil
            )

        case "text/plain", "application/json":
            let normalized = normalizePlainText(try decodeStrictUtf8(data))
            return IngestedDocumentResult(
                title: title,
                kind: .document,
                extractedText: truncateUtf8(normalized, maxBytes: maxExtractedTextBytes),
                mimeType: detectedMime,
                byteCount: data.count,
                pageCount: nil,
                parsedCsv: nil
            )

        default:
            throw VaultToolsError.invalidInput("Unsupported document MIME type: \(detectedMime)")
        }
    }

    public static func ingestResilient(
        data: Data,
        fileName: String,
        mimeTypeHint: String? = nil
    ) -> IngestedDocumentResult {
        if let result = try? ingest(data: data, fileName: fileName, mimeTypeHint: mimeTypeHint) {
            return result
        }

        let cleanName = salvageFileName(fileName)
        let title = deriveTitle(from: cleanName)
        let (fallbackKind, fallbackMime) = inferFallbackKindAndMime(for: cleanName)
        let fallbackHeader = "Imported document: \(cleanName) (\(data.count) bytes)"

        guard !data.isEmpty, !hasKnownBinaryContainerSignature(data) else {
            return IngestedDocumentResult(
                title: title,
                kind: fallbackKind,
                extractedText: fallbackHeader,
                mimeType: fallbackMime,
                byteCount: data.count,
                pageCount: nil,
                parsedCsv: nil
            )
        }

        let salvaged = salvagePrintableUtf8(from: data.prefix(maxExtractedTextBytes))
        let finalText = salvaged.isEmpty ? fallbackHeader : salvaged
        let finalMime = salvaged.isEmpty ? fallbackMime : (fallbackMime == "application/octet-stream" ? "text/plain" : fallbackMime)

        return IngestedDocumentResult(
            title: title,
            kind: fallbackKind,
            extractedText: finalText,
            mimeType: finalMime,
            byteCount: data.count,
            pageCount: nil,
            parsedCsv: nil
        )
    }

    public func ingest(
        fileURL: URL,
        mimeTypeHint: String? = nil
    ) throws -> IngestedDocumentResult {
        try Self.ingest(fileURL: fileURL, mimeTypeHint: mimeTypeHint)
    }

    public func ingest(
        data: Data,
        fileName: String,
        mimeTypeHint: String? = nil
    ) throws -> IngestedDocumentResult {
        try Self.ingest(data: data, fileName: fileName, mimeTypeHint: mimeTypeHint)
    }

    public func ingestResilient(
        data: Data,
        fileName: String,
        mimeTypeHint: String? = nil
    ) -> IngestedDocumentResult {
        Self.ingestResilient(data: data, fileName: fileName, mimeTypeHint: mimeTypeHint)
    }

    // MARK: - PDFKit Extraction

    private static func extractPdfText(from data: Data) throws -> (text: String, pageCount: Int) {
        guard let pdf = PDFDocument(data: data) else {
            throw VaultToolsError.invalidInput("Unable to decode PDF document")
        }
        let totalPages = pdf.pageCount
        guard totalPages > 0 else {
            throw VaultToolsError.invalidInput("PDF document has zero pages")
        }

        let boundedPages = min(totalPages, maxPdfPages)
        var combined = ""
        var accumulatedBytes = 0

        for pageIdx in 0..<boundedPages {
            guard let rawPage = pdf.page(at: pageIdx)?.string else { continue }
            let cleanPage = normalizePlainText(rawPage).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleanPage.isEmpty else { continue }

            let separator = combined.isEmpty ? "" : "\n\n"
            let candidateChunk = separator + cleanPage
            let chunkBytes = candidateChunk.utf8.count

            if accumulatedBytes + chunkBytes >= maxExtractedTextBytes {
                let remaining = maxExtractedTextBytes - accumulatedBytes
                if remaining > 0 {
                    combined.append(truncateUtf8(candidateChunk, maxBytes: remaining))
                }
                break
            } else {
                combined.append(candidateChunk)
                accumulatedBytes += chunkBytes
            }
        }

        return (text: combined, pageCount: totalPages)
    }

    // MARK: - Vision OCR Extraction

    private static func performImageOcr(on data: Data) throws -> String {
        try validatePngHeaderDimensionsIfPresent(data)

        guard let uiImage = UIImage(data: data), let cgImage = uiImage.cgImage else {
            throw VaultToolsError.invalidInput("Unable to decode image for OCR")
        }

        let width = cgImage.width
        let height = cgImage.height
        guard width > 0, height > 0 else {
            throw VaultToolsError.invalidInput("Image has invalid zero dimensions")
        }
        guard width <= maxImageDimension, height <= maxImageDimension else {
            throw VaultToolsError.quotaExceeded("Image dimensions (\(width)x\(height)) exceed maximum \(maxImageDimension)px")
        }
        let rgbaBytes = Int64(width) * Int64(height) * 4
        guard rgbaBytes <= maxDecodedRgbaBytes else {
            throw VaultToolsError.quotaExceeded("Decoded image pixel buffer exceeds memory budget")
        }

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true

        let orientation = cgPropertyOrientation(from: uiImage.imageOrientation)
        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
        do {
            try handler.perform([request])
        } catch {
            throw VaultToolsError.capabilityUnavailable("Vision text recognition failed: \(error.localizedDescription)")
        }

        let observations = request.results ?? []
        guard !observations.isEmpty else {
            return ""
        }

        var lines: [String] = []
        lines.reserveCapacity(observations.count)
        for obs in observations {
            if let top = obs.topCandidates(1).first?.string {
                let trimmed = top.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    lines.append(trimmed)
                }
            }
        }

        let joined = normalizePlainText(lines.joined(separator: "\n"))
        return truncateUtf8(joined, maxBytes: maxExtractedTextBytes)
    }

    private static func validatePngHeaderDimensionsIfPresent(_ data: Data) throws {
        guard data.count >= 24 else { return }
        let bytes = Array(data.prefix(24))
        guard bytes[0] == 0x89,
              bytes[1] == 0x50,
              bytes[2] == 0x4E,
              bytes[3] == 0x47,
              bytes[12] == 0x49, // 'I'
              bytes[13] == 0x48, // 'H'
              bytes[14] == 0x44, // 'D'
              bytes[15] == 0x52  // 'R'
        else {
            return
        }
        let width = (UInt32(bytes[16]) << 24)
            | (UInt32(bytes[17]) << 16)
            | (UInt32(bytes[18]) << 8)
            | UInt32(bytes[19])
        let height = (UInt32(bytes[20]) << 24)
            | (UInt32(bytes[21]) << 16)
            | (UInt32(bytes[22]) << 8)
            | UInt32(bytes[23])
        guard width > 0, height > 0 else {
            throw VaultToolsError.invalidInput("PNG header specifies invalid zero dimensions")
        }
        guard width <= UInt32(maxImageDimension), height <= UInt32(maxImageDimension) else {
            throw VaultToolsError.quotaExceeded("PNG dimensions (\(width)x\(height)) exceed \(maxImageDimension)px")
        }
        let rgbaBytes = Int64(width) * Int64(height) * 4
        guard rgbaBytes <= maxDecodedRgbaBytes else {
            throw VaultToolsError.quotaExceeded("PNG decoded pixel buffer exceeds memory budget")
        }
    }

    private static func cgPropertyOrientation(from orientation: UIImage.Orientation) -> CGImagePropertyOrientation {
        switch orientation {
        case .up:
            return .up
        case .upMirrored:
            return .upMirrored
        case .down:
            return .down
        case .downMirrored:
            return .downMirrored
        case .left:
            return .left
        case .leftMirrored:
            return .leftMirrored
        case .right:
            return .right
        case .rightMirrored:
            return .rightMirrored
        @unknown default:
            return .up
        }
    }

    // MARK: - MIME Detection, Sanitization & Text Helpers

    private static func sanitizeFileName(_ raw: String) throws -> String {
        if raw.contains("\0") || raw.contains("..") {
            throw VaultToolsError.invalidInput("Invalid file name")
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw VaultToolsError.invalidInput("File name must not be empty")
        }
        let baseName = (trimmed as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !baseName.isEmpty && baseName != "." && baseName != ".." && baseName.count <= 255 else {
            throw VaultToolsError.invalidInput("Invalid document file name")
        }
        return baseName
    }

    private static func deriveTitle(from safeFileName: String) -> String {
        let stem = (safeFileName as NSString).deletingPathExtension.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate = stem.isEmpty ? safeFileName : stem
        let cleaned = SafeContentPolicy.stripHtmlAndScripts(candidate).trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.isEmpty {
            return "Untitled Document"
        }
        if cleaned.count > 256 {
            return String(cleaned.prefix(256))
        }
        return cleaned
    }

    private static func detectMimeType(
        data: Data,
        fileName: String,
        mimeTypeHint: String?
    ) throws -> String {
        // 1. Magic-byte detection
        if hasPdfMagicHeader(data) {
            return "application/pdf"
        }
        if data.count >= 8 {
            let sig = Array(data.prefix(8))
            if sig == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
                return "image/png"
            }
        }
        if data.count >= 3 {
            let sig = Array(data.prefix(3))
            if sig == [0xFF, 0xD8, 0xFF] {
                return "image/jpeg"
            }
        }
        if data.count >= 12 {
            let header = Array(data.prefix(12))
            // RIFF....WEBP
            if header[0] == 0x52, header[1] == 0x49, header[2] == 0x46, header[3] == 0x46,
               header[8] == 0x57, header[9] == 0x45, header[10] == 0x42, header[11] == 0x50 {
                return "image/webp"
            }
            // ISO BMFF ftyp heic/heix/mif1
            if header[4] == 0x66, header[5] == 0x74, header[6] == 0x79, header[7] == 0x70 {
                let brand = String(bytes: header[8..<12], encoding: .ascii) ?? ""
                if brand == "heic" || brand == "heix" || brand == "hevc" || brand == "mif1" {
                    return "image/heic"
                }
            }
        }

        // 2. OpenXML Office (.docx / .xlsx) detection BEFORE generic .zip rejection
        if let officeMime = OfficeDocumentExtractor.detectOfficeKind(
            data: data,
            fileName: fileName,
            mimeTypeHint: mimeTypeHint
        ) {
            return officeMime
        }

        // 3. Extension & MIME hint resolution for text/tabular formats
        let ext = (fileName as NSString).pathExtension.lowercased()
        if ext == "docx" {
            throw VaultToolsError.invalidInput("Invalid .docx OpenXML archive header")
        }
        if ext == "xlsx" {
            throw VaultToolsError.invalidInput("Invalid .xlsx OpenXML archive header")
        }
        if disallowedBinaryExtensions.contains(ext) {
            throw VaultToolsError.invalidInput("Unsupported binary file extension: .\(ext)")
        }

        let extMime: String?
        switch ext {
        case "csv":
            extMime = "text/csv"
        case "tsv":
            extMime = "text/tab-separated-values"
        case "md", "markdown":
            extMime = "text/markdown"
        case "json":
            extMime = "application/json"
        case "txt", "text", "log":
            extMime = "text/plain"
        default:
            extMime = nil
        }

        let rawHint = mimeTypeHint?
            .split(separator: ";", maxSplits: 1, omittingEmptySubsequences: true)
            .first
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines).lowercased() } ?? ""

        let hintMime: String?
        switch rawHint {
        case "text/csv", "text/comma-separated-values", "application/csv", "application/x-csv":
            hintMime = "text/csv"
        case "text/tab-separated-values", "text/tsv", "application/tab-separated-values", "application/tsv":
            hintMime = "text/tab-separated-values"
        case "text/markdown", "text/x-markdown", "application/markdown":
            hintMime = "text/markdown"
        case "application/json", "text/json":
            hintMime = "application/json"
        case "text/plain":
            hintMime = "text/plain"
        case "application/vnd.ms-excel":
            if extMime == "text/csv" || extMime == "text/tab-separated-values" {
                hintMime = extMime
            } else {
                throw VaultToolsError.invalidInput("Binary Excel workbooks are not supported; export as CSV first")
            }
        case OfficeDocumentExtractor.docxMimeType:
            throw VaultToolsError.invalidInput("Invalid .docx OpenXML archive header")
        case OfficeDocumentExtractor.xlsxMimeType:
            throw VaultToolsError.invalidInput("Invalid .xlsx OpenXML archive header")
        case "", "application/octet-stream", "*/*":
            hintMime = nil
        default:
            if let extMime {
                hintMime = extMime
            } else {
                throw VaultToolsError.invalidInput("Unsupported MIME type: \(rawHint)")
            }
        }

        if hintMime == "text/plain", let extMime {
            return extMime
        }
        if let resolved = hintMime ?? extMime {
            return resolved
        }
        throw VaultToolsError.invalidInput("Unable to determine supported MIME type for \(fileName)")
    }

    private static func hasPdfMagicHeader(_ data: Data) -> Bool {
        guard data.count >= 5 else { return false }
        let prefixBytes = Array(data.prefix(min(data.count, 24)))
        var offset = 0
        if prefixBytes.count >= 8,
           prefixBytes[0] == 0xEF,
           prefixBytes[1] == 0xBB,
           prefixBytes[2] == 0xBF {
            offset = 3
        }
        while offset + 5 <= prefixBytes.count && offset < 16 {
            let b = prefixBytes[offset]
            if b == 0x20 || b == 0x09 || b == 0x0D || b == 0x0A {
                offset += 1
            } else {
                break
            }
        }
        guard offset + 5 <= prefixBytes.count else { return false }
        return prefixBytes[offset] == 0x25     // %
            && prefixBytes[offset + 1] == 0x50 // P
            && prefixBytes[offset + 2] == 0x44 // D
            && prefixBytes[offset + 3] == 0x46 // F
            && prefixBytes[offset + 4] == 0x2D // -
    }

    private static func decodeStrictUtf8(_ data: Data) throws -> String {
        if data.contains(0) {
            throw VaultToolsError.invalidInput("Text document contains invalid NUL bytes")
        }
        guard let decoded = String(data: data, encoding: .utf8) else {
            throw VaultToolsError.invalidInput("Document is not valid UTF-8 text")
        }
        return decoded
    }

    private static func normalizePlainText(_ text: String) -> String {
        var working = text
        while working.hasPrefix("\u{FEFF}") {
            working.removeFirst()
        }
        return working.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
    }

    private static func buildDatasetSearchableText(_ dataset: ParsedCsvDataset) -> String {
        var lines: [String] = []
        lines.append("Columns: \(dataset.headers.joined(separator: " | "))")
        var byteBudget = lines[0].utf8.count
        for row in dataset.rows.prefix(500) {
            let line = row.joined(separator: " | ")
            let lineBytes = line.utf8.count + 1
            if byteBudget + lineBytes > maxExtractedTextBytes {
                break
            }
            lines.append(line)
            byteBudget += lineBytes
        }
        return truncateUtf8(lines.joined(separator: "\n"), maxBytes: maxExtractedTextBytes)
    }

    private static func truncateUtf8(_ text: String, maxBytes: Int) -> String {
        guard maxBytes > 0 else { return "" }
        if text.utf8.count <= maxBytes {
            return text
        }
        var result = ""
        result.reserveCapacity(min(text.count, maxBytes))
        var usedBytes = 0
        for ch in text {
            let charBytes = String(ch).utf8.count
            if usedBytes + charBytes > maxBytes {
                break
            }
            result.append(ch)
            usedBytes += charBytes
        }
        return result
    }

    // MARK: - Resilient Fallback Salvaging Helpers

    private static func salvageFileName(_ raw: String) -> String {
        if let valid = try? sanitizeFileName(raw) {
            return valid
        }
        var scalars = String.UnicodeScalarView()
        for scalar in raw.unicodeScalars {
            let v = scalar.value
            if v >= 0x20 && v != 0x7F && !(0x80...0x9F).contains(v) {
                scalars.append(scalar)
            }
        }
        let cleaned = String(scalars)
            .replacingOccurrences(of: "\\", with: "/")
            .replacingOccurrences(of: "..", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let baseName = (cleaned as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        if baseName.isEmpty || baseName == "." {
            return "Untitled Document"
        }
        if baseName.count > 255 {
            return String(baseName.prefix(255))
        }
        return baseName
    }

    private static func inferFallbackKindAndMime(for fileName: String) -> (kind: RecordKind, mimeType: String) {
        let ext = (fileName as NSString).pathExtension.lowercased()
        switch ext {
        case "md", "markdown":
            return (.note, "text/markdown")
        case "csv":
            return (.dataset, "text/csv")
        case "tsv":
            return (.dataset, "text/tab-separated-values")
        case "xlsx":
            return (.dataset, OfficeDocumentExtractor.xlsxMimeType)
        case "docx":
            return (.document, OfficeDocumentExtractor.docxMimeType)
        case "pdf":
            return (.document, "application/pdf")
        case "json":
            return (.document, "application/json")
        case "txt", "text", "log":
            return (.document, "text/plain")
        default:
            return (.document, "application/octet-stream")
        }
    }

    private static func hasKnownBinaryContainerSignature(_ data: Data) -> Bool {
        if hasPdfMagicHeader(data) {
            return true
        }
        let prefix = Array(data.prefix(16))
        if prefix.count >= 4 {
            // PKZIP / OpenXML / JAR / IPA
            if prefix[0] == 0x50 && prefix[1] == 0x4B && (prefix[2] == 0x03 || prefix[2] == 0x05 || prefix[2] == 0x07) {
                return true
            }
            // PNG
            if prefix[0] == 0x89 && prefix[1] == 0x50 && prefix[2] == 0x4E && prefix[3] == 0x47 {
                return true
            }
            // ELF
            if prefix[0] == 0x7F && prefix[1] == 0x45 && prefix[2] == 0x4C && prefix[3] == 0x46 {
                return true
            }
            // Mach-O
            if (prefix[0] == 0xCF || prefix[0] == 0xCE) && prefix[1] == 0xFA && prefix[2] == 0xED && prefix[3] == 0xFE {
                return true
            }
            if prefix[0] == 0xCA && prefix[1] == 0xFE && prefix[2] == 0xBA && prefix[3] == 0xBE {
                return true
            }
            // OLE2 Compound Document (.doc / .xls / .ppt)
            if prefix[0] == 0xD0 && prefix[1] == 0xCF && prefix[2] == 0x11 && prefix[3] == 0xE0 {
                return true
            }
        }
        if prefix.count >= 3 && prefix[0] == 0xFF && prefix[1] == 0xD8 && prefix[2] == 0xFF {
            return true
        }
        if prefix.count >= 2 {
            // gzip or MZ PE executable
            if (prefix[0] == 0x1F && prefix[1] == 0x8B) || (prefix[0] == 0x4D && prefix[1] == 0x5A) {
                return true
            }
        }
        if prefix.count >= 15,
           String(bytes: prefix[0..<15], encoding: .ascii) == "SQLite format 3" {
            return true
        }
        return false
    }

    private static func salvagePrintableUtf8(from slice: Data) -> String {
        let rawDecoded = String(decoding: slice, as: UTF8.self)
        var cleanedScalars = String.UnicodeScalarView()
        cleanedScalars.reserveCapacity(rawDecoded.unicodeScalars.count)

        var printableCount = 0
        var replacementCount = 0

        for scalar in rawDecoded.unicodeScalars {
            let v = scalar.value
            if v == 0xFFFD {
                replacementCount += 1
                continue
            }
            if v == 0x00 {
                continue
            }
            if v < 0x20 && v != 0x09 && v != 0x0A && v != 0x0D {
                continue
            }
            if (0x7F...0x9F).contains(v) {
                continue
            }
            cleanedScalars.append(scalar)
            if !CharacterSet.whitespacesAndNewlines.contains(scalar) {
                printableCount += 1
            }
        }

        guard printableCount > 0, replacementCount <= printableCount else {
            return ""
        }

        let normalized = normalizePlainText(String(cleanedScalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else {
            return ""
        }
        return truncateUtf8(normalized, maxBytes: maxExtractedTextBytes)
    }
}
