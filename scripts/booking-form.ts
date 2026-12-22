// Prints the body for POST /v1/flows (Socially Snap), which creates the WhatsApp booking form as a draft.
import { bookingFormJson, FORM_NAME } from "../lib/whatsapp/booking-bot/form";

console.log(JSON.stringify({ name: FORM_NAME, categories: ["APPOINTMENT_BOOKING"], flow_json: bookingFormJson() }));
