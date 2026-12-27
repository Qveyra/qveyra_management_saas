import { beforeEach, describe, expect, it, vi } from "vitest";

const { authMock, prismaMock, guardMock, txMock } = vi.hoisted(() => {
  const txMock = {
    booking: { updateMany: vi.fn() },
    bookableService: { delete: vi.fn() },
  };
  return {
    authMock: vi.fn(),
    prismaMock: {
      bookableService: { findFirst: vi.fn(), delete: vi.fn() },
      booking: { count: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn((fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock)),
    },
    guardMock: vi.fn(),
    txMock,
  };
});

vi.mock("@/lib/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/admin-api-guard", () => ({ enforceAdminApiFeature: guardMock }));

import { DELETE } from "./route";

const params = { params: Promise.resolve({ id: "svc-1" }) };

describe("DELETE /api/admin/booking-services/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ user: { restaurantId: "rest-1" } });
    guardMock.mockResolvedValue(null);
    prismaMock.bookableService.findFirst.mockResolvedValue({ id: "svc-1", name: "Pool" });
    prismaMock.booking.count.mockResolvedValue(0);
    txMock.booking.updateMany.mockResolvedValue({ count: 0 });
    txMock.bookableService.delete.mockResolvedValue({ id: "svc-1" });
  });

  it("deletes an unused service", async () => {
    const res = await DELETE(new Request("http://localhost/x", { method: "DELETE" }), params);
    expect(res.status).toBe(200);
    expect(txMock.bookableService.delete).toHaveBeenCalledWith({ where: { id: "svc-1" } });
  });

  it("allows deletion with past booking history by preserving service name snapshots", async () => {
    txMock.booking.updateMany.mockResolvedValue({ count: 4 });
    const res = await DELETE(new Request("http://localhost/x", { method: "DELETE" }), params);
    expect(res.status).toBe(200);
    expect(txMock.booking.updateMany).toHaveBeenCalledWith({
      where: { serviceId: "svc-1", serviceName: null },
      data: { serviceName: "Pool" },
    });
    expect(txMock.booking.updateMany).toHaveBeenCalledWith({
      where: { serviceId: "svc-1" },
      data: { serviceId: null },
    });
  });

  it("blocks deletion while active bookings exist", async () => {
    prismaMock.booking.count.mockResolvedValue(2);
    const res = await DELETE(new Request("http://localhost/x", { method: "DELETE" }), params);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/active bookings/i);
    expect(txMock.bookableService.delete).not.toHaveBeenCalled();
  });

  it("returns 404 when service belongs to another restaurant", async () => {
    prismaMock.bookableService.findFirst.mockResolvedValue(null);
    const res = await DELETE(new Request("http://localhost/x", { method: "DELETE" }), params);
    expect(res.status).toBe(404);
  });
});
