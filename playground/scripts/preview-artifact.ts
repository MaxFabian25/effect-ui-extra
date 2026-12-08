import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { deflateRawSync, inflateRawSync } from "node:zlib"

export const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024
export const MAX_ARCHIVE_ENTRIES = 64
export const MAX_ENTRY_UNCOMPRESSED_BYTES = 4 * 1024 * 1024
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 8 * 1024 * 1024

export const ALLOWED_ARCHIVE_ASSET_RE =
  /^assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const LOCAL_HEADER_SIGNATURE = 0x04034b50
const DATA_DESCRIPTOR_FLAG = 0x0008

const UNIX_FILE_TYPE_MASK = 0o170000
const UNIX_REGULAR_FILE = 0o100000
const UNIX_DIRECTORY = 0o040000
const UNIX_SYMLINK = 0o120000

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

export const crc32 = (data: Uint8Array): number => {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    const byte = data[i] ?? 0
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export interface ValidatedArchiveFile {
  readonly path: string
  readonly content: Buffer
}

export interface ZipValidationLimits {
  readonly maxArchiveBytes?: number
  readonly maxEntries?: number
  readonly maxEntryBytes?: number
  readonly maxTotalBytes?: number
}

const normalizeAndValidateEntryPath = (
  rawName: string,
  isDirectory: boolean
): string => {
  if (rawName.length === 0) {
    throw new Error("Archive contains an empty entry path.")
  }
  for (let i = 0; i < rawName.length; i++) {
    const code = rawName.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      throw new Error(
        `Archive entry path contains control character: ${JSON.stringify(rawName)}`
      )
    }
  }
  if (rawName.includes("\\")) {
    throw new Error(`Archive entry path contains backslash: ${rawName}`)
  }
  if (rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) {
    throw new Error(`Archive entry path must be relative: ${rawName}`)
  }

  const trimmed = isDirectory ? rawName.replace(/\/+$/, "") : rawName
  if (trimmed.endsWith("/")) {
    throw new Error(`Regular file entry path must not end with '/': ${rawName}`)
  }

  const segments = trimmed.split("/")
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(
        `Archive entry path contains disallowed segment: ${rawName}`
      )
    }
  }

  if (isDirectory) {
    if (trimmed !== "assets") {
      throw new Error(`Archive contains disallowed directory entry: ${rawName}`)
    }
    return trimmed
  }

  if (trimmed !== "index.html" && !ALLOWED_ARCHIVE_ASSET_RE.test(trimmed)) {
    throw new Error(
      `Archive contains disallowed file path '${trimmed}' (only index.html and fingerprinted assets/*-[hash8].(js|css) are permitted).`
    )
  }

  return trimmed
}

const findEocdOffset = (buf: Buffer): number => {
  const minOffset = Math.max(0, buf.length - (22 + 0xffff))
  for (let offset = buf.length - 22; offset >= minOffset; offset--) {
    if (buf.readUInt32LE(offset) === EOCD_SIGNATURE) {
      const commentLen = buf.readUInt16LE(offset + 20)
      if (offset + 22 + commentLen === buf.length) {
        return offset
      }
    }
  }
  throw new Error(
    "Invalid ZIP archive: End of Central Directory record not found."
  )
}

/**
 * Downloads an artifact ZIP stream with a hard transfer byte cap (`maxBytes`),
 * checking `Content-Length` up front and counting every streamed chunk. Aborts
 * immediately and removes any partial file if the transfer exceeds `maxBytes`,
 * and follows a single GitHub-to-blob redirect without forwarding `Authorization`.
 */
export const downloadBoundedArtifact = async (options: {
  readonly url: string
  readonly destPath: string
  readonly token?: string
  readonly maxBytes?: number
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}): Promise<{ readonly bytesWritten: number }> => {
  const fetchImpl = options.fetchImpl ?? fetch
  const maxBytes = options.maxBytes ?? MAX_ARCHIVE_BYTES
  const timeoutMs = options.timeoutMs ?? 60_000
  const dest = resolve(options.destPath)

  const initialHeaders: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28"
  }
  if (options.token !== undefined && options.token.length > 0) {
    initialHeaders["authorization"] = `Bearer ${options.token}`
  }

  let response = await fetchImpl(options.url, {
    method: "GET",
    headers: initialHeaders,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  })

  if (
    response.status === 301 ||
    response.status === 302 ||
    response.status === 303 ||
    response.status === 307 ||
    response.status === 308
  ) {
    const location = response.headers.get("location")
    if (location === null || location.length === 0) {
      throw new Error(
        `Artifact download returned HTTP ${response.status} without a Location header.`
      )
    }
    const redirectUrl = new URL(location, options.url).toString()
    // Follow redirect without forwarding GitHub's bearer token to third-party storage.
    response = await fetchImpl(redirectUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs)
    })
  }

  if (response.status !== 200) {
    const detail = (await response.text()).slice(0, 300)
    throw new Error(
      `Artifact download returned HTTP ${response.status}: ${detail}`
    )
  }

  const contentLengthHeader = response.headers.get("content-length")
  if (
    contentLengthHeader !== null &&
    /^[0-9]+$/.test(contentLengthHeader.trim())
  ) {
    const declared = Number(contentLengthHeader.trim())
    if (declared > maxBytes) {
      await response.body?.cancel()
      throw new Error(
        `Artifact Content-Length ${declared} bytes exceeds maximum allowed ${maxBytes} bytes.`
      )
    }
  }

  if (response.body === null) {
    throw new Error("Artifact download returned an empty response body.")
  }

  mkdirSync(dirname(dest), { recursive: true })
  rmSync(dest, { force: true })

  let fd: number | null = null
  let bytesWritten = 0
  const reader = response.body.getReader()

  try {
    fd = openSync(dest, "wx", 0o600)
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined || value.byteLength === 0) continue
      bytesWritten += value.byteLength
      if (bytesWritten > maxBytes) {
        await reader.cancel("archive exceeds maximum allowed size")
        throw new Error(
          `Artifact download exceeded maximum allowed ${maxBytes} bytes (aborted at ${bytesWritten} bytes).`
        )
      }
      writeSync(fd, value)
    }
    closeSync(fd)
    fd = null
    if (bytesWritten === 0) {
      rmSync(dest, { force: true })
      throw new Error("Artifact download produced a zero-byte file.")
    }
    return { bytesWritten }
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close errors during cleanup.
      }
    }
    rmSync(dest, { force: true })
    throw error
  }
}

/**
 * Parses and validates every entry in a ZIP buffer completely in memory BEFORE
 * writing any file to disk. Rejects symlinks, devices, path traversal,
 * unexpected files (such as `_redirects` or untrusted `_headers`), duplicates,
 * contradictory local/central headers (when bit 3 data descriptor is unset),
 * CRC mismatches, and size/count bombs.
 */
export const validateAndExtractZipBuffer = (
  zipBuffer: Buffer,
  limits: ZipValidationLimits = {}
): ReadonlyArray<ValidatedArchiveFile> => {
  const maxArchiveBytes = limits.maxArchiveBytes ?? MAX_ARCHIVE_BYTES
  const maxEntries = limits.maxEntries ?? MAX_ARCHIVE_ENTRIES
  const maxEntryBytes = limits.maxEntryBytes ?? MAX_ENTRY_UNCOMPRESSED_BYTES
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_TOTAL_UNCOMPRESSED_BYTES

  if (zipBuffer.length === 0) {
    throw new Error("Archive is empty.")
  }
  if (zipBuffer.length > maxArchiveBytes) {
    throw new Error(
      `Archive size ${zipBuffer.length} bytes exceeds maximum allowed ${maxArchiveBytes} bytes.`
    )
  }

  const eocdOffset = findEocdOffset(zipBuffer)
  const diskNumber = zipBuffer.readUInt16LE(eocdOffset + 4)
  const cdStartDisk = zipBuffer.readUInt16LE(eocdOffset + 6)
  const entriesOnDisk = zipBuffer.readUInt16LE(eocdOffset + 8)
  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10)
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12)
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)

  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error("Multi-disk ZIP archives are not permitted.")
  }
  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new Error("ZIP64 archives are not permitted.")
  }
  if (totalEntries === 0) {
    throw new Error("ZIP archive contains zero entries.")
  }
  if (totalEntries > maxEntries) {
    throw new Error(
      `Archive contains ${totalEntries} entries, exceeding limit of ${maxEntries}.`
    )
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error(
      "Invalid ZIP archive: central directory exceeds archive bounds."
    )
  }

  const seenPaths = new Set<string>()
  const files: Array<ValidatedArchiveFile> = []
  let totalUncompressed = 0
  let cursor = cdOffset

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new Error(
        "Invalid ZIP archive: truncated central directory header."
      )
    }
    if (zipBuffer.readUInt32LE(cursor) !== CENTRAL_HEADER_SIGNATURE) {
      throw new Error("Invalid ZIP archive: bad central directory signature.")
    }

    const flags = zipBuffer.readUInt16LE(cursor + 8)
    const method = zipBuffer.readUInt16LE(cursor + 10)
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16)
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20)
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24)
    const nameLen = zipBuffer.readUInt16LE(cursor + 28)
    const extraLen = zipBuffer.readUInt16LE(cursor + 30)
    const commentLen = zipBuffer.readUInt16LE(cursor + 32)
    const externalAttrs = zipBuffer.readUInt32LE(cursor + 38)
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42)

    const nameEnd = cursor + 46 + nameLen
    const entryEnd = nameEnd + extraLen + commentLen
    if (entryEnd > cdOffset + cdSize) {
      throw new Error(
        "Invalid ZIP archive: central directory entry out of bounds."
      )
    }

    if ((flags & 0x0001) !== 0) {
      throw new Error("Encrypted ZIP entries are not permitted.")
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method ${method}.`)
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new Error("ZIP64 entry sizes are not permitted.")
    }
    if (uncompressedSize > maxEntryBytes) {
      throw new Error(
        `Archive entry declared size ${uncompressedSize} bytes exceeds per-file limit ${maxEntryBytes}.`
      )
    }

    const rawName = zipBuffer.subarray(cursor + 46, nameEnd).toString("utf8")
    const unixMode = externalAttrs >>> 16
    const fileType = unixMode & UNIX_FILE_TYPE_MASK

    if (fileType === UNIX_SYMLINK) {
      throw new Error(`Refusing symlink entry in archive: ${rawName}`)
    }
    if (
      fileType !== 0 &&
      fileType !== UNIX_REGULAR_FILE &&
      fileType !== UNIX_DIRECTORY
    ) {
      throw new Error(
        `Refusing non-regular file type 0o${fileType.toString(8)} in archive: ${rawName}`
      )
    }

    const isDirectory =
      fileType === UNIX_DIRECTORY || (fileType === 0 && rawName.endsWith("/"))
    const normalizedPath = normalizeAndValidateEntryPath(rawName, isDirectory)

    if (seenPaths.has(normalizedPath)) {
      throw new Error(`Duplicate entry path in archive: ${normalizedPath}`)
    }
    seenPaths.add(normalizedPath)

    if (isDirectory) {
      if (uncompressedSize !== 0 || compressedSize !== 0) {
        throw new Error(`Directory entry '${rawName}' must have zero size.`)
      }
      cursor = entryEnd
      continue
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error(`Local header out of bounds for entry: ${normalizedPath}`)
    }
    if (zipBuffer.readUInt32LE(localHeaderOffset) !== LOCAL_HEADER_SIGNATURE) {
      throw new Error(
        `Invalid local header signature for entry: ${normalizedPath}`
      )
    }
    const localFlags = zipBuffer.readUInt16LE(localHeaderOffset + 6)
    const localMethod = zipBuffer.readUInt16LE(localHeaderOffset + 8)
    const localCrc = zipBuffer.readUInt32LE(localHeaderOffset + 14)
    const localCompressedSize = zipBuffer.readUInt32LE(localHeaderOffset + 18)
    const localUncompressedSize = zipBuffer.readUInt32LE(localHeaderOffset + 22)
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)

    if (localMethod !== method) {
      throw new Error(
        `Local/central compression method mismatch for '${normalizedPath}': ${localMethod} vs ${method}.`
      )
    }
    const usesDataDescriptor =
      (localFlags & DATA_DESCRIPTOR_FLAG) !== 0 ||
      (flags & DATA_DESCRIPTOR_FLAG) !== 0
    if (!usesDataDescriptor) {
      if (localCrc !== expectedCrc) {
        throw new Error(
          `Local/central CRC-32 mismatch for '${normalizedPath}': 0x${localCrc.toString(16)} vs 0x${expectedCrc.toString(16)}.`
        )
      }
      if (localCompressedSize !== compressedSize) {
        throw new Error(
          `Local/central compressed size mismatch for '${normalizedPath}': ${localCompressedSize} vs ${compressedSize}.`
        )
      }
      if (localUncompressedSize !== uncompressedSize) {
        throw new Error(
          `Local/central uncompressed size mismatch for '${normalizedPath}': ${localUncompressedSize} vs ${uncompressedSize}.`
        )
      }
    }

    const localName = zipBuffer
      .subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameLen)
      .toString("utf8")
    if (localName !== rawName) {
      throw new Error(
        `Local/central filename mismatch: '${localName}' vs '${rawName}'.`
      )
    }
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > cdOffset) {
      throw new Error(
        `Compressed payload out of bounds for entry: ${normalizedPath}`
      )
    }

    const compressed = zipBuffer.subarray(dataStart, dataEnd)
    let content: Buffer
    if (method === 0) {
      content = Buffer.from(compressed)
    } else {
      try {
        content = inflateRawSync(compressed, {
          maxOutputLength: maxEntryBytes
        })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        throw new Error(
          `Failed to inflate entry '${normalizedPath}' within ${maxEntryBytes}-byte limit: ${msg}`
        )
      }
    }

    if (content.length !== uncompressedSize) {
      throw new Error(
        `Entry '${normalizedPath}' inflated length ${content.length} does not match header ${uncompressedSize}.`
      )
    }
    if (content.length > maxEntryBytes) {
      throw new Error(
        `Entry '${normalizedPath}' exceeds per-file limit of ${maxEntryBytes} bytes.`
      )
    }
    totalUncompressed += content.length
    if (totalUncompressed > maxTotalBytes) {
      throw new Error(
        `Archive total uncompressed size ${totalUncompressed} exceeds limit of ${maxTotalBytes} bytes.`
      )
    }
    const actualCrc = crc32(content)
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `CRC-32 mismatch for '${normalizedPath}': expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}.`
      )
    }

    files.push({ path: normalizedPath, content })
    cursor = entryEnd
  }

  if (cursor !== cdOffset + cdSize) {
    throw new Error(
      "Invalid ZIP archive: unexpected trailing central directory bytes."
    )
  }

  const hasIndex = files.some((file) => file.path === "index.html")
  const hasAsset = files.some((file) =>
    ALLOWED_ARCHIVE_ASSET_RE.test(file.path)
  )
  if (!hasIndex) {
    throw new Error("Archive is missing required 'index.html'.")
  }
  if (!hasAsset) {
    throw new Error(
      "Archive must contain at least one fingerprinted asset under assets/."
    )
  }

  return files
}

/**
 * Checks on-disk archive size BEFORE reading into memory, validates the ZIP
 * completely in memory, writes only validated files plus trusted `main`'s
 * `_headers` into an isolated staging directory outside the checkout, and then
 * installs that verified tree into `targetDistDir`.
 */
export const stageValidatedPreviewArtifact = (options: {
  readonly zipPath: string
  readonly stagingDir: string
  readonly targetDistDir: string
  readonly trustedHeadersPath: string
  readonly limits?: ZipValidationLimits
}): ReadonlyArray<string> => {
  const maxArchiveBytes = options.limits?.maxArchiveBytes ?? MAX_ARCHIVE_BYTES
  const zipStat = statSync(options.zipPath)
  if (!zipStat.isFile()) {
    throw new Error(`Archive path is not a regular file: ${options.zipPath}`)
  }
  if (zipStat.size === 0) {
    throw new Error(`Archive file is empty: ${options.zipPath}`)
  }
  if (zipStat.size > maxArchiveBytes) {
    throw new Error(
      `Archive file size ${zipStat.size} bytes exceeds maximum allowed ${maxArchiveBytes} bytes (refused before reading into memory).`
    )
  }

  const zipBuffer = readFileSync(options.zipPath)
  const validatedFiles = validateAndExtractZipBuffer(zipBuffer, options.limits)

  const headersPath = resolve(options.trustedHeadersPath)
  if (!existsSync(headersPath) || !lstatSync(headersPath).isFile()) {
    throw new Error(`Trusted _headers file not found: ${headersPath}`)
  }
  const headersText = readFileSync(headersPath, "utf8")
  if (
    !headersText.includes("/assets/*") ||
    !headersText.includes("Cache-Control: public, max-age=31536000, immutable")
  ) {
    throw new Error(
      `Trusted _headers file is missing the immutable /assets/* Cache-Control rule: ${headersPath}`
    )
  }

  const stagingRoot = resolve(options.stagingDir)
  rmSync(stagingRoot, { recursive: true, force: true })
  mkdirSync(stagingRoot, { recursive: true })

  for (const file of validatedFiles) {
    const dest = resolve(stagingRoot, file.path)
    if (!dest.startsWith(`${stagingRoot}/`)) {
      throw new Error(`Refusing destination outside staging root: ${dest}`)
    }
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, file.content)
  }
  copyFileSync(headersPath, join(stagingRoot, "_headers"))

  const targetRoot = resolve(options.targetDistDir)
  rmSync(targetRoot, { recursive: true, force: true })
  mkdirSync(targetRoot, { recursive: true })

  for (const file of validatedFiles) {
    const dest = resolve(targetRoot, file.path)
    if (!dest.startsWith(`${targetRoot}/`)) {
      throw new Error(`Refusing destination outside target dist root: ${dest}`)
    }
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(join(stagingRoot, file.path), dest)
  }
  copyFileSync(join(stagingRoot, "_headers"), join(targetRoot, "_headers"))

  return [...validatedFiles.map((f) => f.path), "_headers"]
}

export interface ZipBuildEntry {
  readonly name: string
  readonly data: Buffer | Uint8Array | string
  readonly unixMode?: number
  readonly compress?: boolean
  readonly useDataDescriptor?: boolean
  readonly localCrcOverride?: number
}

/**
 * Pure ZIP archive builder for offline unit & planted-fault tests.
 */
export const buildZipBuffer = (
  entries: ReadonlyArray<ZipBuildEntry>
): Buffer => {
  const localParts: Array<Buffer> = []
  const centralParts: Array<Buffer> = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8")
    const rawData =
      typeof entry.data === "string"
        ? Buffer.from(entry.data, "utf8")
        : Buffer.from(entry.data)
    const method = entry.compress === true ? 8 : 0
    const payload = method === 8 ? deflateRawSync(rawData) : rawData
    const checksum = crc32(rawData)
    const unixMode = entry.unixMode ?? 0o100644
    const useDescriptor = entry.useDataDescriptor === true
    const flags = useDescriptor ? DATA_DESCRIPTOR_FLAG : 0

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(
      useDescriptor ? 0 : (entry.localCrcOverride ?? checksum),
      14
    )
    local.writeUInt32LE(useDescriptor ? 0 : payload.length, 18)
    local.writeUInt32LE(useDescriptor ? 0 : rawData.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)

    localParts.push(local, payload)
    let descriptorLen = 0
    if (useDescriptor) {
      const desc = Buffer.alloc(16)
      desc.writeUInt32LE(0x08074b50, 0)
      desc.writeUInt32LE(checksum, 4)
      desc.writeUInt32LE(payload.length, 8)
      desc.writeUInt32LE(rawData.length, 12)
      localParts.push(desc)
      descriptorLen = desc.length
    }

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0)
    central.writeUInt16LE((3 << 8) | 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(rawData.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE((unixMode << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)

    centralParts.push(central)
    offset += local.length + payload.length + descriptorLen
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

const getFlag = (argv: ReadonlyArray<string>, name: string): string => {
  const idx = argv.indexOf(name)
  const value = idx >= 0 ? argv[idx + 1] : undefined
  if (value === undefined) {
    throw new Error(`Missing required flag: ${name}`)
  }
  return value
}

const requireEnv = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2)
  try {
    if (command === "download") {
      const repo = getFlag(rest, "--repo")
      const artifactId = Number(getFlag(rest, "--artifact-id"))
      if (!Number.isSafeInteger(artifactId) || artifactId <= 0) {
        throw new Error(`Invalid --artifact-id: ${artifactId}`)
      }
      const destPath = getFlag(rest, "--dest")
      const token = requireEnv("GH_TOKEN")
      const res = await downloadBoundedArtifact({
        url: `https://api.github.com/repos/${repo}/actions/artifacts/${artifactId}/zip`,
        destPath,
        token
      })
      console.log(
        `ARTIFACT_DOWNLOADED bytes=${res.bytesWritten} dest=${resolve(destPath)}`
      )
    } else if (command === "extract") {
      const staged = stageValidatedPreviewArtifact({
        zipPath: getFlag(rest, "--zip"),
        stagingDir: getFlag(rest, "--staging"),
        targetDistDir: getFlag(rest, "--target"),
        trustedHeadersPath: getFlag(rest, "--headers")
      })
      console.log(
        `ARTIFACT_VERIFIED files=${staged.length} ${staged.join(",")}`
      )
    } else {
      throw new Error(
        `Unknown subcommand '${command ?? ""}'. Expected: download | extract`
      )
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`ARTIFACT_REJECTED: ${message}`)
    process.exit(1)
  }
}
