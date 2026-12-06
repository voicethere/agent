import { defineTool, type CustomTool } from "@voicethere/agent/llm";

// A small in-memory sample so the template runs with no backend. Replace the
// `BOOKINGS` lookup in each handler with a call to your reservation system.
interface Booking {
  passenger: string;
  flight: string;
  route: string;
  date: string;
  checkedBags: number;
  /** "loaded" or "at_checkin": a code the flow branches on. */
  bagStatus: "loaded" | "at_checkin";
  fare: "flex" | "standard" | "basic";
  paidEur: number;
  alternatives: { flight: string; date: string; time: string }[];
}

const BOOKINGS: Record<string, Booking> = {
  SKY123: {
    passenger: "Ana Torres",
    flight: "SK 101",
    route: "Madrid to New York",
    date: "2026-12-20",
    checkedBags: 1,
    bagStatus: "loaded",
    fare: "flex",
    paidEur: 540,
    alternatives: [
      { flight: "SK 103", date: "2026-12-20", time: "18:40" },
      { flight: "SK 101", date: "2026-12-21", time: "09:15" },
    ],
  },
  SKY456: {
    passenger: "John Miller",
    flight: "SK 220",
    route: "Lisbon to London",
    date: "2026-12-18",
    checkedBags: 2,
    bagStatus: "at_checkin",
    fare: "basic",
    paidEur: 120,
    alternatives: [{ flight: "SK 222", date: "2026-12-18", time: "20:10" }],
  },
};

// Spoken references come back as "S K Y 1 2 3" or "sky-123".
const normalize = (ref: unknown): string =>
  String(ref ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

const find = (ref: unknown): Booking | undefined => BOOKINGS[normalize(ref)];

const NOT_FOUND = JSON.stringify({ found: false });

const refSchema = {
  type: "object",
  properties: {
    ref: { type: "string", description: "The booking reference, e.g. SKY123." },
  },
  required: ["ref"],
};

export const tools: CustomTool[] = [
  defineTool<{ ref: string }>({
    name: "lookup_booking",
    description: "Finds a booking by its reference: passenger, flight, date.",
    inputSchema: refSchema,
    handler: ({ ref }) => {
      const b = find(ref);
      if (!b) return NOT_FOUND;
      return JSON.stringify({
        found: true,
        passenger: b.passenger,
        flight: b.flight,
        route: b.route,
        date: b.date,
      });
    },
  }),
  defineTool<{ ref: string }>({
    name: "bag_status",
    description: "Says where the checked bags of a booking are.",
    inputSchema: refSchema,
    handler: ({ ref }) => {
      const b = find(ref);
      if (!b) return NOT_FOUND;
      return JSON.stringify({
        found: true,
        checkedBags: b.checkedBags,
        status: b.bagStatus,
      });
    },
  }),
  defineTool<{ ref: string }>({
    name: "rebook_options",
    description: "Lists the flights a booking can be moved to.",
    inputSchema: refSchema,
    handler: ({ ref }) => {
      const b = find(ref);
      if (!b) return NOT_FOUND;
      return JSON.stringify({
        found: true,
        current: { flight: b.flight, date: b.date },
        // A basic fare cannot be changed; flex and standard can.
        changeAllowed: b.fare !== "basic",
        alternatives: b.fare === "basic" ? [] : b.alternatives,
      });
    },
  }),
  defineTool<{ ref: string }>({
    name: "refund_eligibility",
    description: "Says whether a booking can be refunded and how much.",
    inputSchema: refSchema,
    handler: ({ ref }) => {
      const b = find(ref);
      if (!b) return NOT_FOUND;
      return JSON.stringify({
        found: true,
        eligible: b.fare === "flex",
        amountEur: b.fare === "flex" ? b.paidEur : 0,
        reason:
          b.fare === "flex"
            ? "flex fares are fully refundable"
            : "this fare is not refundable",
      });
    },
  }),
];
