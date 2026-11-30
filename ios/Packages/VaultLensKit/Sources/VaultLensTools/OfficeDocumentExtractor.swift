import Compression
import Foundation

/// Zero-dependency, sub-5ms Word (`.docx`) and Excel (`.xlsx`) extractor built on a hardened
/// pure-Swift PKZIP Central Directory reader + Apple `Compression` (`COMPRESSION_ZLIB`).
public enum OfficeDocumentExtractor: Sendable {
    public static let docxMimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    public static let xlsxMimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    public static let maxZipEntries = 256
    public static let maxTotalUncompressedBytes = 16 * 1024 * 1024
    public static let maxEntryUncompressedBytes = 8 * 1024 * 1024

    private static let posixLocale = Locale(identifier: "en_US_POSIX")

    // MARK: - Office Kind Detection

    /// Returns `docxMimeType` or `xlsxMimeType` when `data` starts with PKZIP magic bytes
    /// (`0x50, 0x4B, 0x03, 0x04`) AND either extension/hint matches `.docx`/`.xlsx` OR the ZIP
    /// central directory contains `word/document.xml` (`.docx`) or `xl/workbook.xml` / `xl/worksheets/` (`.xlsx`).
    public static func detectOfficeKind(
        data: Data,
        fileName: String,
        mimeTypeHint: String? = nil
    ) -> String? {
        guard hasPkZipMagic(data) else {
            return nil
        }

        if let directory = try? parseCentralDirectory(from: data) {
            var sawWordDocument = false
            var sawExcelWorkbook = false
            for entry in directory.entries {
                let lowerPath = entry.path.lowercased()
                if lowerPath == "word/document.xml" {
                    sawWordDocument = true
                } else if lowerPath == "xl/workbook.xml" || lowerPath.hasPrefix("xl/worksheets/") {
                    sawExcelWorkbook = true
                }
            }
            if sawWordDocument && !sawExcelWorkbook {
                return docxMimeType
            }
            if sawExcelWorkbook && !sawWordDocument {
                return xlsxMimeType
            }
            if sawWordDocument {
                return docxMimeType
            }
        }

        let ext = (fileName as NSString).pathExtension.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if ext == "docx" {
            return docxMimeType
        }
        if ext == "xlsx" {
            return xlsxMimeType
        }

        if let rawHint = mimeTypeHint?
            .split(separator: ";", maxSplits: 1, omittingEmptySubsequences: true)
            .first
            .map({ String($0).trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }) {
            if rawHint == docxMimeType {
                return docxMimeType
            }
            if rawHint == xlsxMimeType {
                return xlsxMimeType
            }
        }

        return nil
    }

    // MARK: - Word (.docx) Markdown Extraction

    /// Extracts `word/document.xml` from a `.docx` archive and converts headings, bullet/numbered lists,
    /// paragraphs, line breaks, and tables into clean UTF-8 Markdown.
    public static func extractDocxMarkdown(from data: Data) throws -> String {
        let directory = try parseCentralDirectory(from: data)
        guard let docEntry = directory.entries.first(where: { $0.path.caseInsensitiveCompare("word/document.xml") == .orderedSame }) else {
            throw VaultToolsError.invalidInput("Missing word/document.xml in .docx archive")
        }

        var cumulativeDecodedBytes = 0
        let xmlData = try extractEntryData(
            docEntry,
            from: data,
            centralDirectoryOffset: directory.centralDirectoryOffset,
            cumulativeDecodedBytes: &cumulativeDecodedBytes
        )
        let xmlString = try decodeXmlUtf8(xmlData, entryName: "word/document.xml")
        return parseWordDocumentXml(xmlString)
    }

    // MARK: - Excel (.xlsx) CSV Extraction

    /// Extracts `xl/sharedStrings.xml` and `xl/worksheets/sheet*.xml` from an `.xlsx` archive,
    /// resolving column coordinates, shared strings, inline strings, booleans, and numeric cells
    /// into clean RFC-4180 CSV text.
    public static func extractXlsxCsv(from data: Data) throws -> String {
        let directory = try parseCentralDirectory(from: data)

        var cumulativeDecodedBytes = 0

        var sharedStrings: [String] = []
        if let sharedEntry = directory.entries.first(where: {
            $0.path.caseInsensitiveCompare("xl/sharedstrings.xml") == .orderedSame
        }) {
            let sharedData = try extractEntryData(
                sharedEntry,
                from: data,
                centralDirectoryOffset: directory.centralDirectoryOffset,
                cumulativeDecodedBytes: &cumulativeDecodedBytes
            )
            let sharedXml = try decodeXmlUtf8(sharedData, entryName: sharedEntry.path)
            sharedStrings = parseSharedStringsXml(sharedXml)
        }

        let worksheetEntries = selectWorksheetEntries(from: directory.entries)
        guard !worksheetEntries.isEmpty else {
            throw VaultToolsError.invalidInput("Missing worksheet XML in .xlsx archive")
        }

        var sheetTables: [[[String]]] = []
        sheetTables.reserveCapacity(worksheetEntries.count)
        var globalMaxColumns = 0

        for sheetEntry in worksheetEntries {
            let sheetData = try extractEntryData(
                sheetEntry,
                from: data,
                centralDirectoryOffset: directory.centralDirectoryOffset,
                cumulativeDecodedBytes: &cumulativeDecodedBytes
            )
            let sheetXml = try decodeXmlUtf8(sheetData, entryName: sheetEntry.path)
            let parsedRows = parseWorksheetXml(sheetXml, sharedStrings: sharedStrings)
            if !parsedRows.isEmpty {
                for row in parsedRows where row.count > globalMaxColumns {
                    globalMaxColumns = row.count
                }
                sheetTables.append(parsedRows)
            }
        }

        guard globalMaxColumns > 0, !sheetTables.isEmpty else {
            return ""
        }

        var csvLines: [String] = []
        var primaryHeader: [String]?

        for sheetRows in sheetTables {
            for (rowIdx, rawRow) in sheetRows.enumerated() {
                let paddedRow: [String]
                if rawRow.count == globalMaxColumns {
                    paddedRow = rawRow
                } else {
                    paddedRow = rawRow + Array(repeating: "", count: globalMaxColumns - rawRow.count)
                }

                if primaryHeader == nil {
                    primaryHeader = paddedRow
                } else if rowIdx == 0 && paddedRow == primaryHeader {
                    // Skip repeated identical header row across subsequent sheets
                    continue
                }

                csvLines.append(paddedRow.map(encodeRfc4180Field).joined(separator: ","))
            }
        }

        return csvLines.joined(separator: "\n")
    }

    // MARK: - Safe PKZIP Central Directory Reader

    private struct ZipEntry: Sendable {
        let path: String
        let flags: UInt16
        let compressionMethod: UInt16
        let compressedSize: Int
        let uncompressedSize: Int
        let localHeaderOffset: Int
    }

    private struct ZipCentralDirectory: Sendable {
        let entries: [ZipEntry]
        let centralDirectoryOffset: Int
    }

    private static func hasPkZipMagic(_ data: Data) -> Bool {
        guard data.count >= 4 else { return false }
        let start = data.startIndex
        return data[start] == 0x50
            && data[start + 1] == 0x4B
            && data[start + 2] == 0x03
            && data[start + 3] == 0x04
    }

    private static func parseCentralDirectory(from data: Data) throws -> ZipCentralDirectory {
        guard data.count >= 22 else {
            throw VaultToolsError.invalidInput("PKZIP archive is truncated")
        }

        return try data.withUnsafeBytes { (rawBuf: UnsafeRawBufferPointer) -> ZipCentralDirectory in
            guard rawBuf[0] == 0x50,
                  rawBuf[1] == 0x4B,
                  rawBuf[2] == 0x03,
                  rawBuf[3] == 0x04 else {
                throw VaultToolsError.invalidInput("Data does not start with PKZIP magic bytes")
            }

            let minEocdPos = max(0, rawBuf.count - (22 + 65_535))
            var foundEocd: Int?
            var pos = rawBuf.count - 22
            while pos >= minEocdPos {
                if rawBuf[pos] == 0x50,
                   rawBuf[pos + 1] == 0x4B,
                   rawBuf[pos + 2] == 0x05,
                   rawBuf[pos + 3] == 0x06 {
                    let commentLen = Int(readUInt16LE(rawBuf, at: pos + 20))
                    let cdSize = Int64(readUInt32LE(rawBuf, at: pos + 12))
                    let cdOffset = Int64(readUInt32LE(rawBuf, at: pos + 16))
                    if pos + 22 + commentLen <= rawBuf.count,
                       cdOffset >= 0,
                       cdSize >= 0,
                       cdOffset + cdSize <= Int64(pos) {
                        foundEocd = pos
                        break
                    }
                }
                pos -= 1
            }

            guard let eocdOffset = foundEocd else {
                throw VaultToolsError.invalidInput("PKZIP End-of-Central-Directory record not found")
            }

            let diskNumber = readUInt16LE(rawBuf, at: eocdOffset + 4)
            let cdStartDisk = readUInt16LE(rawBuf, at: eocdOffset + 6)
            let diskEntries = Int(readUInt16LE(rawBuf, at: eocdOffset + 8))
            let totalEntries = Int(readUInt16LE(rawBuf, at: eocdOffset + 10))
            let cdSizeRaw = readUInt32LE(rawBuf, at: eocdOffset + 12)
            let cdOffsetRaw = readUInt32LE(rawBuf, at: eocdOffset + 16)

            if diskNumber != 0 || cdStartDisk != 0 || diskEntries != totalEntries {
                throw VaultToolsError.invalidInput("Multi-disk PKZIP archives are not supported")
            }
            if totalEntries == 0xFFFF || cdSizeRaw == 0xFFFF_FFFF || cdOffsetRaw == 0xFFFF_FFFF {
                throw VaultToolsError.quotaExceeded("ZIP64 archives exceed Office document limits")
            }
            if totalEntries > maxZipEntries {
                throw VaultToolsError.quotaExceeded(
                    "Archive contains \(totalEntries) entries, exceeding maximum of \(maxZipEntries)"
                )
            }

            let cdSize = Int(cdSizeRaw)
            let cdOffset = Int(cdOffsetRaw)
            let cdEnd = cdOffset + cdSize
            guard cdOffset >= 0, cdSize >= 0, cdEnd <= eocdOffset else {
                throw VaultToolsError.invalidInput("PKZIP Central Directory bounds are out of range")
            }

            var entries: [ZipEntry] = []
            entries.reserveCapacity(totalEntries)
            var totalDeclaredUncompressed: Int64 = 0
            var cursor = cdOffset

            while cursor < cdEnd && entries.count < totalEntries {
                guard cursor + 46 <= cdEnd else {
                    throw VaultToolsError.invalidInput("Truncated PKZIP Central Directory header")
                }
                guard rawBuf[cursor] == 0x50,
                      rawBuf[cursor + 1] == 0x4B,
                      rawBuf[cursor + 2] == 0x01,
                      rawBuf[cursor + 3] == 0x02 else {
                    throw VaultToolsError.invalidInput("Invalid PKZIP Central Directory entry signature")
                }

                let flags = readUInt16LE(rawBuf, at: cursor + 8)
                let method = readUInt16LE(rawBuf, at: cursor + 10)
                let compressedRaw = readUInt32LE(rawBuf, at: cursor + 20)
                let uncompressedRaw = readUInt32LE(rawBuf, at: cursor + 24)
                let nameLen = Int(readUInt16LE(rawBuf, at: cursor + 28))
                let extraLen = Int(readUInt16LE(rawBuf, at: cursor + 30))
                let commentLen = Int(readUInt16LE(rawBuf, at: cursor + 32))
                let localHeaderRaw = readUInt32LE(rawBuf, at: cursor + 42)

                let entryRecordEnd = cursor + 46 + nameLen + extraLen + commentLen
                guard entryRecordEnd <= cdEnd else {
                    throw VaultToolsError.invalidInput("PKZIP Central Directory entry metadata exceeds bounds")
                }

                if compressedRaw == 0xFFFF_FFFF || uncompressedRaw == 0xFFFF_FFFF || localHeaderRaw == 0xFFFF_FFFF {
                    throw VaultToolsError.quotaExceeded("ZIP64 entry exceeds Office document limits")
                }

                let compressedSize = Int(compressedRaw)
                let uncompressedSize = Int(uncompressedRaw)
                let localHeaderOffset = Int(localHeaderRaw)

                if uncompressedSize > maxEntryUncompressedBytes {
                    throw VaultToolsError.quotaExceeded(
                        "Archive entry uncompressed size (\(uncompressedSize)) exceeds \(maxEntryUncompressedBytes) bytes"
                    )
                }
                totalDeclaredUncompressed += Int64(uncompressedSize)
                if totalDeclaredUncompressed > Int64(maxTotalUncompressedBytes) {
                    throw VaultToolsError.quotaExceeded(
                        "Archive total uncompressed size exceeds \(maxTotalUncompressedBytes) bytes"
                    )
                }

                let nameSlice = UnsafeRawBufferPointer(rebasing: rawBuf[cursor + 46 ..< cursor + 46 + nameLen])
                let rawName = String(bytes: nameSlice, encoding: .utf8)
                    ?? String(bytes: nameSlice, encoding: .isoLatin1)
                    ?? ""
                if rawName.contains("\0") {
                    throw VaultToolsError.invalidInput("Archive entry path contains NUL byte")
                }
                var normalizedPath = rawName.replacingOccurrences(of: "\\", with: "/")
                while normalizedPath.hasPrefix("/") {
                    normalizedPath.removeFirst()
                }
                let pathSegments = normalizedPath.split(separator: "/", omittingEmptySubsequences: false)
                if pathSegments.contains("..") {
                    throw VaultToolsError.invalidInput("Archive entry contains unsafe relative path traversal")
                }

                entries.append(
                    ZipEntry(
                        path: normalizedPath,
                        flags: flags,
                        compressionMethod: method,
                        compressedSize: compressedSize,
                        uncompressedSize: uncompressedSize,
                        localHeaderOffset: localHeaderOffset
                    )
                )
                cursor = entryRecordEnd
            }

            if cursor < cdEnd {
                // Verify there are no extra undeclared entries beyond maxZipEntries
                if cursor + 4 <= cdEnd,
                   rawBuf[cursor] == 0x50,
                   rawBuf[cursor + 1] == 0x4B,
                   rawBuf[cursor + 2] == 0x01,
                   rawBuf[cursor + 3] == 0x02,
                   entries.count >= maxZipEntries {
                    throw VaultToolsError.quotaExceeded(
                        "Archive exceeds maximum of \(maxZipEntries) entries"
                    )
                }
            }

            guard entries.count == totalEntries else {
                throw VaultToolsError.invalidInput("PKZIP Central Directory entry count mismatch")
            }

            return ZipCentralDirectory(entries: entries, centralDirectoryOffset: cdOffset)
        }
    }

    private static func extractEntryData(
        _ entry: ZipEntry,
        from archiveData: Data,
        centralDirectoryOffset: Int,
        cumulativeDecodedBytes: inout Int
    ) throws -> Data {
        if (entry.flags & 0x0001) != 0 {
            throw VaultToolsError.invalidInput("Encrypted Office documents are not supported")
        }
        guard entry.uncompressedSize <= maxEntryUncompressedBytes else {
            throw VaultToolsError.quotaExceeded(
                "Archive entry exceeds maximum uncompressed size of \(maxEntryUncompressedBytes) bytes"
            )
        }
        guard cumulativeDecodedBytes + entry.uncompressedSize <= maxTotalUncompressedBytes else {
            throw VaultToolsError.quotaExceeded(
                "Archive extraction exceeds maximum total uncompressed size of \(maxTotalUncompressedBytes) bytes"
            )
        }

        return try archiveData.withUnsafeBytes { (rawBuf: UnsafeRawBufferPointer) -> Data in
            let localOffset = entry.localHeaderOffset
            guard localOffset >= 0, localOffset + 30 <= centralDirectoryOffset, localOffset + 30 <= rawBuf.count else {
                throw VaultToolsError.invalidInput("PKZIP Local File Header offset out of bounds")
            }
            guard rawBuf[localOffset] == 0x50,
                  rawBuf[localOffset + 1] == 0x4B,
                  rawBuf[localOffset + 2] == 0x03,
                  rawBuf[localOffset + 3] == 0x04 else {
                throw VaultToolsError.invalidInput("Invalid PKZIP Local File Header signature")
            }

            let localNameLen = Int(readUInt16LE(rawBuf, at: localOffset + 26))
            let localExtraLen = Int(readUInt16LE(rawBuf, at: localOffset + 28))
            let payloadStart = localOffset + 30 + localNameLen + localExtraLen
            let payloadEnd = payloadStart + entry.compressedSize

            guard payloadStart >= 0,
                  entry.compressedSize >= 0,
                  payloadEnd <= centralDirectoryOffset,
                  payloadEnd <= rawBuf.count else {
                throw VaultToolsError.invalidInput("PKZIP entry compressed payload out of bounds")
            }

            guard let archiveBase = rawBuf.bindMemory(to: UInt8.self).baseAddress else {
                throw VaultToolsError.invalidInput("Unable to read PKZIP byte buffer")
            }
            let srcPtr = archiveBase.advanced(by: payloadStart)

            switch entry.compressionMethod {
            case 0:
                // Method 0: Stored (uncompressed)
                guard entry.compressedSize == entry.uncompressedSize else {
                    throw VaultToolsError.invalidInput("Stored PKZIP entry compressed/uncompressed size mismatch")
                }
                cumulativeDecodedBytes += entry.uncompressedSize
                if entry.uncompressedSize == 0 {
                    return Data()
                }
                return Data(bytes: srcPtr, count: entry.uncompressedSize)

            case 8:
                // Method 8: Raw RFC 1951 DEFLATE via COMPRESSION_ZLIB
                if entry.uncompressedSize == 0 {
                    if entry.compressedSize == 0 {
                        return Data()
                    }
                    var probe = [UInt8](repeating: 0, count: 16)
                    let probeDecoded = probe.withUnsafeMutableBufferPointer { dstBuf -> Int in
                        guard let dstBase = dstBuf.baseAddress else { return 0 }
                        return compression_decode_buffer(
                            dstBase,
                            dstBuf.count,
                            srcPtr,
                            entry.compressedSize,
                            nil,
                            COMPRESSION_ZLIB
                        )
                    }
                    if probeDecoded > 0 {
                        throw VaultToolsError.quotaExceeded("Archive entry exceeds declared zero uncompressed size")
                    }
                    return Data()
                }

                guard entry.compressedSize > 0 else {
                    throw VaultToolsError.invalidInput("DEFLATE entry has zero compressed bytes for non-empty content")
                }

                let dstCapacity = entry.uncompressedSize + 1
                var output = Data(count: dstCapacity)
                var decoded = output.withUnsafeMutableBytes { dstRaw -> Int in
                    guard let dstBase = dstRaw.bindMemory(to: UInt8.self).baseAddress else { return 0 }
                    return compression_decode_buffer(
                        dstBase,
                        dstCapacity,
                        srcPtr,
                        entry.compressedSize,
                        nil,
                        COMPRESSION_ZLIB
                    )
                }

                // Fallback if a generator wrapped DEFLATE in a 2-byte RFC-1950 zlib header + 4-byte Adler32
                if decoded == 0,
                   entry.compressedSize > 6,
                   (srcPtr[0] & 0x0F) == 0x08,
                   ((Int(srcPtr[0]) << 8) | Int(srcPtr[1])) % 31 == 0 {
                    decoded = output.withUnsafeMutableBytes { dstRaw -> Int in
                        guard let dstBase = dstRaw.bindMemory(to: UInt8.self).baseAddress else { return 0 }
                        return compression_decode_buffer(
                            dstBase,
                            dstCapacity,
                            srcPtr.advanced(by: 2),
                            entry.compressedSize - 6,
                            nil,
                            COMPRESSION_ZLIB
                        )
                    }
                }

                if decoded > entry.uncompressedSize || decoded > maxEntryUncompressedBytes {
                    throw VaultToolsError.quotaExceeded("Archive entry exceeds declared uncompressed size")
                }
                guard decoded == entry.uncompressedSize else {
                    throw VaultToolsError.invalidInput("Failed to decompress DEFLATE entry \(entry.path)")
                }

                output.removeLast()
                cumulativeDecodedBytes += decoded
                if cumulativeDecodedBytes > maxTotalUncompressedBytes {
                    throw VaultToolsError.quotaExceeded(
                        "Archive extraction exceeds maximum total uncompressed size of \(maxTotalUncompressedBytes) bytes"
                    )
                }
                return output

            default:
                throw VaultToolsError.invalidInput(
                    "Unsupported PKZIP compression method (\(entry.compressionMethod)) in \(entry.path)"
                )
            }
        }
    }

    @inline(__always)
    private static func readUInt16LE(_ buf: UnsafeRawBufferPointer, at offset: Int) -> UInt16 {
        UInt16(buf[offset]) | (UInt16(buf[offset + 1]) << 8)
    }

    @inline(__always)
    private static func readUInt32LE(_ buf: UnsafeRawBufferPointer, at offset: Int) -> UInt32 {
        UInt32(buf[offset])
            | (UInt32(buf[offset + 1]) << 8)
            | (UInt32(buf[offset + 2]) << 16)
            | (UInt32(buf[offset + 3]) << 24)
    }

    private static func decodeXmlUtf8(_ data: Data, entryName: String) throws -> String {
        guard let raw = String(data: data, encoding: .utf8) else {
            throw VaultToolsError.invalidInput("Invalid UTF-8 XML in \(entryName)")
        }
        if raw.hasPrefix("\u{FEFF}") {
            return String(raw.dropFirst())
        }
        return raw
    }

    // MARK: - WordprocessingML Parser (`word/document.xml`)

    private struct DocxTableState {
        var rows: [[String]] = []
        var currentRow: [String] = []
        var inRow = false
        var currentCellParagraphs: [String] = []
        var inCell = false
    }

    private struct MarkdownBlock {
        let text: String
        let isListItem: Bool
    }

    private static func parseWordDocumentXml(_ xml: String) -> String {
        var blocks: [MarkdownBlock] = []
        var tableStack: [DocxTableState] = []

        var inParagraph = false
        var inParagraphProps = false
        var inNumProps = false
        var headingLevel: Int?
        var sawNumPr = false
        var numIdIsZero = false
        var listIndentLevel = 0
        var textDepth = 0
        var currentParagraphText = ""

        scanXml(
            xml,
            onStartTag: { localName, attributesSlice in
                switch localName {
                case "tbl":
                    tableStack.append(DocxTableState())

                case "tr":
                    if !tableStack.isEmpty {
                        let idx = tableStack.count - 1
                        tableStack[idx].inRow = true
                        tableStack[idx].currentRow.removeAll(keepingCapacity: true)
                    }

                case "tc":
                    if !tableStack.isEmpty {
                        let idx = tableStack.count - 1
                        tableStack[idx].inCell = true
                        tableStack[idx].currentCellParagraphs.removeAll(keepingCapacity: true)
                    }

                case "p":
                    inParagraph = true
                    inParagraphProps = false
                    inNumProps = false
                    headingLevel = nil
                    sawNumPr = false
                    numIdIsZero = false
                    listIndentLevel = 0
                    currentParagraphText.removeAll(keepingCapacity: true)

                case "pPr":
                    if inParagraph {
                        inParagraphProps = true
                    }

                case "pStyle":
                    if inParagraphProps, let styleVal = extractXmlAttribute("val", from: attributesSlice) {
                        if let resolvedHeading = resolveHeadingLevel(from: styleVal) {
                            headingLevel = resolvedHeading
                        } else if styleVal.lowercased().contains("list") {
                            sawNumPr = true
                        }
                    }

                case "outlineLvl":
                    if inParagraphProps,
                       headingLevel == nil,
                       let rawVal = extractXmlAttribute("val", from: attributesSlice),
                       let level = Int(rawVal),
                       (0...5).contains(level) {
                        headingLevel = level + 1
                    }

                case "numPr":
                    if inParagraph {
                        inNumProps = true
                        sawNumPr = true
                    }

                case "numId":
                    if inNumProps, let rawVal = extractXmlAttribute("val", from: attributesSlice) {
                        if rawVal.trimmingCharacters(in: .whitespacesAndNewlines) == "0" {
                            numIdIsZero = true
                        }
                    }

                case "ilvl":
                    if inNumProps,
                       let rawVal = extractXmlAttribute("val", from: attributesSlice),
                       let lvl = Int(rawVal),
                       lvl >= 0 {
                        listIndentLevel = min(lvl, 4)
                    }

                case "t":
                    if inParagraph {
                        textDepth += 1
                    }

                case "br", "cr":
                    if inParagraph {
                        if let lastIdx = tableStack.indices.last, tableStack[lastIdx].inCell {
                            currentParagraphText.append(" ")
                        } else {
                            currentParagraphText.append("\n")
                        }
                    }

                case "tab":
                    if inParagraph {
                        if let lastIdx = tableStack.indices.last, tableStack[lastIdx].inCell {
                            currentParagraphText.append(" ")
                        } else {
                            currentParagraphText.append("\t")
                        }
                    }

                default:
                    break
                }
            },
            onEndTag: { localName in
                switch localName {
                case "t":
                    if textDepth > 0 {
                        textDepth -= 1
                    }

                case "numPr":
                    inNumProps = false

                case "pPr":
                    inParagraphProps = false

                case "p":
                    guard inParagraph else { break }
                    let isActiveList = sawNumPr && !numIdIsZero

                    if let lastIdx = tableStack.indices.last, tableStack[lastIdx].inCell {
                        let cleanCellPara = currentParagraphText
                            .replacingOccurrences(of: "\r\n", with: " ")
                            .replacingOccurrences(of: "\n", with: " ")
                            .replacingOccurrences(of: "\r", with: " ")
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                        if !cleanCellPara.isEmpty {
                            let prefix = isActiveList ? "- " : ""
                            tableStack[lastIdx].currentCellParagraphs.append(prefix + cleanCellPara)
                        }
                    } else {
                        let trimmed = trimParagraphPreservingLineBreaks(currentParagraphText)
                        if !trimmed.isEmpty {
                            if let level = headingLevel {
                                let hashes = String(repeating: "#", count: min(max(level, 1), 6))
                                let singleLine = trimmed
                                    .replacingOccurrences(of: "\n", with: " ")
                                    .trimmingCharacters(in: .whitespacesAndNewlines)
                                blocks.append(MarkdownBlock(text: "\(hashes) \(singleLine)", isListItem: false))
                            } else if isActiveList {
                                let indent = listIndentLevel > 0 ? String(repeating: "  ", count: listIndentLevel) : ""
                                blocks.append(MarkdownBlock(text: "\(indent)- \(trimmed)", isListItem: true))
                            } else {
                                blocks.append(MarkdownBlock(text: trimmed, isListItem: false))
                            }
                        }
                    }

                    inParagraph = false
                    inParagraphProps = false
                    inNumProps = false
                    textDepth = 0
                    currentParagraphText.removeAll(keepingCapacity: true)

                case "tc":
                    if let lastIdx = tableStack.indices.last, tableStack[lastIdx].inCell {
                        let joined = tableStack[lastIdx].currentCellParagraphs
                            .joined(separator: " ")
                            .replacingOccurrences(of: "|", with: "\\|")
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                        tableStack[lastIdx].currentRow.append(joined)
                        tableStack[lastIdx].currentCellParagraphs.removeAll(keepingCapacity: true)
                        tableStack[lastIdx].inCell = false
                    }

                case "tr":
                    if let lastIdx = tableStack.indices.last, tableStack[lastIdx].inRow {
                        if !tableStack[lastIdx].currentRow.isEmpty {
                            tableStack[lastIdx].rows.append(tableStack[lastIdx].currentRow)
                        }
                        tableStack[lastIdx].currentRow.removeAll(keepingCapacity: true)
                        tableStack[lastIdx].inRow = false
                    }

                case "tbl":
                    guard let finishedTable = tableStack.popLast() else { break }
                    if let renderedTable = formatMarkdownTable(finishedTable.rows) {
                        if let outerIdx = tableStack.indices.last, tableStack[outerIdx].inCell {
                            let flattened = finishedTable.rows
                                .map { $0.joined(separator: " / ") }
                                .joined(separator: "; ")
                            if !flattened.isEmpty {
                                tableStack[outerIdx].currentCellParagraphs.append(flattened)
                            }
                        } else {
                            blocks.append(MarkdownBlock(text: renderedTable, isListItem: false))
                        }
                    }

                default:
                    break
                }
            },
            onText: { rawText, isCdata in
                guard textDepth > 0 else { return }
                let decoded = isCdata ? rawText : decodeXmlEntities(rawText)
                currentParagraphText.append(decoded)
            }
        )

        guard !blocks.isEmpty else {
            return ""
        }

        var output = ""
        for (idx, block) in blocks.enumerated() {
            if idx > 0 {
                if blocks[idx - 1].isListItem && block.isListItem {
                    output.append("\n")
                } else {
                    output.append("\n\n")
                }
            }
            output.append(block.text)
        }
        return output
    }

    private static func resolveHeadingLevel(from rawStyle: String) -> Int? {
        let normalized = rawStyle
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: " ", with: "")
            .replacingOccurrences(of: "-", with: "")
            .replacingOccurrences(of: "_", with: "")

        switch normalized {
        case "heading1", "h1", "title":
            return 1
        case "heading2", "h2", "subtitle":
            return 2
        case "heading3", "h3":
            return 3
        case "heading4", "h4":
            return 4
        case "heading5", "h5":
            return 5
        case "heading6", "h6":
            return 6
        default:
            if normalized.hasPrefix("heading"),
               let digit = normalized.dropFirst("heading".count).first,
               let level = Int(String(digit)),
               (1...6).contains(level) {
                return level
            }
            return nil
        }
    }

    private static func trimParagraphPreservingLineBreaks(_ raw: String) -> String {
        let normalized = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map {
            $0.trimmingCharacters(in: CharacterSet(charactersIn: " \t"))
        }
        return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func formatMarkdownTable(_ rows: [[String]]) -> String? {
        let colCount = rows.map(\.count).max() ?? 0
        guard colCount > 0 else { return nil }
        let nonEmptyRows = rows.filter { row in row.contains(where: { !$0.isEmpty }) }
        guard !nonEmptyRows.isEmpty else { return nil }

        func pad(_ row: [String]) -> [String] {
            if row.count == colCount { return row }
            return row + Array(repeating: "", count: colCount - row.count)
        }

        var lines: [String] = []
        lines.reserveCapacity(nonEmptyRows.count + 1)

        let headerCells = pad(nonEmptyRows[0])
        lines.append("| " + headerCells.joined(separator: " | ") + " |")
        lines.append("| " + Array(repeating: "---", count: colCount).joined(separator: " | ") + " |")

        for row in nonEmptyRows.dropFirst() {
            let cells = pad(row)
            lines.append("| " + cells.joined(separator: " | ") + " |")
        }
        return lines.joined(separator: "\n")
    }

    // MARK: - SpreadsheetML Parser (`xl/sharedStrings.xml` & `xl/worksheets/sheet*.xml`)

    private static func selectWorksheetEntries(from entries: [ZipEntry]) -> [ZipEntry] {
        let worksheetFiles = entries.filter { entry in
            let lower = entry.path.lowercased()
            return lower.hasPrefix("xl/worksheets/")
                && lower.hasSuffix(".xml")
                && !lower.contains("/_rels/")
        }

        let numberedSheets = worksheetFiles.filter { entry in
            let fileName = (entry.path as NSString).lastPathComponent.lowercased()
            return fileName.hasPrefix("sheet")
        }

        let candidates = numberedSheets.isEmpty ? worksheetFiles : numberedSheets
        return candidates.sorted { lhs, rhs in
            let lhsNum = extractSheetOrderNumber(from: lhs.path)
            let rhsNum = extractSheetOrderNumber(from: rhs.path)
            if let l = lhsNum, let r = rhsNum, l != r {
                return l < r
            }
            return lhs.path.localizedStandardCompare(rhs.path) == .orderedAscending
        }
    }

    private static func extractSheetOrderNumber(from path: String) -> Int? {
        let stem = ((path as NSString).lastPathComponent as NSString).deletingPathExtension.lowercased()
        guard stem.hasPrefix("sheet") else { return nil }
        let digits = stem.dropFirst("sheet".count)
        return Int(digits)
    }

    private static func parseSharedStringsXml(_ xml: String) -> [String] {
        var strings: [String] = []
        var inSi = false
        var phoneticDepth = 0
        var textDepth = 0
        var currentString = ""

        scanXml(
            xml,
            onStartTag: { localName, _ in
                switch localName {
                case "si":
                    inSi = true
                    phoneticDepth = 0
                    textDepth = 0
                    currentString.removeAll(keepingCapacity: true)
                case "rPh":
                    if inSi {
                        phoneticDepth += 1
                    }
                case "t":
                    if inSi && phoneticDepth == 0 {
                        textDepth += 1
                    }
                default:
                    break
                }
            },
            onEndTag: { localName in
                switch localName {
                case "t":
                    if textDepth > 0 {
                        textDepth -= 1
                    }
                case "rPh":
                    if phoneticDepth > 0 {
                        phoneticDepth -= 1
                    }
                case "si":
                    if inSi {
                        strings.append(currentString)
                        inSi = false
                        phoneticDepth = 0
                        textDepth = 0
                        currentString.removeAll(keepingCapacity: true)
                    }
                default:
                    break
                }
            },
            onText: { rawText, isCdata in
                guard inSi, phoneticDepth == 0, textDepth > 0 else { return }
                let decoded = isCdata ? rawText : decodeXmlEntities(rawText)
                currentString.append(decoded)
            }
        )

        return strings
    }

    private static let maxSpreadsheetColumns = 256

    private static func parseWorksheetXml(_ xml: String, sharedStrings: [String]) -> [[String]] {
        var rows: [[String]] = []

        var inRow = false
        var currentRowCells: [Int: String] = [:]
        var currentRowMaxCol = -1
        var nextImplicitCol = 0

        var inCell = false
        var cellColIndex = 0
        var cellType = ""
        var inValue = false
        var inInlineStr = false
        var phoneticDepth = 0
        var inlineTextDepth = 0
        var rawValueBuffer = ""
        var inlineStrBuffer = ""

        scanXml(
            xml,
            onStartTag: { localName, attributesSlice in
                switch localName {
                case "row":
                    inRow = true
                    currentRowCells.removeAll(keepingCapacity: true)
                    currentRowMaxCol = -1
                    nextImplicitCol = 0

                case "c":
                    guard inRow else { break }
                    inCell = true
                    if let ref = extractXmlAttribute("r", from: attributesSlice),
                       let parsedCol = parseColumnLettersToZeroBasedIndex(ref) {
                        cellColIndex = parsedCol
                    } else {
                        cellColIndex = nextImplicitCol
                    }
                    cellType = extractXmlAttribute("t", from: attributesSlice) ?? ""
                    inValue = false
                    inInlineStr = false
                    phoneticDepth = 0
                    inlineTextDepth = 0
                    rawValueBuffer.removeAll(keepingCapacity: true)
                    inlineStrBuffer.removeAll(keepingCapacity: true)

                case "v":
                    if inCell {
                        inValue = true
                    }

                case "is":
                    if inCell {
                        inInlineStr = true
                    }

                case "rPh":
                    if inInlineStr {
                        phoneticDepth += 1
                    }

                case "t":
                    if inCell && (inInlineStr || cellType == "inlineStr") && phoneticDepth == 0 {
                        inlineTextDepth += 1
                    }

                default:
                    break
                }
            },
            onEndTag: { localName in
                switch localName {
                case "v":
                    inValue = false

                case "t":
                    if inlineTextDepth > 0 {
                        inlineTextDepth -= 1
                    }

                case "rPh":
                    if phoneticDepth > 0 {
                        phoneticDepth -= 1
                    }

                case "is":
                    inInlineStr = false

                case "c":
                    guard inCell else { break }
                    let resolved = resolveSpreadsheetCellValue(
                        cellType: cellType,
                        rawValue: rawValueBuffer,
                        inlineText: inlineStrBuffer,
                        sharedStrings: sharedStrings
                    )
                    nextImplicitCol = cellColIndex + 1

                    if !resolved.isEmpty && cellColIndex >= 0 && cellColIndex < maxSpreadsheetColumns {
                        currentRowCells[cellColIndex] = resolved
                        if cellColIndex > currentRowMaxCol {
                            currentRowMaxCol = cellColIndex
                        }
                    }
                    inCell = false

                case "row":
                    guard inRow else { break }
                    if currentRowMaxCol >= 0 {
                        var materialized = Array(repeating: "", count: currentRowMaxCol + 1)
                        for (colIdx, val) in currentRowCells where colIdx <= currentRowMaxCol {
                            materialized[colIdx] = val
                        }
                        if materialized.contains(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
                            rows.append(materialized)
                        }
                    }
                    inRow = false

                default:
                    break
                }
            },
            onText: { rawText, isCdata in
                guard inCell else { return }
                if inlineTextDepth > 0 && phoneticDepth == 0 {
                    let decoded = isCdata ? rawText : decodeXmlEntities(rawText)
                    inlineStrBuffer.append(decoded)
                } else if inValue {
                    let decoded = isCdata ? rawText : decodeXmlEntities(rawText)
                    rawValueBuffer.append(decoded)
                }
            }
        )

        return rows
    }

    private static func resolveSpreadsheetCellValue(
        cellType: String,
        rawValue: String,
        inlineText: String,
        sharedStrings: [String]
    ) -> String {
        switch cellType {
        case "s":
            let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let idx = Int(trimmed), idx >= 0, idx < sharedStrings.count else {
                return ""
            }
            return sharedStrings[idx]

        case "inlineStr":
            return inlineText.isEmpty ? rawValue : inlineText

        case "b":
            let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if trimmed == "1" || trimmed == "true" {
                return "true"
            }
            if trimmed == "0" || trimmed == "false" {
                return "false"
            }
            return trimmed

        case "str", "e", "d":
            return rawValue.isEmpty ? inlineText : rawValue

        default:
            if !inlineText.isEmpty && rawValue.isEmpty {
                return inlineText
            }
            let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if (trimmed.contains("e") || trimmed.contains("E")),
               var decimal = Decimal(string: trimmed, locale: posixLocale),
               !decimal.isNaN {
                return NSDecimalString(&decimal, posixLocale)
            }
            return trimmed
        }
    }

    /// Converts Excel cell reference column letters (`"A1"` -> `0`, `"B1"` -> `1`, `"Z1"` -> `25`, `"AA1"` -> `26`).
    private static func parseColumnLettersToZeroBasedIndex(_ cellRef: String) -> Int? {
        var acc = 0
        var letterCount = 0
        for byte in cellRef.utf8 {
            if byte == 0x24 { // '$' absolute reference marker e.g. $A$1
                continue
            }
            let upper: UInt8
            if byte >= 0x41 && byte <= 0x5A {
                upper = byte
            } else if byte >= 0x61 && byte <= 0x7A {
                upper = byte - 32
            } else {
                break
            }
            letterCount += 1
            if letterCount > 3 {
                return nil
            }
            acc = acc * 26 + Int(upper - 0x41) + 1
        }
        guard letterCount > 0 else { return nil }
        return acc - 1
    }

    private static func encodeRfc4180Field(_ value: String) -> String {
        let cleaned = value.replacingOccurrences(of: "\0", with: "")
        if cleaned.contains(",") || cleaned.contains("\"") || cleaned.contains("\n") || cleaned.contains("\r") {
            let escapedQuotes = cleaned.replacingOccurrences(of: "\"", with: "\"\"")
            return "\"\(escapedQuotes)\""
        }
        return cleaned
    }

    // MARK: - Fast Zero-XXE Single-Pass XML Scanner & Entity Decoder

    private static func scanXml(
        _ xml: String,
        onStartTag: (_ localName: String, _ attributesSlice: Substring) -> Void,
        onEndTag: (_ localName: String) -> Void,
        onText: (_ rawText: String, _ isCdata: Bool) -> Void
    ) {
        var cursor = xml.startIndex
        let end = xml.endIndex

        while cursor < end {
            guard let ltIdx = xml[cursor..<end].firstIndex(of: "<") else {
                onText(String(xml[cursor..<end]), false)
                break
            }

            if ltIdx > cursor {
                onText(String(xml[cursor..<ltIdx]), false)
            }

            let afterLt = xml.index(after: ltIdx)
            guard afterLt < end else { break }
            let nextChar = xml[afterLt]

            // 1. Processing instruction: <? ... ?>
            if nextChar == "?" {
                if let piEnd = xml.range(of: "?>", range: afterLt..<end)?.upperBound {
                    cursor = piEnd
                } else {
                    break
                }
                continue
            }

            // 2. Comment, CDATA, or DOCTYPE: <! ... >
            if nextChar == "!" {
                let tail = xml[ltIdx..<end]
                if tail.hasPrefix("<!--") {
                    let searchFrom = xml.index(ltIdx, offsetBy: 4)
                    if let commentEnd = xml.range(of: "-->", range: searchFrom..<end)?.upperBound {
                        cursor = commentEnd
                    } else {
                        break
                    }
                    continue
                }
                if tail.hasPrefix("<![CDATA[") {
                    let cdataStart = xml.index(ltIdx, offsetBy: 9)
                    if let cdataClose = xml.range(of: "]]>", range: cdataStart..<end) {
                        onText(String(xml[cdataStart..<cdataClose.lowerBound]), true)
                        cursor = cdataClose.upperBound
                    } else {
                        break
                    }
                    continue
                }
                // Generic declaration / DOCTYPE: skip until matching '>'
                if let declEnd = findTagClose(in: xml, from: afterLt) {
                    cursor = xml.index(after: declEnd)
                } else {
                    break
                }
                continue
            }

            // 3. Closing tag: </name>
            if nextChar == "/" {
                let nameStart = xml.index(after: afterLt)
                guard let gtIdx = xml[nameStart..<end].firstIndex(of: ">") else {
                    break
                }
                let rawName = xml[nameStart..<gtIdx].trimmingCharacters(in: .whitespacesAndNewlines)
                let localName = stripXmlNamespacePrefix(rawName)
                if !localName.isEmpty {
                    onEndTag(localName)
                }
                cursor = xml.index(after: gtIdx)
                continue
            }

            // 4. Opening or self-closing tag: <name attr="val" ...> or <name .../>
            guard let gtIdx = findTagClose(in: xml, from: afterLt) else {
                break
            }

            var tagBodyEnd = gtIdx
            var isSelfClosing = false
            if tagBodyEnd > afterLt {
                let beforeGt = xml.index(before: tagBodyEnd)
                if xml[beforeGt] == "/" {
                    isSelfClosing = true
                    tagBodyEnd = beforeGt
                }
            }

            let tagContent = xml[afterLt..<tagBodyEnd]
            var nameEnd = tagContent.startIndex
            while nameEnd < tagContent.endIndex {
                let ch = tagContent[nameEnd]
                if ch == " " || ch == "\t" || ch == "\r" || ch == "\n" || ch == "/" {
                    break
                }
                nameEnd = tagContent.index(after: nameEnd)
            }

            let rawTagName = String(tagContent[tagContent.startIndex..<nameEnd])
            let localName = stripXmlNamespacePrefix(rawTagName)
            let attrsSlice = tagContent[nameEnd..<tagContent.endIndex]

            if !localName.isEmpty {
                onStartTag(localName, attrsSlice)
                if isSelfClosing {
                    onEndTag(localName)
                }
            }

            cursor = xml.index(after: gtIdx)
        }
    }

    private static func findTagClose(in xml: String, from start: String.Index) -> String.Index? {
        var idx = start
        let end = xml.endIndex
        var activeQuote: Character?

        while idx < end {
            let ch = xml[idx]
            if let q = activeQuote {
                if ch == q {
                    activeQuote = nil
                }
            } else if ch == "\"" || ch == "'" {
                activeQuote = ch
            } else if ch == ">" {
                return idx
            }
            idx = xml.index(after: idx)
        }
        return nil
    }

    @inline(__always)
    private static func stripXmlNamespacePrefix(_ rawName: String) -> String {
        if let colonIdx = rawName.lastIndex(of: ":") {
            return String(rawName[rawName.index(after: colonIdx)...])
        }
        return rawName
    }

    /// Extracts an XML attribute value matching `localAttrName` (either `val="..."` or `w:val="..."`).
    private static func extractXmlAttribute(_ localAttrName: String, from slice: Substring) -> String? {
        guard !slice.isEmpty else { return nil }
        var idx = slice.startIndex
        let end = slice.endIndex

        while idx < end {
            while idx < end && slice[idx].isWhitespace {
                idx = slice.index(after: idx)
            }
            guard idx < end else { break }

            let keyStart = idx
            while idx < end {
                let ch = slice[idx]
                if ch == "=" || ch.isWhitespace {
                    break
                }
                idx = slice.index(after: idx)
            }
            let rawKey = String(slice[keyStart..<idx])

            while idx < end && slice[idx].isWhitespace {
                idx = slice.index(after: idx)
            }
            guard idx < end, slice[idx] == "=" else {
                if idx < end {
                    idx = slice.index(after: idx)
                }
                continue
            }
            idx = slice.index(after: idx)

            while idx < end && slice[idx].isWhitespace {
                idx = slice.index(after: idx)
            }
            guard idx < end else { break }

            let quoteChar = slice[idx]
            guard quoteChar == "\"" || quoteChar == "'" else {
                while idx < end && !slice[idx].isWhitespace {
                    idx = slice.index(after: idx)
                }
                continue
            }
            let valStart = slice.index(after: idx)
            guard let valEnd = slice[valStart..<end].firstIndex(of: quoteChar) else {
                break
            }

            let keyLocal = stripXmlNamespacePrefix(rawKey)
            if keyLocal == localAttrName {
                return decodeXmlEntities(String(slice[valStart..<valEnd]))
            }
            idx = slice.index(after: valEnd)
        }
        return nil
    }

    /// Decodes standard XML entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`) and numeric character
    /// references (`&#10;`, `&#x2019;`) in a single pass without double-unescaping.
    public static func decodeXmlEntities(_ raw: String) -> String {
        guard raw.contains("&") else {
            return raw
        }

        var result = ""
        result.reserveCapacity(raw.count)
        var cursor = raw.startIndex
        let end = raw.endIndex

        while cursor < end {
            guard let ampIdx = raw[cursor..<end].firstIndex(of: "&") else {
                result.append(contentsOf: raw[cursor..<end])
                break
            }
            if ampIdx > cursor {
                result.append(contentsOf: raw[cursor..<ampIdx])
            }

            let entityStart = raw.index(after: ampIdx)
            var scanIdx = entityStart
            var steps = 0
            var semiIdx: String.Index?
            while scanIdx < end && steps < 16 {
                let ch = raw[scanIdx]
                if ch == ";" {
                    semiIdx = scanIdx
                    break
                }
                if ch == "&" || ch.isWhitespace {
                    break
                }
                scanIdx = raw.index(after: scanIdx)
                steps += 1
            }

            guard let foundSemi = semiIdx else {
                result.append("&")
                cursor = entityStart
                continue
            }

            let token = raw[entityStart..<foundSemi]
            if let resolved = resolveXmlEntityToken(token) {
                result.append(resolved)
            } else {
                result.append(contentsOf: raw[ampIdx...foundSemi])
            }
            cursor = raw.index(after: foundSemi)
        }

        return result
    }

    private static func resolveXmlEntityToken(_ token: Substring) -> String? {
        switch token {
        case "amp":
            return "&"
        case "lt":
            return "<"
        case "gt":
            return ">"
        case "quot":
            return "\""
        case "apos":
            return "'"
        default:
            guard token.first == "#" else { return nil }
            let digits = token.dropFirst()
            let codePoint: UInt32?
            if digits.first == "x" || digits.first == "X" {
                codePoint = UInt32(digits.dropFirst(), radix: 16)
            } else {
                codePoint = UInt32(digits, radix: 10)
            }
            guard let value = codePoint,
                  value >= 0x09,
                  let scalar = UnicodeScalar(value) else {
                return ""
            }
            return String(scalar)
        }
    }
}
