import { describe, expectTypeOf, it } from "vitest";

import type {
  CallInfo,
  CallParty,
  ClientInfo,
  SessionChannel,
  SessionTransport,
} from "../src/index.js";

describe("call types", () => {
  it("call types are exported from the package root", () => {
    expectTypeOf<SessionTransport>().toEqualTypeOf<"webrtc" | "sip">();
    expectTypeOf<SessionChannel>().toEqualTypeOf<
      "webrtc" | "sip" | "whatsapp" | "telegram" | "instagram" | "facebook"
    >();
    expectTypeOf<CallParty>().toMatchTypeOf<{
      number: string;
      displayName?: string;
    }>();
    expectTypeOf<CallInfo["direction"]>().toEqualTypeOf<
      "inbound" | "outbound"
    >();
    expectTypeOf<CallInfo["headers"]>().toEqualTypeOf<Record<string, string>>();
    expectTypeOf<ClientInfo["kind"]>().toEqualTypeOf<"browser" | "phone">();
    expectTypeOf<ClientInfo["call"]>().toEqualTypeOf<CallInfo | undefined>();
  });
});
