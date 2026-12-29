import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  restaurantFindFirst: vi.fn(),
  verificationFindFirst: vi.fn(),
  customerFindFirst: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    restaurant: { findFirst: mocks.restaurantFindFirst },
    customerVerification: { findFirst: mocks.verificationFindFirst },
    businessCustomer: { findFirst: mocks.customerFindFirst },
  },
}));

import { verifyRemoteCustomer } from "@/lib/remote-customer";

describe("verifyRemoteCustomer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects a token that belongs to no verified customer", async () => {
    mocks.restaurantFindFirst.mockResolvedValue({ id: "restaurant-1" });
    mocks.verificationFindFirst.mockResolvedValue(null);
    await expect(verifyRemoteCustomer("demo", "invalid-token")).resolves.toBeNull();
  });

  it("rejects an inactive or mismatched customer", async () => {
    mocks.restaurantFindFirst.mockResolvedValue({ id: "restaurant-1" });
    mocks.verificationFindFirst.mockResolvedValue({
      verifiedCustomerId: "customer-1",
      phone: "+9779800000000",
    });
    mocks.customerFindFirst.mockResolvedValue(null);
    await expect(verifyRemoteCustomer("demo", "valid-token")).resolves.toBeNull();
  });

  it("returns only the tenant-scoped active customer", async () => {
    mocks.restaurantFindFirst.mockResolvedValue({ id: "restaurant-1" });
    mocks.verificationFindFirst.mockResolvedValue({
      verifiedCustomerId: "customer-1",
      phone: "+9779800000000",
    });
    mocks.customerFindFirst.mockResolvedValue({
      id: "customer-1",
      restaurantId: "restaurant-1",
      name: "Asha",
      phone: "+9779800000000",
      isActive: true,
    });
    await expect(verifyRemoteCustomer("demo", "valid-token")).resolves.toEqual({
      restaurantId: "restaurant-1",
      customer: expect.objectContaining({ id: "customer-1", name: "Asha" }),
    });
  });
});
