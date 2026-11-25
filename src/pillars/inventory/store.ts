// src/pillars/inventory/store.ts

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { nanoid } from "nanoid";

export interface InventoryItem {
  id: string;
  name: string;
  price: number;
  currency: "USD";
  /** Maximum units bookable. 1 = unique item (Room 101); N>1 = stocked (10 shirts). */
  capacity: number;
  /** Units currently booked. Mutable; remaining = capacity - booked. */
  booked: number;
}

export interface Booking {
  id: string;
  itemId: string;
  agentId: string;
  quantity: number;
  timestamp: string;
}

export type BookingResult =
  | { ok: true; booking: Booking; item: InventoryItem }
  | { ok: false; reason: "not_found"; itemId: string }
  | { ok: false; reason: "unavailable"; itemId: string; requested: number; remaining: number };

interface InventorySeed {
  items: Array<Omit<InventoryItem, "booked">>;
}

function defaultSeedPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "..", "scenarios", "mock-inventory.json");
}

export class InventoryStore {
  private items = new Map<string, InventoryItem>();
  private bookings: Booking[] = [];

  constructor(seedPath: string = defaultSeedPath()) {
    this.loadSeed(seedPath);
  }

  loadSeed(seedPath: string): void {
    const raw = readFileSync(seedPath, "utf8");
    const seed = JSON.parse(raw) as InventorySeed;
    if (!Array.isArray(seed.items)) {
      throw new Error(`inventory seed at ${seedPath} is missing an "items" array`);
    }
    this.items.clear();
    this.bookings = [];
    for (const seedItem of seed.items) {
      if (typeof seedItem.id !== "string" || typeof seedItem.price !== "number") {
        throw new Error(`inventory seed item is missing id or price: ${JSON.stringify(seedItem)}`);
      }
      if (typeof seedItem.capacity !== "number" || seedItem.capacity < 1) {
        throw new Error(`inventory seed item ${seedItem.id} must have capacity >= 1`);
      }
      this.items.set(seedItem.id, { ...seedItem, booked: 0 });
    }
  }

  list(): InventoryItem[] {
    return Array.from(this.items.values());
  }

  get(itemId: string): InventoryItem | undefined {
    return this.items.get(itemId);
  }

  getBookings(): Booking[] {
    return this.bookings;
  }

  /**
   * Attempt to book `quantity` units of an item.
   *
   * Uniform rule for both unique and stocked items:
   *   requested <= remaining -> book, else unavailable.
   * A capacity-1 item naturally rejects quantity > 1; a capacity-N
   * item accepts up to N. No branch on "is it unique" — that's data.
   */
  book(agentId: string, itemId: string, quantity: number = 1): BookingResult {
    const item = this.items.get(itemId);
    if (!item) {
      return { ok: false, reason: "not_found", itemId };
    }
    const remaining = item.capacity - item.booked;
    if (quantity > remaining) {
      return { ok: false, reason: "unavailable", itemId, requested: quantity, remaining };
    }
    item.booked += quantity;
    const booking: Booking = {
      id: `bkg_${nanoid(12)}`,
      itemId,
      agentId,
      quantity,
      timestamp: new Date().toISOString(),
    };
    this.bookings.push(booking);
    return { ok: true, booking, item };
  }

  reset(seedPath: string = defaultSeedPath()): void {
    this.loadSeed(seedPath);
  }
}