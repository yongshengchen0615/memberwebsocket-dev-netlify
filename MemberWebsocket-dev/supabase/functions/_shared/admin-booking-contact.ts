import { formatBookingPhone } from './booking-contact-phone.ts';
import { adminBookingPersonGender } from './booking-person-gender.mjs';
type Json=Record<string,unknown>;
const asText = (value:unknown,max:number)=>String(value??"").trim().slice(0,max);

export function contactClient(row: any, redactFriendPhone = false): Json {
  const source = asText(row.contact_source || "member", 20).toLowerCase() || "member";
  const member = row.members || {};
  const contactSurname = asText(row.contact_surname, 40)
    || (source === "member" ? asText(member.surname, 40) : "");
  const salutation = asText(row.contact_salutation, 10).toLowerCase()
    || (source === "member" ? asText(member.salutation, 10).toLowerCase() : "");
  const contactPhone = redactFriendPhone && row.service_recipient_member_id ? ""
    : formatBookingPhone(asText(row.contact_phone, 30))
      || (source === "member" ? formatBookingPhone(asText(member.phone, 30)) : "");
  return {
    bookingId: row.id,
    contactSource: source,
    contactSurname,
    contactSalutation: salutation,
    contactSalutationLabel: salutation === "mr" ? "先生" : salutation === "ms" ? "小姐" : "",
    contactPhone,
  };
}

export function adminBookingContactClient(row:any):Json {
  return {
    ...contactClient(row),
    recordedContactSalutation: asText(row.contact_salutation,10).toLowerCase(),
    ...adminBookingPersonGender(row),
  };
}
