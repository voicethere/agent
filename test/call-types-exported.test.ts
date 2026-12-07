import { describe, expectTypeOf, it } from "vitest";

import type {
  CallInfo,
  CallParty,
  ClientInfo,
  SessionChannel,
} from "../src/index.js";

describe("call types", () => {
  it("call types are exported from the package root", () => {
    expectTypeOf<SessionChannel>().toEqualTypeOf<"webrtc" | "sip">();
    expectTypeOf<CallParty>().toMatchTypeOf<{
      number: string;
      displayName?: string;
    }>();
    expectTypeOf<CallInfo["direction"]>().toEqualTypeOf<"inbound">();
    expectTypeOf<CallInfo["headers"]>().toEqualTypeOf<Record<string, string>>();
    expectTypeOf<ClientInfo["kind"]>().toEqualTypeOf<"browser" | "phone">();
    expectTypeOf<ClientInfo["call"]>().toEqualTypeOf<CallInfo | undefined>();
  });
});
