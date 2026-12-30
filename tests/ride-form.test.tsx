// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RideForm } from "@/components/RideForm";
import { makeRide } from "./fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type FetchInit = { method?: string; body?: string; headers?: Record<string, string> };

function setup(fetchImpl: () => Promise<Response>) {
  const fetchMock = vi.fn<(url: string, init?: FetchInit) => Promise<Response>>(fetchImpl);
  vi.stubGlobal("fetch", fetchMock);
  const props = {
    onSaved: vi.fn(),
    onCancel: vi.fn(),
    onSessionExpired: vi.fn(),
    onDeleted: vi.fn(),
  };
  return { fetchMock, props };
}

describe("RideForm delete", () => {
  it("has no delete button when adding a ride", () => {
    const { props } = setup(async () => new Response("{}"));
    render(<RideForm {...props} />);
    expect(screen.queryByRole("button", { name: "Delete ride" })).toBeNull();
  });

  it("asks for confirmation, then deletes", async () => {
    const { fetchMock, props } = setup(async () => new Response('{"ok":true}', { status: 200 }));
    const ride = makeRide({ id: "r1" });
    render(<RideForm ride={ride} {...props} />);
    const button = screen.getByRole("button", { name: "Delete ride" });
    expect(button.className).toContain("btn-danger");
    fireEvent.click(button);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete ride" }));
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalledWith(ride));
    expect(fetchMock).toHaveBeenCalledWith("/api/rides/r1", { method: "DELETE" });
  });

  it("can back out of the confirmation", () => {
    const { fetchMock, props } = setup(async () => new Response("{}"));
    render(<RideForm ride={makeRide()} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete ride" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.getByRole("button", { name: "Delete ride" })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports an expired session", async () => {
    const { props } = setup(async () => new Response("{}", { status: 401 }));
    render(<RideForm ride={makeRide()} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete ride" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete ride" }));
    await waitFor(() => expect(props.onSessionExpired).toHaveBeenCalled());
    expect(props.onDeleted).not.toHaveBeenCalled();
  });

  it("shows an error and keeps the ride when deleting fails", async () => {
    const { props } = setup(async () => new Response('{"error":"disk full"}', { status: 500 }));
    render(<RideForm ride={makeRide()} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete ride" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete ride" }));
    await screen.findByText("disk full");
    expect(props.onDeleted).not.toHaveBeenCalled();
  });
});

describe("RideForm meeting location", () => {
  it("starts collapsed, expands on demand and can be removed", () => {
    const { props } = setup(async () => new Response("{}"));
    render(<RideForm ride={makeRide({ meetingLocation: { name: "Clock Tower" } })} {...props} />);
    const toggle = screen.getByRole("button", { name: "Edit" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("meeting-summary").textContent).toBe("Clock Tower");
    expect(screen.getByLabelText("Location name").closest("[hidden]")).not.toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByLabelText("Location name").closest("[hidden]")).toBeNull();
    expect((screen.getByLabelText("Location name") as HTMLInputElement).value).toBe("Clock Tower");
    fireEvent.click(screen.getByRole("button", { name: "Remove meeting point" }));
    expect(screen.getByTestId("meeting-summary").textContent).toBe("No meeting point");
  });

  it("keeps the saved meeting location when saving collapsed", async () => {
    const { fetchMock, props } = setup(async () => new Response('{"ride":{"id":"r1"}}'));
    render(<RideForm ride={makeRide({ id: "r1", meetingLocation: { name: "Clock Tower" } })} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body ?? "{}");
    expect(body.meetingLocation.name).toBe("Clock Tower");
  });
});

describe("RideForm GPX upload", () => {
  const gpxFile = () =>
    new File(['<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="1" lon="1"/></trkseg></trk></gpx>'], "ride.gpx", {
      type: "application/gpx+xml",
    });

  it("only offers the upload for completed rides", () => {
    const { props } = setup(async () => new Response("{}"));
    render(<RideForm ride={makeRide()} {...props} />);
    expect(screen.queryByLabelText("GPX file (optional)")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByLabelText("GPX file (optional)")).toBeTruthy();
  });

  it("rejects non-GPX files before upload", () => {
    const { props } = setup(async () => new Response("{}"));
    render(<RideForm ride={makeRide({ status: "complete" })} {...props} />);
    fireEvent.change(screen.getByLabelText("GPX file (optional)"), {
      target: { files: [new File(["x"], "ride.fit")] },
    });
    expect(screen.getByRole("alert").textContent).toMatch(/\.gpx file/);
  });

  it("saves the ride, then uploads the GPX to that ride", async () => {
    const saved = makeRide({ id: "new1", status: "complete" });
    const withGpx = { ...saved, gpx: { file: "ride-new1-0000aaaa.gpx", name: "ride.gpx", size: 80, uploadedAt: saved.updatedAt } };
    const { fetchMock, props } = setup(async () => new Response("{}"));
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ ride: saved }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ride: withGpx })));
    render(<RideForm ride={undefined} {...props} />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("GPX file (optional)"), { target: { files: [gpxFile()] } });
    fireEvent.click(screen.getByRole("button", { name: "Add ride" }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(withGpx));
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/rides/new1/gpx");
    expect(init?.method).toBe("PUT");
    expect(init?.headers?.["X-File-Name"]).toBe("ride.gpx");
  });

  it("keeps the saved ride and retries only the upload when it fails", async () => {
    const saved = makeRide({ id: "new1", status: "complete" });
    const { fetchMock, props } = setup(async () => new Response("{}"));
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ ride: saved }), { status: 201 }))
      .mockResolvedValueOnce(new Response('{"error":"This is not a valid GPX file."}', { status: 400 }));
    render(<RideForm ride={undefined} {...props} />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("GPX file (optional)"), { target: { files: [gpxFile()] } });
    fireEvent.click(screen.getByRole("button", { name: "Add ride" }));
    await screen.findByText(/The ride was saved, but the GPX file was not/);
    expect(props.onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
  });
});
