import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMagicPacket, normalizeMacAddress } from "../src/client/wol.js";

describe("Wake-on-LAN helpers", () => {
  it("normalizes colon, hyphen, and plain MAC formats", () => {
    assert.equal(normalizeMacAddress("AA:BB:CC:DD:EE:FF"), "aa:bb:cc:dd:ee:ff");
    assert.equal(normalizeMacAddress("aa-bb-cc-dd-ee-ff"), "aa:bb:cc:dd:ee:ff");
    assert.equal(normalizeMacAddress("aabbccddeeff"), "aa:bb:cc:dd:ee:ff");
    assert.throws(() => normalizeMacAddress("aa:bb:cc:zz:ee:ff"));
    assert.throws(() => normalizeMacAddress("12:34"));
  });

  it("constructs a valid 102-byte WOL Magic Packet", () => {
    const packet = buildMagicPacket("aa:bb:cc:dd:ee:ff");
    assert.equal(packet.length, 102);
    assert.equal(packet.subarray(0, 6).toString("hex"), "ffffffffffff");
    for (let i = 0; i < 16; i += 1) {
      assert.equal(
        packet.subarray(6 + i * 6, 6 + (i + 1) * 6).toString("hex"),
        "aabbccddeeff",
      );
    }
  });
});
