import { buildDirectEventAwardFlex } from "../scheduled-grant-messages/direct-event-award.ts";

Deno.test("direct award Flex shows immutable ticket title and Taipei expiry without customer data", () => {
  const message = buildDirectEventAwardFlex("合成票券\n【自訂】", "2027-01-01T16:00:00Z", "合成商家 會員系統");
  const wire = JSON.stringify(message);
  if (message.type !== "flex" || !message.altText.includes("收到活動票券") ||
      !wire.includes("票券名稱：合成票券 【自訂】") || !wire.includes("來源：管理員發放") ||
      !wire.includes("有效期限：2027-01-02 00:00") || !wire.includes("合成商家 會員系統") || wire.includes('"uri"')) {
    throw Error(wire);
  }
});

Deno.test("unknown direct award expiry is not shown, and long ticket names fit preview", () => {
  const message = buildDirectEventAwardFlex("券".repeat(600), null, "會員系統");
  if (JSON.stringify(message).includes("有效期限") || !message.altText || Array.from(message.altText).length > 500) {
    throw Error("unexpected metadata");
  }
});
