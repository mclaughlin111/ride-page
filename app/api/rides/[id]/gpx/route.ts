import type { NextRequest } from "next/server";
import { checkSameOrigin, json, requireAdmin, storageErrorResponse } from "@/lib/api";
import { GPX_MAX_BYTES, cleanGpxName, isGpxFileName } from "@/lib/gpx";
import {
  GpxError,
  decodeGpxUpload,
  newGpxFileName,
  readGpxFile,
  removeGpxFile,
  writeGpxFile,
} from "@/lib/gpx-storage";
import { readRides, updateRides } from "@/lib/storage";
import type { Ride } from "@/lib/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const NOT_FOUND = { error: "Ride not found." };
const TOO_LARGE = { error: "GPX file is too large (15 MB max)." };

function gpxErrorResponse(error: unknown) {
  if (error instanceof GpxError) return json({ error: error.message }, error.status);
  return storageErrorResponse(error);
}

/** Download the ride's GPX file. Public, like the rest of the ride. */
export async function GET(_request: NextRequest, { params }: Context) {
  const { id } = await params;
  try {
    const ride = (await readRides()).find((r) => r.id === id);
    if (!ride) return json(NOT_FOUND, 404);
    if (!ride.gpx) return json({ error: "This ride has no GPX file." }, 404);
    const data = await readGpxFile(ride.gpx.file);
    if (!data) return json({ error: "The GPX file for this ride is missing." }, 404);
    const name = cleanGpxName(ride.gpx.name);
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": "application/gpx+xml; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return gpxErrorResponse(error);
  }
}

/**
 * Upload or replace the GPX file. The body is the raw file, or the file
 * gzipped when Content-Type is application/gzip. The original file name is
 * sent URI-encoded in X-File-Name.
 */
export async function PUT(request: NextRequest, { params }: Context) {
  const denied = requireAdmin(request) ?? checkSameOrigin(request);
  if (denied) return denied;

  const { id } = await params;
  if (Number(request.headers.get("content-length") ?? 0) > GPX_MAX_BYTES) {
    return json(TOO_LARGE, 413);
  }

  let rawName = "";
  try {
    rawName = decodeURIComponent(request.headers.get("x-file-name") ?? "");
  } catch {
    // treated as missing below
  }
  if (!isGpxFileName(rawName)) return json({ error: "Choose a .gpx file." }, 400);

  let file: string | undefined;
  try {
    if (!(await readRides()).some((r) => r.id === id)) return json(NOT_FOUND, 404);
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length > GPX_MAX_BYTES) return json(TOO_LARGE, 413);
    const gzipped = (request.headers.get("content-type") ?? "").includes("gzip");
    const text = decodeGpxUpload(body, gzipped);

    file = newGpxFileName(id);
    await writeGpxFile(file, text);
    const gpx = {
      file,
      name: cleanGpxName(rawName),
      size: Buffer.byteLength(text, "utf8"),
      uploadedAt: new Date().toISOString(),
    };
    const result = await updateRides<{ ride: Ride; previous?: string } | null>((rides) => {
      const existing = rides.find((r) => r.id === id);
      if (!existing) return { rides, result: null };
      const updated: Ride = { ...existing, gpx, updatedAt: gpx.uploadedAt };
      return {
        rides: rides.map((r) => (r.id === id ? updated : r)),
        result: { ride: updated, previous: existing.gpx?.file },
      };
    });
    if (!result) {
      await removeGpxFile(file);
      return json(NOT_FOUND, 404);
    }
    if (result.previous && result.previous !== file) await removeGpxFile(result.previous);
    return json({ ride: result.ride });
  } catch (error) {
    await removeGpxFile(file);
    return gpxErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  const denied = requireAdmin(request) ?? checkSameOrigin(request);
  if (denied) return denied;

  const { id } = await params;
  try {
    const result = await updateRides<{ ride: Ride; previous?: string } | null>((rides) => {
      const existing = rides.find((r) => r.id === id);
      if (!existing) return { rides, result: null };
      if (!existing.gpx) return { rides, result: { ride: existing } };
      const { gpx, ...rest } = existing;
      const updated: Ride = { ...rest, updatedAt: new Date().toISOString() };
      return {
        rides: rides.map((r) => (r.id === id ? updated : r)),
        result: { ride: updated, previous: gpx.file },
      };
    });
    if (!result) return json(NOT_FOUND, 404);
    await removeGpxFile(result.previous);
    return json({ ride: result.ride });
  } catch (error) {
    return gpxErrorResponse(error);
  }
}
