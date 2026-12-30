import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { GPX_MAX_BYTES, isStoredGpxName, looksLikeGpx } from "./gpx";
import { getDataFilePath } from "./storage";

export class GpxError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "GpxError";
  }
}

/** GPX files live in the same directory as rides.json. */
export function gpxPath(file: string): string {
  if (!isStoredGpxName(file)) throw new GpxError("Invalid GPX file reference.", 400);
  return path.join(path.dirname(getDataFilePath()), file);
}

export function newGpxFileName(rideId: string): string {
  const safe = rideId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "x";
  return `ride-${safe}-${randomBytes(4).toString("hex")}.gpx`;
}

/**
 * Turn an upload body into validated GPX text. The browser gzips the file
 * (GPX shrinks ~10x) so large tracks stay under proxy body limits.
 */
export function decodeGpxUpload(body: Buffer, gzipped: boolean): string {
  let raw = body;
  if (gzipped) {
    try {
      raw = gunzipSync(body, { maxOutputLength: GPX_MAX_BYTES + 1 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
        throw new GpxError("GPX file is too large (15 MB max).", 413);
      }
      throw new GpxError("The upload could not be read. Try again.", 400);
    }
  }
  if (raw.length === 0) throw new GpxError("The GPX file is empty.", 400);
  if (raw.length > GPX_MAX_BYTES) throw new GpxError("GPX file is too large (15 MB max).", 413);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    throw new GpxError("This is not a GPX file (expected UTF-8 XML).", 400);
  }
  if (!looksLikeGpx(text)) {
    throw new GpxError("This is not a valid GPX file. Export the activity or route as .gpx.", 400);
  }
  return text;
}

export async function writeGpxFile(file: string, text: string): Promise<void> {
  const target = gpxPath(file);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(tmp, text, "utf8");
    await fs.rename(tmp, target);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw new GpxError(`Could not save the GPX file: ${(error as Error).message}`, 500);
  }
}

export async function readGpxFile(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(gpxPath(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Best effort: a leftover file is harmless, a failed delete must not fail the request. */
export async function removeGpxFile(file: string | undefined): Promise<void> {
  if (!file || !isStoredGpxName(file)) return;
  await fs.rm(gpxPath(file), { force: true }).catch(() => {});
}
